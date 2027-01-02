import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, modal, roleSession, shot, type Session } from './helpers';

// 员工填报销单、传票据 → 老板在首页批准 → 财务付款 → 打印。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let staff: Session;
let finance: Session;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  [staff, finance] = [await roleSession(browser, problems, boss, 'SALES', 'bx-sales', '林小青'), await roleSession(browser, problems, boss, 'FINANCE', 'bx-fin', '孙会计')];
});
test.afterAll(() => expect(problems).toEqual([]));

test('填报销单,传票据,提交', async () => {
  const { page } = staff;
  await page.goto('/expense-claims?open=new');
  await drawer(page).getByLabel('用途').fill('广交会期间打车');
  await drawer(page).getByLabel('金额').fill('186.5');
  await button(page, '加一行').click();
  await drawer(page).getByLabel('用途').nth(1).fill('客户 3 人午餐');
  await drawer(page).getByLabel('金额').nth(1).fill('420');
  await drawer(page).getByLabel('费用类型').nth(1).click();
  await page.locator('.ant-select-dropdown:visible').getByText('招待费').click();
  await drawer(page).getByLabel('钱打到哪里').fill('示例银行 6222 0000 2222 林小青');
  await expect(drawer(page)).toContainText('606.5 CNY');
  await shot(page, '80-填报销单');
  await button(page, '保存，接着传票据').click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await drawer(page).locator('input[type=file]').setInputFiles({ name: '打车发票.png', mimeType: 'image/png', buffer: png });
  await expect(drawer(page).getByRole('img', { name: '打车发票.png' })).toBeVisible();
  await button(page, '提交').click();
  await confirm(page, '提交');
  await expect(drawer(page).locator('.ant-drawer-extra .status')).toHaveText('等批准');
});

test('老板从首页打开批准,财务在应付里付款', async () => {
  const { page } = boss;
  await page.goto('/');
  await page.locator('.panel').filter({ hasText: '等我批准的报销' }).getByText('林小青').click();
  await expect(drawer(page)).toContainText('客户 3 人午餐');
  await shot(page, '81-批准报销');
  await page.getByRole('button', { name: '批准', exact: true }).click();
  await expect(modal(page).getByLabel('费用记在哪一天')).toHaveValue(/^\d{4}-/);
  await confirm(page, '批准');
  await expect(drawer(page).locator('.ant-drawer-extra .status')).toHaveText('等付款');
  const print = (await drawer(page).getByRole('link', { name: /打\s*印/ }).getAttribute('href'))!;

  await finance.page.goto('/expense-claims');
  await finance.page.getByText('林小青').first().click();
  await button(finance.page, '去付款').click();
  await expect(finance.page.locator('.panel')).toContainText('420');
  await expect(finance.page.getByRole('row').filter({ hasText: '林小青' })).toHaveCount(2);
  await shot(finance.page, '82-付报销款');

  await page.goto(print);
  await expect(page.locator('.sheet')).toContainText('陆佰零陆元伍角整');
  await shot(page, '83-报销单打印');
});
