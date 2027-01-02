import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, modal, roleSession, setDate, shot, type Session } from './helpers';

// 财务算计件工资:定单价 → 看数字 → 加减 → 确认 → 打印 → 登记付款。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let finance: Session;
let href = '';
// 用一天没有别的报工的日子,不受其他测试留下的报工影响
const worked = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  finance = await roleSession(browser, problems, boss, 'FINANCE', 'wage-zhou', '周会计');
  await boss.make('bank-accounts', { code: 'WAGE-CNY', bankName: '示例银行工资户', accountName: '公司', accountNo: '0001', currencyCode: 'CNY' });
  const lamp = await boss.make('products', { code: 'LAMP-W', type: 'FINISHED', nameZh: '铝制台灯', nameEn: 'Aluminium desk lamp', unitCode: 'PCS' });
  const id = randomUUID();
  await boss.send('post', '/production/orders', { id, date: worked, productId: lamp.id, quantity: '2000', materials: [], operations: ['灯臂折弯', '整灯组装'].map((name) => ({ id: randomUUID(), name, type: 'INHOUSE' })) });
  await boss.send('post', `/production/orders/${id}/status`, { version: 1, action: 'RELEASE', note: '' });
  const { operations } = await boss.get(`/production/orders/${id}`);
  for (const [op, worker, quantity] of [[0, '陈师傅', '1200'], [0, '阿强', '640'], [1, '陈师傅', '300'], [1, '小芳', '860']] as const)
    await boss.send('post', `/production/orders/${id}/reports`, { id: randomUUID(), operationId: operations[op].id, kind: 'REPORT', date: worked, quantity, scrap: '0', worker });
});
test.afterAll(() => expect(problems).toEqual([]));

test('算工资:没有单价的工序当场定好,加上奖金再确认', async () => {
  const { page } = finance;
  await page.goto('/wages');
  await button(page, '算工资').first().click();
  await setDate(page, '开始日期', worked, modal(page));
  await setDate(page, '结束日期', worked, modal(page));
  await button(page, '加一笔').click();
  await modal(page).getByLabel('姓名').fill('小芳');
  await modal(page).getByLabel('金额').fill('150');
  await modal(page).getByLabel('原因').fill('全勤奖');
  await modal(page).getByRole('button', { name: '算工资' }).click();
  await expect(drawer(page)).toContainText('道工序还没有定单价');
  await expect(button(page, '确认工资单')).toBeDisabled();
  for (const [operation, rate] of [['灯臂折弯', '0.35'], ['整灯组装', '0.88']] as const) {
    await drawer(page).getByLabel(`LAMP-W ${operation} 单价`).fill(rate);
    await drawer(page).getByRole('row').filter({ hasText: operation }).getByRole('button', { name: /保\s*存/ }).click();
    await expect(drawer(page).getByLabel(`LAMP-W ${operation} 单价`)).toHaveCount(0);
  }
  const row = (name: string) => drawer(page).getByRole('row').filter({ hasText: name });
  await expect(row('陈师傅')).toContainText('684'); // 1200 × 0.35 + 300 × 0.88
  await expect(row('小芳')).toContainText('906.8'); // 860 × 0.88 + 150
  await row('小芳').click();
  await expect(drawer(page).locator('.wage-extra')).toContainText('全勤奖');
  await shot(page, '64-工资单');
  await button(page, '确认工资单').click();
  await confirm(page, '确认工资单');
  await expect(drawer(page).locator('.status.on')).toHaveText('已确认');
});

test('登记付款记进银行账户;打印工资表;单价表', async () => {
  const { page } = finance;
  href = (await drawer(page).getByRole('link', { name: '打印工资表' }).getAttribute('href'))!;
  await button(page, '登记付款').click();
  await modal(page).getByLabel('付款账户').click();
  await page.locator('.ant-select-dropdown:visible').getByText('示例银行工资户').click();
  await shot(page, '65-付工资');
  await confirm(page, '保存');
  await expect(drawer(page)).toContainText('示例银行工资户');
  await expect(button(page, '登记付款')).toHaveCount(0);
  await page.goto('/wages');
  await expect(page.locator('.panel')).toContainText('已付');
  await shot(page, '66-工资单列表');
  await page.goto('/piece-rates');
  await expect(page.locator('.panel')).toContainText('灯臂折弯');
  await shot(page, '67-计件单价');
  await page.goto(href);
  await expect(page.locator('.sheet')).toContainText('计件工资表');
  await expect(page.locator('.sheet .slip')).toHaveCount(3);
  await shot(page, '68-工资表');
});
