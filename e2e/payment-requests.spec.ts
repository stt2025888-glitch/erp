import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeWarehouse, roleSession, shot, today, type Session } from './helpers';

// 采购申请付款 → 老板批准 → 财务按申请付款。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let buyer: Session;
let finance: Session;
let po: any;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  [buyer, finance] = [await roleSession(browser, problems, boss, 'PURCHASE', 'req-buyer', '许采购'), await roleSession(browser, problems, boss, 'FINANCE', 'req-fin', '钱会计')];
  const bins = await makeWarehouse(boss, 'PR1', '申请仓', ['P-01']);
  const steel = await boss.make('products', { code: 'STEEL-PR', type: 'MATERIAL', nameZh: '冷轧钢板', nameEn: 'Steel sheet', unitCode: 'PCS' });
  const vendor = await boss.make('suppliers', {
    code: 'PR-V1', name: '佛山宏远钢材厂', isMaterial: true, country: 'CN', currencyCode: 'CNY',
    bankAccounts: [{ id: randomUUID(), currencyCode: 'CNY', accountName: '佛山宏远钢材厂', accountNo: '6222 0000 1111', bankName: '示例银行佛山支行' }],
  });
  const { paymentTerms } = await boss.get('/lookups');
  const id = randomUUID();
  await boss.send('post', '/purchase/orders', { id, date: today(), supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-01-01', lines: [{ id: randomUUID(), productId: steel.id, quantity: '500', unitPrice: '36' }] });
  await boss.send('post', `/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
  po = await boss.get(`/purchase/orders/${id}`);
  await boss.send('post', `/purchase/receiving/${id}/receive`, { id: randomUUID(), date: today(), lines: [{ lineId: po.lines[0].id, locationId: bins['P-01'], quantity: '300' }] });
});
test.afterAll(() => expect(problems).toEqual([]));

test('采购从采购单申请付款,金额和收款账号自动带出', async () => {
  const { page } = buyer;
  await page.goto(`/purchase-orders?open=${po.id}`);
  await button(page, '申请付款').click();
  await expect(drawer(page).getByLabel(`${po.code} 申请金额`)).toHaveValue('10800');
  await expect(drawer(page).getByLabel('收款账号')).toHaveValue(/示例银行佛山支行/);
  await drawer(page).getByLabel('备注').fill('第一批货已收，请本周付');
  await shot(page, '70-申请付款');
  await button(page, '申请付款').last().click();
  await expect(drawer(page).locator('.status.wait')).toHaveText('等批准');
  await expect(page.getByRole('button', { name: '批准', exact: true })).toHaveCount(0);
});

test('老板在首页看到并批准,财务按申请付款', async () => {
  await boss.page.goto('/');
  await boss.page.locator('.panel').filter({ hasText: '等我批准的付款' }).getByText('佛山宏远钢材厂').click();
  await expect(drawer(boss.page)).toContainText('10,800');
  await shot(boss.page, '71-批准付款');
  await boss.page.getByRole('button', { name: '批准', exact: true }).click();
  await confirm(boss.page, '批准');
  await expect(drawer(boss.page).locator('.ant-alert-success')).toContainText('等付款');

  await boss.page.goto((await drawer(boss.page).getByRole('link', { name: '打印' }).getAttribute('href'))!);
  await expect(boss.page.locator('.sheet')).toContainText('壹万零捌佰元整');
  await shot(boss.page, '98-付款申请单');

  const { page } = finance;
  await page.goto('/payables');
  await expect(page.locator('.panel')).toContainText('已批准 10,800');
  await shot(page, '72-应付和申请');
  await page.getByRole('link', { name: '已批准 10,800' }).click();
  await button(page, '登记付款').click();
  await expect(page.getByLabel('本次付')).toHaveValue('10800');
  await page.locator('.ant-drawer').last().getByRole('button', { name: '登记付款' }).click();
  await expect(drawer(page).locator('.status.on').first()).toHaveText('已付款');
  await page.goto('/payment-requests');
  await expect(page.locator('.panel')).toContainText('已付款');
  await shot(page, '73-付款申请列表');
});
