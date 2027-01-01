import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, drawer, makeCustomer, modal, roleSession, shot, today, type Session } from './helpers';

// 录期初余额 → 结汇 → 导入银行流水 → 自动对上、补登记、差额记手续费 → 收付款计划。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let finance: Session;
let usd: { id: string };
let order: { code: string };
const ago = (n: number) => new Date(Date.parse(today()) - n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  finance = await roleSession(browser, problems, boss, 'FINANCE', 'finance-he', '何会计');
  await boss.make('exchange-rates', { currencyCode: 'USD', date: ago(40), rate: '7.1' }).catch(() => undefined);
  usd = await boss.make('bank-accounts', { code: 'RUSD', bankName: '对账测试行', accountName: '远航进出口有限公司', accountNo: '8800 1', currencyCode: 'USD' });
  await boss.make('bank-accounts', { code: 'RCNY', bankName: '人民币测试行', accountName: '远航进出口有限公司', accountNo: '8800 2', currencyCode: 'CNY' });
  const lamp = await boss.make('products', { code: 'LAMP-77', type: 'FINISHED', nameZh: '露营灯', nameEn: 'Camping lamp', unitCode: 'PCS' });
  const customer = await makeCustomer(boss, { code: 'BNK-01', name: 'Aurora Outdoor Ltd', country: 'GB', currencyCode: 'USD' });
  const id = randomUUID();
  const { paymentTerms } = await boss.get('/lookups');
  await boss.send('post', '/sales/orders', {
    id, customerId: customer.id, date: today(), currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-03-01', lines: [{ id: randomUUID(), productId: lamp.id, quantity: '500', unitPrice: '8' }],
  });
  order = await boss.send('post', `/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
  for (const [amount, bankFee, reference] of [['1200', '0', 'TT-5501'], ['800', '0', 'TT-5502']] as const)
    await finance.send('post', '/sales-receipts', { id: randomUUID(), documentId: id, date: today(), amount, bankFee, reference, bankAccountId: usd.id });
});
test.afterAll(() => expect(problems).toEqual([]));

const card = (name: string) => finance.page.locator('.bank-card', { hasText: name });

test('录期初余额,结汇以后两个账户的余额都变', async () => {
  const { page } = finance;
  await page.goto('/bank');
  for (const [name, amount] of [['对账测试行', '3000'], ['人民币测试行', '10000']] as const) {
    await card(name).getByRole('button', { name: '录期初余额' }).click();
    await modal(page).getByLabel('日期').fill(ago(20));
    await page.keyboard.press('Enter');
    await modal(page).getByLabel('金额').fill(amount);
    await button(page, '保存').click();
    await expect(modal(page)).toHaveCount(0);
  }
  await expect(card('对账测试行').locator('.bank-balance')).toContainText('5,000');

  await page.getByRole('button', { name: '转账或结汇' }).click();
  await modal(page).getByLabel('转出账户').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle(/RUSD/).click();
  await modal(page).getByLabel('转入账户').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle(/RCNY/).last().click();
  await modal(page).getByLabel('金额').fill('1000');
  await button(page, '保存').click();
  await expect(modal(page).getByText('必填')).toBeVisible();
  await modal(page).getByLabel('实际到账').fill('7080');
  await expect(modal(page).getByText('相当于 1 USD = 7.08 CNY')).toBeVisible();
  await shot(page, '结汇');
  await button(page, '保存').click();
  await expect(card('对账测试行').locator('.bank-balance')).toContainText('4,000');
  await expect(card('人民币测试行').locator('.bank-balance')).toContainText('17,080');
});

test('导入流水:认出每一列,自动对上,差的记手续费,没有的当场登记', async () => {
  const { page } = finance;
  await card('对账测试行').getByRole('link', { name: '对账' }).click();
  await page.getByRole('button', { name: '导入流水' }).click();
  const rows = [
    ['交易日期', '摘要', '对方户名', '借方发生额', '贷方发生额', '账户余额', '流水号'],
    [today(), 'T/T', 'AURORA OUTDOOR LTD', '', '1,200.00', '4,200.00', 'TT-5501'],
    [today(), 'T/T', 'AURORA OUTDOOR LTD', '', '788.00', '4,988.00', 'TT-5502'],
    [today(), '结汇', '', '1,000.00', '', '3,988.00', ''],
    [today(), '账户管理费', '', '6.50', '', '3,981.50', ''],
  ];
  await drawer(page).locator('input[type=file]').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.map((r) => r.map((c) => `"${c}"`).join(',')).join('\n')) });
  await expect(drawer(page).getByText('认出 4 笔')).toBeVisible();
  await shot(page, '导入流水');
  await drawer(page).getByRole('button', { name: '导入 4 笔' }).click();
  await expect(page.getByText('导入了 4 笔，自动对上 2 笔。')).toBeVisible();

  const short = page.getByRole('row', { name: /TT-5502/ });
  await short.getByRole('button', { name: '找账里的' }).click();
  await modal(page).getByRole('checkbox').first().check();
  await expect(modal(page).getByRole('button', { name: '对上' })).toBeDisabled();
  await modal(page).getByLabel('差的 12 记成银行手续费').check();
  await modal(page).getByRole('button', { name: '对上' }).click();
  await expect(short).toHaveCount(0);

  await page.getByRole('row', { name: /账户管理费/ }).getByRole('button', { name: '登记' }).click();
  await modal(page).getByLabel('类型').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('银行手续费').click();
  await button(page, '保存').click();
  await expect(page.getByText('流水都对上了。')).toBeVisible();

  await page.getByText('对上的', { exact: true }).click();
  await expect(page.getByRole('row', { name: /TT-5502/ })).toContainText(order.code);
  await shot(page, '银行对账');
  await page.goto('/bank');
  await expect(card('对账测试行').locator('.bank-balance')).toContainText('3,981.5');
  await expect(card('对账测试行').getByText('都对上了')).toBeVisible();
});

test('作废一笔账,对应的流水变回没对上', async () => {
  const { page } = finance;
  await page.goto('/bank-entries');
  await page.getByRole('row', { name: /6\.5/ }).getByRole('link').click();
  await drawer(page).getByRole('button', { name: '作废' }).click();
  await modal(page).getByLabel('原因').fill('类型选错了');
  await modal(page).getByRole('button', { name: /^(loading )?作废$/ }).click();
  await expect(drawer(page).getByText(/类型选错了/).first()).toBeVisible();
  await page.goto(`/bank-reconcile?accountId=${usd.id}`);
  await expect(page.getByRole('row', { name: /账户管理费/ })).toBeVisible();
});

test('收付款计划从账户余额开始往后推', async () => {
  const { page } = finance;
  await page.goto('/money-plan');
  await expect(page.getByText('现在账上有')).toBeVisible();
  await shot(page, '收付款计划');
});
