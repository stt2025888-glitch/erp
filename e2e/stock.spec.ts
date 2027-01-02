import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 仓库录期初 → 移仓 → 盘点 → 检验 → 老板看成本 → 订单预留。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let keeper: Session;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'stock-keeper', '周仓管');
  await makeWarehouse(boss, 'ZC1', '一号仓', ['A-01', 'A-02', 'B-01']);
  await boss.make('products', { code: 'LMP-01', type: 'FINISHED', nameZh: 'LED 台灯', nameEn: 'LED desk lamp', spec: '白色 12W', unitCode: 'PCS', trackSerial: true });
  await boss.make('products', { code: 'ALU-60', type: 'MATERIAL', nameZh: '铝型材 6063', nameEn: 'Aluminium profile 6063', spec: '3 米', unitCode: 'KG', trackBatch: true });
  await boss.make('products', { code: 'CTN-40', type: 'PACKAGING', nameZh: '五层纸箱', nameEn: 'Carton', spec: '40×30×30 cm', unitCode: 'PCS' });
});
test.afterAll(() => expect(problems).toEqual([]));

test('仓库录期初入库:批次、序列号和普通产品', async () => {
  const { page } = keeper;
  await page.goto('/stock-documents');
  await page.getByRole('button', { name: /新建单据/ }).click();
  await page.getByText('入库（期初、其他入库）').click();
  await expect(drawer(page).getByLabel('单位成本')).toHaveCount(0);
  await drawer(page).getByLabel('说明').fill('期初库存');
  await pick(page, '产品', 'LMP-01');
  await pick(page, '仓位', 'ZC1 / A-01');
  await drawer(page).getByLabel('序列号').fill('LMP0001~LMP0012');
  await expect(drawer(page).getByText('共 12 个')).toBeVisible();
  await button(page, '添加产品').click();
  await pick(page, '产品', 'ALU-60', 1);
  await pick(page, '仓位', 'ZC1 / B-01', 1);
  await drawer(page).getByLabel('批次号').fill('al2612-1');
  await drawer(page).getByLabel('数量').fill('850.5');
  await button(page, '添加产品').click();
  await pick(page, '产品', 'CTN-40', 2);
  await button(page, '过账').click();
  await expect(drawer(page).getByText('必填')).toHaveCount(2);
  await pick(page, '仓位', 'ZC1 / A-02', 2);
  await drawer(page).getByLabel('数量').nth(1).fill('600');
  await shot(page, '入库单');
  await button(page, '过账').click();
  await expect(drawer(page).getByText('LMP0001~LMP0012')).toBeVisible();
  await expect(drawer(page).getByText('+850.5')).toBeVisible();
  await expect(drawer(page).getByText('AL2612-1')).toBeVisible();
  const [paper] = await Promise.all([page.waitForEvent('popup'), drawer(page).getByRole('link', { name: '打印' }).click()]);
  await expect(paper.getByRole('heading', { name: '入库单 STOCK RECEIPT' })).toBeVisible();
  await expect(paper.getByRole('row', { name: /铝型材 6063/ })).toContainText('850.5 KG');
  await expect(paper.getByRole('row', { name: /LED 台灯/ })).toContainText('LMP0001~LMP0012');
  await shot(paper, '打印入库单');
  await paper.close();
});

test('移仓只能选有货的仓位和序列号', async () => {
  const { page } = keeper;
  await page.goto('/stock-documents?open=new-TRANSFER');
  await drawer(page).getByLabel('说明').fill('移到出货区');
  await pick(page, '产品', 'LMP-01');
  await expect(drawer(page).getByText('ZC1 / A-01 · 12')).toBeVisible(); // 只有一处有货,自动选好
  await pick(page, '序列号', 'LMP0002');
  await pick(page, '序列号', 'LMP0003');
  await pick(page, '移到仓位', 'ZC1 / A-02');
  await button(page, '过账').click();
  await expect(drawer(page).getByText('LMP0002~LMP0003').first()).toBeVisible();
});

test('盘点只记差异,录错可以冲回', async () => {
  const { page } = keeper;
  await page.goto('/stock-documents?open=new-COUNT');
  await drawer(page).getByLabel('说明').fill('月底盘点');
  await pick(page, '盘点哪里', 'ZC1 / A-02');
  await expect(drawer(page).getByText('五层纸箱')).toBeVisible();
  await drawer(page).getByLabel('实际数量').fill('588');
  await expect(drawer(page).getByText('1 行有差异')).toBeVisible();
  await shot(page, '盘点');
  await button(page, '过账').click();
  await expect(drawer(page).getByText('−12')).toBeVisible();
  await button(page, '冲回').click();
  await modal(page).getByLabel('原因').fill('数错了');
  await confirm(page, '冲回');
  await expect(drawer(page).getByText('已被')).toBeVisible();
  const [paper] = await Promise.all([page.waitForEvent('popup'), drawer(page).getByRole('link', { name: '打印' }).click()]);
  await expect(paper.getByText('不再有效')).toBeVisible();
  await paper.close();
});

test('老板补成本,看现存量和流水', async () => {
  const { page } = boss;
  await page.goto('/stock?q=ALU');
  await page.getByText('铝型材 6063').click();
  await expect(drawer(page).getByText('ZC1 / B-01')).toBeVisible();
  await button(page, '调整成本').click();
  await modal(page).getByLabel('新的单位成本').fill('21.4');
  await modal(page).getByLabel('原因').fill('补录期初成本');
  await confirm(page, '过账');
  await expect(drawer(page).getByText('18,200.70')).toBeVisible(); // 850.5 × 21.4
  await drawer(page).getByRole('tab', { name: '进出流水' }).click();
  await expect(drawer(page).getByRole('row', { name: /调整成本/ })).toBeVisible();
  await page.goto('/stock');
  await expect(page.getByText('库存总金额')).toBeVisible();
  await shot(page, '现存量');
  await keeper.page.goto('/stock');
  await expect(keeper.page.getByText('铝型材 6063')).toBeVisible();
  await expect(keeper.page.getByText('库存金额')).toHaveCount(0);
});

test('订单生效后预留库存', async () => {
  const { page } = boss;
  const { paymentTerms } = await boss.get('/lookups');
  const customer = await makeCustomer(boss, { code: 'STK-01', name: 'Fjord Lighting AS' });
  const lamp = (await boss.get('/stock/options/products?q=LMP-01'))[0];
  const id = randomUUID();
  await boss.send('post', '/sales/orders', {
    id, customerId: customer.id, date: today(), currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-03-01',
    discount: '0', tolerancePercent: '0', charges: [], lines: [{ id: randomUUID(), productId: lamp.id, quantity: '20', unitPrice: '180' }],
  });
  const order = await boss.get(`/sales/orders/${id}`);
  await boss.send('post', `/sales/orders/${id}/status`, { version: order.version, action: 'SUBMIT' });
  await page.goto(`/orders?open=${id}`);
  await drawer(page).getByRole('tab', { name: '执行进度' }).click();
  await button(page, '能留的全部留下').click();
  await expect(drawer(page).getByLabel('预留数量')).toHaveValue('12');
  await expect(button(page, '能留的全部留下')).toBeDisabled();
  await shot(page, '订单预留');
  await page.goto('/stock?q=LMP-01');
  await page.getByText('LED 台灯').click();
  await drawer(page).getByRole('tab', { name: '留给哪些订单' }).click();
  await expect(drawer(page).getByRole('link', { name: order.code })).toBeVisible();
  await shot(page, '现存量明细');
});


test('仓库按样品单领样品,看不到收件人', async () => {
  const { page } = keeper;
  const carton = (await boss.get('/stock/options/products?q=CTN-40'))[0];
  const customer = (await boss.get('/master/customers?q=STK-01')).items[0];
  const id = randomUUID();
  await boss.send('post', '/samples', {
    id, date: today(), customerId: customer.id, contactName: 'Ingrid Solberg', address: 'Kaigata 5, Bergen', samplePayer: 'SELLER', freightPayer: 'BUYER',
    items: [{ id: randomUUID(), productId: carton.id, name: '', quantity: '5', unitCode: 'PCS' }],
  });
  await page.goto('/');
  await page.locator('.panel', { hasText: '等着领的样品' }).getByText('Fjord Lighting AS').click();
  await expect(drawer(page).getByText('五层纸箱')).toBeVisible();
  await expect(drawer(page).getByText(/Ingrid|Kaigata/)).toHaveCount(0);
  await button(page, '领出').click();
  await pick(page, '仓位', 'A-02');
  await drawer(page).getByLabel('数量').fill('6');
  await button(page, '出库').last().click();
  await expect(drawer(page).getByText('比样品单上的数量多')).toBeVisible();
  await drawer(page).getByLabel('数量').fill('5');
  await shot(page, '样品领出');
  await button(page, '出库').last().click();
  await expect(button(page, '领出')).toHaveCount(0);
  await boss.page.goto(`/samples?open=${id}`);
  await expect(drawer(boss.page).getByText('已从仓库领 5')).toBeVisible();
});
