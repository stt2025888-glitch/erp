import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { chooseOption } from './helpers';

// 业务员从订单登记反馈 → 指派 → 技术套用以前的方案并提交 → 客户不接受 → 再提交 → 结案 → 汇总。单独跑也可以
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const SHOTS = process.env.SHOTS; // 设了目录就顺便截图
const problems: string[] = [];
const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) });
const drawer = (page: Page) => page.locator('.ant-drawer');
const confirm = (page: Page, name: string) => page.locator('.ant-modal').getByRole('button', { name, exact: true }).click();
const pick = async (page: Page, label: string, search: string, scope = drawer(page)) => {
  await scope.getByRole('combobox', { name: label }).click();
  await scope.getByRole('combobox', { name: label }).fill(search);
  await chooseOption(page, search);
};
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
};
/** 在页面里画一张图再粘贴,和按 Ctrl+V 一样 */
const paste = (page: Page, text: string) =>
  page.evaluate(async (label) => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [2400, 1600];
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#c8d6e4';
    c.fillRect(0, 0, 2400, 1600);
    c.fillStyle = '#37536f';
    c.fillRect(850, 250, 700, 1100);
    c.fillStyle = '#b0452f';
    c.font = '200px sans-serif';
    c.fillText(label, 300, 220);
    // 加一点噪点,让文件大到需要缩小
    for (let i = 0; i < 60000; i++) {
      c.fillStyle = `rgb(${i % 255},${(i * 7) % 255},${(i * 13) % 255})`;
      c.fillRect((i * 37) % 2400, (i * 91) % 1600, 3, 3);
    }
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, text);

let boss: Page;
let sales: Page;
let tech: Page;
let orderCode: string;

test.beforeAll(async ({ browser }) => {
  const open = async () => {
    const page = await (await browser.newContext(SHOTS ? { deviceScaleFactor: 2 } : {})).newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    return page;
  };
  [boss, sales, tech] = [await open(), await open(), await open()];
  const send = async (page: Page, method: 'post' | 'patch', path: string, data: object) => {
    const res = await page.context().request[method](`/api${path}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = await res.text();
    return body ? JSON.parse(body) : null;
  };
  const get = async (path: string) => (await boss.context().request.get(`/api${path}`)).json();
  if ((await get('/setup')).needed) {
    await send(boss, 'post', '/setup', { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD });
  } else await send(boss, 'post', '/auth/login', { username: 'boss', password: PASSWORD });

  const roles: { code: string; id: string }[] = await get('/roles');
  const user = async (page: Page, username: string, name: string, role: string) => {
    const id = randomUUID();
    const roleId = roles.find((r) => r.code === role)!.id;
    await send(boss, 'post', '/users', { id, username, name, roleIds: [roleId], password: 'temporary-pass-1' });
    await send(page, 'post', '/auth/login', { username, password: 'temporary-pass-1' });
    await send(page, 'post', '/auth/password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD });
    return id;
  };
  const ownerId = await user(sales, 'lin-sales', '林悦', 'SALES');
  const techId = await user(tech, 'zhou-tech', '周工', 'ENGINEER');

  const { paymentTerms, defectTypes } = await get('/lookups');
  const find = (list: { code: string; id: string }[], code: string) => list.find((x) => x.code === code)!.id;
  const make = (resource: string, data: object) => send(boss, 'post', `/master/${resource}`, { id: randomUUID(), ...data });
  const buyer = await make('customers', { code: 'HL-01', name: 'Harbor Living Ltd.', country: 'GB', currencyCode: 'USD', ownerId, contacts: [{ id: randomUUID(), name: 'Emma Clark' }] });
  const second = await make('customers', { code: 'OB-02', name: 'Olive & Birch AB', country: 'SE', currencyCode: 'USD', ownerId });
  const bottle = await make('products', { code: 'VB-500', type: 'FINISHED', nameZh: '保温杯 500ml', nameEn: 'Vacuum bottle 500ml', unitCode: 'PCS' });
  const box = await make('products', { code: 'LB-900', type: 'FINISHED', nameZh: '玻璃饭盒 900ml', nameEn: 'Glass lunch box 900ml', unitCode: 'PCS' });
  await make('exchange-rates', { currencyCode: 'USD', date: '2026-01-03', rate: '7.1' }).catch(() => undefined);
  const today = new Date().toISOString().slice(0, 10);
  const order = await send(sales, 'post', '/sales/orders', {
    id: randomUUID(), date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: find(paymentTerms, 'TT30-BL'),
    validUntil: '2099-01-31', deliveryDate: '2099-01-31', lines: [{ id: randomUUID(), productId: bottle.id, quantity: '2000', unitPrice: '4.2' }],
  });
  const act = (id: string, version: number, action: string, page: Page) => send(page, 'post', `/quality/cases/${id}/status`, { version, action });
  let submitted = await send(sales, 'post', `/sales/orders/${order.id}/status`, { version: order.version, action: 'SUBMIT' });
  if (submitted.status === 'PENDING') submitted = await send(boss, 'post', `/sales/orders/${order.id}/status`, { version: submitted.version, action: 'APPROVE' });
  expect(submitted.status).toBe('EFFECTIVE');
  orderCode = order.code;

  // 以前结案的,用来测试套用和汇总
  const old = async (date: string, customerId: string, productId: string, type: string, title: string, rootCause: string, causeType: string, corrective: string) => {
    const c = await send(sales, 'post', '/quality/cases', {
      id: randomUUID(), date, customerId, productId, defectTypeId: find(defectTypes, type), severity: 'MINOR', title, description: title, assigneeId: techId,
    });
    const s = await send(tech, 'patch', `/quality/cases/${c.id}/solution`, { version: c.version, rootCause, causeType, corrective, preventive: '来料每批抽检 20 个' });
    const r = await act(c.id, s.version, 'SUBMIT', tech);
    await act(c.id, r.version, 'CLOSE', sales);
  };
  await old('2026-09-14', second.id, bottle.id, 'FUNCTION', '保温杯倒置漏水', '密封圈硬度不够，压不紧', 'MATERIAL', '换成 60 度硅胶圈，并补发 200 个');
  await old('2026-10-08', buyer.id, box.id, 'DAMAGE', '饭盒到货破裂', '外箱没有隔板，运输时互相碰撞', 'PACKING', '每个加纸隔板，破损的补发');
  await old('2026-10-21', second.id, box.id, 'DAMAGE', '玻璃边角崩缺', '内盒太松', 'PACKING', '内盒加珍珠棉');
  await old('2026-12-02', buyer.id, bottle.id, 'APPEARANCE', '杯身印刷掉色', '烘烤温度不够', 'PRODUCTION', '返工重印');
});
test.afterAll(() => expect(problems).toEqual([]));

test('业务员从订单登记:客户和产品自动带出,截图直接粘贴', async () => {
  await sales.goto('/orders');
  await sales.getByText('Harbor Living Ltd.').click();
  await expect(drawer(sales).getByText(`${orderCode} Harbor Living Ltd.`)).toBeVisible();
  await button(sales, '登记质量反馈').click();
  await expect(drawer(sales).getByLabel('客户联系人')).toHaveValue('Emma Clark');
  await expect(drawer(sales).getByText('VB-500 保温杯 500ml')).toBeVisible();
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText('必填').first()).toBeVisible();
  await drawer(sales).getByLabel('问题数量').fill('36');
  await drawer(sales).getByText('功能和性能', { exact: true }).click();
  await drawer(sales).getByLabel('问题描述').fill('客户抽查 200 个，36 个倒置 5 分钟后从杯盖漏水。');
  await drawer(sales).getByRole('button', { name: /更多内容/ }).click();
  await drawer(sales).getByLabel('客户原话').fill('36 of 200 bottles leak from the lid when turned upside down.');
  await paste(sales, 'LEAK');
  await expect(drawer(sales).getByRole('img', { name: /截图/ })).toHaveCount(1);
  // 拖到格子外面也收下,而且不会离开这一页
  await sales.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1, 2, 3])], '拖进来.png', { type: 'image/png' }));
    document.querySelector('.ant-drawer-body')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await button(sales, '移除“拖进来.png”').click();
  await expect(drawer(sales).locator('.photo')).toHaveCount(1);
  await expect(drawer(sales).getByText('必填')).toHaveCount(0);
  await shot(sales, '1-登记反馈');
  await button(sales, '保存').click();
  // 标题没填,自动用产品和问题类型
  await expect(drawer(sales).locator('.case-title')).toHaveText(/^保温杯 500ml 功能和性能\s*一般\s*QF\d{6}-\d{3} · Harbor Living Ltd\./);
  await expect(drawer(sales).locator('.next-step')).toContainText('轮到你指派给技术人员');
  await expect(drawer(sales).getByRole('img', { name: /截图/ })).toHaveCount(1);
});

test('指派给技术,技术在首页看到待办', async () => {
  await button(sales, '指派').click();
  await pick(sales, '处理人', '周工', sales.locator('.ant-modal'));
  await confirm(sales, '保存');
  await expect(drawer(sales).locator('.case-extra > .status')).toHaveText('处理中');
  await tech.goto('/');
  await expect(tech.getByText('待处理的质量反馈 (1)')).toBeVisible();
  await shot(tech, '2-技术首页');
  await tech.getByText('保温杯 500ml 功能和性能').click();
  await expect(drawer(tech).getByText('以前结案的同类问题')).toBeVisible();
});

test('套用以前的方案,补照片后提交', async () => {
  await button(tech, '提交方案').click();
  await expect(drawer(tech).getByText('必填').first()).toBeVisible();
  const first = drawer(tech).locator('.similar-row').first();
  await expect(first).toContainText('保温杯倒置漏水');
  await first.getByRole('button', { name: '套用这个方案' }).click();
  await expect(drawer(tech).getByLabel('解决方案')).toHaveValue(/60 度硅胶圈/);
  await expect(drawer(tech).getByText('必填')).toHaveCount(0);
  await drawer(tech).getByLabel('解决方案').fill('换成 60 度硅胶圈，并补发 36 个');
  await paste(tech, 'FIXED');
  await expect(drawer(tech).getByRole('img', { name: /截图/ })).toHaveCount(2);
  // 上传照片不影响还没保存的文字
  await expect(drawer(tech).getByLabel('解决方案')).toHaveValue('换成 60 度硅胶圈，并补发 36 个');
  await drawer(tech).getByText('以前结案的同类问题').scrollIntoViewIfNeeded();
  await shot(tech, '3-写方案');
  await button(tech, '提交方案').click();
  await expect(drawer(tech).locator('.case-extra > .status')).toHaveText('等客户确认');
  await expect(button(tech, '客户已确认，结案')).toHaveCount(0);
});

test('客户不接受就退回,改好再确认结案', async () => {
  await sales.reload();
  await button(sales, '按方案生成').click();
  await expect(drawer(sales).getByLabel('回复内容')).toHaveValue(/^Emma Clark，您好[\s\S]*60 度硅胶圈/);
  await drawer(sales).locator('.card-head').getByRole('button', { name: '保存' }).click();
  await expect(sales.getByText('已保存').first()).toBeVisible();
  await button(sales, '客户不接受').click();
  await sales.locator('.ant-modal').getByLabel('原因').fill('客户要求多补 10 个备用');
  await confirm(sales, '客户不接受');
  await expect(drawer(sales).getByText('需要继续处理：客户要求多补 10 个备用')).toBeVisible();

  await tech.reload();
  await drawer(tech).getByLabel('解决方案').fill('换成 60 度硅胶圈，并补发 46 个');
  await button(tech, '提交方案').click();
  await expect(drawer(tech).locator('.case-extra > .status')).toHaveText('等客户确认');
  await drawer(tech).getByRole('textbox', { name: '跟进记录' }).fill('补发的 46 个已经装箱');
  await drawer(tech).locator('.follow').getByRole('button').click();
  await expect(drawer(tech).getByText('补发的 46 个已经装箱')).toBeVisible();
  await shot(tech, '4-跟进记录');

  await sales.reload();
  await expect(drawer(sales).getByText('换成 60 度硅胶圈，并补发 46 个')).toBeVisible();
  // 方案改过,回复也要跟着改
  await expect(drawer(sales).getByText('方案又重新提交过')).toBeVisible();
  await shot(sales, '10-回复要核对');
  await button(sales, '按新方案重新生成').click();
  await expect(drawer(sales).getByLabel('回复内容')).toHaveValue(/补发 46 个/);
  await drawer(sales).locator('.card-head').getByRole('button', { name: '保存' }).click();
  await expect(drawer(sales).getByText('方案又重新提交过')).toHaveCount(0);
  await button(sales, '客户已确认，结案').click();
  await confirm(sales, '客户已确认，结案');
  await expect(drawer(sales).locator('.case-extra > .status')).toHaveText('已结案');
  await shot(sales, '5-已结案');
  await expect(drawer(sales).getByRole('button', { name: '编辑' })).toHaveCount(0);
});

test('整改事项:分给人,做的人在首页看到并点做好了', async () => {
  const card = drawer(sales).locator('.quality-tasks');
  await card.getByLabel('要做的事').fill('来料检验单增加密封圈内径');
  await card.getByRole('button', { name: '加上' }).click();
  await expect(card.locator('.tasks')).toContainText('来料检验单增加密封圈内径周工');
  await expect(card).toContainText('0 / 1 做好');
  await tech.goto('/');
  await expect(tech.getByText('等我做的整改事项 (1)')).toBeVisible();
  await tech.getByText('来料检验单增加密封圈内径').click();
  const mine = drawer(tech).locator('.quality-tasks');
  await mine.scrollIntoViewIfNeeded();
  await shot(tech, '8-整改事项');
  await mine.getByRole('button', { name: '做好了' }).click();
  await expect(mine).toContainText('1 / 1 做好');
  await expect(mine.locator('.tasks')).toContainText(/周工 在 \d{4}-\d\d-\d\d 做好/);
});

test('给客户的处理报告:填英文,内部内容不印;导出 Excel', async () => {
  const id = new URL(sales.url()).searchParams.get('open')!;
  await sales.goto(`/print/quality-report/${id}`);
  const sheet = sales.locator('.quality-report');
  await expect(sheet).toContainText('QUALITY REPORT');
  await button(sales, '填写英文内容').click();
  await sales.getByLabel('英文标题').fill('Lid leaks when the bottle is upside down');
  await sales.getByLabel('英文解决方案').fill('New 60 Shore A silicone ring. 46 replacements shipped.');
  await sales.locator('.ant-modal').getByRole('button', { name: '保存' }).click();
  await expect(sheet).toContainText('New 60 Shore A silicone ring.');
  await expect(sheet).toContainText('Vacuum bottle 500ml');
  await expect(sheet).not.toContainText('补发的 46 个已经装箱');
  await expect(sheet).not.toContainText('36 of 200 bottles');
  await expect(sheet).not.toContainText('来料检验单增加密封圈内径');
  await expect(sheet.locator('.report-photos img')).toHaveCount(2);
  await shot(sales, '9-处理报告');
  await sales.getByText('中文', { exact: true }).click();
  await expect(sheet).toContainText('换成 60 度硅胶圈，并补发 46 个');

  // 业务员默认不能导出
  await boss.goto('/quality-cases');
  const file = boss.waitForEvent('download');
  await boss.getByRole('button', { name: '导出' }).click();
  expect((await stat((await (await file).path())!)).size).toBeGreaterThan(3000);
});

test('开生产单和打印任务单时,提醒以前出过的质量问题', async () => {
  await boss.goto('/production-orders?open=new');
  await pick(boss, '产品', 'VB-500');
  const card = drawer(boss).locator('.lessons');
  await expect(card.locator('li').first()).toContainText('功能和性能2 条反馈');
  await expect(card.locator('li').first()).toContainText('来料每批抽检 20 个');
  await card.scrollIntoViewIfNeeded();
  await shot(boss, '11-以前出过的问题');
  // 真的开一张来打印,用完作废,不影响别的测试
  const request = boss.context().request;
  const cases = await (await request.get('/api/quality/cases')).json();
  const order = randomUUID();
  const date = new Date().toISOString().slice(0, 10);
  const made = await request.post('/api/production/orders', { data: { id: order, date, productId: cases.items.find((c: { productCode: string }) => c.productCode === 'VB-500').productId, quantity: '100', materials: [], operations: [{ id: randomUUID(), name: '装配', type: 'INHOUSE' }] } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const step = async (action: string, note = '') => {
    const { version } = await (await request.get(`/api/production/orders/${order}`)).json();
    const res = await request.post(`/api/production/orders/${order}/status`, { data: { version, action, note } });
    expect(res.ok(), await res.text()).toBeTruthy();
  };
  await step('RELEASE');
  await boss.goto(`/print/production-orders/${order}`);
  await expect(boss.locator('.sheet')).toContainText('功能和性能：来料每批抽检 20 个');
  await shot(boss, '12-生产任务单');
  await step('WITHDRAW', '测试');
  await step('VOID', '测试');
});

test('列表、汇总和权限', async () => {
  await tech.goto('/quality-cases');
  await expect(tech.getByRole('button', { name: '登记反馈' })).toHaveCount(0);
  // 默认是看板,按状态分栏。打开一条后可以直接看下一条
  await expect(tech.getByRole('region', { name: '已结案' }).locator('.board-card')).toHaveCount(5);
  await expect(tech.getByRole('region', { name: '处理中' })).toContainText('没有');
  await shot(tech, '6-看板');
  await tech.locator('.board-card').first().click();
  const heading = await drawer(tech).locator('.case-title').innerText();
  await button(tech, '下一条').click();
  await expect(drawer(tech).locator('.case-title')).not.toHaveText(heading);
  await expect(drawer(tech).locator('.case-go')).toContainText('2 / 5');
  await button(tech, '操作记录').click();
  await expect(drawer(tech).locator('.ant-table-row').first()).toBeVisible();
  await button(tech, '关闭').last().click();
  await tech.getByText('列表', { exact: true }).click();
  await tech.getByLabel('搜索').fill('硅胶');
  await expect(tech.locator('.ant-table-row')).toHaveCount(2);
  await tech.getByLabel('搜索').fill('');
  await expect(tech.locator('.ant-table-row')).toHaveCount(5);
  await shot(tech, '6-列表');
  // 窗口窄时不用左右滚动也能看到进度
  const size = tech.viewportSize()!;
  await tech.setViewportSize({ width: 1000, height: 700 });
  await expect(tech.getByRole('columnheader', { name: '产品' })).toHaveCount(0);
  await expect(tech.locator('.case-state').first()).toBeInViewport({ ratio: 1 });
  await tech.setViewportSize(size);
  await tech.getByRole('button', { name: /^已结案/ }).click();
  await expect(tech.locator('.ant-table-row')).toHaveCount(5);
  await tech.getByRole('button', { name: /^处理中/ }).click();
  await expect(tech.getByText('没有符合条件的资料')).toBeVisible();
  await tech.goto('/quality-stats?range=all');
  await expect(tech.locator('.stat').first()).toContainText('5');
  await shot(tech, '7-汇总分析');
  await tech.locator('.bar').filter({ hasText: '运输损坏' }).first().click();
  await expect(tech.locator('.ant-table-row')).toHaveCount(2);
});
