import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 出货以后客户退货 → 单证登记 → 财务同意 → 仓库收回来待检 → 应收减少、打印扣款通知;只扣款的同意就算数。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let clerk: Session;
let keeper: Session;
let finance: Session;
let shipment: { id: string; code: string };
let orderId: string;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  clerk = await roleSession(browser, problems, boss, 'SHIPPING', 'clerk-lin', '林单证');
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-jiang', '姜仓管');
  finance = await roleSession(browser, problems, boss, 'FINANCE', 'finance-qian', '钱会计');
  const bins = await makeWarehouse(boss, 'RT1', '退货仓', ['G-01', 'R-01']);
  await boss.send('patch', '/company', {
    ...(await boss.get('/company')), nameEn: 'Yuanhang Import & Export Co., Ltd.', addressEn: 'No. 18 Example Road, Ningbo, China', phone: '+86 574 0000 0000', email: 'sales@example.com',
  });
  await boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-02', rate: '7.1' }).catch(() => undefined);
  const mug = await boss.make('products', { code: 'MUG-R1', type: 'FINISHED', nameZh: '陶瓷马克杯', nameEn: 'Ceramic mug', spec: '350ml 白色', specEn: '350 ml, white', unitCode: 'PCS', trackBatch: true });
  const tray = await boss.make('products', { code: 'TRAY-R2', type: 'FINISHED', nameZh: '竹托盘', nameEn: 'Bamboo tray', spec: '30×20cm', specEn: '30 x 20 cm', unitCode: 'PCS' });
  const customer = await makeCustomer(boss, { code: 'RET-01', name: 'Fjordhus Interior AS', currencyCode: 'USD' });
  await boss.send('post', '/stock/documents', {
    id: randomUUID(), kind: 'IN', date: today(), remark: '期初',
    lines: [
      { productId: mug.id, locationId: bins['G-01'], batchNo: 'M-0901', quantity: '1000', unitCost: '9' },
      { productId: tray.id, locationId: bins['G-01'], quantity: '500', unitCost: '12' },
    ],
  });
  orderId = randomUUID();
  const lines = [
    { id: randomUUID(), productId: mug.id, quantity: '1000', unitPrice: '2.4' },
    { id: randomUUID(), productId: tray.id, quantity: '500', unitPrice: '3.1' },
  ];
  const terms = { currencyCode: 'USD', tradeTerm: 'FOB' };
  await boss.send('post', '/sales/orders', { id: orderId, customerId: customer.id, date: today(), ...terms, paymentTermId: (await boss.get('/lookups')).paymentTerms[0].id, customerRef: 'FI-778', deliveryDate: '2099-03-01', lines });
  await boss.send('post', `/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' });
  const id = randomUUID();
  const s = await boss.send('post', '/shipments', { id, date: today(), customerId: customer.id, ...terms, lines: lines.map((l) => ({ id: randomUUID(), salesLineId: l.id, quantity: l.quantity })) });
  await boss.send('post', `/shipments/${id}/status`, { version: 1, action: 'READY' });
  await keeper.send('post', `/deliveries/${id}/ship`, {
    id: randomUUID(), date: today(),
    lines: s.lines.map((l: any) => ({ lineId: l.id, locationId: bins['G-01'], quantity: l.quantity, ...(l.productCode === 'MUG-R1' && { batchNo: 'M-0901' }) })),
  });
  shipment = { id, code: s.code };
});
test.afterAll(() => expect(problems).toEqual([]));

test('单证从发货单登记退货', async () => {
  const { page } = clerk;
  await page.goto(`/shipments?open=${shipment.id}`);
  await page.getByRole('tab', { name: '退货和扣款' }).click();
  await expect(drawer(page).getByText('没有退货和扣款。')).toBeVisible();
  await button(page, '登记退货或扣款').click();
  await expect(drawer(page)).toContainText('Fjordhus');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('至少勾选一行货').first()).toBeVisible();
  const box = drawer(page).getByRole('checkbox', { name: 'MUG-R1' });
  await box.click();
  await expect(box).toBeChecked();
  await drawer(page).getByRole('spinbutton', { name: '数量' }).fill('1001');
  await drawer(page).getByRole('textbox', { name: '原因' }).fill('杯口有裂纹，客户拍了照片');
  await drawer(page).getByLabel('英文说明').fill('Hairline cracks on the rim, see photos of 12 October.');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('超过这次出货还能退（或补发）的数量')).toBeVisible();
  await drawer(page).getByRole('spinbutton', { name: '数量' }).fill('120');
  await expect(drawer(page).getByRole('spinbutton', { name: '扣款' })).toHaveValue('288');
  await shot(page, '登记退货');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('等同意').first()).toBeVisible();
  await expect(button(page, '同意')).toHaveCount(0); // 单证自己不能同意
});

test('财务在首页看到并同意,仓库收回来放进退货仓位', async () => {
  const { page } = finance;
  await page.goto('/');
  await page.getByRole('link', { name: /Fjordhus Interior AS RT/ }).click();
  await button(page, '同意').click();
  await expect(modal(page)).toContainText('仓库会看到要收的货。收到以后才扣 288 USD');
  await confirm(page, '同意');
  await expect(drawer(page).getByText('等货退回来').first()).toBeVisible();

  const store = keeper.page;
  await store.goto('/return-receiving');
  await store.getByText('Fjordhus Interior AS').click();
  await expect(drawer(store)).toContainText('当时出的批次：M-0901');
  await expect(drawer(store)).not.toContainText('288');
  await button(store, '收货').click();
  await expect(drawer(store).getByLabel('批次号')).toHaveValue(/^RT/);
  await pick(store, '仓位', 'R-01');
  await shot(store, '收退货');
  await button(store, '收货').click();
  await expect(drawer(store).getByText('已完成').first()).toBeVisible();
  await store.goto('/stock?q=MUG-R1');
  await expect(store.getByRole('row', { name: /陶瓷马克杯/ })).toContainText('120');
});

test('订单应收减少,打印扣款通知', async () => {
  const { page } = finance;
  await page.goto(`/orders?open=${orderId}`);
  await page.getByRole('tab', { name: '收款' }).click();
  await expect(drawer(page)).toContainText('3,662 USD'); // 3,950 - 288
  await shot(page, '退货后的应收');
  const id = (await finance.get('/customer-returns')).items[0].id;
  await page.goto(`/print/customer-returns/${id}`);
  await expect(page.getByRole('heading', { name: 'CREDIT NOTE' })).toBeVisible();
  await expect(page.locator('.sheet')).toContainText('USD 288.00');
  await expect(page.locator('.sheet')).toContainText('TWO HUNDRED AND EIGHTY-EIGHT');
  await shot(page, '扣款通知');
});

test('不退货只扣款,老板同意后马上算数;作废要写原因', async () => {
  const { page } = boss;
  await page.goto('/customer-returns?open=new');
  await pick(page, '发货单', shipment.code);
  await drawer(page).getByText('货不退').click();
  const box = drawer(page).getByRole('checkbox', { name: 'TRAY-R2' });
  await box.click();
  await expect(box).toBeChecked();
  await drawer(page).getByRole('textbox', { name: '原因' }).fill('托盘颜色不均匀，客户同意扣 5%');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('货不退也不补发时，要填扣款金额')).toBeVisible();
  await drawer(page).getByRole('spinbutton', { name: '扣款' }).fill('77.5');
  await button(page, '保存').click();
  await button(page, '同意').click();
  await expect(modal(page)).toContainText('马上从应收里扣 77.5 USD');
  await confirm(page, '同意');
  await expect(drawer(page).getByText('已完成').first()).toBeVisible();
  await page.goto('/customer-returns');
  await expect(page.getByRole('row', { name: /只扣款/ })).toContainText('77.5');
  await shot(page, '退货扣款');
  await page.getByRole('row', { name: /只扣款/ }).getByRole('link').click();
  await button(page, '作废').click();
  await modal(page).getByLabel('原因').fill('客户改成下次订单一起算');
  await confirm(page, '作废');
  await expect(drawer(page).getByText('已作废').first()).toBeVisible();
});

test('经营概况按月算出收入和利润', async () => {
  const { page } = finance;
  await page.goto('/overview');
  await expect(page.getByRole('row', { name: new RegExp(`^${today().slice(0, 7)}`) })).toBeVisible();
  await expect(page.getByRole('link', { name: /还没收的钱/ })).toContainText('USD');
  await expect(page.getByRole('link', { name: /Fjordhus/ })).toBeVisible();
  await shot(page, '经营概况');
});

test('客户按原来的金额付了款,把多收的退回去', async () => {
  const { page } = finance;
  await page.goto(`/orders?open=${orderId}`);
  await page.getByRole('tab', { name: '收款' }).click();
  await button(page, '登记收款').click();
  await modal(page).getByLabel(/客户付款金额/).fill('3950');
  await confirm(page, '保存');
  await expect(drawer(page)).toContainText('多收');
  await button(page, '退款给客户').click();
  await modal(page).getByRole('button', { name: '多收 288' }).click();
  await confirm(page, '保存');
  await expect(modal(page).getByText('必填')).toBeVisible(); // 要写原因
  await modal(page).getByLabel('退款原因').fill('退货的货款，客户已经付过');
  await modal(page).getByLabel('银行水单号').fill('RF-20261231');
  await shot(page, '登记退款');
  await confirm(page, '保存');
  await expect(drawer(page).getByText('已扣掉退款 288 USD')).toBeVisible();
  await expect(drawer(page).getByText('−288 USD')).toBeVisible();
  await shot(page, '退款');
});
