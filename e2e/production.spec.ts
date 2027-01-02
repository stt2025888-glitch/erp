import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 要生产的 → 开生产单 → 领料 → 报工和外加工 → 完工入库 → 结加工费 → 追溯。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let maker: Session;
let keeper: Session;
let order: any;
let lamp: any;
let mo: string;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  maker = await roleSession(browser, problems, boss, 'PRODUCTION', 'maker-zhou', '周主管');
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-he', '何仓管');
  const bins = await makeWarehouse(boss, 'MW1', '生产测试仓', ['L-01']);
  await boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-02', rate: '7.1' }).catch(() => undefined);
  const plater = await boss.make('suppliers', { code: 'PLT-01', name: '光华电镀厂', country: 'CN', currencyCode: 'CNY', isSubcontract: true });
  lamp = await boss.make('products', { code: 'LAMP-T8', type: 'FINISHED', nameZh: '铝制台灯', nameEn: 'Aluminium desk lamp', unitCode: 'PCS', trackBatch: true });
  const steel = await boss.make('products', { code: 'AL-SHEET', type: 'MATERIAL', nameZh: '铝板 1.2mm', nameEn: 'Aluminium sheet', unitCode: 'KG', trackBatch: true });
  const box = await boss.make('products', { code: 'BOX-L', type: 'PACKAGING', nameZh: '彩盒', nameEn: 'Gift box', unitCode: 'PCS' });
  const [press, plate] = [randomUUID(), randomUUID()];
  const bomId = randomUUID();
  await boss.send('post', '/boms', {
    id: bomId, productId: lamp.id, outputQty: '1',
    operations: [{ id: press, name: '冲压', type: 'INHOUSE' }, { id: plate, name: '电镀', type: 'OUTSOURCED', supplierId: plater.id }],
    lines: [{ id: randomUUID(), productId: steel.id, quantity: '0.8', scrapPercent: '5', operationId: press }, { id: randomUUID(), productId: box.id, quantity: '1', scrapPercent: '0' }],
  });
  let bom = await boss.get(`/boms/${bomId}`);
  bom = await boss.send('post', `/boms/${bomId}/fees`, { version: bom.version, fees: [{ id: press, unitFee: '0.6', currencyCode: 'CNY' }, { id: plate, unitFee: '1.5', currencyCode: 'CNY' }] });
  await boss.send('post', `/boms/${bomId}/status`, { version: (await boss.get(`/boms/${bomId}`)).version, action: 'ACTIVATE' });
  await boss.send('post', '/stock/documents', { id: randomUUID(), kind: 'IN', date: today(), remark: '期初', lines: [{ productId: steel.id, locationId: bins['L-01'], quantity: '1000', batchNo: 'AL-2601', unitCost: '22' }, { productId: box.id, locationId: bins['L-01'], quantity: '1200', unitCost: '1.8' }] });
  const customer = await makeCustomer(boss, { code: 'PRD-01', name: 'Hygge Living ApS', country: 'DK', currencyCode: 'USD' });
  const { paymentTerms } = await boss.get('/lookups');
  const id = randomUUID();
  await boss.send('post', '/sales/orders', { id, customerId: customer.id, date: today(), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-03-01', lines: [{ id: randomUUID(), productId: lamp.id, quantity: '1000', unitPrice: '9.5' }] });
  order = await boss.send('post', `/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
});
test.afterAll(() => expect(problems).toEqual([]));

test('从“要生产的”开生产单:按 BOM 带出用料和工序,自动对上订单,下达', async () => {
  const { page } = maker;
  await page.goto('/production-needs');
  const row = page.getByRole('row', { name: /铝制台灯/ });
  await expect(row).toContainText('1,000');
  await expect(row).toContainText(order.code);
  await shot(page, '要生产的');
  await row.getByRole('button', { name: '开生产单' }).click();
  await expect(drawer(page).getByLabel('需求量').first()).toHaveValue('840'); // 0.8 × 1.05 × 1000
  await expect(drawer(page).getByLabel('工序名称').nth(1)).toHaveValue('电镀');
  await expect(drawer(page).getByText(new RegExp(`${order.code} · 还要 1,000`))).toBeVisible();
  // 改数量,用料跟着重算
  await drawer(page).getByLabel('生产数量').fill('600');
  await expect(drawer(page).getByLabel('需求量').first()).toHaveValue('504');
  await shot(page, '开生产单');
  await button(page, '保存').click();
  await button(page, '下达').click();
  await expect(modal(page)).toContainText('下达后用料和工序不能再改');
  await confirm(page, '下达');
  await expect(drawer(page).getByText('生产中')).toBeVisible();
  mo = (await drawer(page).getByText(/MO\d{6}-\d{3}/).first().innerText()).match(/MO\d{6}-\d{3}/)![0];
  await page.goto('/production-needs');
  await expect(page.getByRole('row', { name: /铝制台灯/ })).toContainText('400'); // 还差的
});

test('仓库领料,多领要写原因', async () => {
  const { page } = keeper;
  await page.goto('/production-orders');
  await page.getByRole('row', { name: new RegExp(mo) }).click();
  await button(page, '领料').click();
  await expect(drawer(page).getByLabel('数量').first()).toHaveValue('504');
  await drawer(page).getByLabel('数量').first().fill('520');
  await expect(drawer(page).locator('.stock-line').first()).toContainText('AL-2601'); // 只有一批,自动选好
  await button(page, '领料').click();
  await expect(drawer(page).getByText('领得比需要的多，请写原因').first()).toBeVisible();
  await drawer(page).getByLabel('备注').fill('边角料多领 16 公斤');
  await shot(page, '领料');
  await button(page, '领料').click();
  await expect(drawer(page).getByRole('row', { name: /铝板/ })).toContainText('520');
  await expect(button(page, '完工入库')).toBeDisabled(); // 还没报工
});

test('报工:外加工发出、收回和报废,数量对不上会拦住', async () => {
  const { page } = maker;
  await page.goto('/production-orders');
  await page.getByRole('row', { name: new RegExp(mo) }).click();
  await drawer(page).getByRole('tab', { name: '报工' }).click();
  await drawer(page).getByRole('button', { name: '报工' }).click();
  await expect(modal(page).getByLabel('合格数量')).toHaveValue('600');
  await modal(page).getByLabel('合格数量').fill('601');
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page).getByText('超过生产单的数量了')).toBeVisible();
  await modal(page).getByLabel('合格数量').fill('600');
  await modal(page).getByLabel('谁做的').fill('冲压一组');
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page)).toHaveCount(0);
  await drawer(page).getByRole('button', { name: '发出' }).click();
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page)).toHaveCount(0);
  await drawer(page).getByRole('button', { name: '收回' }).click();
  await modal(page).getByLabel('合格数量').fill('590');
  await modal(page).getByLabel('报废数量').fill('4');
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page)).toHaveCount(0);
  await expect(drawer(page).getByRole('row', { name: /电镀.*外加工/ })).toContainText('6'); // 还在加工厂
  await shot(page, '报工');
  await expect(drawer(page).getByRole('tab', { name: '成本' })).toHaveCount(0);
});

test('完工入库后留给订单,财务结加工费,看成本', async () => {
  const { page } = keeper;
  await page.goto('/production-orders');
  await page.getByRole('row', { name: new RegExp(mo) }).click();
  await button(page, '完工入库').click();
  await expect(drawer(page).getByLabel('数量')).toHaveValue('590');
  await expect(drawer(page).getByLabel('批次号')).toHaveValue(mo);
  await pick(page, '仓位', 'L-01');
  await shot(page, '完工入库');
  await button(page, '完工入库').click();
  await expect(drawer(page).getByText('590').first()).toBeVisible();

  const b = boss.page;
  await b.goto(`/orders?open=${order.id}`);
  await drawer(b).getByRole('tab', { name: '执行进度' }).click();
  await expect(drawer(b).getByLabel('预留数量')).toHaveValue('590');
  await expect(drawer(b).getByText(mo)).toBeVisible();
  await b.goto('/production-orders');
  await b.getByRole('row', { name: new RegExp(mo) }).click();
  await drawer(b).getByRole('tab', { name: '报工' }).click();
  await drawer(b).getByRole('button', { name: '结加工费' }).click();
  await expect(drawer(b).getByText('发出 600，收回合格 590，报废 4，还在加工厂 6。')).toBeVisible();
  await expect(drawer(b).getByLabel('金额')).toHaveValue('885');
  await shot(b, '结加工费');
  await button(b, '保存').click();
  await expect(drawer(b).getByText('光华电镀厂').first()).toBeVisible();
  await b.goto('/production-orders');
  await b.getByRole('row', { name: new RegExp(mo) }).click();
  await drawer(b).getByRole('tab', { name: '成本' }).click();
  await expect(drawer(b).getByText('实际账单')).toBeVisible();
  await shot(b, '生产成本');
});

test('追溯:从原料批次查到成品', async () => {
  const { page } = keeper;
  await page.goto('/trace');
  await page.getByPlaceholder('批次号或序列号').fill('al-26');
  await expect(page.getByText('到哪里去')).toBeVisible();
  await expect(page.getByText('铝制台灯')).toBeVisible();
  await expect(page.getByRole('cell', { name: mo }).first()).toBeVisible();
  await shot(page, '追溯');
});

test('打印生产任务单,没有价格', async () => {
  const { page } = maker;
  await page.goto('/production-orders');
  await page.getByRole('row', { name: new RegExp(mo) }).click();
  const href = await drawer(page).getByRole('link', { name: '打印任务单' }).getAttribute('href');
  await page.goto(href!);
  await expect(page.getByText('生产任务单 WORK ORDER')).toBeVisible();
  await expect(page.locator('.sheet')).not.toContainText('CNY');
  await shot(page, '生产任务单');
});
