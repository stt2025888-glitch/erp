import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, pick, roleSession, shot, today, type Session } from './helpers';

// 订单生效 → 看缺料 → 生成采购单 → 超额审批 → 仓库收货待检 → 检验 → 退货。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let buyer: Session;
let keeper: Session;
let code: string;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  buyer = await roleSession(browser, problems, boss, 'PURCHASE', 'buyer-lin', '林采购');
  keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-wu', '吴仓管');
  await makeWarehouse(boss, 'CG1', '原料仓', ['R-01', 'R-02']);
  const { paymentTerms } = await boss.get('/lookups');
  await boss.make('suppliers', {
    code: 'SUP-ALU', name: '宏达铝业有限公司', nameEn: 'Hongda Aluminium Co., Ltd.', country: 'CN', currencyCode: 'CNY', paymentTermId: paymentTerms[0].id, leadTimeDays: 10,
    address: '佛山市示例路 8 号', contacts: [{ id: randomUUID(), name: '何经理' }],
  });
  const chair = await boss.make('products', { code: 'CHR-01', type: 'FINISHED', nameZh: '折叠椅', nameEn: 'Folding chair', spec: '黑色', unitCode: 'PCS' });
  const tube = await boss.make('products', { code: 'TUBE-25', type: 'MATERIAL', nameZh: '铝管 25mm', nameEn: 'Aluminium tube 25 mm', unitCode: 'KG', trackBatch: true });
  const carton = await boss.make('products', { code: 'BOX-CHR', type: 'PACKAGING', nameZh: '折叠椅外箱', nameEn: 'Chair carton', unitCode: 'PCS' });
  const bomId = randomUUID();
  const bom = await boss.send('post', '/boms', {
    id: bomId, productId: chair.id, outputQty: '1', operations: [],
    lines: [{ id: randomUUID(), productId: tube.id, quantity: '1.2', scrapPercent: '5' }, { id: randomUUID(), productId: carton.id, quantity: '1', scrapPercent: '0' }],
  });
  await boss.send('post', `/boms/${bomId}/status`, { version: bom.version, action: 'ACTIVATE' });
  const customer = await makeCustomer(boss, { code: 'PUR-01', name: 'Alpine Outdoor AG', country: 'CH' });
  const id = randomUUID();
  await boss.send('post', '/sales/orders', {
    id, customerId: customer.id, date: today(), currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-02-01',
    discount: '0', tolerancePercent: '0', charges: [], lines: [{ id: randomUUID(), productId: chair.id, quantity: '500', unitPrice: '88' }],
  });
  await boss.send('post', `/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
  code = (await boss.get(`/sales/orders/${id}`)).code;
});
test.afterAll(() => expect(problems).toEqual([]));

test('采购看缺料:按 BOM 算好,选供应商一次生成采购单', async () => {
  const { page } = buyer;
  await page.goto('/purchase-needs');
  const tube = page.getByRole('row', { name: /铝管 25mm/ });
  await expect(tube).toContainText('630'); // 500 × 1.2 × 1.05
  await expect(tube).toContainText(code);
  await expect(page.getByRole('row', { name: /折叠椅外箱/ })).toContainText('500');
  await pick(page, '供应商', '宏达', 0, tube);
  await tube.getByLabel('采购数量').fill('650');
  await pick(page, '供应商', '宏达', 0, page.getByRole('row', { name: /折叠椅外箱/ }));
  await shot(page, '缺料');
  await button(page, '生成采购单').click();
  await expect(page.getByText('已生成 1 张采购单草稿')).toBeVisible();
  await page.getByText('宏达铝业有限公司').first().click();
  await expect(drawer(page).getByLabel('数量').nth(1)).toHaveValue('650');
});

test('填价格提交,超过额度要老板审批', async () => {
  await boss.send('patch', '/purchase/settings', { version: (await boss.get('/purchase/settings')).version, approvalLimit: '10000' });
  const { page } = buyer;
  await drawer(page).getByLabel('单价').nth(1).fill('22.5');
  await drawer(page).getByLabel('单价').nth(0).fill('3.8');
  await expect(drawer(page).locator('.totals .grand')).toContainText('16,525 CNY');
  await shot(page, '采购单');
  await button(page, '保存').click();
  await button(page, '提交').click();
  await confirm(page, '提交');
  await expect(drawer(page).getByText('金额超过审批额度')).toBeVisible();
  await boss.page.goto('/');
  await boss.page.locator('.panel', { hasText: '等你审批' }).getByText('宏达铝业有限公司').click();
  await button(boss.page, '通过').click();
  await confirm(boss.page, '通过');
  await expect(drawer(boss.page).locator('.ant-drawer-header').getByText('已生效')).toBeVisible();
});

test('仓库收货:看不到价格,分批收,批次待检', async () => {
  const { page } = keeper;
  await page.goto('/receiving');
  await page.getByText('宏达铝业有限公司').click();
  await expect(drawer(page).getByText('铝管 25mm')).toBeVisible();
  await expect(page.getByText('22.5')).toHaveCount(0);
  await button(page, '收货').click();
  await pick(page, '仓位', 'CG1 / R-02', 0);
  await pick(page, '仓位', 'CG1 / R-01', 1);
  await drawer(page).getByLabel('批次号').fill('HD-0701');
  await drawer(page).getByLabel('数量').nth(1).fill('400');
  await drawer(page).getByText('要检验').click();
  await shot(page, '收货');
  await button(page, '收货').click();
  await expect(drawer(page).getByRole('row', { name: /铝管 25mm/ })).toContainText('250'); // 还没收
  await page.goto('/stock?show=hold');
  await page.getByText('铝管 25mm').click();
  await drawer(page).getByRole('tab', { name: '批次' }).click();
  await button(page, '录检验结果').click();
  await confirm(page, '保存');
  await expect(drawer(page).getByRole('cell', { name: '合格' })).toBeVisible();
});

test('退货后采购单继续等补货;采购看到收货记录并打印', async () => {
  await keeper.page.goto('/receiving');
  await keeper.page.getByText('宏达铝业有限公司').click();
  await button(keeper.page, '退货').click();
  await drawer(keeper.page).getByLabel('原因').fill('管壁有凹痕');
  await pick(keeper.page, '退哪一行', 'TUBE-25');
  await drawer(keeper.page).getByLabel('数量').fill('50');
  await button(keeper.page, '退货').click();
  await expect(drawer(keeper.page).getByRole('row', { name: /铝管 25mm/ })).toContainText('300');

  const { page } = buyer;
  await page.goto('/purchase-orders');
  await expect(page.getByText('已收 1/2 行')).toBeVisible();
  await page.getByText('宏达铝业有限公司').click();
  await drawer(page).getByRole('tab', { name: '收货记录' }).click();
  await expect(drawer(page).getByText('采购退货')).toBeVisible();
  await shot(page, '收货记录');
  await page.goto((await drawer(page).getByRole('link', { name: /打印/ }).getAttribute('href'))!);
  await expect(page.getByText('采购合同 PURCHASE ORDER')).toBeVisible();
  await expect(page.locator('.sheet')).toContainText('16,525.00');
  await shot(page, '采购合同');
});

test('询价比价:从缺料去询价,录两家报价,选便宜的生成采购单', async () => {
  const { paymentTerms } = await boss.get('/lookups');
  await boss.make('suppliers', { code: 'SUP-BOX', name: '永盛纸品厂', country: 'CN', currencyCode: 'CNY', paymentTermId: paymentTerms[0].id, leadTimeDays: 7, contacts: [] });
  await boss.make('products', { code: 'TAPE-01', type: 'PACKAGING', nameZh: '封箱胶带', nameEn: 'Packing tape', unitCode: 'PCS', minStock: '300' });
  const { page } = buyer;
  await page.goto('/purchase-needs');
  await page.getByRole('row', { name: /封箱胶带/ }).getByRole('checkbox').check();
  await button(page, '去询价').click();
  await expect(drawer(page).getByLabel('数量')).toHaveValue('300');
  await drawer(page).getByLabel('给供应商的要求').fill('宽 48 mm，透明');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('还没有报价')).toBeVisible();

  const quote = async (supplier: string, price: string, moq: string) => {
    await button(page, '录报价').click();
    const modal = page.getByRole('dialog', { name: '录报价' });
    await pick(page, '供应商', supplier, 0, modal);
    await modal.getByLabel('单价 TAPE-01').fill(price);
    if (moq) await modal.getByLabel('起订量 TAPE-01').fill(moq);
    await modal.getByRole('button', { name: /保\s*存/ }).click();
    await expect(modal).toBeHidden();
  };
  await quote('宏达', '2.1', '');
  await quote('永盛', '1.8', '200');
  const row = drawer(page).getByRole('row', { name: /封箱胶带/ });
  await expect(row.getByRole('radio').nth(1)).toBeChecked();
  await expect(row).toContainText('最低');
  await expect(drawer(page).locator('.totals .grand')).toContainText('540 CNY');
  await shot(page, '询价比价');
  const href = (await drawer(page).getByRole('link', { name: /打印空白询价单/ }).getAttribute('href'))!;

  await button(page, '按选中的生成 1 张采购单').click();
  await confirm(page, '生成采购单');
  await expect(page).toHaveURL(/purchase-orders\?open=/);
  await expect(drawer(page).getByText('永盛纸品厂').first()).toBeVisible();
  await expect(drawer(page).getByLabel('单价')).toHaveValue('1.8');

  await page.goto(href);
  await expect(page.locator('.sheet')).toContainText('封箱胶带');
  await expect(page.locator('.sheet')).not.toContainText('1.8');
});
