import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, confirm, drawer, makeCustomer, makeWarehouse, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 质检验货 → 抽样数量自动算 → 不合格 → 仓库出不了货 → 重验合格 → 打印报告。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let checker: Session;
let shipment: any;
let bins: Record<string, string>;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  checker = await roleSession(browser, problems, boss, 'INSPECTOR', 'qc-lin', '林质检');
  bins = await makeWarehouse(boss, 'QC1', '验货仓', ['Q-01']);
  const mug = await boss.make('products', { code: 'MUG-QC', type: 'FINISHED', nameZh: '陶瓷马克杯', nameEn: 'Ceramic mug', spec: '350ml', unitCode: 'PCS' });
  const customer = await makeCustomer(boss, { code: 'QC-C1', name: 'Mosaik Living GmbH', currencyCode: 'CNY' });
  const { paymentTerms } = await boss.get('/lookups');
  const id = randomUUID();
  await boss.send('post', '/sales/orders', { id, customerId: customer.id, date: today(), currencyCode: 'CNY', tradeTerm: 'FOB', paymentTermId: paymentTerms[0].id, deliveryDate: '2099-03-01', lines: [{ id: randomUUID(), productId: mug.id, quantity: '2400', unitPrice: '12' }] });
  await boss.send('post', `/sales/orders/${id}/status`, { version: 1, action: 'SUBMIT' });
  const order = await boss.get(`/sales/orders/${id}`);
  const shipmentId = randomUUID();
  await boss.send('post', '/shipments', { id: shipmentId, date: today(), customerId: customer.id, currencyCode: 'CNY', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: order.lines[0].id, quantity: '2400' }] });
  await boss.send('post', `/shipments/${shipmentId}/status`, { version: 1, action: 'READY' });
  shipment = await boss.get(`/shipments/${shipmentId}`);
  await boss.send('post', '/stock/documents', { id: randomUUID(), kind: 'IN', date: today(), remark: '期初', lines: [{ productId: mug.id, locationId: bins['Q-01'], quantity: '2400', unitCost: '6' }] });
});
test.afterAll(() => expect(problems).toEqual([]));

test('从“等着验的”开始,抽多少件自动算好', async () => {
  const { page } = checker;
  await page.goto('/inspections');
  await button(page, '等着验 \\d+').click();
  const row = modal(page).getByRole('row').filter({ hasText: shipment.code });
  await row.getByRole('link', { name: '验货' }).click();
  await expect(drawer(page)).toContainText('陶瓷马克杯');
  await expect(drawer(page).locator('.ant-alert').last()).toContainText('抽 125 件。致命缺陷一个都不行，主要最多 7 个，次要最多 10 个。');
  for (const radio of await drawer(page).locator('.qc-row').getByText('没问题', { exact: true }).all()) await radio.click();
  await drawer(page).locator('.qc-row').last().getByText('有问题', { exact: true }).click();
  await drawer(page).locator('.qc-row').last().getByLabel('说明').fill('外箱条码扫不出来');
  await button(page, '加一种缺陷').click();
  await drawer(page).getByLabel('是什么问题').fill('釉面针孔');
  await drawer(page).getByLabel('几个').fill('5');
  await shot(page, '60-验货表单');
  await button(page, '保存').click();
  await expect(button(page, '下结论')).toBeVisible();
  await expect(drawer(page).locator('.infos.tight')).toContainText('5 / 7');
});

test('有项目不行就不能判合格,仓库也出不了货', async () => {
  const { page } = checker;
  await button(page, '下结论').click();
  await expect(modal(page).getByRole('radio', { name: '合格', exact: true })).toBeDisabled();
  await expect(modal(page).getByRole('radio', { name: '让步接收' })).toBeDisabled();
  await modal(page).getByLabel('原因和处理办法').fill('外箱条码印错，返工重贴');
  await confirm(page, '保存');
  await expect(drawer(page).locator('.ant-alert-error')).toContainText('不合格：外箱条码印错，返工重贴');
  await shot(page, '61-验货不合格');
  await boss.page.goto(`/deliveries?open=${shipment.id}`);
  await expect(drawer(boss.page).locator('.ant-alert-error')).toContainText('最近一次验货不合格');
});

test('重验合格,发货单里看得到,打印中英对照的报告', async () => {
  const { page } = checker;
  await page.goto('/inspections?open=new');
  await pick(page, '验什么', 'MUG-QC');
  await expect(drawer(page).getByLabel('批量')).toHaveValue('2400');
  for (const radio of await drawer(page).locator('.qc-row').getByText('没问题', { exact: true }).all()) await radio.click();
  await button(page, '保存').click();
  await button(page, '下结论').click();
  await confirm(page, '保存');
  await expect(drawer(page).locator('.ant-alert-success')).toContainText('合格');
  const href = await page.getByRole('link', { name: '打印验货报告' }).getAttribute('href');
  await page.goto('/inspections');
  await expect(page.locator('.panel')).toContainText('釉面针孔 5');
  await shot(page, '62-验货列表');
  await boss.page.goto(`/shipments?open=${shipment.id}`);
  await boss.page.getByRole('tab', { name: '验货' }).click();
  await expect(drawer(boss.page).getByRole('row')).toHaveCount(3);
  await page.goto(href!);
  await expect(page.locator('.sheet')).toContainText('出货前验货报告 PRE-SHIPMENT INSPECTION REPORT');
  await expect(page.locator('.sheet')).toContainText('GB/T 2828.1 / ISO 2859-1, level II');
  await shot(page, '63-验货报告');
});
