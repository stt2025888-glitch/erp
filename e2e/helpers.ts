import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

// 库存、采购、出货、收付款和生产的流程测试共用。每个文件都能单独跑

export const PASSWORD = 'correct-horse-1';
export const SHOTS = process.env.SHOTS; // 设了目录就顺便截图
export const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) });
export const drawer = (page: Page) => page.locator('.ant-drawer');
export const modal = (page: Page) => page.locator('.ant-modal');
// 按钮转圈的图标收起来时偶尔还留在页面里(看不见),名称会变成“loading 作废”
export const confirm = (page: Page, name: string) => modal(page).getByRole('button', { name: new RegExp(`^(loading )?${name}$`) }).click();

/**
 * 点下拉框里的一项,等它收起来。
 * 搜索结果变少时,下拉框会从输入框上面整个挪到旁边;正好在按下和松开之间挪走,这一下就点空了,要像人一样再点一次
 */
export async function chooseOption(page: Page, search: string) {
  const list = page.locator('.ant-select-dropdown:visible');
  let clicked = false;
  await expect(async () => {
    if (clicked && (await list.count()) === 0) return;
    await list.locator('.ant-select-item-option').filter({ hasText: search }).first().click({ timeout: 3000 });
    clicked = true;
    await expect(list).toHaveCount(0, { timeout: 1500 });
  }).toPass({ timeout: 15_000 });
}

/** 在下拉框里搜索并选中 */
export async function pick(page: Page, label: string, search: string, nth = 0, within = drawer(page)) {
  const box = within.getByRole('combobox', { name: new RegExp(`^\\*?\\s*${label.replace(/[()]/g, '\\$&')}$`) }).nth(nth); // 必填的名称前面有星号
  await box.click();
  if (await box.isEditable()) await box.fill(search);
  if (!(await box.evaluate((el) => el.closest('.ant-select-multiple') !== null))) return chooseOption(page, search);
  // 多选的下拉框选完还开着,再点一次会变成取消
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: search }).first().click();
  // 机器忙的时候,第一次离开输入框可能收不起来
  await expect(async () => {
    await box.focus();
    await box.blur();
    await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0, { timeout: 1500 });
  }).toPass({ timeout: 15_000 });
}
export async function setDate(page: Page, label: string, value: string, within = drawer(page)) {
  const box = within.getByLabel(label);
  await box.fill(value);
  await box.press('Enter');
}
export async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}
export const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

export interface Session {
  page: Page;
  send: (method: 'post' | 'patch', path: string, data: object) => Promise<any>;
  get: (path: string) => Promise<any>;
  make: (resource: string, data: object) => Promise<any>;
}

/** 打开浏览器并以老板身份登录;系统还没设置时先设置。problems 收集页面上的错误 */
export async function bossSession(browser: Browser, problems: string[]): Promise<Session> {
  const page = await newPage(browser, problems);
  const s = session(page);
  if ((await s.get('/setup')).needed) {
    await s.send('post', '/setup', { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD });
  } else await s.send('post', '/auth/login', { username: 'boss', password: PASSWORD });
  return s;
}

/** 用某个预设角色开一个账号并登录 */
export async function roleSession(browser: Browser, problems: string[], boss: Session, role: string, username: string, name: string) {
  const roleId = (await boss.get('/roles')).find((r: { code: string }) => r.code === role).id;
  await boss.send('post', '/users', { id: randomUUID(), username, name, roleIds: [roleId], password: 'temporary-pass-1' });
  const s = session(await newPage(browser, problems));
  await s.send('post', '/auth/login', { username, password: 'temporary-pass-1' });
  await s.send('post', '/auth/password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD });
  return s;
}

async function newPage(browser: Browser, problems: string[]) {
  const page = await (await browser.newContext(SHOTS ? { deviceScaleFactor: 2 } : {})).newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
  });
  return page;
}

function session(page: Page): Session {
  const send: Session['send'] = async (method, path, data) => {
    const res = await page.context().request[method](`/api${path}`, { data });
    const body = await res.text();
    expect(res.ok(), `${path} ${body}`).toBeTruthy();
    return body ? JSON.parse(body) : null;
  };
  return {
    page,
    send,
    get: async (path) => (await page.context().request.get(`/api${path}`)).json(),
    make: (resource, data) => send('post', `/master/${resource}`, { id: randomUUID(), ...data }),
  };
}

/** 老板自己的客户。条款默认取第一个 */
export async function makeCustomer(s: Session, data: Record<string, unknown>) {
  const [{ paymentTerms }, me] = [await s.get('/lookups'), await s.get('/auth/me')];
  return s.make('customers', { country: 'NO', currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, ownerId: me.id, ...data });
}

/** 新仓库连同几个仓位,返回仓位的编号和 id */
export async function makeWarehouse(s: Session, code: string, nameZh: string, bins: string[]) {
  const warehouse = await s.make('warehouses', { code, nameZh, type: 'OWN' });
  const ids: Record<string, string> = {};
  for (const bin of bins) ids[bin] = (await s.make('locations', { code: bin, warehouseId: warehouse.id })).id;
  return ids;
}
