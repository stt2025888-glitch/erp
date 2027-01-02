import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, setDate, shot, today, type Session } from './helpers';

// 订舱比价 → 报关放行 → 单证交客户 → 录进项发票 → 退税申报到到账。单独跑也可以。编号都是虚构的
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let clerk: Session;
let finance: Session;
let shipment: { id: string; code: string };
let bin = '';
const DECLARATION_NO = '999900000000000001';
const day = (offset: number) => new Date(Date.parse(today()) + offset * 86_400_000).toISOString().slice(0, 10);
const head = (s: Session) => drawer(s.page).locator('.ant-drawer-header');

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  clerk = await roleSession(browser, problems, boss, 'SHIPPING', 'customs-lin', '林关务');
  finance = await roleSession(browser, problems, boss, 'FINANCE', 'tax-he', '何会计');
  bin = (await makeWarehouse(boss, 'CB1', '报关测试仓', ['B-01']))['B-01']!;
  await boss.make('exchange-rates', { currencyCode: 'USD', date: today(), rate: '7.1' }).catch(() => undefined);
  const term = await boss.make('payment-terms', { code: 'BL30', nameZh: '提单后 30 天', nameEn: '30 days after B/L', depositPercent: '0', balanceTrigger: 'DELIVERY', balanceDays: 30 });
  await boss.make('bank-accounts', { code: 'TAX-CNY', bankName: '示例银行', accountName: '远航进出口有限公司', accountNo: '0000000001', currencyCode: 'CNY' });
  const maker = await boss.make('suppliers', { code: 'SUP-KET', name: '永康示例水壶厂', country: 'CN', currencyCode: 'CNY', paymentTermId: term.id });
  await boss.make('suppliers', { code: 'FWD-07', name: '蓝海示例货代', country: 'CN', currencyCode: 'CNY' });
  const kettle = await boss.make('products', {
    code: 'KET-17', type: 'FINISHED', nameZh: '不锈钢保温壶', nameEn: 'Stainless steel vacuum flask', spec: '1.7L', hsCode: '9617001900', unitCode: 'PCS',
    qtyPerCarton: '12', cartonNetWeight: '8.4', cartonGrossWeight: '10', cartonVolume: '0.058',
  });
  const poId = randomUUID();
  await boss.send('post', '/purchase/orders', { id: poId, date: today(), supplierId: maker.id, currencyCode: 'CNY', paymentTermId: term.id, deliveryDate: today(), lines: [{ id: randomUUID(), productId: kettle.id, quantity: '2400', unitPrice: '45.2' }] });
  let po = await boss.send('post', `/purchase/orders/${poId}/status`, { version: 1, action: 'SUBMIT' });
  if (po.status === 'PENDING') po = await boss.send('post', `/purchase/orders/${poId}/status`, { version: po.version, action: 'APPROVE' });
  await boss.send('post', `/purchase/receiving/${poId}/receive`, { id: randomUUID(), date: today(), lines: [{ lineId: po.lines[0].id, locationId: bin, quantity: '2400' }] });
  const { ports } = await boss.get('/lookups');
  const [from, to] = [ports.find((p: { country: string }) => p.country === 'CN') ?? ports[0], ports.at(-1)];
  const customer = await makeCustomer(boss, { code: 'CUS-01', name: 'Hafen Küche GmbH', country: 'DE', currencyCode: 'USD', tradeTerm: 'CIF', paymentTermId: term.id });
  const orderId = randomUUID();
  await boss.send('post', '/sales/orders', {
    id: orderId, customerId: customer.id, date: today(), currencyCode: 'USD', tradeTerm: 'CIF', paymentTermId: term.id, loadingPortId: from.id, destinationPortId: to.id, deliveryDate: '2099-03-01',
    lines: [{ id: randomUUID(), productId: kettle.id, quantity: '2400', unitPrice: '8.5' }],
  });
  const order = await boss.send('post', `/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' });
  const id = randomUUID();
  await boss.send('post', '/shipments', {
    id, date: today(), customerId: customer.id, currencyCode: 'USD', tradeTerm: 'CIF', loadingPortId: from.id, destinationPortId: to.id, marks: 'HAFEN\nHAMBURG\nC/NO. 1-200',
    lines: [{ id: randomUUID(), salesLineId: order.lines[0].id, quantity: '2400', cartons: 200, netWeight: '1680', grossWeight: '2000', volume: '11.6' }],
  });
  shipment = await boss.send('post', `/shipments/${id}/status`, { version: 1, action: 'READY' });
});
test.afterAll(() => expect(problems).toEqual([]));

test('订舱:比较货代报价,记截止时间,打印委托书', async () => {
  const { page } = clerk;
  await page.goto('/bookings');
  await button(page, '新建订舱').first().click();
  await pick(page, '发货单', 'Hafen');
  await expect(drawer(page).getByText('不锈钢保温壶 2,400 PCS')).toBeVisible();
  await button(page, '加一家报价').click();
  await pick(page, '货代（已登记的供应商）', '蓝海'); // 报价里的,下面订舱内容里还有一个
  await drawer(page).getByLabel('金额').first().fill('1850');
  await drawer(page).getByRole('checkbox', { name: '选这家' }).click();
  await expect(drawer(page).locator('.quote-card.chosen')).toContainText('1,850 USD');
  await drawer(page).getByLabel('船名航次').fill('EVER SAMPLE 018W');
  await setDate(page, '截单', `${day(2)} 12:00`);
  await setDate(page, '开船日期 ETD', day(5));
  await shot(page, '订舱');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('EVER SAMPLE 018W')).toBeVisible();
  await expect(drawer(page).getByText('蓝海示例货代').first()).toBeVisible();
  await button(page, '确认订舱').click();
  await confirm(page, '确认订舱');
  await expect(head(clerk).getByText('已订舱')).toBeVisible();
  await shot(page, '订舱单');
  const href = await drawer(page).getByRole('link', { name: /订舱委托书$/ }).getAttribute('href');
  await page.goto(href!);
  await expect(page.locator('.sheet')).toContainText('BOOKING NOTE');
  await expect(page.locator('.sheet')).toContainText('2,000 KGS');
  await expect(page.locator('.sheet')).not.toContainText('1,850'); // 报价不能给货代看
  await shot(page, '订舱委托书');
});

test('从发货单做报关单,放行后固定离岸价', async () => {
  const { page } = clerk;
  await page.goto(`/shipments?open=${shipment.id}`);
  await drawer(page).getByRole('tab', { name: '报关和单证' }).click();
  await expect(drawer(page).getByText('购销合同')).toBeVisible();
  await drawer(page).getByRole('link', { name: '新建报关单' }).click();
  await expect(drawer(page).getByLabel('报关品名')).toHaveValue('不锈钢保温壶');
  await expect(drawer(page).getByLabel('成交数量')).toHaveValue('2400');
  await drawer(page).getByLabel('国际运费').fill('1850');
  await drawer(page).getByLabel('保险费').fill('50');
  await drawer(page).getByLabel('报关行', { exact: true }).fill('示例报关行');
  await drawer(page).getByLabel('包装种类').fill('纸箱');
  await drawer(page).getByLabel('法定数量').fill('2400');
  await drawer(page).getByLabel('法定单位').fill('个');
  await drawer(page).getByLabel('申报要素').fill('品牌类型：无品牌；材质：不锈钢 304；容量：1.7 升');
  await shot(page, '新建报关单');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('18,500 USD').first()).toBeVisible(); // 20400 - 1850 - 50
  await expect(drawer(page).getByText('9617001900 还没有退税率', { exact: false })).toBeVisible();
  await button(page, '登记放行').click();
  await modal(page).getByLabel('报关单号').fill('123');
  await setDate(page, '出口日期', today(), modal(page));
  await confirm(page, '登记放行');
  await expect(modal(page).getByText('报关单号是 18 位数字').first()).toBeVisible();
  await modal(page).getByLabel('报关单号').fill(DECLARATION_NO);
  await confirm(page, '登记放行');
  await expect(head(clerk).getByText('已放行')).toBeVisible();
  // 18500 × 7.1;和别的文件一起跑时,今天的汇率已经录成 7.1234
  await expect(drawer(page).getByText(/^(131,350|131,782\.9) CNY$/)).toBeVisible();
  await shot(page, '报关单');
  const href = await drawer(page).getByRole('link', { name: /报关资料$/ }).getAttribute('href');
  await page.goto(href!);
  await expect(page.locator('.sheet')).toContainText(DECLARATION_NO);
  await expect(page.locator('.sheet')).toContainText('不锈钢 304');
  await shot(page, '报关资料');
});

test('单证拿到一份点一份,勾几份一起交给客户', async () => {
  const { page } = clerk;
  await page.goto('/trade-documents');
  await page.getByRole('row', { name: /提单.*Hafen/ }).getByText('提单').click();
  const row = (name: string) => drawer(page).getByRole('row', { name: new RegExp(name) });
  for (const name of ['提单', '商业发票', '装箱单', '购销合同', '委托报关单据']) {
    await row(name).getByRole('button', { name: '拿到了' }).click();
    await expect(row(name).getByText('已拿到')).toBeVisible();
  }
  await expect(row('购销合同').getByRole('checkbox')).toBeDisabled(); // 内部留底的不用交客户
  for (const name of ['提单', '商业发票', '装箱单']) await row(name).getByRole('checkbox').click();
  await button(page, '交给客户（3 份）').click();
  await modal(page).getByLabel('快递公司').fill('DHL');
  await modal(page).getByLabel('快递单号').fill('TEST 123 456');
  await confirm(page, '保存');
  await expect(row('提单').getByText('已交客户')).toBeVisible();
  await shot(page, '单证跟踪');
});

test('信用证:跟订单核对,改好以后审证通过', async () => {
  const { page } = clerk;
  await page.goto('/letters-of-credit?open=new');
  await pick(page, '客户', 'Hafen');
  await drawer(page).getByLabel('信用证号').fill('LC-SAMPLE-018');
  await drawer(page).getByLabel('开证行').fill('SAMPLE BANK AG');
  await button(page, '添加订单').click();
  await pick(page, '销售订单', 'SO');
  await drawer(page).getByLabel('金额', { exact: true }).fill('20000');
  await setDate(page, '最晚装运', day(20));
  await setDate(page, '有效期', day(41));
  await shot(page, '登记信用证');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('信用证最多只能用 20,000', { exact: false })).toBeVisible(); // 订单 20,400
  await shot(page, '信用证核对');
  await button(page, '编辑').click();
  await drawer(page).getByLabel('可多 %').fill('5');
  await button(page, '保存').click();
  await expect(drawer(page).getByText('信用证最多只能用', { exact: false })).toHaveCount(0);
  await button(page, '审证通过').click();
  await confirm(page, '审证通过');
  await expect(head(clerk).getByText('可以出货')).toBeVisible();
  await drawer(page).getByRole('tab', { name: '出货和交单' }).click();
  await expect(drawer(page).getByRole('link', { name: shipment.code })).toBeVisible();
  await page.goto(`/shipments?open=${shipment.id}`);
  await drawer(page).getByRole('tab', { name: '报关和单证' }).click();
  await expect(drawer(page).getByRole('link', { name: 'LC-SAMPLE-018' })).toBeVisible();
});

test('船期一览和装柜计算', async () => {
  const { page } = clerk;
  await page.goto('/sailings');
  await expect(page.locator('.gantt-row', { hasText: 'Hafen Küche GmbH' })).toContainText('EVER SAMPLE 018W');
  await shot(page, '船期一览');
  await page.goto(`/container-loading?from=shipments&id=${shipment.id}`);
  await expect(page.getByText('1 种货缺箱数或外箱尺寸', { exact: false })).toBeVisible();
  const row = page.getByRole('row', { name: /不锈钢保温壶/ });
  await expect(row.getByLabel('箱数')).toHaveValue('200');
  await row.getByLabel('长（厘米）').fill('60');
  await row.getByLabel('宽（厘米）').fill('45');
  await row.getByLabel('高（厘米）').fill('40');
  await expect(page.getByText('1 × 20GP', { exact: true })).toBeVisible();
  await expect(page.locator('.load-facts')).toContainText('21.6'); // 200 × 0.108
  await row.getByLabel('箱数').fill('900');
  await expect(page.getByText('2 × 40HQ', { exact: true })).toBeVisible(); // 97.2 立方米,一个 40HQ 装不下
  await shot(page, '装柜计算');
});

test('录退税率和进项发票,勾选为退税', async () => {
  const { page } = finance;
  await page.goto('/refund-rates?open=new');
  await drawer(page).getByLabel('海关编码').fill('96170019');
  await drawer(page).getByLabel('中文名称').fill('保温瓶');
  await drawer(page).getByLabel('退税率 %').fill('13');
  await setDate(page, '执行日期', '2026-01-01');
  await button(page, '保存').click();
  await expect(page.getByRole('row', { name: /96170019/ })).toContainText('保温瓶');

  await page.goto('/missing-invoices');
  await expect(page.getByRole('row', { name: /永康示例水壶厂/ })).toContainText('108,480'); // 2400 × 45.2
  await shot(page, '待收发票');
  await page.getByRole('row', { name: /永康示例水壶厂/ }).getByRole('button', { name: '录入发票' }).click();
  await expect(drawer(page).getByLabel('不含税金额')).toHaveValue('96000');
  await expect(drawer(page).getByLabel('税额')).toHaveValue('12480');
  await drawer(page).getByLabel('发票号码').fill('26990000000000000001');
  await shot(page, '录入发票');
  await button(page, '保存').click();
  await button(page, '勾选为退税').click();
  await confirm(page, '保存');
  await expect(head(finance).getByText('用于退税')).toBeVisible();
});

test('退税跟踪 → 申报 → 审核 → 到账', async () => {
  const { page } = finance;
  await page.goto('/refund-tracking');
  const row = page.getByRole('row', { name: /Hafen/ });
  await expect(row).toContainText('12,480 CNY');
  await expect(row).toContainText('可以申报');
  await shot(page, '退税跟踪');
  await row.getByRole('button', { name: '去申报' }).click();
  await expect(drawer(page).locator('.claim-pick.on')).toContainText('不锈钢保温壶');
  await expect(drawer(page).locator('.totals .grand')).toContainText('12,480');
  // 只报一部分,再改回来
  await drawer(page).getByLabel('数量').fill('1200');
  await expect(drawer(page).getByText('还差 1,200 PCS 的发票')).toBeVisible();
  await expect(drawer(page).locator('.totals .grand')).toContainText('6,240');
  await drawer(page).getByLabel('数量').fill('2400');
  await shot(page, '新建退税申报');
  await button(page, '保存').click();
  await expect(head(finance).getByText('草稿')).toBeVisible();
  await button(page, '登记申报').click();
  await confirm(page, '保存');
  await expect(drawer(page).getByText('备案单证要在', { exact: false })).toBeVisible();
  await button(page, '单证已备案').click();
  await modal(page).getByLabel('单证放在哪里').fill('财务室 2 号柜');
  await confirm(page, '保存');
  await expect(drawer(page).getByText('财务室 2 号柜')).toBeVisible();
  await button(page, '审核通过').click();
  await confirm(page, '保存');
  await button(page, '登记到账').click();
  await modal(page).getByLabel('到账金额').fill('12480.01');
  await confirm(page, '保存');
  await expect(modal(page).getByText('到账金额不能超过应退税额')).toBeVisible();
  await modal(page).getByLabel('到账金额').fill('12480');
  await pick(page, '账户', 'TAX-CNY', 0, modal(page)); // 同时记进银行账户
  await confirm(page, '保存');
  await expect(head(finance).getByText('已到账')).toBeVisible();
  await expect(drawer(page).getByText('TAX-CNY 示例银行')).toBeVisible();
  await shot(page, '退税申报单');
  // 导出默认只有老板能用
  const claim = (await boss.get('/refund-claims?status=all')).items[0];
  await boss.page.goto(`/refund-claims?status=all&open=${claim.id}`);
  const [file] = await Promise.all([boss.page.waitForEvent('download'), button(boss.page, '导出申报明细').click()]);
  await expect(boss.page.getByText('已导出 2 条')).toBeVisible(); // 出口一行,进货一行
  await file.saveAs('test-results/claim-lines.xlsx');
  const href = await drawer(page).getByRole('link', { name: /备案单证目录$/ }).getAttribute('href');
  await drawer(page).getByRole('link', { name: /^BK/ }).click();
  await expect(page.getByRole('row', { name: /出口退税/ })).toContainText('12,480');
  await page.goto(href!);
  await expect(page.locator('.sheet')).toContainText(DECLARATION_NO);
  await shot(page, '备案单证目录');
});

test('出口汇总:金额、退税和货代', async () => {
  const { page } = boss;
  await page.goto('/declarations');
  await page.getByRole('link', { name: '出口汇总' }).click();
  await expect(page.locator('.stat-hero')).toContainText('12,480'); // 已到账的退税
  await expect(page.locator('.bar', { hasText: '9617001900' })).toBeVisible();
  await page.goto(`/customs-stats?from=${day(-30)}&to=${day(10)}`); // 货代按开船日期算,这票 5 天后开船
  await expect(page.getByRole('row', { name: /蓝海示例货代/ })).toContainText('报 1 次，选中 1 次');
  await shot(page, '出口汇总');
});

test('从税务平台的清单导入发票:录过的跳过,对上采购单', async () => {
  const maker = (await boss.get('/master/suppliers?q=SUP-KET')).items[0];
  const cup = await boss.make('products', { code: 'CUP-88', type: 'FINISHED', nameZh: '玻璃水杯', nameEn: 'Glass tumbler', unitCode: 'PCS' });
  const poId = randomUUID();
  await boss.send('post', '/purchase/orders', { id: poId, date: today(), supplierId: maker.id, currencyCode: 'CNY', paymentTermId: maker.paymentTermId, deliveryDate: today(), lines: [{ id: randomUUID(), productId: cup.id, quantity: '100', unitPrice: '11.3' }] });
  let po = await boss.send('post', `/purchase/orders/${poId}/status`, { version: 1, action: 'SUBMIT' });
  if (po.status === 'PENDING') po = await boss.send('post', `/purchase/orders/${poId}/status`, { version: po.version, action: 'APPROVE' });
  await boss.send('post', `/purchase/receiving/${poId}/receive`, { id: randomUUID(), date: today(), lines: [{ lineId: po.lines[0].id, locationId: bin, quantity: '100' }] });
  const { page } = finance;
  await page.goto('/tax-invoices');
  await button(page, '导入').click();
  const line = (no: string, name: string, quantity: string, amount: string, tax: string) => ['', no, '', maker.name, today(), name, '个', quantity, amount, '13%', tax, '数电票（增值税专用发票）', '正常'].join('\t');
  await drawer(page).getByLabel('或者把 Excel 里的表格', { exact: false }).fill(
    [
      '序号 数电发票号码 销方识别号 销方名称 开票日期 货物或应税劳务名称 单位 数量 金额 税率 税额 发票票种 发票状态'.replaceAll(' ', '\t'),
      line('26990000000000000001', '不锈钢保温壶', '2400', '96000', '12480'),
      line('26990000000000000088', '*玻璃制品*玻璃水杯', '100', '1000', '130'),
    ].join('\n'),
  );
  await expect(drawer(page).getByText('已经录过 1')).toBeVisible();
  await expect(drawer(page).getByText('对上了 1')).toBeVisible();
  await shot(page, '导入发票');
  await button(page, '录入 1 张').click();
  await expect(drawer(page).getByText('已录入 1')).toBeVisible();
  await drawer(page).locator('.drawer-foot').getByRole('button', { name: '关闭' }).click();
  await expect(page.getByRole('row', { name: /26990000000000000088/ })).toContainText(po.code);
});

test('首页提醒和搜索;仓库看不到报关和退税', async ({ browser }) => {
  const { page } = boss;
  await page.goto('/');
  await expect(page.locator('.panel', { hasText: '关务和退税' }).getByText('订舱 3 天内截单、截港或截关')).toBeVisible();
  await page.locator('.quick-search input').fill(DECLARATION_NO);
  await expect(page.locator('.quick-search-popup').getByText('Hafen Küche GmbH')).toBeVisible();
  await shot(page, '首页');
  await page.locator('.quick-search-popup').getByText('Hafen Küche GmbH').click();
  await expect(head(boss).getByText('已放行')).toBeVisible();
  const keeper = await roleSession(browser, problems, boss, 'WAREHOUSE', 'keeper-qian', '钱仓管');
  await keeper.page.goto('/');
  await expect(keeper.page.getByText('等出库').first()).toBeVisible();
  await expect(keeper.page.getByText('关务退税')).toHaveCount(0);
});
