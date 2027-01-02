import { expect, test, type Page } from '@playwright/test';

// 老板建部门、复制角色、建账号、移交客户;系统管理员碰不到敏感权限
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const problems: string[] = [];
let boss: Page;
let admin: Page;
const ids = { an: crypto.randomUUID(), bo: crypto.randomUUID(), admin: crypto.randomUUID() };

const send = async (page: Page, method: 'post' | 'get', path: string, data?: unknown) => {
  const res = await page.request[method](`/api${path}`, data === undefined ? {} : { data });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
};
const drawer = (page: Page) => page.locator('.ant-drawer');
const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) });
const modal = (page: Page) => page.locator('.ant-modal');
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test.beforeAll(async ({ browser }) => {
  const open = async () => {
    const page = await (await browser.newContext({ deviceScaleFactor: process.env.SHOTS ? 2 : 1 })).newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    return page;
  };
  boss = await open();
  admin = await open();
  if ((await send(boss, 'get', '/setup')).needed) {
    await send(boss, 'post', '/setup', { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD });
  } else await send(boss, 'post', '/auth/login', { username: 'boss', password: PASSWORD });
  const roles: { id: string; code: string }[] = await send(boss, 'get', '/roles');
  const role = (code: string) => roles.find((r) => r.code === code)!.id;
  const user = (id: string, username: string, name: string, code: string) =>
    send(boss, 'post', '/users', { id, username, name, roleIds: [role(code)], password: 'temporary-pass-1' });
  await user(ids.an, 'an', '安然', 'SALES');
  await user(ids.bo, 'bo', '柏林', 'SALES');
  await user(ids.admin, 'admin-lin', '林管理', 'ADMIN');
  for (const name of ['Handover One Ltd.', 'Handover Two Ltd.']) {
    await send(boss, 'post', '/master/customers', { id: crypto.randomUUID(), name, country: 'US', currencyCode: 'USD', ownerId: ids.an });
  }
  await send(admin, 'post', '/auth/login', { username: 'admin-lin', password: 'temporary-pass-1' });
  await send(admin, 'post', '/auth/password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD });
});
test.afterAll(() => expect(problems).toEqual([]));

test('建立部门', async () => {
  await boss.goto('/departments');
  await button(boss, '新建').click();
  await boss.getByLabel('编号').fill('ASIA');
  await boss.getByLabel('中文名称').fill('亚洲业务部');
  await boss.getByLabel('英文名称').fill('Asia Sales');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: /亚洲业务部/ })).toBeVisible();
});

test('复制业务员角色,加上查看本部门客户,连带权限自动勾选和取消', async () => {
  await boss.goto('/roles');
  await boss.getByRole('link', { name: /^业务员/ }).click();
  await expect(drawer(boss).getByText('管理自己的客户')).toBeVisible();
  await shot(boss, '角色资料卡');
  await button(boss, '复制成新角色').click();
  await expect(boss.getByLabel('中文名称')).toHaveValue('业务员(副本)');
  await boss.getByLabel('编号').fill('LEAD');
  await boss.getByLabel('中文名称').fill('业务主管');
  await boss.getByLabel('英文名称').fill('Sales lead');
  await boss.getByLabel('说明').fill('管理本部门的客户,做报价和订单');
  await boss.getByLabel(/^查看本部门同事的客户/).check();

  const bom = boss.getByRole('group', { name: '物料清单' });
  await bom.getByLabel(/^查看和设置加工费/).check();
  await expect(bom.getByLabel('查看', { exact: true })).toBeChecked();
  await bom.getByLabel('查看', { exact: true }).uncheck();
  await expect(bom.getByLabel(/^查看和设置加工费/)).not.toBeChecked();
  await shot(boss, '编辑角色权限');
  await button(boss, '保存').click();
  await expect(boss.getByRole('link', { name: /^业务主管/ })).toBeVisible();
  await shot(boss, '角色列表');
});

test('自己建的角色比预设角色少了权限时提醒,可以一次勾上', async () => {
  await boss.getByRole('link', { name: /^业务主管/ }).click();
  await expect(drawer(boss).getByText('管理本部门的客户,做报价和订单').first()).toBeVisible();
  await expect(drawer(boss).getByText(/和预设角色/)).toHaveCount(0);
  await button(boss, '编辑').click();
  await boss.getByRole('group', { name: '样品单' }).getByLabel('查看', { exact: true }).uncheck();
  await expect(drawer(boss).getByText(/和预设角色“业务员”比，这个角色少了 2 项权限/)).toBeVisible();
  await shot(boss, '角色和预设对比');
  await button(boss, '一起勾上').click();
  await expect(drawer(boss).getByText(/和预设角色/)).toHaveCount(0);
  await expect(boss.getByRole('group', { name: '样品单' }).getByLabel(/^新建和修改/)).toBeChecked();
  await button(boss, '取消').click();
});

test('给用户换角色和部门,资料卡列出能用的功能', async () => {
  await boss.goto(`/users?open=${ids.bo}`);
  await button(boss, '编辑').click();
  await boss.getByRole('combobox', { name: '部门' }).click();
  await boss.locator('.ant-select-item-option').filter({ hasText: '亚洲业务部' }).click();
  await boss.getByRole('combobox', { name: '角色' }).fill('业务主管');
  await boss.locator('.ant-select-item-option').filter({ hasText: '业务主管' }).click();
  await button(boss, '保存').click();
  await expect(drawer(boss).getByText('查看本部门同事的客户')).toBeVisible();
  await expect(drawer(boss).getByText('亚洲业务部')).toBeVisible();
  await shot(boss, '用户资料卡');
  await boss.getByRole('tab', { name: '操作记录' }).click();
  await expect(drawer(boss).getByText('SALES').first()).toBeVisible();
});

test('停用前提醒还有客户,移交后客户归另一个人', async () => {
  await boss.goto(`/users?open=${ids.an}`);
  await button(boss, '停用').click();
  await expect(modal(boss).getByText('还负责 2 个客户')).toBeVisible();
  await button(boss, '取消').click();
  await expect(modal(boss)).toHaveCount(0);
  await button(boss, '更多操作').click();
  await boss.getByRole('menuitem', { name: '移交客户' }).click();
  await modal(boss).getByRole('combobox', { name: '交给' }).fill('柏林');
  await boss.locator('.ant-select-item-option').filter({ hasText: '柏林' }).click();
  await shot(boss, '移交客户');
  await modal(boss).getByRole('button', { name: '移交客户' }).click();
  await expect(modal(boss)).toHaveCount(0);
  await expect(drawer(boss).getByText('负责的客户')).toHaveCount(0);
  await boss.goto(`/customers?q=Handover`);
  await expect(boss.getByRole('cell', { name: '柏林' })).toHaveCount(2);
});

test('系统管理员不能动有敏感权限的角色和账号,能看到登录记录', async () => {
  await admin.goto('/roles');
  await admin.getByRole('link', { name: /^财务/ }).click();
  await expect(admin.getByText('只有老板能修改')).toBeVisible();
  await expect(button(admin, '编辑')).toHaveCount(0);
  await admin.goto(`/users?open=${ids.bo}`);
  await expect(admin.getByText('这个账号有敏感权限')).toBeVisible();
  await expect(button(admin, '重设密码')).toHaveCount(0);

  await admin.goto('/users?open=new');
  await admin.getByRole('combobox', { name: '角色' }).click();
  await expect(admin.locator('.ant-select-item-option').filter({ hasText: '仓库' })).toBeVisible();
  await expect(admin.locator('.ant-select-item-option').filter({ hasText: '财务' })).toHaveCount(0);

  await admin.goto(`/users?open=${ids.admin}`);
  await admin.getByRole('tab', { name: '登录记录' }).click();
  await expect(admin.getByText('现在有 1 处登录')).toBeVisible();
  await expect(drawer(admin).getByText('成功').first()).toBeVisible();
  await admin.goto('/users');
  await expect(admin.locator('.ant-spin-spinning')).toHaveCount(0);
  await expect(admin.getByRole('link', { name: /安然/ })).toBeVisible();
  await shot(admin, '用户列表');
});

test('临时授权:老板外出时让同事代审批,一览里看得到,收回后就没有', async () => {
  await boss.goto(`/users?open=${ids.bo}`);
  await button(boss, '更多操作').or(boss.getByRole('button', { name: /更多操作/ })).first().click();
  await boss.getByRole('menuitem', { name: '临时授权' }).click();
  await modal(boss).getByLabel('多给哪些权限').fill('审批报价');
  await boss.keyboard.press('Enter');
  await boss.keyboard.press('Escape');
  const until = new Date(Date.now() + 5 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  await modal(boss).getByLabel('到哪天为止').fill(until);
  await modal(boss).getByLabel('到哪天为止').press('Enter');
  await modal(boss).getByLabel('说明').fill('出差期间代审批');
  await shot(boss, '临时授权');
  await modal(boss).getByRole('button', { name: /授\s*权$/ }).click();
  await expect(drawer(boss).getByText(/正在生效.*出差期间代审批/)).toBeVisible();
  await boss.goto('/roles');
  await button(boss, '谁有敏感权限').click();
  await expect(drawer(boss).locator('.who-row').filter({ hasText: '审批报价' }).getByText(/柏林 · .*临时/)).toBeVisible();
  await shot(boss, '谁有敏感权限');
  await boss.goto(`/users?open=${ids.bo}`);
  await button(boss, '收回').click();
  await modal(boss).getByRole('button', { name: /收\s*回/ }).click();
  await expect(drawer(boss).getByText(/正在生效/)).toHaveCount(0);
});

test('两个人同时改同一个账号,后保存的会得到提示,重新载入后可以继续', async () => {
  await boss.goto(`/users?open=${ids.admin}`);
  await button(boss, '编辑').click();
  await admin.goto(`/users?open=${ids.admin}`);
  await button(admin, '编辑').click();
  await admin.getByLabel('电话').fill('081-000');
  await button(admin, '保存').click();
  await expect(drawer(admin).getByText('081-000')).toBeVisible();
  await boss.getByLabel('邮箱').fill('lin@example.com');
  await button(boss, '保存').click();
  await expect(boss.getByText('别人刚刚改过这条资料')).toBeVisible();
  await button(boss, '重新载入').click();
  await expect(boss.getByLabel('电话')).toHaveValue('081-000');
  await boss.getByLabel('邮箱').fill('lin@example.com');
  await button(boss, '保存').click();
  await expect(drawer(boss).getByText('lin@example.com')).toBeVisible();
});
