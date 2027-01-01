import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, drawer, makeCustomer, makeWarehouse, roleSession, shot, today, type Session } from './helpers';

// 扫码入库 → 打标签 → 配货时扫码核对 → 盘点时扫码。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let keeper: Session;
let shipment: { id: string };

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-sao', '苏仓管');
  const bins = await makeWarehouse(boss, 'SM1', '扫码仓', ['S-01', 'S-02']);
  const rope = await boss.make('products', { code: 'ROPE-8', type: 'FINISHED', nameZh: '登山绳 8mm', nameEn: 'Climbing rope 8 mm', unitCode: 'PCS', trackBatch: true, qtyPerCarton: '20', barcode: '6901234560017' });
  await boss.make('products', { code: 'HOOK-1', type: 'FINISHED', nameZh: '登山扣', nameEn: 'Carabiner', unitCode: 'PCS' });
  await boss.send('post', '/stock/documents', {
    id: randomUUID(), kind: 'IN', date: today(), remark: '期初',
    lines: [{ productId: rope.id, locationId: bins['S-01'], batchNo: 'R-01', quantity: '30' }, { productId: rope.id, locationId: bins['S-02'], batchNo: 'R-02', quantity: '80' }],
  });
  const customer = await makeCustomer(boss, { code: 'SCN-01', name: 'Fjell Sport AS', country: 'NO', currencyCode: 'USD' });
  await boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-02', rate: '7.1' }).catch(() => undefined);
  const { paymentTerms } = await boss.get('/lookups');
  const orderId = randomUUID();
  const lineId = randomUUID();
  await boss.send('post', '/sales/orders', { id: orderId, customerId: customer.id, date: today(), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-03-01', lines: [{ id: lineId, productId: rope.id, quantity: '50', unitPrice: '9' }] });
  await boss.send('post', `/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' });
  const id = randomUUID();
  await boss.send('post', '/shipments', { id, date: today(), customerId: customer.id, currencyCode: 'USD', tradeTerm: 'FOB', marks: 'FJELL\nOSLO\nC/NO. 1-3', lines: [{ id: randomUUID(), salesLineId: lineId, quantity: '50', cartons: 3 }] });
  await boss.send('post', `/shipments/${id}/status`, { version: 1, action: 'READY' });
  shipment = { id };
});
test.afterAll(() => expect(problems).toEqual([]));

const scan = async (code: string) => {
  const box = drawer(keeper.page).getByRole('textbox', { name: '扫码' });
  await box.fill(code);
  await box.press('Enter');
};
const said = (text: string | RegExp) => expect(drawer(keeper.page).getByRole('status')).toHaveText(text);

test('连着扫码入库,每扫一次加 1,再扫仓位', async () => {
  const { page } = keeper;
  await page.goto('/stock-documents?open=new-IN');
  await expect(drawer(page).getByRole('textbox', { name: '扫码' })).toBeFocused();
  for (const code of ['hook-1', 'HOOK-1', 'HOOK-1', '@SM1/S-02']) await scan(code);
  await said(/SM1 \/ S-02/);
  await expect(drawer(page).getByLabel('数量')).toHaveValue('3');
  await scan('NO-SUCH');
  await said(/NO-SUCH：系统里没有这个编号。/);
  await drawer(page).getByLabel('说明').fill('扫码入库');
  await button(page, '过账').click();
  await expect(drawer(page).getByText('+3')).toBeVisible();
  // 从这张单直接打标签
  await drawer(page).getByRole('button', { name: '打标签' }).click();
  await expect(page.locator('.label-preview .label')).toHaveCount(1);
  await expect(page.locator('.label-preview')).toContainText('登山扣');
});

test('外箱标签按箱数编号,最后一箱装剩下的', async () => {
  const { page } = keeper;
  await page.goto(`/deliveries?open=${shipment.id}`);
  await drawer(page).getByRole('button', { name: '外箱标签' }).click();
  const labels = page.locator('.label-preview .label');
  await expect(labels).toHaveCount(3);
  await expect(labels.nth(0)).toContainText('C/NO. 1/3');
  await expect(labels.nth(0)).toContainText('QTY 20 PCS');
  await expect(labels.nth(2)).toContainText('C/NO. 3/3');
  await expect(labels.nth(2)).toContainText('QTY 10 PCS');
  await shot(page, '外箱标签');
});

test('配货时扫码:单上没有的拦住,两个批次分成两行', async () => {
  const { page } = keeper;
  await page.goto(`/deliveries?open=${shipment.id}`);
  await button(page, '出库').click();
  await scan('HOOK-1');
  await said(/这张单上没有这种产品。/);
  await scan('ROPE-8|R-01');
  await said(/登山绳 8mm · ROPE-8 · R-01/);
  await scan('r-02');
  await said(/R-02/);
  const d = drawer(page);
  await expect(d.getByText('已扫 2 / 2 行')).toBeVisible();
  await d.getByLabel('数量').nth(0).fill('30');
  await d.getByLabel('数量').nth(1).fill('20');
  await shot(page, '扫码配货');
  await button(page, '出库').click();
  await expect(d.getByRole('tab', { name: '出库记录' }).or(d.getByText('已出货')).first()).toBeVisible();
  const { balances } = await keeper.get(`/stock/products/${(await keeper.get('/stock/options/products?q=ROPE-8'))[0].id}`);
  expect(balances.map((b: { batchNo: string; quantity: string }) => [b.batchNo, b.quantity])).toEqual([['R-02', '60']]);
});

test('盘点:先扫仓位,再一件一件数', async () => {
  const { page } = keeper;
  await page.goto('/stock-documents?open=new-COUNT');
  await scan('HOOK-1');
  await said(/先扫或者先选仓位。/);
  await scan('@SM1/S-02');
  await expect(drawer(page).getByRole('row', { name: /登山扣/ })).toBeVisible();
  for (const code of ['HOOK-1', 'HOOK-1']) await scan(code);
  await said(/登山扣/);
  await expect(drawer(page).getByRole('row', { name: /登山扣/ }).getByLabel('实际数量')).toHaveValue('2');
  await scan('@SM1/S-01');
  await said(/先保存再盘下一个/);
});
