import { expect, test, type Browser, type Page } from '@playwright/test';

// 文件名用 01 开头:要从空系统的首次设置开始,所以必须第一个跑
// 像真人一样把第一阶段从头走到尾:首次设置 → 准备资料 → 建业务员 → 业务员录客户 → 权限和并发修改
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const problems: string[] = [];

async function open(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    // 登录前和校验失败时的 4xx 是正常情况,其余的错误和警告都算问题
    if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) {
      problems.push(m.text());
    }
  });
  return page;
}
const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) }); // 前面可能有图标
const choose = async (page: Page, label: string, search: string, option: string | RegExp) => {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(search);
  await page.locator('.ant-select-item-option').filter({ hasText: option }).first().click();
};
const saved = (page: Page) => expect(page.getByText('已保存').first()).toBeVisible();
const drawer = (page: Page) => page.locator('.ant-drawer');
const login = async (page: Page, username: string, password: string) => {
  await page.goto('/');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await button(page, '登录').click();
};

let boss: Page;
let sales: Page;

test.beforeAll(async ({ browser }) => {
  boss = await open(browser);
  sales = await open(browser);
});
test.afterAll(() => expect(problems).toEqual([]));

test('首次设置公司、本位币和老板账号', async () => {
  await boss.goto('/');
  await button(boss, '开始使用').click();
  await expect(boss.getByText('必填')).toHaveCount(4);
  await boss.getByLabel('公司中文名称').fill('远航进出口有限公司');
  await boss.getByLabel('姓名').fill('王总');
  await boss.getByLabel('用户名').fill('Boss');
  await boss.getByLabel('密码').fill(PASSWORD);
  await button(boss, '开始使用').click();
  await expect(boss.getByRole('heading', { name: /^王总，/ })).toBeVisible();
  await expect(boss.getByText('去填写')).toHaveCount(6);
});

test('补充公司资料', async () => {
  await boss.goto('/company');
  await boss.getByLabel('英文名称').fill('Yuanhang Import & Export Co., Ltd.');
  await boss.getByLabel('英文地址').fill('88 Harbour Road, Ningbo, China');
  await button(boss, '保存').click();
  await saved(boss);
  await boss.reload();
  await expect(boss.getByLabel('英文名称')).toHaveValue('Yuanhang Import & Export Co., Ltd.');
});

test('录入汇率,重复的日期被拦住', async () => {
  await boss.goto('/exchange-rates');
  for (const attempt of ['first', 'second']) {
    await button(boss, '新建').click();
    await choose(boss, '币种', 'usd', 'USD');
    await boss.getByLabel('汇率', { exact: true }).fill('7.1234');
    await button(boss, '保存').click();
    if (attempt === 'first') await expect(boss.getByText('1 USD = 7.1234 CNY')).toBeVisible();
  }
  await expect(boss.getByText('已经存在')).toBeVisible();
  await button(boss, '取消').click();
  await button(boss, '放弃修改').click();
  await expect(drawer(boss)).toBeHidden();
});

test('建立仓库和仓位', async () => {
  await boss.goto('/warehouses');
  await button(boss, '新建').click();
  await boss.getByLabel('编号').fill('nb1');
  await boss.getByLabel('中文名称').fill('宁波主仓');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: 'NB1' })).toBeVisible();

  await boss.goto('/locations');
  await button(boss, '新建').click();
  await choose(boss, '仓库', 'NB1', '宁波主仓');
  await boss.getByLabel('编号').fill('A-01-01');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: 'A-01-01' })).toBeVisible();
});

test('录入产品,毛重小于净重会标红', async () => {
  await boss.goto('/products');
  await button(boss, '新建').click();
  await boss.getByLabel('中文名称').fill('不锈钢保温杯 500ml');
  await boss.getByLabel('英文名称').fill('Stainless steel tumbler 500 ml');
  await boss.getByLabel('海关编码').fill('9617001100');
  await boss.getByLabel('每箱数量').fill('24');
  await boss.getByLabel('每箱毛重(千克)').fill('9');
  await boss.getByLabel('每箱净重(千克)').fill('10.5');
  await boss.getByLabel('管批次').check();
  await boss.getByLabel('管序列号').check();
  await button(boss, '保存').click();
  await expect(boss.getByText('毛重不能小于净重')).toBeVisible();
  await boss.getByLabel('每箱毛重(千克)').fill('12');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: 'P00001' })).toBeVisible();

  // 点开先是只读的资料卡,改到一半取消要先确认,取消后回到资料卡
  await boss.getByRole('link', { name: 'P00001' }).click();
  await expect(drawer(boss).getByText('9617001100')).toBeVisible();
  await expect(drawer(boss).getByRole('textbox')).toHaveCount(0);
  await button(boss, '编辑').click();
  await boss.getByLabel('海关编码').fill('9617009000');
  await button(boss, '取消').click();
  await button(boss, '放弃修改').click();
  await expect(drawer(boss).getByText('9617001100')).toBeVisible();
  await expect(drawer(boss).getByText('9617009000')).toHaveCount(0);
});

test('外加工厂自动出现在仓位里,并且只能查看', async () => {
  await boss.goto('/suppliers');
  await button(boss, '新建').click();
  await boss.getByLabel('名称', { exact: true }).fill('宁波精工电镀厂');
  await boss.getByLabel('外加工厂').check();
  await choose(boss, '国家或地区', '中国', 'CN 中国');
  await choose(boss, '币种', 'CNY', 'CNY');
  await button(boss, '添加一行').first().click();
  await boss.getByLabel('姓名').fill('王工');
  await boss.getByLabel('邮箱').fill('not-an-email');
  await button(boss, '保存').click();
  await expect(boss.getByText('邮箱格式不正确')).toBeVisible();
  await boss.getByLabel('邮箱').fill('wang@example.com');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: 'S00001' })).toBeVisible();

  await boss.goto('/locations');
  await boss.getByRole('link', { name: 'S00001' }).click();
  await expect(boss.getByText('外加工厂的仓位由供应商资料自动产生')).toBeVisible();
  await expect(button(boss, '编辑')).toHaveCount(0);
});

test('建立业务员账号,首次登录必须改密码', async () => {
  await boss.goto('/users');
  await button(boss, '新建').click();
  await boss.getByLabel('姓名').fill('小陈');
  await boss.getByLabel('用户名').fill('chen');
  await choose(boss, '角色', '业务员', '业务员');
  await boss.getByLabel('临时密码').fill('temporary-1');
  await button(boss, '保存').click();
  await expect(boss.getByText('未改临时密码')).toBeVisible();

  await login(sales, 'chen', 'wrong-password');
  await expect(sales.getByText('用户名或密码不正确')).toBeVisible();
  await login(sales, 'chen', 'temporary-1');
  await sales.getByLabel('临时密码').fill('temporary-1');
  await sales.getByLabel('新密码').fill(PASSWORD);
  await sales.getByLabel('再输入一次').fill(PASSWORD);
  await button(sales, '保存').click();
  await expect(sales.getByRole('heading', { name: /^小陈，/ })).toBeVisible();
});

test('业务员只看到分工内的菜单,客户自动归自己,不能设信用额度', async () => {
  await expect(sales.getByRole('link', { name: '供应商' })).toHaveCount(0);
  await expect(sales.getByRole('link', { name: '用户' })).toHaveCount(0);
  await sales.goto('/suppliers');
  await expect(sales.getByText('找不到这个页面')).toBeVisible();

  await sales.goto('/customers');
  await button(sales, '新建').click();
  await sales.getByLabel('名称', { exact: true }).fill('Pacific Home Goods Inc.');
  await choose(sales, '国家或地区', '美国', 'US 美国');
  await choose(sales, '币种', '美元', 'USD');
  await choose(sales, '付款条件', 'TT30-BL', 'TT30-BL');
  await expect(sales.getByLabel('信用额度')).toBeDisabled();
  await button(sales, '保存').click();
  await expect(sales.getByRole('link', { name: 'C00001' })).toBeVisible();
  await expect(sales.getByRole('cell', { name: '小陈' })).toBeVisible();
});

test('两个人同时改同一个客户,后保存的会得到提示,重新载入后可以继续', async () => {
  await boss.goto('/customers');
  await boss.getByRole('link', { name: 'C00001' }).click();
  await button(boss, '编辑').click();
  await sales.getByRole('link', { name: 'C00001' }).click();
  await button(sales, '编辑').click();
  await sales.getByLabel('网站').fill('pacific.example');
  await boss.getByLabel('信用额度').fill('50000');
  await button(boss, '保存').click();
  await expect(drawer(boss).getByText('50,000')).toBeVisible(); // 保存后回到资料卡
  await expect(button(boss, '编辑')).toBeVisible();

  await button(sales, '保存').click();
  await expect(sales.getByText('别人刚刚改过这条资料')).toBeVisible();
  await button(sales, '重新载入').click();
  await expect(sales.getByLabel('信用额度')).toHaveValue('50000');
  await expect(sales.getByLabel('网站')).toHaveValue('');
  await sales.getByLabel('网站').fill('pacific.example');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText('pacific.example')).toBeVisible();
  await expect(button(sales, '编辑')).toBeVisible();

  await boss.reload();
  await expect(drawer(boss).getByText('pacific.example')).toBeVisible();
  await expect(drawer(boss).getByText('50,000')).toBeVisible();
  await boss.getByRole('tab', { name: '操作记录' }).click();
  await expect(drawer(boss).getByText('50000')).toBeVisible();
  await expect(drawer(boss).getByRole('cell', { name: '小陈', exact: true })).toHaveCount(2);
});

test('停用、筛选和搜索', async () => {
  await boss.goto('/customers');
  await boss.getByRole('link', { name: 'C00001' }).click();
  await button(boss, '停用').click();
  await boss.locator('.ant-modal').getByRole('button', { name: '停用' }).click();
  await saved(boss);
  await button(boss, '启用').click();
  await expect(button(boss, '停用')).toBeVisible();
  await boss.goto('/customers');
  await boss.getByPlaceholder('搜索编号、名称').fill('pacific');
  await expect(boss).toHaveURL(/q=pacific/);
  await expect(boss.getByRole('link', { name: 'C00001' })).toBeVisible();
  await boss.getByPlaceholder('搜索编号、名称').fill('no such customer');
  await expect(boss.getByText('没有符合条件的资料')).toBeVisible();
  await button(boss, '清除条件').click();
  await expect(boss.getByRole('link', { name: 'C00001' })).toBeVisible();
  await expect(boss.getByPlaceholder('搜索编号、名称')).toHaveValue('');
});

test('首页:搜索直达资料,只显示有权限看的内容', async () => {
  await boss.goto('/');
  await expect(boss.getByText('去填写')).toHaveCount(1); // 只剩收款账户没录
  await expect(boss.getByRole('heading', { name: '最近动态' })).toBeVisible();
  await expect(boss.getByRole('link', { name: /USD.*7\.1234/ })).toBeVisible();
  await boss.getByRole('combobox', { name: /^搜索.*客户/ }).fill('没有这个');
  await expect(boss.getByText('没有找到')).toBeVisible();
  await boss.getByRole('combobox', { name: /^搜索.*客户/ }).fill('pacific');
  await expect(boss.locator('.quick-search-popup .title-cell')).toHaveCount(1);
  await boss.keyboard.press('Enter');
  await expect(drawer(boss).getByText('pacific.example')).toBeVisible();

  await button(sales, '关闭').last().click();
  await sales.goto('/');
  await expect(sales.getByRole('link', { name: '新建 客户' })).toBeVisible();
  await expect(sales.getByRole('link', { name: '新建 产品和原料' })).toHaveCount(0); // 业务员只能看产品
  await expect(sales.getByText('最近动态')).toHaveCount(0);
  await expect(sales.getByText('去填写')).toHaveCount(0);
  await sales.getByRole('combobox', { name: /^搜索.*客户/ }).fill('电镀');
  await expect(sales.getByText('没有找到')).toBeVisible();
  await boss.goto('/customers');
});

test('切换英文并记住,退出后回到登录页', async () => {
  await button(boss, 'English').click();
  await expect(boss.getByRole('heading', { name: 'Customers' })).toBeVisible();
  await boss.reload();
  await expect(boss.getByRole('heading', { name: 'Customers' })).toBeVisible();
  await button(boss, '中文').click();
  await button(sales, '小陈').click();
  await sales.getByText('退出登录').click();
  await expect(button(sales, '登录')).toBeVisible();
  await sales.goto('/customers');
  await expect(button(sales, '登录')).toBeVisible();
});
