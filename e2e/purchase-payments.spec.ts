import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 采购收货 → 出货 → 登记运费 → 应付里勾选付款 → 看订单利润 → 锁账。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let finance: Session;
let order: { id: string; code: string };
let shipment: { id: string; code: string };
let makerId = '';
/** 别的测试留下来的应付 */
let owedBefore = 0;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  finance = await roleSession(browser, problems, boss, 'FINANCE', 'finance-xu', '徐会计');
  owedBefore = Number((await boss.get('/finance/payables')).totals.find((x: { currencyCode: string }) => x.currencyCode === 'CNY')?.owed ?? 0);
  const bins = await makeWarehouse(boss, 'CW1', '财务测试仓', ['K-01']);
  await boss.make('exchange-rates', { currencyCode: 'EUR', date: today(), rate: '7.8' }).catch(() => undefined);
  await boss.make('bank-accounts', { code: 'CNY-01', bankName: '示例银行宁波分行', accountName: '远航进出口有限公司', accountNo: '6222 0000 0000', currencyCode: 'CNY' });
  const term = await boss.make('payment-terms', { code: 'D30N30', nameZh: '30% 定金，收货后 30 天', nameEn: '30% deposit, balance in 30 days', depositPercent: '30', balanceTrigger: 'DELIVERY', balanceDays: 30 });
  const atOnce = await boss.make('payment-terms', { code: 'COD', nameZh: '货到付款', nameEn: 'Cash on delivery', depositPercent: '0', balanceTrigger: 'DELIVERY', balanceDays: 0 });
  const [maker, forwarder] = [
    await boss.make('suppliers', { code: 'SUP-MUG', name: '景德陶瓷厂', country: 'CN', currencyCode: 'CNY', paymentTermId: atOnce.id }),
    await boss.make('suppliers', { code: 'FWD-01', name: '海通国际货代', country: 'CN', currencyCode: 'CNY' }),
  ];
  makerId = maker.id;
  const mug = await boss.make('products', { code: 'MUG-350', type: 'FINISHED', nameZh: '陶瓷杯 350ml', nameEn: 'Ceramic mug 350 ml', unitCode: 'PCS' });
  const customer = await makeCustomer(boss, { code: 'FIN-01', name: 'Café Lumière SARL', country: 'FR', currencyCode: 'EUR' });

  // 两张采购单:一张收齐了,一张只下了单,要付定金
  for (const [quantity, paymentTermId, received] of [['2000', atOnce.id, true], ['5000', term.id, false]] as const) {
    const id = randomUUID();
    await boss.send('post', '/purchase/orders', {
      id, date: today(), supplierId: maker.id, currencyCode: 'CNY', paymentTermId, deliveryDate: '2099-01-31', lines: [{ id: randomUUID(), productId: mug.id, quantity, unitPrice: '9.6' }],
    });
    const po = await boss.send('post', `/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
    if (po.status === 'PENDING') await boss.send('post', `/purchase/orders/${id}/status`, { version: po.version, action: 'APPROVE' });
    if (received) await boss.send('post', `/purchase/receiving/${id}/receive`, { id: randomUUID(), date: today(), lines: [{ lineId: po.lines[0].id, locationId: bins['K-01'], quantity }] });
  }
  const { paymentTerms } = await boss.get('/lookups');
  const orderId = randomUUID();
  await boss.send('post', '/sales/orders', {
    id: orderId, customerId: customer.id, date: today(), currencyCode: 'EUR', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-02-01', lines: [{ id: randomUUID(), productId: mug.id, quantity: '2000', unitPrice: '2.4' }],
  });
  order = await boss.send('post', `/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' });
  const id = randomUUID();
  await boss.send('post', '/shipments', { id, date: today(), customerId: customer.id, currencyCode: 'EUR', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: (order as any).lines[0].id, quantity: '2000' }] });
  shipment = await boss.send('post', `/shipments/${id}/status`, { version: 1, action: 'READY' });
  await boss.send('post', `/deliveries/${id}/ship`, { id: randomUUID(), date: today(), lines: [{ lineId: (shipment as any).lines[0].id, locationId: bins['K-01'], quantity: '2000' }] });
  void forwarder;
});
test.afterAll(() => expect(problems).toEqual([]));

test('从发货单登记运费,算到这张发货单', async () => {
  const { page } = finance;
  await page.goto(`/shipments?open=${shipment.id}`);
  await drawer(page).getByRole('tab', { name: '费用' }).click();
  await button(page, '登记费用').click();
  await expect(page).toHaveURL(/expenses\?open=new/);
  await drawer(page).getByLabel('金额').fill('3200');
  await pick(page, '供应商', '海通');
  await expect(drawer(page).getByText(shipment.code)).toBeVisible(); // 自动带出发货单
  await drawer(page).getByLabel('发票号或账单号').fill('HT-88213');
  await shot(page, '登记费用');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('EX', { exact: false }).first()).toBeVisible();
  await expect(drawer(page).getByText('还没有付过款')).toBeVisible();
});

test('应付里勾选同一家的几张单,一次付款', async () => {
  const { page } = finance;
  await page.goto('/payables');
  await expect(page.getByRole('row', { name: /景德陶瓷厂/ })).toHaveCount(2);
  await expect(page.locator('.list-summary')).toContainText(`${(36_800 + owedBefore).toLocaleString('en')} CNY`); // 19200 货款 + 14400 定金 + 3200 运费
  const rows = page.getByRole('row', { name: /景德陶瓷厂/ });
  await rows.nth(0).getByRole('checkbox').click();
  await expect(page.getByRole('row', { name: /海通国际货代/ }).getByRole('checkbox')).toBeDisabled();
  await rows.nth(1).getByRole('checkbox').click();
  await shot(page, '应付');
  await button(page, '登记付款（2 张）').click();
  await expect(drawer(page).locator('.totals .grand')).toContainText('33,600 CNY');
  await pick(page, '付款账户', 'CNY-01');
  await drawer(page).getByLabel('银行水单号').fill('B20261231-07');
  await shot(page, '登记付款');
  await drawer(page).getByRole('button', { name: '登记付款' }).click();
  await expect(page.getByRole('row', { name: /景德陶瓷厂/ })).toHaveCount(0);
  await page.goto('/payments');
  await page.getByText('景德陶瓷厂').click();
  await expect(drawer(page).getByText('B20261231-07').first()).toBeVisible();
  await drawer(page).locator('input[type=file]').setInputFiles({ name: '银行水单.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await expect(drawer(page).getByText('银行水单.pdf').first()).toBeVisible();
  await expect(drawer(page).getByText('添加文件')).toBeVisible();
  await shot(page, '付款附件');
});

test('供应商对账单:收货、付款和余额,换日期重新算', async () => {
  const { page } = finance;
  await page.goto(`/payables?supplierId=${makerId}`);
  const [paper] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: '对账单' }).click()]);
  await expect(paper.getByRole('heading', { name: '对账单 STATEMENT OF ACCOUNT' })).toBeVisible();
  await expect(paper.getByRole('row', { name: /收货 Goods received/ })).toContainText('19,200.00');
  await expect(paper.getByRole('row', { name: /付款 Payment/ })).toContainText('B20261231-07');
  await expect(paper.getByRole('row', { name: /我方预付 PREPAID BY US/ })).toContainText('CNY 14,400.00');
  await shot(paper, '供应商对账单');
  await paper.goto(`/print/supplier-statement/${makerId}?from=2020-01-01&to=2020-12-31`);
  await expect(paper.getByText('这段时间没有收货和付款')).toBeVisible();
  await paper.close();
});

test('资金流水:按账户看钱进出', async () => {
  const { page } = finance;
  await page.goto('/cash-flow');
  await page.locator('.panel-tools').getByRole('combobox', { name: '银行账户' }).click();
  await page.getByText('CNY-01 示例银行宁波分行').last().click();
  const row = page.getByRole('row', { name: /B20261231-07/ });
  await expect(row).toContainText('−33,600');
  await expect(page.locator('.list-summary')).toContainText('33,600');
  await shot(page, '资金流水');
  await row.getByRole('link').click();
  await expect(page).toHaveURL(/payments\?open=/);
});

test('订单利润:收入减成本减运费', async () => {
  const { page } = finance;
  await page.goto('/order-profit');
  const row = page.getByRole('row', { name: new RegExp(order.code) });
  await expect(row).toContainText('37,440'); // 4800 EUR × 7.8
  await expect(row).toContainText('19,200');
  await expect(row).toContainText('3,200');
  await expect(row).toContainText('15,040');
  await expect(row).toContainText('40.2%');
  await shot(page, '订单利润');
});

test('采购单、发货单能放附件;老板把各个列表导出到 Excel', async () => {
  const { page } = boss;
  for (const [path, name] of [['/purchase-orders', '供应商合同.pdf'], [`/shipments?open=${shipment.id}`, '提单.pdf']] as const) {
    await page.goto(path);
    if (!path.includes('open')) await page.getByRole('row', { name: /景德陶瓷厂/ }).first().click();
    await page.getByRole('tab', { name: '附件' }).click();
    await drawer(page).locator('input[type=file]').setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
    await expect(drawer(page).getByText(name)).toBeVisible();
  }
  await shot(page, '发货单附件');
  for (const path of ['/stock', '/purchase-orders', '/shipments', '/payables', '/payments', '/expenses', '/order-profit', '/cash-flow']) {
    await page.goto(path);
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /导出$/ }).click()]);
    expect(await file.failure()).toBeNull();
    await file.saveAs(`${process.env.SHOTS ?? 'test-results'}${path}.xlsx`);
  }
});

test('作废付款要写原因;锁账后不能再动旧日期', async () => {
  const { page } = finance;
  await page.goto('/payments');
  await button(page, '锁账').click();
  await expect(modal(page)).toContainText('月底对完账后锁上个月');
  await modal(page).getByLabel('锁到哪一天').fill(today());
  await modal(page).getByLabel('锁到哪一天').press('Tab');
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page)).toHaveCount(0);
  await page.getByText('景德陶瓷厂').click();
  await button(page, '作废').click();
  await modal(page).getByLabel('原因').fill('账户选错了');
  await confirm(page, '作废');
  await expect(modal(page).getByText('已经锁账')).toBeVisible();
  // 解锁,别影响后面的测试
  const { version } = await finance.get('/finance/period');
  await finance.send('patch', '/finance/period', { version, lockedThrough: null, reason: '测试完解锁' });
  await confirm(page, '作废');
  await expect(drawer(page).getByText('已作废：账户选错了')).toBeVisible();
});
