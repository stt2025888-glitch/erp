import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bossSession, button, drawer, modal, pick, roleSession, shot, today, type Session } from './helpers';

// 建工作中心 → 填工时和每小时成本 → 看排程、改急单 → 报工写工时 → 报工汇总。单独跑也可以
test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
let boss: Session;
let planner: Session;
let chair: any;

test.beforeAll(async ({ browser }) => {
  boss = await bossSession(browser, problems);
  planner = await roleSession(browser, problems, boss, 'PRODUCTION', 'planner-qin', '秦计划');
  chair = await boss.make('products', { code: 'CHAIR-9', type: 'FINISHED', nameZh: '折叠椅', nameEn: 'Folding chair', unitCode: 'PCS' });
  const tube = await boss.make('products', { code: 'TUBE-22', type: 'MATERIAL', nameZh: '钢管 22mm', nameEn: 'Steel tube', unitCode: 'PCS' });
  const bomId = randomUUID();
  await boss.send('post', '/boms', {
    id: bomId, productId: chair.id, outputQty: '1', lines: [{ id: randomUUID(), productId: tube.id, quantity: '2', scrapPercent: '0' }],
    operations: [{ id: randomUUID(), name: '焊接', type: 'INHOUSE' }, { id: randomUUID(), name: '喷粉', type: 'OUTSOURCED' }, { id: randomUUID(), name: '组装', type: 'INHOUSE' }],
  });
  await boss.send('post', `/boms/${bomId}/status`, { version: 1, action: 'ACTIVATE' });
});
test.afterAll(() => expect(problems).toEqual([]));

/** 下达一张生产单,工序照抄物料清单 */
async function release(quantity: string, dueDate: string) {
  const plan = await planner.get(`/production/orders/options/plan/${chair.id}?quantity=${quantity}`);
  const id = randomUUID();
  const { version } = await planner.send('post', '/production/orders', { id, date: today(), dueDate, productId: chair.id, quantity, bomId: plan.bomId, materials: plan.materials, operations: plan.operations });
  return planner.send('post', `/production/orders/${id}/status`, { version, action: 'RELEASE' });
}

test('建工作中心和放假的日子;每小时成本只有能看成本的人看得到', async () => {
  const { page } = planner;
  await page.goto('/work-centers');
  await page.getByRole('button', { name: '新建' }).first().click();
  await drawer(page).getByLabel('编号').fill('WELD');
  await drawer(page).getByLabel('中文名称').fill('焊接组');
  await drawer(page).getByLabel('每天能做几小时').fill('16');
  await pick(page, '平时休息', '不休息');
  await button(page, '保存').click();
  // 新建保存后抽屉会收起来,再从列表打开看
  await expect(page.locator('.ant-drawer')).toHaveCount(0);
  await page.getByText('焊接组').click();
  await expect(drawer(page).getByText('不休息')).toBeVisible();
  await expect(drawer(page).getByRole('tab', { name: '每小时成本' })).toHaveCount(0);

  await page.goto('/calendar-days?open=new');
  await drawer(page).getByLabel('日期').fill('2099-10-01');
  await page.keyboard.press('Enter');
  await drawer(page).getByLabel('备注').fill('国庆');
  await button(page, '保存').click();
  await expect(page.locator('.ant-drawer')).toHaveCount(0);
  await expect(page.getByRole('row', { name: /2099-10-01.*放假.*国庆/ })).toBeVisible();

  const b = boss.page;
  await b.goto('/work-centers');
  await b.getByText('焊接组').click();
  await drawer(b).getByRole('tab', { name: '每小时成本' }).click();
  await drawer(b).getByRole('textbox', { name: '每小时成本' }).or(drawer(b).getByRole('spinbutton', { name: '每小时成本' })).fill('36');
  await drawer(b).getByRole('button', { name: '保存' }).click();
  await expect(drawer(b).getByRole('button', { name: '保存' })).toBeDisabled();
  await shot(b, '每小时成本');
});

test('在物料清单里填标准工时', async () => {
  const { page } = planner;
  await page.goto('/boms');
  await page.getByRole('row', { name: /CHAIR-9/ }).click();
  await drawer(page).getByRole('tab', { name: '工时' }).click();
  await pick(page, '工作中心', '焊接组');
  await drawer(page).getByLabel('每件几分钟').first().fill('4');
  await drawer(page).getByLabel('每批准备').first().fill('30');
  await drawer(page).getByLabel('外加工几天').fill('3');
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(drawer(page).getByRole('button', { name: '保存' })).toBeDisabled();
  await shot(page, '标准工时');
});

test('看排程:赶不上交期的标出来,改成急单就排到前面', async () => {
  const first = await release('900', '2099-06-01'); // 900 × 4 + 30 分钟 = 60.5 小时,每天 16 小时
  const second = await release('240', today());
  const { page } = planner;
  await page.goto('/production-schedule?q=折叠椅');
  const row = (code: string) => page.locator('.gantt-row', { hasText: code });
  await expect(row(second.code)).toContainText(/晚 \d 天/); // 焊接两天,外加工三天,组装没填工时当一天;跨不跨星期天看哪天跑
  await expect(row(first.code)).not.toContainText('晚');
  await expect(row(first.code).locator('.gantt-bar')).toHaveCount(3);
  await expect(page.locator('.gantt-name b').first()).toHaveText(second.code);
  await page.getByRole('button', { name: `急不急 ${first.code}` }).click();
  await page.getByRole('menuitem', { name: '急单' }).click();
  await expect(page.locator('.gantt-name b').first()).toHaveText(first.code);
  await shot(page, '生产排程');
  await page.getByText('按工作中心').click();
  const weld = page.locator('section.panel', { hasText: '焊接组' });
  await expect(weld.getByRole('row', { name: new RegExp(first.code) })).toContainText('60.5');
  await shot(page, '工作中心负荷');

  // 单独改这张生产单的工时
  await weld.getByRole('link', { name: second.code }).click();
  await drawer(page).getByLabel('每件几分钟').first().fill('2');
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(drawer(page).getByRole('button', { name: '保存' })).toBeDisabled();
  await shot(page, '生产单排程');
  await drawer(page).getByRole('tab', { name: '操作记录' }).click();
  await expect(drawer(page).getByText('改排程')).toBeVisible();

  // 报工写上工时,汇总里看效率
  await drawer(page).getByRole('tab', { name: '报工' }).click();
  await drawer(page).getByRole('button', { name: '报工' }).first().click();
  await modal(page).getByLabel('合格数量').fill('150');
  await modal(page).getByLabel('谁做的').fill('焊工小方');
  await modal(page).getByLabel('用了几小时').fill('8');
  await modal(page).getByRole('button', { name: '保存' }).click();
  await expect(modal(page)).toHaveCount(0);
  await page.goto('/production-work');
  await expect(page.getByRole('row', { name: /焊工小方/ })).toContainText('125%'); // 标准 10 小时,用了 8 小时
  await shot(page, '报工汇总');

  // 车间看板:不带菜单的大屏
  await page.goto('/production-schedule');
  await expect(page.getByRole('link', { name: '车间看板' })).toHaveAttribute('href', '/board');
  await page.goto('/board');
  await expect(page.locator('.floor-orders .row').filter({ hasText: first.code })).toContainText('急');
  await expect(page.locator('.floor-reports')).toContainText('焊工小方');
  await expect(page.locator('.rail')).toHaveCount(0);
  await shot(page, '91-车间看板');
});
