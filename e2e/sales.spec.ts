import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { chooseOption } from './helpers';

// 业务员报价 → 低于利润率要审批 → 老板退回、再通过 → 转订单 → 生效 → 变更 → 打印 PI。单独跑也可以
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'correct-horse-1';
const SHOTS = process.env.SHOTS; // 设了目录就顺便截图
const problems: string[] = [];
const button = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`${name}$`) });
const drawer = (page: Page) => page.locator('.ant-drawer');
const confirm = (page: Page, name: string) => page.locator('.ant-modal').getByRole('button', { name, exact: true }).click();
const pick = async (page: Page, label: string, search: string, nth = 0) => {
  const box = drawer(page).getByRole('combobox', { name: label }).nth(nth);
  await box.click();
  if (await box.isEditable()) await box.fill(search);
  await chooseOption(page, search);
};
const date = async (page: Page, label: string, value: string) => {
  const box = drawer(page).getByLabel(label);
  await box.fill(value);
  await box.press('Enter');
};
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
};

let boss: Page;
let sales: Page;

test.beforeAll(async ({ browser }) => {
  const open = async () => {
    const page = await (await browser.newContext(SHOTS ? { deviceScaleFactor: 2 } : {})).newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    return page;
  };
  [boss, sales] = [await open(), await open()];
  const send = async (page: Page, method: 'post' | 'patch', path: string, data: object) => {
    const res = await page.context().request[method](`/api${path}`, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res;
  };
  const get = async (path: string) => (await boss.context().request.get(`/api${path}`)).json();
  if ((await get('/setup')).needed) {
    await send(boss, 'post', '/setup', { companyNameZh: '远航进出口有限公司', baseCurrencyCode: 'CNY', username: 'boss', name: '王总', password: PASSWORD });
  } else await send(boss, 'post', '/auth/login', { username: 'boss', password: PASSWORD });
  const company = await get('/company');
  await send(boss, 'patch', '/company', { version: company.version, nameEn: 'Yuanhang Import & Export Co., Ltd.', addressEn: '88 Harbour Road, Ningbo, China', phone: '+86 574 0000 0000', email: 'sales@example.com' });

  const role = (await get('/roles')).find((r: { code: string }) => r.code === 'SALES');
  const ownerId = randomUUID();
  await send(boss, 'post', '/users', { id: ownerId, username: 'chen-sales', name: '陈晓', roleIds: [role.id], password: 'temporary-pass-1' });
  await send(sales, 'post', '/auth/login', { username: 'chen-sales', password: 'temporary-pass-1' });
  await send(sales, 'post', '/auth/password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD });

  const { paymentTerms, ports } = await get('/lookups');
  const find = (list: { code: string; id: string }[], code: string) => list.find((x) => x.code === code)!.id;
  const make = (resource: string, data: object) => send(boss, 'post', `/master/${resource}`, { id: randomUUID(), ...data });
  await make('customers', {
    code: 'NW-01', name: 'Nordwind Handels GmbH', country: 'DE', currencyCode: 'USD', ownerId, tradeTerm: 'FOB', creditLimit: '1000000',
    paymentTermId: find(paymentTerms, 'TT30-BL'), destinationPortId: find(ports, 'DEHAM'),
    contacts: [{ id: randomUUID(), name: 'Anna Keller' }],
    addresses: [{ id: randomUUID(), label: '汉堡仓库', consignee: 'Nordwind Handels GmbH', address: 'Hafenstrasse 12, 20457 Hamburg' }],
  });
  await make('products', { code: 'TB-750', type: 'FINISHED', nameZh: '运动水壶 750ml', nameEn: 'Sports bottle 750ml', specEn: 'Matte black, gift box', unitCode: 'PCS', hsCode: '96170019' });
  await make('products', { code: 'TB-350', type: 'FINISHED', nameZh: '儿童水壶 350ml', nameEn: 'Kids bottle 350ml', specEn: 'Blue', unitCode: 'PCS', hsCode: '96170019' });
  await make('exchange-rates', { currencyCode: 'USD', date: '2026-01-02', rate: '7.1' }).catch(() => undefined);
  await make('bank-accounts', { code: 'BOC-USD-2', currencyCode: 'USD', accountName: 'Yuanhang Import & Export Co., Ltd.', accountNo: '0000 1111 2222', bankName: 'Example Bank, Ningbo Branch', swift: 'EXAMCNBJ' });
});
test.afterAll(() => expect(problems).toEqual([]));

test('公司资料里放标志、印章和固定备注', async () => {
  await boss.goto('/company');
  // 现画两张图:方形标志和透明底的圆章
  const draw = async (kind: string) => {
    const url = await boss.evaluate((k) => {
      const c = Object.assign(document.createElement('canvas'), { width: 360, height: k === 'logo' ? 120 : 360 });
      const g = c.getContext('2d')!;
      if (k === 'logo') {
        g.fillStyle = 'navy';
        g.fillRect(0, 0, 360, 120);
        g.fillStyle = 'white';
        g.font = 'bold 56px sans-serif';
        g.fillText('YUANHANG', 20, 80);
      } else {
        g.strokeStyle = 'red';
        g.lineWidth = 12;
        g.arc(180, 180, 160, 0, 7);
        g.stroke();
      }
      return c.toDataURL('image/png');
    }, kind);
    return { name: `${kind}.png`, mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') };
  };
  await boss.getByLabel(/^报价单备注/).fill('Prices are valid for the quantities stated.');
  for (const [label, kind] of [['公司标志', 'logo'], ['公司印章', 'seal']]) {
    await boss.locator('input[type=file]').and(boss.getByLabel(label)).setInputFiles(await draw(kind));
    await expect(boss.getByRole('img', { name: label })).toBeVisible();
  }
  // 换图不会冲掉还没保存的文字
  await expect(boss.getByLabel(/^报价单备注/)).toHaveValue('Prices are valid for the quantities stated.');
  await button(boss, '保存').click();
  await expect(boss.getByText('已保存')).toBeVisible();
  await shot(boss, '公司标志和印章');
  await sales.reload();
});

test('老板设参考成本和最低利润率', async () => {
  await boss.goto('/sales-costs');
  await boss.getByLabel('最低利润率(%)').fill('20');
  await boss.locator('.panel-pad').getByRole('button', { name: '保存' }).click();
  await expect(boss.getByText('已保存').first()).toBeVisible();
  await boss.getByLabel('搜索').fill('TB-');
  for (const [code, cost] of [['TB-750', '18'], ['TB-350', '12']] as const) {
    const row = boss.getByRole('row', { name: new RegExp(code) });
    await row.getByLabel(/参考成本/).fill(cost);
    await row.getByRole('button', { name: '保存' }).click();
    await expect(row.getByRole('button', { name: '保存' })).toHaveCount(0);
  }
  await shot(boss, '成本和利润率');
});

test('给产品加图片', async () => {
  const art = await boss.context().newPage();
  await art.setViewportSize({ width: 1200, height: 1200 });
  await art.setContent(`<body style="margin:0;background:#f4f1ea"><svg viewBox="0 0 100 100"><rect x="34" y="24" width="32" height="62" rx="7" fill="#2f6f73"/><rect x="38" y="12" width="24" height="13" rx="3" fill="#c79a4b"/><rect x="39" y="30" width="4" height="48" rx="2" fill="#ffffff55"/></svg></body>`);
  const buffer = await art.screenshot();
  await art.close();
  await boss.goto('/products?q=TB-750');
  await boss.getByText('TB-750').first().click();
  await drawer(boss).locator('input[type=file]').setInputFiles({ name: '水杯.png', mimeType: 'image/png', buffer });
  await expect(drawer(boss).getByText('换一张')).toBeVisible();
  await expect(drawer(boss).locator('.product-photo img')).toHaveJSProperty('complete', true);
  await shot(boss, '产品图片');
});

test('老板设标准售价,按数量分两档', async () => {
  await boss.getByRole('tab', { name: '售价' }).click();
  await drawer(boss).getByRole('combobox', { name: '加一种币种' }).fill('USD');
  await boss.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'USD' }).click();
  await drawer(boss).getByLabel('单价').fill('3.6');
  await button(boss, '加一档数量').click();
  await drawer(boss).getByLabel('起订数量').nth(1).fill('5000');
  await drawer(boss).getByLabel('单价').nth(1).fill('3.35');
  await button(boss, '保存').click();
  await expect(drawer(boss).getByText(/^王总 改于/)).toBeVisible();
  await expect(drawer(boss).getByText(/^利润率 .*%$/).first()).toBeVisible();
  await shot(boss, '标准售价');
  await boss.goto('/products');
  const [catalog] = await Promise.all([boss.context().waitForEvent('page'), boss.getByRole('link', { name: '产品目录' }).click()]);
  await catalog.goto('/print/catalog?currency=USD');
  await expect(catalog.getByText('USD 3.35')).toBeVisible();
  if (SHOTS) await catalog.locator('.sheet').screenshot({ path: `${SHOTS}/产品目录.png` });
  await catalog.close();
  await boss.goto('/products?q=TB-750');
});

test('批量调价:先看新旧价格,涨 25% 再降 20% 回到原价', async () => {
  const modal = boss.locator('.ant-modal');
  for (const [way, percent, before, after] of [['涨', '25', '3.35', '4.1875'], ['降', '20', '4.1875', '3.35']] as const) {
    await boss.goto('/products');
    await boss.getByRole('button', { name: /批量调价$/ }).click();
    await modal.getByRole('combobox', { name: '币种' }).fill('USD');
    await boss.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'USD' }).click();
    await modal.getByText(way, { exact: true }).click();
    await modal.getByLabel('百分比').fill(percent);
    await modal.getByRole('combobox', { name: '保留小数位' }).click();
    await boss.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '4' }).click();
    await expect(modal.getByText(before)).toBeVisible();
    await expect(modal.getByText(`→ ${after}`)).toBeVisible();
    if (way === '涨') await shot(boss, '批量调价');
    await modal.getByRole('button', { name: '调整 1 个产品' }).click();
    await expect(boss.getByText('已调整 1 个产品的标准售价')).toBeVisible();
  }
  await boss.goto('/products?q=TB-750');
});

test('业务员新建报价单:选客户带出条件,实时算合计', async () => {
  await sales.goto('/quotations');
  await expect(sales.getByRole('link', { name: '成本和利润率' })).toHaveCount(0);
  await button(sales, '新建报价单').click();
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText('必填').first()).toBeVisible();
  await pick(sales, '客户', 'NW-01');
  await expect(drawer(sales).getByLabel('客户联系人')).toHaveValue('Anna Keller');
  await expect(drawer(sales).getByLabel('收货地址')).toHaveValue(/Hafenstrasse 12/);
  await pick(sales, '装运港', 'CNNGB');
  await button(sales, '30 天后').click();
  await expect(drawer(sales).getByLabel('有效期至')).not.toHaveValue('');
  await date(sales, '有效期至', '2099-01-31');
  await pick(sales, '产品', 'TB-750');
  await drawer(sales).getByLabel('数量', { exact: true }).fill('5000');
  await expect(drawer(sales).getByRole('button', { name: '标准价 3.35' })).toBeVisible();
  await drawer(sales).getByLabel('客户货号').fill('NW-750');
  await drawer(sales).getByLabel('单价').fill('3.1');
  await button(sales, '添加产品').click();
  await pick(sales, '产品', 'TB-350', 1);
  await drawer(sales).getByLabel('数量', { exact: true }).nth(1).fill('3000');
  await drawer(sales).getByLabel('单价').nth(1).fill('2.45');
  await button(sales, '添加费用').click();
  await drawer(sales).getByLabel('费用名称').fill('Mould charge');
  await drawer(sales).getByLabel('金额').fill('300');
  await expect(drawer(sales).locator('.totals .grand')).toContainText('23,150 USD'); // 15500 + 7350 + 300
  await expect(drawer(sales).locator('.totals')).toContainText(/CNY/);
  // 一起跑的别的测试可能录了今天的汇率,所以换成三月的日期来看提醒
  const today = await drawer(sales).getByLabel('单据日期').inputValue();
  await date(sales, '单据日期', '2026-03-15');
  await expect(drawer(sales).getByText(/这个汇率比单据日期早 \d+ 天/)).toBeVisible();
  await date(sales, '单据日期', today);
  await expect(drawer(sales).getByText('必填')).toHaveCount(0); // 填好的格子不再标红
  await shot(sales, '新建报价单');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText(/^QT\d{6}-\d{3} Nordwind/)).toBeVisible();
});

test('低于最低利润率:变成待审批,业务员看不到原因', async () => {
  await button(sales, '提交').click();
  await confirm(sales, '提交');
  await expect(drawer(sales).getByText('待审批', { exact: true })).toBeVisible();
  await expect(drawer(sales).getByText('低于最低利润率')).toHaveCount(0);
  await expect(drawer(sales).getByText('估计利润')).toHaveCount(0);
});

test('老板在首页看到,退回后业务员改价再提交,直接生效', async () => {
  await boss.goto('/');
  await expect(boss.getByText(/等你审批/)).toBeVisible();
  await shot(boss, '首页');
  await boss.locator('.panel', { hasText: '等你审批' }).getByText('Nordwind Handels GmbH').click();
  await expect(drawer(boss).getByText(/低于最低利润率/)).toBeVisible();
  await expect(drawer(boss).getByText('估计利润')).toBeVisible();
  await shot(boss, '老板审批');
  await button(boss, '退回').click();
  await confirm(boss, '退回');
  await expect(boss.locator('.ant-modal').getByText('必填')).toBeVisible();
  await boss.getByLabel('原因').fill('750ml 至少报 3.35');
  await confirm(boss, '退回');
  await expect(drawer(boss).locator('.ant-drawer-header').getByText('草稿')).toBeVisible();

  await sales.reload();
  await expect(drawer(sales).getByText(/750ml 至少报 3.35/)).toBeVisible();
  await drawer(sales).getByLabel('单价').first().fill('3.35');
  await button(sales, '保存').click();
  await button(sales, '提交').click();
  await confirm(sales, '提交');
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('已生效')).toBeVisible();
  await expect(drawer(sales).getByLabel('单价')).toHaveCount(0);
  await shot(sales, '报价单已生效');
});

test('转订单,补交期和收款账户后生效', async () => {
  await button(sales, '转订单').click();
  await confirm(sales, '转订单');
  await expect(sales).toHaveURL(/\/orders\?open=/);
  await expect(drawer(sales).getByLabel('数量', { exact: true }).first()).toHaveValue('5000');
  await button(sales, '提交').click();
  await confirm(sales, '提交');
  await expect(drawer(sales).getByText('必填')).toBeVisible(); // 交货日期
  await date(sales, '交货日期', '2099-02-28');
  await drawer(sales).getByLabel('溢短装').fill('5');
  await drawer(sales).getByLabel('客户订单号').fill('PO-7788');
  await pick(sales, '收款账户', 'BOC-USD-2');
  await button(sales, '保存').click();
  await button(sales, '提交').click();
  await confirm(sales, '提交');
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('已生效')).toBeVisible();
});

test('变更:单价 0 的赠品要审批,老板看到改了什么,通过后成为第 2 版', async () => {
  await button(sales, '变更').click();
  await expect(drawer(sales).getByLabel('币种')).toBeDisabled();
  await button(sales, '添加产品').click();
  await pick(sales, '产品', 'TB-350', 2);
  await drawer(sales).getByLabel('数量', { exact: true }).nth(2).fill('20');
  await drawer(sales).getByLabel('单价').nth(2).fill('0');
  await button(sales, '提交变更').click();
  await expect(drawer(sales).getByText('必填')).toBeVisible();
  await drawer(sales).getByLabel('变更原因').fill('客户要 20 个免费样品');
  await button(sales, '提交变更').click();
  await expect(drawer(sales).getByText(/有一个变更等待审批/)).toBeVisible();

  await boss.goto('/orders?status=PENDING');
  await expect(boss.getByText('变更待审批')).toBeVisible();
  await boss.getByText('Nordwind Handels GmbH').first().click();
  await expect(drawer(boss).getByText(/× 20 PCS @ 0/)).toBeVisible();
  await expect(drawer(boss).getByText(/信用额度 1,000,000 USD，加上这张占用 [\d,.]+ USD/)).toBeVisible();
  await shot(boss, '审批变更');
  await button(boss, '通过').click();
  await confirm(boss, '通过');
  await expect(drawer(boss).getByText(/^SO\d{6}-\d{3} V2/)).toBeVisible();
  await boss.getByRole('tab', { name: '版本' }).click();
  await expect(drawer(boss).getByText('最初版本')).toBeVisible();
  await drawer(boss).getByText('最初版本').click();
  await expect(drawer(boss).locator('.version-content')).toContainText('TB-750');
});

test('打印形式发票', async () => {
  await sales.reload();
  const [print] = await Promise.all([sales.context().waitForEvent('page'), sales.getByRole('link', { name: /打印$/ }).click()]);
  await expect(print.getByText('PROFORMA INVOICE')).toBeVisible();
  await expect(print.getByText('SAY US DOLLAR TWENTY-FOUR THOUSAND FOUR HUNDRED ONLY')).toBeVisible(); // 16750 + 7350 + 300
  await expect(print.getByText('0000 1111 2222')).toBeVisible();
  await expect(print.locator('.sheet td img')).not.toHaveCount(0);
  await expect(print.getByText('TB-750 · Your item NW-750 · Matte black, gift box')).toBeVisible();
  await expect(print.locator('.sheet header img, .sheet footer img')).toHaveCount(2);
  await expect(print.getByText(/打印前请补充/)).toHaveCount(0);
  if (SHOTS) {
    await print.pdf({ path: `${SHOTS}/PI.pdf`, preferCSSPageSize: true, printBackground: true });
    await print.locator('.sheet').screenshot({ path: `${SHOTS}/形式发票.png` });
  }
  await button(print, '写邮件').click();
  await expect(print.getByLabel('正文')).toHaveValue(/Dear Anna Keller,[^]*proforma invoice SO\d{6}-\d{3} \(revision 2\) for your order PO-7788[^]*Total: USD 24,400\.00, FOB Ningbo/);
  await expect(print.locator('.ant-modal').getByRole('button', { name: /复制正文$/ })).toBeInViewport({ ratio: 1 });
  await shot(print, '写邮件');
  await print.keyboard.press('Escape');
  await print.close();
});

test('老板登记定金,业务员看得到还差多少', async () => {
  await boss.goto('/');
  await boss.locator('.panel', { hasText: '定金没到' }).getByText('Nordwind Handels GmbH').click();
  await expect(drawer(boss).getByText('还没有收款记录。')).toBeVisible();
  await button(boss, '登记收款').click();
  const modal = boss.locator('.ant-modal');
  await expect(modal.getByText(/BOC-USD-2/)).toBeVisible(); // 默认是订单上的账户
  await modal.getByLabel('客户付款金额').fill('99999');
  await modal.getByRole('button', { name: '保存' }).click();
  await expect(modal.getByText(/超过了订单金额/)).toBeVisible();
  await modal.getByRole('button', { name: /^定金/ }).click();
  await modal.getByLabel('银行手续费').fill('20');
  await modal.getByLabel('银行水单号').fill('TT-0001');
  await shot(boss, '登记收款');
  await modal.getByRole('button', { name: '保存' }).click();
  await expect(drawer(boss).getByText('定金已到')).toBeVisible();
  await expect(drawer(boss).getByText('17,080 USD')).toBeVisible(); // 24400 − 7320
  await shot(boss, '订单收款');
  await sales.goto('/receivables');
  await expect(sales.getByText(/未收 17,080 USD/)).toBeVisible();
  await shot(sales, '收款页面');
  await sales.getByText('Nordwind Handels GmbH').click();
  await expect(drawer(sales).getByText('TT-0001')).toBeVisible();
  await expect(button(sales, '登记收款')).toHaveCount(0);
  await sales.getByRole('tab', { name: '内容' }).click();
});

test('订单附件:上传客户订单 PDF 和图片', async () => {
  await sales.goto('/orders');
  await sales.getByRole('row', { name: /Nordwind/ }).first().click();
  await sales.getByRole('tab', { name: '附件' }).click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await drawer(sales).locator('input[type=file]').setInputFiles([
    { name: 'PO-7788.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') },
    { name: '唛头.png', mimeType: 'image/png', buffer: png },
  ]);
  await expect(drawer(sales).getByText('PO-7788.pdf')).toBeVisible();
  await expect(drawer(sales).getByRole('img', { name: '唛头.png' })).toBeVisible();
  await shot(sales, '订单附件');
  const [file] = await Promise.all([sales.waitForEvent('download'), drawer(sales).getByText('PO-7788.pdf').click()]);
  expect(file.suggestedFilename()).toBe('PO-7788.pdf');
});

test('复制订单,上次的价格点一下填进来', async () => {
  await button(sales, '复制').click();
  await shot(sales, '复制订单');
  await confirm(sales, '复制');
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('草稿')).toBeVisible();
  await expect(drawer(sales).getByLabel('客户订单号')).toHaveValue('');
  await drawer(sales).getByLabel('单价').first().fill('3.5');
  await expect(drawer(sales).locator('.totals .grand')).toContainText('25,150 USD');
  await shot(sales, '上次的价格');
  await button(sales, '上次 3.35').click();
  await expect(drawer(sales).locator('.totals .grand')).toContainText('24,400 USD');
  await expect(button(sales, '提交')).toHaveCount(0); // 有没保存的改动
  await button(sales, '保存').click();
  await expect(button(sales, '提交')).toBeVisible();
  await button(sales, '作废').click();
  await sales.getByLabel('原因').fill('试一下复制');
  await confirm(sales, '作废');
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('已作废')).toBeVisible();
});

test('销售汇总:老板看到利润,业务员只看到自己的业绩', async () => {
  await sales.goto('/sales-stats');
  await expect(sales.getByText(/报价 \d+ 张，其中 \d+ 张转成了订单/)).toBeVisible();
  await expect(sales.getByText(/估计利润/)).toHaveCount(0);
  await expect(sales.getByText('李雷').or(sales.getByText('业务员')).first()).toBeVisible();
  await boss.goto('/sales-stats');
  await expect(boss.getByText(/估计利润|没有参考成本/)).toBeVisible();
  await shot(boss, '销售汇总');
  await boss.locator('a.bar', { hasText: 'Nordwind Handels GmbH' }).click();
  await expect(boss).toHaveURL(/\/orders\?status=CONFIRMED/);
  await expect(boss.getByRole('row', { name: /Nordwind.*24,400 USD/ })).toBeVisible();
  await shot(boss, '订单列表筛选');
});

test('老板设月目标,业务员在首页看到进度', async () => {
  await boss.goto('/sales-targets');
  await boss.getByLabel('目标 陈晓').fill('200000');
  await button(boss, '保存').click();
  await expect(boss.getByRole('row', { name: /陈晓/ }).getByText('86%')).toBeVisible(); // 24400 × 7.1 = 173240
  await shot(boss, '销售目标');
  await sales.goto('/');
  await expect(sales.locator('.panel', { hasText: '本月销售目标' }).getByText('86%')).toBeVisible();
});

test('老板设提成比例,业务员只看到自己的', async () => {
  await boss.goto('/sales-targets');
  await boss.getByRole('button', { name: '业务提成' }).click();
  await boss.getByLabel('比例（%） 陈晓').fill('2');
  await button(boss, '保存').click();
  // 别的文件先跑时汇率可能不是 7.1,所以按页面上的收款算 2%
  const row = boss.getByRole('row', { name: /陈晓/ });
  await expect(async () => {
    const cells = (await row.getByRole('cell').allInnerTexts()).map((x) => x.replaceAll(',', '').trim()).filter((x) => /^\d+(\.\d+)?$/.test(x));
    expect(Number(cells[0])).toBeGreaterThan(50_000);
    expect(Number(cells.at(-1))).toBeCloseTo(Number(cells[0]) * 0.02, 2); // 保存后要等页面刷新
  }).toPass({ timeout: 8_000 });
  const commission = (await row.getByRole('cell').allInnerTexts()).at(-1)!.trim();
  await boss.getByRole('row', { name: /陈晓/ }).getByRole('button', { name: /展开/ }).click();
  await expect(boss.getByText('Nordwind Handels GmbH')).toBeVisible();
  await shot(boss, '业务提成');
  await sales.goto('/sales-commission');
  await expect(sales.getByRole('row', { name: /陈晓/ })).toContainText(commission);
  await expect(sales.locator('tbody tr.ant-table-row')).toHaveCount(1);
});

test('跟单和同期对比', async () => {
  await sales.goto('/orders');
  await button(sales, '跟单').click();
  const row = sales.getByRole('row', { name: /Nordwind/ });
  await expect(row.getByText(/没安排/)).toBeVisible();
  await expect(row.getByText('已收')).toBeVisible();
  await shot(sales, '跟单');
  await row.click();
  await expect(drawer(sales).getByRole('columnheader', { name: '为它采购的在途' })).toBeVisible();
  await boss.goto('/sales-stats');
  await button(boss, '同期对比').click();
  await expect(boss.getByRole('row', { name: /Nordwind.*(173,240|173,811).*新增的/ })).toBeVisible(); // 汇率 7.1,或 phase1 录的 7.1234
  await boss.locator('.ant-segmented').getByText('产品', { exact: true }).click();
  await expect(boss.getByRole('row', { name: /运动水壶/ })).toBeVisible();
  await shot(boss, '同期对比');
});

test('跟单事项:加一件今天到期的,首页提醒,做好后不再提醒', async () => {
  await sales.goto('/orders?q=Nordwind');
  await sales.getByRole('row', { name: /Nordwind/ }).first().click();
  await sales.getByRole('tab', { name: '跟单事项' }).click();
  await button(sales, '验货').click();
  await expect(drawer(sales).getByLabel('要做的事')).toHaveValue('验货');
  const today = await sales.evaluate(() => new Date().toLocaleDateString('sv'));
  await date(sales, '期限', today);
  await drawer(sales).getByRole('button', { name: /^加\s?上$/ }).click();
  await expect(drawer(sales).getByText('今天到期')).toBeVisible();
  await shot(sales, '跟单事项');
  await sales.goto('/');
  const block = sales.locator('section', { hasText: '跟单事项到日期了' });
  await block.getByText('验货').click();
  await button(sales, '做好了').click();
  await expect(drawer(sales).getByText(/在 .* 做好/)).toBeVisible();
  await sales.goto('/');
  await expect(sales.getByRole('link', { name: /^新建|新建$/ }).first()).toBeVisible();
  await expect(block).toHaveCount(0);
});

test('客户的合同:登记到期日,快到期时首页提醒', async () => {
  await sales.goto('/customers');
  await sales.getByText('Nordwind Handels GmbH').first().click();
  await sales.getByRole('tab', { name: '证书和合同' }).click();
  await drawer(sales).getByLabel('名称').fill('框架合同');
  await date(sales, '到期日', await sales.evaluate(() => new Date(Date.now() + 20 * 86_400_000).toLocaleDateString('sv')));
  await drawer(sales).locator('input[type=file]').setInputFiles({ name: '合同.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await drawer(sales).getByRole('button', { name: /^加\s?上$/ }).click();
  await expect(drawer(sales).getByRole('link', { name: '合同.pdf' })).toBeVisible();
  await shot(sales, '证书和合同');
  await sales.goto('/');
  await expect(sales.locator('section', { hasText: '证书和合同快到期了' }).getByText('框架合同')).toBeVisible();
  await shot(sales, '首页提醒');
});

test('客户一笔付款,系统先分给最早到期的订单', async () => {
  await boss.goto('/receivables');
  await button(boss, '登记收款').click();
  const modal = boss.locator('.ant-modal');
  const box = modal.getByRole('combobox', { name: '客户' });
  await box.click();
  await box.fill('Nordwind');
  await chooseOption(boss, 'Nordwind');
  await modal.getByLabel('客户付款金额').fill('20000');
  await expect(modal.getByText('还有 2,920 USD 没分到订单')).toBeVisible(); // 只差 17080
  await modal.getByLabel('客户付款金额').fill('1000');
  await expect(modal.getByLabel(/^这次分到/)).toHaveValue('1000');
  await modal.getByLabel('银行水单号').fill('TT-0002');
  await shot(boss, '一笔付款分给几张订单');
  await modal.getByRole('button', { name: '保存' }).click();
  await expect(boss.getByRole('row', { name: /Nordwind/ })).toContainText('16,080'); // 别的客户也可能欠美元,不看合计
});

test('客户和产品资料里看到往来', async () => {
  await sales.goto('/customers');
  await sales.getByText('Nordwind Handels GmbH').first().click();
  await sales.getByRole('tab', { name: '往来' }).click();
  await expect(drawer(sales).getByText('24,400 USD').first()).toBeVisible();
  await shot(sales, '客户往来');
  const [statement] = await Promise.all([sales.context().waitForEvent('page'), drawer(sales).getByRole('link', { name: '对账单' }).click()]);
  await expect(statement.getByText('STATEMENT OF ACCOUNT')).toBeVisible();
  await expect(statement.getByRole('row', { name: /^BALANCE USD/ })).toBeVisible();
  if (SHOTS) await statement.locator('.sheet').screenshot({ path: `${SHOTS}/对账单.png` });
  await statement.close();
  await button(sales, '新建报价单').click();
  await expect(sales).toHaveURL(/\/quotations\?open=new/);
  await expect(drawer(sales).getByLabel('收货地址')).toHaveValue(/Hafenstrasse 12/);
  await boss.goto('/products?q=TB-750');
  await boss.getByText('TB-750').first().click();
  await boss.getByRole('tab', { name: '往来' }).click();
  await expect(drawer(boss).getByText('5,000 PCS @ 3.35 USD').first()).toBeVisible();
  await shot(boss, '产品往来');
  await drawer(boss).getByText('5,000 PCS @ 3.35 USD').first().click();
  await expect(boss).toHaveURL(/\/orders\?open=/);
});

test('新建客户时提醒可能撞单', async () => {
  await sales.goto('/customers?open=new');
  await drawer(sales).getByLabel('名称', { exact: true }).first().fill('NORDWIND HANDELS');
  await expect(drawer(sales).getByText('可能已经有这个客户了')).toBeVisible();
  await expect(drawer(sales).getByRole('link', { name: 'Nordwind Handels GmbH' })).toBeVisible();
  await shot(sales, '防止撞单');
  await sales.goto('/');
});

test('把客户的 Excel 清单粘贴成明细', async () => {
  await sales.goto('/quotations?open=new');
  await pick(sales, '客户', 'Nordwind');
  await button(sales, '从 Excel 粘贴').click();
  const modal = sales.locator('.ant-modal');
  await modal.getByRole('textbox').fill('Item\tQty\tPrice\nTB-750\t1,200 pcs\t$3.45\nTB-350\t500\nXX-1\t10');
  await expect(modal.getByText('找不到产品', { exact: true })).toBeVisible();
  await shot(sales, '从 Excel 粘贴');
  await modal.getByRole('button', { name: '加上 2 行' }).click();
  await expect(drawer(sales).getByLabel('数量').first()).toHaveValue('1200');
  await expect(drawer(sales).getByText('4,140', { exact: true })).toBeVisible();
  await expect(drawer(sales).locator('.edit-table').getByText('TB-350')).toBeVisible();
});

test('报价没成交:记下原因,汇总里看得到', async () => {
  await sales.goto('/quotations');
  await sales.getByRole('row', { name: /Nordwind/ }).first().click();
  await button(sales, '复制').click();
  await confirm(sales, '复制');
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('草稿')).toBeVisible();
  await drawer(sales).getByLabel('有效期至').fill('2099-01-31');
  await drawer(sales).getByLabel('有效期至').press('Tab');
  await button(sales, '保存').click();
  await button(sales, '提交').click();
  await confirm(sales, '提交');
  await drawer(sales).getByRole('button', { name: '没成交' }).click();
  const box = sales.getByRole('dialog', { name: /没成交$/ });
  await box.getByText('选了别的供应商').click();
  await box.getByLabel('备注').fill('同款别家便宜 8%');
  await shot(sales, '报价没成交');
  await box.getByRole('button', { name: /保\s?存/ }).click();
  await expect(drawer(sales).getByText('没成交：选了别的供应商（陈晓 记录）')).toBeVisible();
  await shot(sales, '报价没成交记录');
  await sales.goto('/sales-stats');
  await sales.getByRole('link', { name: /选了别的供应商/ }).click();
  await expect(sales.getByRole('row', { name: /Nordwind.*没成交 · 选了别的供应商/ })).toBeVisible();
});

test('客户跟进:写一条并约好日期,到了在首页提醒', async () => {
  await sales.goto('/customers');
  await sales.getByText('Nordwind Handels GmbH').first().click();
  await sales.getByRole('tab', { name: '跟进' }).click();
  await drawer(sales).getByText('电话', { exact: true }).click();
  await drawer(sales).getByLabel('内容').fill('客户说下个月要补货，等样品确认后下单');
  const next = drawer(sales).getByLabel('下次联系日期');
  await next.fill(new Intl.DateTimeFormat('sv-SE').format(new Date()));
  await next.press('Tab');
  await drawer(sales).getByRole('button', { name: '记下来' }).click();
  await expect(drawer(sales).getByText('客户说下个月要补货，等样品确认后下单', { exact: true }).last()).toBeVisible();
  await expect(drawer(sales).getByText(/^下次联系 /)).toBeVisible();
  await shot(sales, '客户跟进');
  await sales.goto('/');
  const block = sales.locator('.panel', { hasText: '该联系的客户' });
  await expect(block.getByText('客户说下个月要补货')).toBeVisible();
  await shot(sales, '首页跟进提醒');
  await block.getByText('客户说下个月要补货').click();
  await expect(drawer(sales).getByText(/^下次联系 /)).toBeVisible();
  await sales.goto('/follow-ups');
  await expect(sales.locator('.ant-table-row', { hasText: '客户说下个月要补货' })).toBeVisible();
  await sales.getByRole('button', { name: /^该联系的/ }).click();
  await expect(sales.getByText('共 1 条')).toBeVisible();
  await shot(sales, '跟进记录');
});

test('询盘:还没有客户 → 选上客户 → 做成报价单', async () => {
  await sales.goto('/inquiries');
  await sales.getByRole('button', { name: /登记询盘$/ }).first().click();
  await drawer(sales).getByLabel('公司名称').fill('Nordwind Handels');
  await drawer(sales).getByLabel('联系方式').fill('einkauf@nordwind.example');
  await drawer(sales).getByLabel('客户要什么').fill('750ml 运动水壶 3,000 个，丝印一色，问 FOB 宁波价格和交期');
  await shot(sales, '登记询盘');
  await drawer(sales).getByLabel('客户联系人').fill('Anna');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText('还没有客户资料。')).toBeVisible();
  await expect(button(sales, '做报价单')).toBeDisabled();
  await sales.getByRole('button', { name: '去建立客户' }).click();
  await expect(drawer(sales).getByLabel('名称', { exact: true }).first()).toHaveValue('Nordwind Handels');
  await expect(drawer(sales).locator('input[value="einkauf@nordwind.example"]')).toBeVisible();
  await sales.goto('/');
  await expect(sales.getByText(/^待回复的询盘/)).toBeVisible();
  await shot(sales, '首页询盘');
  await sales.getByText('Nordwind Handels', { exact: true }).click();
  await button(sales, '编辑').click();
  await pick(sales, '客户', 'NW-01');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText('NW-01 Nordwind Handels GmbH')).toBeVisible();
  await shot(sales, '询盘');
  await sales.getByRole('tab', { name: '附件' }).click();
  await drawer(sales).locator('input[type=file]').setInputFiles({ name: '图纸.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await expect(drawer(sales).getByText('图纸.pdf')).toBeVisible();
  await button(sales, '做报价单').click();
  await expect(sales).toHaveURL(/\/quotations\?open=/);
  await expect(drawer(sales).getByText(/^QT\d{6}-\d{3}/).first()).toBeVisible();
  await shot(sales, '询盘做成的报价单');
  await sales.goto('/sales-stats');
  await expect(sales.getByText('询盘从哪里来')).toBeVisible();
  await shot(sales, '询盘统计');
  await sales.goto('/inquiries?status=QUOTED');
  await expect(sales.getByRole('row', { name: /Nordwind.*已报价.*QT/ })).toBeVisible();
});

test('样品单:登记、寄出、客户反馈、再寄一次', async () => {
  await sales.goto('/samples');
  await sales.getByRole('button', { name: /新建样品单$/ }).first().click();
  await pick(sales, '客户', 'NW-01');
  await expect(drawer(sales).getByLabel('收货地址')).toHaveValue(/Hafenstrasse 12/);
  await pick(sales, '产品', 'TB-750');
  await expect(drawer(sales).getByLabel('名称', { exact: true })).toHaveValue('运动水壶 750ml');
  await button(sales, '添加一样').click();
  await drawer(sales).getByLabel('名称', { exact: true }).nth(1).fill('新款杯盖');
  await drawer(sales).getByRole('combobox', { name: '单位' }).nth(1).click();
  await sales.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'PCS' }).click();
  await shot(sales, '新建样品单');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText(/^SP\d{6}-001 Nordwind/)).toBeVisible();
  await button(sales, '登记寄出').click();
  const modal = sales.locator('.ant-modal');
  await modal.getByLabel('快递公司').fill('DHL');
  await modal.getByLabel('快递单号').fill('1234567890');
  await modal.getByRole('button', { name: '保存' }).click();
  await button(sales, '登记客户反馈').click();
  await modal.getByText('要修改', { exact: true }).click();
  await modal.getByLabel('反馈内容').fill('杯盖太松，请改紧一点');
  await modal.getByRole('button', { name: '保存' }).click();
  await expect(drawer(sales).getByText('杯盖太松，请改紧一点')).toBeVisible();
  await expect(drawer(sales).getByRole('link', { name: '查物流' })).toHaveAttribute('href', /17track\.net\/\?nums=1234567890$/);
  await shot(sales, '样品单');
  const [slip] = await Promise.all([sales.context().waitForEvent('page'), drawer(sales).getByRole('link', { name: /打印$/ }).click()]);
  await expect(slip.getByText('SAMPLE DELIVERY NOTE')).toBeVisible();
  await expect(slip.getByText('1234567890')).toBeVisible();
  await expect(slip.getByText('这些样品没有英文名称：新款杯盖')).toBeVisible();
  await shot(slip, '寄样单');
  await slip.close();
  await button(sales, '再寄一次').click();
  await expect(drawer(sales).getByLabel('名称', { exact: true }).nth(1)).toHaveValue('新款杯盖');
  await button(sales, '保存').click();
  await expect(drawer(sales).getByText(/^SP\d{6}-002 Nordwind/)).toBeVisible();
  await expect(drawer(sales).getByText('上一次：')).toBeVisible();

  // 这次满意了:直接去做报价单,客户、交易条件和产品都带过来
  await button(sales, '登记寄出').click();
  await modal.getByLabel('快递公司').fill('DHL');
  await modal.getByLabel('快递单号').fill('1234567891');
  await modal.getByRole('button', { name: '保存' }).click();
  await button(sales, '登记客户反馈').click();
  await modal.getByText('客户满意', { exact: true }).click();
  await modal.getByRole('button', { name: '保存' }).click();
  await button(sales, '做报价单').click();
  await expect(drawer(sales).getByLabel('客户联系人')).toHaveValue('Anna Keller');
  await expect(drawer(sales).getByText('TB-750')).toBeVisible();
  await expect(drawer(sales).getByLabel('内部备注')).toHaveValue(/^样品 SP\d{6}-002 客户已确认$/);
  await drawer(sales).getByLabel('数量', { exact: true }).fill('100');
  await drawer(sales).getByLabel('单价').fill('3.6');
  await expect(drawer(sales).locator('.totals .grand')).toContainText('360 USD');
  await shot(sales, '样品转报价');
  await sales.goto('/samples?status=ALL');
  await expect(sales.locator('.ant-table-row')).toHaveCount(2);
  await shot(sales, '样品列表');
});

test('老板导出订单到 Excel,业务员没有这个按钮', async () => {
  await boss.goto('/orders');
  const [file] = await Promise.all([boss.waitForEvent('download'), boss.getByRole('button', { name: /导出$/ }).click()]);
  await expect(boss.getByText(/^已导出 \d+ 条$/)).toBeVisible();
  await file.saveAs(`${SHOTS ?? 'test-results'}/orders.xlsx`);
  await boss.goto('/customers');
  const [customers] = await Promise.all([boss.waitForEvent('download'), boss.getByRole('button', { name: /导出$/ }).click()]);
  await customers.saveAs(`${SHOTS ?? 'test-results'}/customers.xlsx`);
  for (const [name, path] of [['inquiries', '/inquiries?status=QUOTED'], ['samples', '/samples?status=CLOSED']] as const) {
    await boss.goto(path);
    const [list] = await Promise.all([boss.waitForEvent('download'), boss.getByRole('button', { name: /导出$/ }).click()]);
    await list.saveAs(`${SHOTS ?? 'test-results'}/${name}.xlsx`);
  }
});

test('协议价:老板登记,业务员填单价时看到,点一下用上;换币种按汇率换算', async () => {
  await boss.goto('/customers?q=NW-01');
  await boss.getByRole('link', { name: /Nordwind/ }).click();
  await boss.getByRole('tab', { name: '协议价' }).click();
  await button(boss, '登记协议价').click();
  const modal = boss.locator('.ant-modal');
  await modal.getByRole('combobox', { name: '产品' }).click();
  await modal.getByRole('combobox', { name: '产品' }).fill('TB-750');
  await chooseOption(boss, 'TB-750');
  await modal.getByLabel('单价').fill('3.2');
  await modal.getByLabel('说明').fill('年度合同');
  await shot(boss, '登记协议价');
  await modal.getByRole('button', { name: /保\s*存/ }).click();
  await expect(drawer(boss).getByText('3.2 USD')).toBeVisible();

  await sales.goto('/quotations?open=new');
  await pick(sales, '客户', 'NW-01');
  await pick(sales, '产品', 'TB-750');
  await drawer(sales).getByLabel('数量', { exact: true }).fill('100');
  await drawer(sales).getByLabel('单价').fill('3.6');
  await button(sales, '协议价 3.2').click();
  await expect(drawer(sales).locator('.totals .grand')).toContainText('320 USD');
  await pick(sales, '币种', 'CNY');
  await expect(drawer(sales).getByText('单价还是原来的数字')).toBeVisible();
  await shot(sales, '换币种');
  await button(sales, '按汇率换算').click();
  await expect(drawer(sales).getByLabel('单价')).toHaveValue(/^22\.7(2|949)$/); // 汇率 7.1,或 phase1 录的 7.1234
  await expect(drawer(sales).locator('.totals .grand')).toContainText(/2,27(2|9.49) CNY/);
});

test('给客户打印价目表;时间线把跟进和单据排在一起', async () => {
  await sales.goto('/customers?q=NW-01');
  await sales.getByRole('link', { name: /Nordwind/ }).click();
  await sales.getByRole('tab', { name: '跟进' }).click();
  await drawer(sales).getByText('和单据一起看').click();
  await expect(drawer(sales).locator('.timeline').getByText('报价', { exact: true }).first()).toBeVisible();
  await shot(sales, '客户时间线');
  await sales.getByRole('tab', { name: '协议价' }).click();
  const opened = sales.waitForEvent('popup');
  await drawer(sales).getByRole('link', { name: '打印价目表' }).click();
  const list = await opened;
  await expect(list.getByText('PRICE LIST')).toBeVisible();
  await expect(list.locator('.sheet')).toContainText('Prepared for Nordwind');
  await expect(list.locator('.catalog')).toContainText('3.2');
  await shot(list, '客户价目表');
  await list.getByText('只印有协议价的').click();
  await expect(list).not.toHaveURL(/only=/);
  await list.close();
});

test('从买过的产品再下一单,分两批交货', async () => {
  await sales.goto('/customers?q=NW-01');
  await sales.getByRole('link', { name: /Nordwind/ }).click();
  await sales.getByRole('tab', { name: '买过的产品' }).click();
  await drawer(sales).getByRole('row', { name: /TB-750/ }).getByRole('checkbox').check();
  await shot(sales, '买过的产品');
  await button(sales, '用勾选的 1 种再下一单').click();
  await drawer(sales).getByLabel('数量', { exact: true }).fill('100');
  await drawer(sales).getByLabel('单价').fill('3.2');
  await button(sales, '再加一批').or(drawer(sales).getByRole('button', { name: /再加一批/ })).first().click();
  await drawer(sales).getByLabel('数量', { exact: true }).nth(1).fill('50');
  await date(sales, '交货日期', '2099-03-01');
  const second = drawer(sales).getByLabel('这一行的交期').nth(1);
  await second.fill('2099-05-01');
  await second.press('Enter');
  await expect(drawer(sales).locator('.totals .grand')).toContainText('480 USD');
  await shot(sales, '分批交货');
  await button(sales, '保存').click();
  await expect(drawer(sales).locator('.ant-drawer-header').getByText('草稿')).toBeVisible();
  await expect(drawer(sales).getByLabel('这一行的交期').nth(1)).toHaveValue('2099-05-01');
  await button(sales, '作废').click();
  await sales.getByLabel('原因').fill('试一下分批');
  await confirm(sales, '作废');
  await expect(drawer(sales).getByText('2099-05-01 交')).toBeVisible();
});

test('每周小结和追问邮件', async () => {
  await sales.goto('/sales-stats');
  await button(sales, '每周小结').click();
  await expect(sales.locator('.week-totals')).toContainText('新询盘');
  await expect(sales.getByRole('row', { name: /陈晓/ })).toBeVisible();
  await shot(sales, '每周小结');
  await sales.getByRole('button', { name: '前一周' }).click();
  await expect(sales).toHaveURL(/from=/);
  await sales.goto('/quotations');
  await sales.getByRole('row', { name: /Nordwind.*已转 1 张订单/ }).getByRole('link', { name: /Nordwind/ }).click();
  await button(sales, '写邮件').click();
  await sales.locator('.ant-modal').getByText('追问结果').click();
  await expect(sales.getByLabel('正文')).toHaveValue(/would like to know if you have had a chance to review it/);
  await shot(sales, '追问邮件');
});

test('暂停接单和资料检查', async () => {
  await boss.goto('/customers?q=NW-01');
  await boss.getByRole('link', { name: /Nordwind/ }).click();
  await button(boss, '编辑').click();
  await drawer(boss).getByLabel('暂停接单的原因').fill('货款有争议');
  await button(boss, '保存').click();
  await sales.goto('/orders?open=new');
  await pick(sales, '客户', 'NW-01');
  await expect(drawer(sales).getByText('已暂停接单：货款有争议')).toBeVisible();
  await shot(sales, '暂停接单');
  await button(boss, '编辑').click();
  await drawer(boss).getByLabel('暂停接单的原因').fill('');
  await button(boss, '保存').click();
  await expect(drawer(boss).getByText('货款有争议')).toHaveCount(0);
  await boss.goto('/products');
  await button(boss, '资料检查').click();
  await expect(boss.getByRole('row', { name: /TB-350.*装箱资料/ })).toBeVisible();
  await shot(boss, '资料检查');
  await boss.getByRole('link', { name: /^参考成本/ }).click();
  await expect(boss).toHaveURL(/missing=cost/);
});

test('列表和首页搜索', async () => {
  await sales.goto('/orders');
  await expect(sales.getByRole('button', { name: /导出$/ })).toHaveCount(0);
  await expect(sales.getByRole('row', { name: /Nordwind.*V2.*24,400 USD/ })).toBeVisible();
  await shot(sales, '订单列表');
  await sales.goto('/quotations');
  await expect(sales.getByText('已转 1 张订单')).toBeVisible();
  await sales.goto('/');
  await sales.getByLabel(/^搜索/).fill('PO-7788');
  await sales.locator('.quick-search-popup').getByText('Nordwind Handels GmbH').click();
  await expect(sales).toHaveURL(/\/orders\?open=/);
});
