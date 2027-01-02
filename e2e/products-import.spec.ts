import { expect, test, type Page } from '@playwright/test';

// 从 Excel 粘贴产品:检查、部分导入、改好后再导入。单独跑也可以
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const SHOTS = process.env.SHOTS;
const problems: string[] = [];
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext(SHOTS ? { deviceScaleFactor: 2 } : {})).newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
  });
  const { request } = page.context();
  const { needed } = await (await request.get('/api/setup')).json();
  const res = needed
    ? await request.post('/api/setup', { data: { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD } })
    : await request.post('/api/auth/login', { data: { username: 'boss', password: PASSWORD } });
  expect(res.ok()).toBeTruthy();
});
test.afterAll(() => expect(problems).toEqual([]));

const paste = (rows: string[][]) => page.getByLabel('在这里粘贴').fill(rows.map((r) => r.join('\t')).join('\n'));
const HEAD = ['编号', '中文名称 *', '英文名称', '类型 *', '单位 *', '每箱数量', '海关编码', '我的备注'];

test('先检查,没问题的先导入,剩下的改好再导入', async () => {
  await page.goto('/products');
  await page.getByRole('button', { name: '从 Excel 导入' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下载空白表格' }).click()]);
  expect((await file.failure())).toBeNull(); // 文件名是中文,测试机器没装中文环境时会变成 download,不检查
  await paste([
    HEAD,
    ['IMP-1', '导入水壶', 'Import bottle', '成品', '个', '1,200', '961700', 'x'],
    ['', '导入瓶盖', '', '半成品', 'PCS', '', '', ''],
    ['IMP-3', '导入纸箱', '', '包装盒', '个', '很多', '', ''],
  ]);
  await expect(page.getByText('共 3 行，2 行可以导入，1 行要修改')).toBeVisible();
  await expect(page.getByText('系统里没有这个选项')).toBeVisible();
  await expect(page.getByText(/认不出来，不会导入：我的备注/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/从Excel导入.png`, animations: 'disabled' });
  await page.getByRole('button', { name: '导入 2 行' }).click();
  await expect(page.getByText('导入了 2 行，还有 1 行没有导入，原因写在下面')).toBeVisible();

  // 编号重复的由后端拦住,同名同规格的不再建
  await paste([HEAD, ['IMP-1', '另一个', '', '成品', '个', '', '', ''], ['', '导入瓶盖', '', '半成品', '个', '', '', ''], ['IMP-3', '导入纸箱', '', '包装材料', '个', '', '', '']]);
  await page.getByRole('button', { name: '导入 3 行' }).click();
  await expect(page.getByText('导入了 1 行，还有 2 行没有导入，原因写在下面')).toBeVisible();
  await expect(page.getByText(/已经有同名的了/)).toBeVisible();
  await expect(page.getByRole('button', { name: '导入 0 行' })).toBeDisabled();
  await page.locator('.ant-drawer-close').click();
  await page.getByRole('button', { name: /放弃/ }).click();
  await page.getByLabel('搜索').fill('导入');
  await expect(page.getByText('共 3 条')).toBeVisible();
  await expect(page.getByText('Import bottle')).toBeVisible();
});
