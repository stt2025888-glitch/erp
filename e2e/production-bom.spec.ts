import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// 物料清单从头走到尾:录半成品和成品的 BOM → 生效 → 展开 → 加工费 → 新版本。排在 phase1 之后跑,单独跑也可以
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const problems: string[] = [];
const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) });
const saved = (page: Page) => expect(page.getByText('已保存').first()).toBeVisible();
const drawer = () => boss.locator('.ant-drawer');
const pick = async (label: string, nth: number, search: string) => {
  const box = drawer().getByRole('combobox', { name: label }).nth(nth);
  await box.click();
  if (await box.isEditable()) await box.fill(search);
  await boss.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: search }).first().click();
  await expect(boss.locator('.ant-select-dropdown:visible')).toHaveCount(0); // 等它收起来,免得下一次点到这里
};
const confirm = (name: string) => boss.locator('.ant-modal').getByRole('button', { name }).click();

let boss: Page;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  boss = await context.newPage();
  boss.on('pageerror', (e) => problems.push(e.message));
  boss.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
  });
  const post = async (path: string, data: object) => {
    const res = await context.request.post(`/api${path}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
  };
  const setup = await (await context.request.get('/api/setup')).json();
  if (setup.needed) {
    await post('/setup', { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD });
  } else await post('/auth/login', { username: 'boss', password: PASSWORD });
  const goods: [string, string, string, string, string][] = [
    ['BC-500', 'FINISHED', '保温杯 500ml 礼盒装', 'PCS', '磨砂黑'],
    ['BT-500', 'SEMI', '杯身', 'PCS', '500ml'],
    ['ST-304', 'MATERIAL', '304 不锈钢板', 'KG', '0.5mm'],
    ['GX-01', 'MATERIAL', '硅胶密封圈', 'PCS', ''],
    ['ZX-24', 'PACKAGING', '外箱', 'CTN', '24 个装'],
  ];
  for (const [code, type, nameZh, unitCode, spec] of goods) {
    await post('/master/products', { id: randomUUID(), code, type, nameZh, unitCode, spec });
  }
  await post('/master/suppliers', { id: randomUUID(), code: 'WX-01', name: '永兴喷涂厂', isSubcontract: true, country: 'CN', currencyCode: 'CNY' });
});
test.afterAll(() => expect(problems).toEqual([]));

test('半成品 BOM:没填的地方标红,保存后生效', async () => {
  await boss.goto('/boms');
  await button(boss, '新建 BOM').click();
  await button(boss, '保存').click();
  await expect(drawer().getByText('必填').first()).toBeVisible();
  await pick('产品', 0, 'BT-500');
  await pick('物料', 0, 'ST-304');
  await drawer().getByLabel('用量').fill('0.35');
  await drawer().getByLabel('损耗率').fill('3');
  await button(boss, '保存').click();
  await saved(boss);
  await expect(drawer().getByText('BT-500 杯身 V1')).toBeVisible();
  await button(boss, '生效').click();
  await confirm('生效');
  await expect(drawer().getByText('用料和工序已锁定')).toBeVisible();
  await expect(drawer().getByLabel('用量')).toHaveCount(0);
  await expect(drawer().getByText('0.35')).toBeVisible();
  await button(boss, '关闭').last().click(); // 第一个是右上角的叉
});

test('成品 BOM:多行用料、工序和外加工厂', async () => {
  await button(boss, '新建 BOM').click();
  await pick('产品', 0, 'BC-500');
  await drawer().getByLabel('每批产量').fill('24');
  await button(boss, '添加用料').click();
  await button(boss, '添加用料').click();
  for (const [i, [code, quantity]] of [['BT-500', '24'], ['GX-01', '24'], ['ZX-24', '1']].entries()) {
    await pick('物料', i, code!);
    await drawer().getByLabel('用量').nth(i).fill(quantity!);
  }
  for (const [i, name] of ['喷涂', '装配', '包装'].entries()) {
    await button(boss, '添加工序').click();
    await drawer().getByLabel('工序名称').nth(i).fill(name);
  }
  await pick('做法', 0, '外加工');
  await pick('默认加工厂', 0, '永兴喷涂厂');
  await pick('用在工序', 0, '喷涂');
  await pick('用在工序', 1, '装配');
  await pick('用在工序', 2, '包装');
  await button(boss, '保存').click();
  await expect(drawer().getByText('BC-500 保温杯 500ml 礼盒装 V1')).toBeVisible();
  await boss.reload();
  await expect(drawer().getByLabel('用量').first()).toHaveValue('24');
  await expect(drawer().getByText('WX-01 永兴喷涂厂')).toBeVisible();
});

test('移除工序时,用在这道工序的料不会留下错误', async () => {
  await drawer().getByRole('button', { name: '移除' }).last().click();
  await button(boss, '保存').click();
  await saved(boss);
  await expect(button(boss, '生效')).toBeVisible();
  await expect(drawer().getByLabel('工序名称')).toHaveCount(2);
});

test('用料展开', async () => {
  await boss.getByRole('tab', { name: '用料展开' }).click();
  await boss.getByLabel('要做的数量').fill('1000');
  // 钢板 1000 × 0.35 × 1.03 = 360.5,外箱 1000/24 → 42
  await expect(drawer().getByText('360.5')).toHaveCount(2);
  await expect(drawer().getByText('42', { exact: true })).toHaveCount(2);
  await boss.getByLabel('要做的数量').fill('0');
  await expect(drawer().getByText('必须大于 0')).toBeVisible();
});

test('加工费单独保存', async () => {
  await boss.getByRole('tab', { name: '加工费' }).click();
  await drawer().getByLabel('每单位加工费').first().fill('1.25');
  await drawer().getByRole('button', { name: '取消' }).click();
  await expect(boss.locator('.ant-modal-confirm-title')).toHaveText('有修改还没保存');
  await confirm('继续编辑');
  await drawer().locator('form button[type=submit]').click();
  await saved(boss);
  await boss.getByRole('tab', { name: '操作记录' }).click();
  await expect(drawer().getByText('1. 喷涂: 1.25 CNY')).toBeVisible();
});

test('生效后建立新版本,旧版本变成历史', async () => {
  await button(boss, '生效').click();
  await confirm('生效');
  await button(boss, '建立新版本').click();
  await expect(drawer().getByText('BC-500 保温杯 500ml 礼盒装 V2')).toBeVisible();
  await boss.getByRole('tab', { name: '用料和工序' }).click();
  await drawer().getByLabel('用量').nth(1).fill('48');
  await button(boss, '保存').click();
  await expect(button(boss, '生效')).toBeVisible();
  await button(boss, '生效').click();
  await confirm('生效');
  await expect(drawer().getByText('用料和工序已锁定')).toBeVisible();
  await boss.getByRole('tab', { name: '版本对比' }).click();
  await expect(drawer().locator('.diff-new', { hasText: '48' })).toBeVisible();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/BOM版本对比.png` });

  await boss.goto('/boms?status=RETIRED');
  await expect(boss.getByRole('row', { name: /BC-500.*V1.*历史版本/ })).toBeVisible();
});

test('按用到的料反查', async () => {
  await boss.goto('/boms');
  const box = boss.getByRole('combobox', { name: '用到的料' });
  await box.click();
  await box.fill('ST-304');
  await boss.locator('.ant-select-item-option').filter({ hasText: 'ST-304' }).first().click();
  await expect(boss.getByRole('row', { name: /BT-500/ })).toBeVisible();
  await expect(boss.getByRole('row', { name: /BC-500/ })).toHaveCount(0);
});

test('批量换料:给用到的产品建草稿', async () => {
  const res = await boss.context().request.post('/api/master/products', {
    data: { id: randomUUID(), code: 'ST-316', type: 'MATERIAL', nameZh: '316 不锈钢板', unitCode: 'KG', spec: '0.5mm' },
  });
  expect(res.ok()).toBeTruthy();
  const modal = boss.locator('.ant-modal');
  await button(boss, '批量换料').click(); // 旧料带出上一步筛选的 ST-304
  await expect(modal.getByText('BT-500')).toBeVisible();
  const to = modal.getByRole('combobox', { name: '换成' });
  await to.click();
  await to.fill('ST-316');
  await boss.locator('.ant-select-item-option').filter({ hasText: 'ST-316' }).first().click();
  await modal.getByLabel('用量倍数').fill('1.1');
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/批量换料.png`, animations: 'disabled' });
  await modal.getByRole('button', { name: '建立 1 份草稿' }).click();
  await expect(modal.getByText('建好 1 份草稿')).toBeVisible();
  await modal.getByRole('button', { name: '打开草稿' }).click();
  await expect(drawer().getByText('BT-500 杯身 V2')).toBeVisible();
  await expect(drawer().getByLabel('用量')).toHaveValue('0.385');
});

test('按 BOM 估算成本,采用后保存', async () => {
  const { request } = boss.context();
  for (const [code, cost] of [['ST-304', '18.5'], ['GX-01', '0.12']]) {
    const { items } = await (await request.get(`/api/sales-costs?q=${code}`)).json();
    expect((await request.patch(`/api/sales-costs/${items[0].id}`, { data: { version: items[0].version, cost } })).ok()).toBeTruthy();
  }
  const row = (code: string) => boss.getByRole('row').filter({ hasText: code });
  const modal = boss.locator('.ant-modal');
  await boss.goto('/sales-costs');
  await expect(row('ST-304').getByRole('button', { name: '按 BOM 算' })).toHaveCount(0);
  await row('BC-500').getByRole('button', { name: '按 BOM 算' }).click();
  await expect(modal.getByText(/还没有参考成本，算出来偏低：ZX-24/)).toBeVisible();
  await expect(modal.getByRole('button', { name: '用这个成本' })).toBeDisabled();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/按BOM估算成本.png`, animations: 'disabled' });
  await modal.getByRole('button', { name: '取 消' }).or(modal.getByRole('button', { name: '取消' })).click();
  await row('ZX-24').getByRole('textbox').or(row('ZX-24').getByRole('spinbutton')).fill('6');
  await row('ZX-24').getByRole('button', { name: '保存' }).click();
  await saved(boss);
  await row('BC-500').getByRole('button', { name: '按 BOM 算' }).click();
  await modal.getByRole('button', { name: '用这个成本' }).click();
  await row('BC-500').getByRole('button', { name: '保存' }).click();
  await expect(row('BC-500').getByRole('button', { name: '按 BOM 算' })).toBeVisible();
});

test('复制产品,再把 BOM 复制给新产品', async () => {
  await boss.goto('/products?q=BC-500');
  await boss.getByText('BC-500').first().click();
  await button(boss, '复制').click();
  await expect(drawer().getByText(/^内容从“BC-500/)).toBeVisible();
  await expect(drawer().getByLabel('编号')).toHaveValue('');
  await drawer().getByLabel('编号').fill('BC-500R');
  await drawer().getByLabel('中文名称').fill('保温杯 500ml 红色');
  await button(boss, '保存').click();
  await expect(boss.locator('.ant-drawer-open')).toHaveCount(0);

  await boss.goto('/boms?q=BC-500');
  await boss.locator('.ant-table-row').first().click();
  await button(boss, '复制给其他产品').click();
  await expect(drawer().getByText(/^用料和工序从“BC-500/)).toBeVisible();
  const quantities = await drawer().getByLabel('用量').count();
  expect(quantities).toBeGreaterThan(1);
  await drawer().getByLabel('产品', { exact: true }).click();
  await boss.keyboard.type('BC-500R');
  await boss.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'BC-500R' }).click();
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/BOM复制给其他产品.png` });
  await button(boss, '保存').click();
  await expect(drawer().getByText(/^BC-500R .*V1$/)).toBeVisible();
  await expect(drawer().getByLabel('用量')).toHaveCount(quantities);
});
