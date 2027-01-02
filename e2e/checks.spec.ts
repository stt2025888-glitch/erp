import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, makeWarehouse, modal, shot, type Session } from './helpers';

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
    for (const quantity of ['800', '1200']) {
      const id = randomUUID();
      await boss.send('post', '/purchase/orders', { id, date: day(-40), supplierId: vendor.id, currencyCode: 'CNY', paymentTermId: paymentTerms[0].id, deliveryDate: day(-20), lines: [{ id: randomUUID(), productId: cloth.id, quantity, unitPrice: '18.5' }] });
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
