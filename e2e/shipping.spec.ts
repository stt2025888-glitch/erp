import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, setDate, shot, today, type Session } from './helpers';

// 订单生效 → 单证合并两张订单做发货单 → 仓库配货出库 → 补船务资料 → 打印发票和装箱单。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let clerk: Session;
let keeper: Session;
const codes: string[] = [];

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  clerk = await roleSession(browser, problems, boss, 'SHIPPING', 'clerk-chen', '陈单证');
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-zhou', '周仓管');
  const bins = await makeWarehouse(boss, 'CH1', '成品仓', ['F-01', 'F-02']);
  const company = await boss.get('/company');
  await boss.send('patch', '/company', {
    ...company, nameEn: 'Yuanhang Import & Export Co., Ltd.', addressEn: 'No. 18 Example Road, Ningbo, China', phone: '+86 574 0000 0000', email: 'sales@example.com',
  });
  await boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-02', rate: '7.1' }).catch(() => undefined);
  const bank = await boss.make('bank-accounts', {
    code: 'SH-USD', bankName: 'Example Bank Ningbo Branch', accountName: 'Yuanhang Import & Export Co., Ltd.', accountNo: '0000 1111 2222', swift: 'EXAMPLEXXX', currencyCode: 'USD',
  });
  const packing = { qtyPerCarton: '20', cartonNetWeight: '9', cartonGrossWeight: '10.5', cartonVolume: '0.062' };
  const lamp = await boss.make('products', { code: 'LAMP-S1', type: 'FINISHED', nameZh: '太阳能庭院灯', nameEn: 'Solar garden lamp', spec: '暖光 IP65', specEn: 'Warm white, IP65', hsCode: '94054210', unitCode: 'PCS', ...packing });
  const pole = await boss.make('products', { code: 'POLE-60', type: 'FINISHED', nameZh: '灯杆 60cm', nameEn: 'Lamp pole 60 cm', hsCode: '94059900', unitCode: 'PCS', trackBatch: true, ...packing });
  const [{ paymentTerms, ports }, customer] = [
    await boss.get('/lookups'),
    await makeCustomer(boss, { code: 'SHP-01', name: 'Nordlys Hage AS', currencyCode: 'USD', addresses: [{ id: randomUUID(), label: '奥斯陆仓', consignee: 'Nordlys Hage AS', address: 'Example Street 5, 0150 Oslo, Norway' }] }),
  ];
  for (const [customerRef, lines, charges] of [
    ['NH-2201', [[lamp, '1000', '6.5'], [pole, '1000', '1.2']], [{ id: randomUUID(), name: 'Mould fee', amount: '150' }]],
    ['NH-2202', [[lamp, '240', '6.8']], []],
  ] as [string, [any, string, string][], object[]][]) {
    const id = randomUUID();
    await boss.send('post', '/sales/orders', {
      id, customerId: customer.id, date: today(), currencyCode: 'USD', tradeTerm: 'CIF', paymentTermId: paymentTerms[0].id, bankAccountId: bank.id, customerRef,
      loadingPortId: ports[0].id, destinationPortId: ports.at(-1).id, deliveryDate: '2099-03-01', charges,
      lines: lines.map(([p, quantity, unitPrice]) => ({ id: randomUUID(), productId: p.id, quantity, unitPrice })),
    });
    await boss.send('post', `/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
    codes.push((await boss.get(`/sales/orders/${id}`)).code);
  }
  await boss.send('post', '/stock/documents', {
    id: randomUUID(), kind: 'IN', date: today(), remark: '期初',
    lines: [
      { productId: lamp.id, locationId: bins['F-01'], quantity: '700', unitCost: '28' },
      { productId: lamp.id, locationId: bins['F-02'], quantity: '600', unitCost: '28' },
      { productId: pole.id, locationId: bins['F-02'], batchNo: 'P-0611', quantity: '900', unitCost: '5' },
    ],
  });
});
test.afterAll(() => expect(problems).toEqual([]));

test('单证合并两张订单,箱数重量自动算好,通知仓库', async () => {
  const { page } = clerk;
  await page.goto('/shipments');
  await button(page, '新建发货单').first().click();
  await pick(page, '客户', 'Nordlys');
  const tick = async (name: string) => {
    const box = drawer(page).getByRole('checkbox', { name });
    await box.click(); // 表单晚一拍才更新,check() 会以为没点上
    await expect(box).toBeChecked();
  };
  await tick(`${codes[0]} LAMP-S1`);
  await tick(`${codes[0]} POLE-60`);
  await tick(`${codes[1]} LAMP-S1`);
  await expect(drawer(page).getByLabel('箱数').nth(0)).toHaveValue('50');
  await drawer(page).getByLabel('本次出').nth(1).fill('801'); // 灯杆先出一部分,不满一箱的算一箱
  await expect(drawer(page).getByLabel('箱数').nth(1)).toHaveValue('41');
  await drawer(page).getByLabel('本次出').nth(1).fill('1001');
  await expect(drawer(page).locator('.totals')).toContainText('9,483.2 USD'); // 6500 + 1201.2 + 1632 + 150
  await button(page, '保存').click();
  await expect(drawer(page).getByText('超过订单还能出的数量')).toBeVisible();
  await drawer(page).getByLabel('本次出').nth(1).fill('800');
  await drawer(page).getByLabel('唛头').fill('NORDLYS\nOSLO\nC/NO. 1-102');
  await drawer(page).getByRole('button', { name: '奥斯陆仓' }).click();
  await drawer(page).locator('.ant-drawer-body').evaluate((el) => el.scrollTo(0, 0));
  await shot(page, '发货单');
  await button(page, '保存').click();
  await button(page, '通知仓库出货').click();
  await confirm(page, '通知仓库出货');
  await expect(drawer(page).locator('.ant-drawer-header').getByText('等仓库出库')).toBeVisible();
});

test('仓库从两个仓位拿货出库,看不到售价', async () => {
  const { page } = keeper;
  await page.goto('/');
  await page.locator('.panel', { hasText: '等出库' }).getByText('Nordlys Hage AS').click();
  await expect(drawer(page).getByText('C/NO. 1-102')).toBeVisible();
  await expect(drawer(page).getByText('USD')).toHaveCount(0);
  await button(page, '出库').last().click();
  // 第一行 1000 个要分两个仓位拿
  await drawer(page).getByRole('button', { name: '分开拿' }).first().click();
  await pick(page, '仓位', 'F-01', 0);
  await pick(page, '仓位', 'F-02', 1);
  await drawer(page).getByLabel('数量').nth(0).fill('700');
  await drawer(page).getByLabel('数量').nth(1).fill('200');
  await pick(page, '仓位', 'F-02', 3);
  await button(page, '出库').last().click();
  await expect(drawer(page).getByText('拿的数量和发货单不一样')).toBeVisible();
  await drawer(page).getByLabel('数量').nth(1).fill('300');
  await shot(page, '配货出库');
  await button(page, '出库').last().click();
  await expect(drawer(page).locator('.ant-drawer-header').getByText('已出货')).toBeVisible();
});

test('补船务资料,打印发票和装箱单', async () => {
  const { page } = clerk;
  await page.reload();
  await expect(drawer(page).locator('.ant-drawer-header').getByText('已出货')).toBeVisible();
  await button(page, '填写船务资料').click();
  await modal(page).getByLabel('船名航次').fill('EVER EXAMPLE 012W');
  await modal(page).getByLabel('柜号').fill('EXMU 1234567 / 40HQ');
  await modal(page).getByLabel('封条号').fill('SEAL-7788');
  await modal(page).getByLabel('提单号').fill('EXBL20260001');
  await setDate(page, '开船日期 ETD', '2027-01-08', modal(page));
  await setDate(page, '到港日期 ETA', '2027-02-14', modal(page));
  await button(page, '保存').click();
  await expect(modal(page)).toHaveCount(0);
  await expect(drawer(page).getByText('EVER EXAMPLE 012W')).toBeVisible();
  await shot(page, '发货单已出货');
  const href = (name: string) => page.getByRole('link', { name: new RegExp(`${name}$`) }).getAttribute('href');
  const [packing, invoice] = [await href('装箱单'), await href('商业发票')];
  await page.goto(invoice!);
  await expect(page.locator('.sheet')).toContainText('COMMERCIAL INVOICE');
  await expect(page.locator('.sheet .grand')).toContainText('USD 9,242.00'); // 6500 + 960 + 1632 + 150
  await expect(page.locator('.sheet')).toContainText('NH-2201, NH-2202');
  await shot(page, '商业发票');
  await page.goto(packing!);
  await expect(page.locator('.sheet .grand')).toContainText('102');
  await expect(page.locator('.sheet .grand')).toContainText('1,071.00');
  await expect(page.locator('.sheet')).not.toContainText('6.50');
  await shot(page, '装箱单');
});

test('订单的执行进度看得到出了多少', async () => {
  const { page } = boss;
  const order = (await boss.get(`/sales/orders?q=${codes[0]}`)).items[0];
  await page.goto(`/orders?open=${order.id}`);
  await drawer(page).getByRole('tab', { name: '执行进度' }).click();
  const row = drawer(page).getByRole('row', { name: /灯杆/ });
  await expect(row).toContainText('800');
  await expect(row).toContainText('200');
  await shot(page, '订单执行进度');
});
