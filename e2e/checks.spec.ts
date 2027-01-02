import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, drawer, makeWarehouse, modal, shot, type Session } from './helpers';

// 供应商表现和月结检查。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  const bins = await makeWarehouse(boss, 'CK1', '检查仓', ['C-01']);
  const cloth = await boss.make('products', { code: 'CLOTH-CK', type: 'MATERIAL', nameZh: '全棉斜纹布', nameEn: 'Cotton twill', unitCode: 'M', trackBatch: true });
  const { paymentTerms } = await boss.get('/lookups');
  let n = 0;
  for (const [code, name, late] of [['CK-V1', '绍兴柯桥锦绣布行', 0], ['CK-V2', '南通海安织造厂', 6]] as const) {
    const vendor = await boss.make('suppliers', { code, name, isMaterial: true, country: 'CN', currencyCode: 'CNY' });
    for (const [quantity, unitPrice, ordered] of [['800', late ? '19.2' : '17.8', -60], ['1200', late ? '18.9' : '18.5', late ? -30 : -45]] as const) {
      const id = randomUUID();
      await boss.send('post', '/purchase/orders', { id, date: day(ordered), supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: paymentTerms[0].id, deliveryDate: day(-20), lines: [{ id: randomUUID(), productId: cloth.id, quantity, unitPrice }] });
      await boss.send('post', `/purchase/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
      const po = await boss.get(`/purchase/orders/${id}`);
      const date = quantity === '800' ? day(-20 + late) : day(-21);
      await boss.send('post', `/purchase/receiving/${id}/receive`, { id: randomUUID(), date, inspect: true, lines: [{ lineId: po.lines[0].id, locationId: bins['C-01'], quantity, batchNo: `CK-${++n}` }] });
    }
  }
});
test.afterAll(() => expect(problems).toEqual([]));

test('供应商表现:准时率和晚几天', async () => {
  const { page } = boss;
  await page.goto('/supplier-performance');
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(row('绍兴柯桥锦绣布行')).toContainText('100%');
  await expect(row('南通海安织造厂')).toContainText('50%');
  await expect(row('南通海安织造厂')).toContainText('1 行，平均晚 6 天');
  await shot(page, '74-供应商表现');
});

test('采购价历史:产品资料和采购单上都能看', async () => {
  const { page } = boss;
  await page.goto('/products');
  await page.getByText('全棉斜纹布').first().click();
  await drawer(page).getByRole('tab', { name: '采购价历史' }).click();
  await expect(drawer(page).getByRole('img', { name: '采购价走势' })).toBeVisible();
  await expect(drawer(page).getByRole('row').filter({ hasText: '南通海安织造厂' })).toHaveCount(2);
  await shot(page, '76-采购价历史');
  await page.goto('/purchase-orders');
  await page.getByText('绍兴柯桥锦绣布行').first().click();
  await drawer(page).getByRole('button', { name: 'CLOTH-CK 采购价历史' }).click();
  await expect(modal(page).getByRole('img', { name: '采购价走势' })).toBeVisible();
  await shot(page, '77-采购单看历史价格');
  await page.keyboard.press('Escape');
  await expect(modal(page)).toHaveCount(0);
});

test('月结检查:列出没做完的,再锁账', async () => {
  const { page } = boss;
  await page.goto('/payments');
  await page.getByRole('link', { name: '月结检查' }).click();
  await page.goto(`/month-check?month=${day(0).slice(0, 7)}`);
  const item = page.locator('.month-check > div').filter({ hasText: '还在待检的批次' });
  await expect(item.locator('.count')).toHaveText(/^[4-9]|\d\d$/);
  await shot(page, '75-月结检查');
  // 没过完的月份不能锁
  await expect(button(page, '锁账到 .*')).toBeDisabled();
  await page.goto(`/month-check?month=${day(-70).slice(0, 7)}`);
  await button(page, '锁账到 .*').click();
  await expect(modal(page).getByLabel('锁到哪一天')).toHaveValue(new RegExp(`^${day(-70).slice(0, 7)}-\\d\\d$`));
  await modal(page).getByRole('button', { name: /取\s*消/ }).click();
});

test('利润表:从经营概况进去,一年 12 个月', async () => {
  const { page } = boss;
  await page.goto('/overview');
  await page.getByRole('link', { name: '利润表' }).click();
  await expect(page.locator('.sum-row').last()).toContainText('利润');
  await expect(page.getByRole('columnheader', { name: '12 月' })).toBeVisible();
  await button(page, '前一年').click();
  await expect(page).toHaveURL(/year=\d{4}/);
  await expect(page.locator('.sum-row').last()).toContainText('利润');
});
