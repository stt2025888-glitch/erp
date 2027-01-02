# 给维护这个项目的 AI

代码全部由 AI 编写和维护,使用者用中文沟通,不写代码。界面、注释和文档用中文,标识符用英文。

## 不能违反的规则

1. **不删除。** 没有删除接口。基础资料只能停用,已生效的单据只能作废或冲回。
2. **数据库只增不改。** 新功能只加新表、新字段或新迁移,不改已有迁移文件,不删字段,不改变旧字段的含义。需要这样做时先停下来问使用者。
3. **单据保存当时的内容。** 单据明细要把品名、单价、汇率、地址等抄进自己的表,不能只引用基础资料。
4. **金额、汇率、数量不经过浮点数。** 数据库用 Decimal,接口用字符串,前端用 `InputNumber stringMode`。每笔保存原币金额、汇率和本位币金额。
5. **每次改动都有操作记录**,和业务数据在同一个事务里写(`writeAudit`)。
6. **并发安全。** 修改必须带 `version`,对不上就返回 `conflict`。新建的 id 由前端生成,重复提交只会建立一条。
7. **权限在后端判断。** 前端隐藏按钮只是方便。数据范围(例如业务员只看自己的客户)写在查询条件里,统一用 `ownerScope`(手写 SQL 用 `ownerScopeSql`)。每个接口都要标明 `@Need`、`@SignedIn` 或 `@Public`,没标的谁都用不了。

## 结构

```
packages/shared   字段校验、权限清单、接口类型,前后端共用。先改这里
apps/api          后端。src/master 基础资料,src/system 公司、用户、角色、记录,src/bom 物料清单,src/sales 询盘、报价、订单、样品、收款和汇总,src/stock 库存,src/purchase 采购和收货,src/shipping 发货和退货,src/production 生产,src/finance 应付、付款、费用、利润和经营概况,src/customs 订舱、报关、单证、进项发票和退税,src/quality 质量反馈,src/inspection 验货,src/auth 登录
apps/web          前端。src/master 基础资料通用页面,src/bom 物料清单,src/sales 询盘、报价、订单、样品、收款、汇总和打印,src/stock、src/purchase、src/shipping、src/production、src/finance、src/customs 对应的模块,src/quality 质量反馈和汇总,src/pages 其他页面,src/i18n.ts 界面文字(后来的模块放在 src/texts,一个模块一个文件)
e2e               在真实浏览器里走完整流程
scripts           升级演练、压力测试,demo-operations.mjs 往演示系统放一年的虚构业务,demo-customs.mjs 接着放订舱、报关和退税的例子,demo-credits.mjs 再放信用证和外箱尺寸,demo-workshop.mjs 最后放验货、计件工资、付款申请和报销
```

- 所有基础资料共用一套流程(`master.service.ts`、`MasterPage.tsx`)。加一种资料:
  `schema.prisma` 加表并写迁移 → `shared/resources.ts` 定义字段 → `api/master/registry.ts` 写特殊规则 → `web/master/pages.tsx` 配置页面 → `i18n.ts` 加文字 → `shell.tsx` 加菜单。
- 业务单据(报价、订单等)流程各不相同,每个模块自己写一个目录,不要塞进基础资料的通用流程。
- 建立第一张业务单据时,在同一事务里调用 `lockBaseCurrency(tx)`(`api/system/company.ts`)。
- 界面统一用 `web/src/ui.tsx` 的组件(PageHead、TitleCell、StatusTag、Person)和 `styles.css` 的 `.panel`、`.form-card`。颜色只在 `theme.ts` 和 `styles.css` 开头定义。左侧模块栏的名称中文最多 4 个字,同一模块的页面排在顶部。
- 打开已有资料先显示只读的资料卡(`RecordView`),点“编辑”才变成表单。列表为空时用 `EmptyList` 说明下一步。产品前面的图标用 `ProductMark`。中文界面文字用全角标点。
- 首页(`HomePage.tsx`)只放真实数据,每一块按权限显示。新业务模块上线后加到 `ENTRIES`,要能搜索的加到 `QuickSearch.tsx`。
- 用户、角色、部门和数据范围的规则在 `docs/access.md`。新模块接入权限的步骤在那份文档最后一节,照着做。
- 临时授权(`TemporaryGrant`)只在登录校验时并进 `actor.permissions`;判断账号是不是敏感时也要算上(`access.ts` 的 `openGrants`)。
- 物料清单的规则在 `docs/bom.md`。加工费只有 `bom.cost` 权限能看,新接口和操作记录都不能漏出去。生产单要抄下当时的用料、工序和加工费,不能只引用 BOM。
- 报价和订单的规则在 `docs/sales.md`。成本、利润和“低于最低利润率”只有 `sales.margin` 权限能看,新接口和操作记录都不能漏出去。已生效的单据由数据库触发器保护,只能走变更。做采购、生产、出货时引用订单明细的 id,并抄下当时的内容。
- 客户协议价(`sales/customer-prices.ts`)登记后不能改,由触发器保护。订单明细可以有自己的交期:要用交期时取 `line.deliveryDate ?? document.deliveryDate`,一张订单最早还没交的用 `follow.ts` 的 `nextDelivery`。
- 每周小结和买过的产品在 `sales/stats.ts`,报价后汇率变差在 `rates.ts` 的 `rateDrops`,资料检查在 `master/gaps.ts`:以后单据多要一项资料,在那里加一条。
- 收款(`SalesReceipt`)登记后不能改,只能作废重录,由触发器保护。已收的钱不占信用额度。汇总页共用的图在 `web/src/stats.tsx`。
- 应收只有一份算法:`sales/receivable.ts`。跟单(`tracking.ts`)、样品领出(`sample-stock.ts`)、业务提成(`commission.ts`)、同期对比(`stats.ts` 的 `compare`)的规则在 `docs/sales.md`。
- 跟单事项(`sales/tasks.ts`)的规则在 `docs/sales.md`,证书和合同(`master/certificates.ts`)在 `docs/phase-1.md`。证书登记后不能改,由触发器保护。
- 询盘(`sales/inquiries.ts`)、样品单(`samples.ts`)、附件(`files.ts`)、标准售价(`prices.ts`)、没成交原因(`loss.ts`)、销售目标(`targets.ts`)、销售汇总(`stats.ts`)的规则都在 `docs/sales.md`。询盘和样品跟客户的数据范围走;还没有客户的询盘看它自己的负责人,移交客户时要一起移交。
- 客户跟进、产品图片、Excel 导入和撞单提醒的规则在 `docs/phase-1.md`,导出在 `docs/access.md`(可导出的列表在 `shared/exports.ts`)。跟进、图片、附件都只增加,由触发器保护。
- 打印单据的抬头、标志和印章用单据上抄下的,产品目录和对账单用公司现在的。
- 从别的页面带内容去新建,用 `navigate(…?open=new, { state })`,例子见 `MasterPage.tsx` 和 `BomDrawer.tsx`;带客户和产品去做报价单或订单用 `SalesStart`(`SalesDrawer.tsx`)。
- 库存的规则在 `docs/stock.md`。库存只由流水决定:所有模块都用 `stock/ledger.ts` 的 `postStock` 过账、`reverseStock` 冲回、`postOnce` 防重复,不要自己改 `StockBalance` 或 `StockValue`。产品有流水后,单位、批次和序列号设置不能再改。成本只有 `stock.cost` 权限能看。标签、扫码和库龄也在这份文档,二维码的内容只在 `shared/scan.ts` 里定,改了以前打的标签就扫不出来。
- 采购、询价比价、收货和缺料在 `docs/purchase.md`,发货在 `docs/shipping.md`,客户退货在 `docs/returns.md`,生产、排程和工时在 `docs/production.md`,计件工资在 `docs/wages.md`,应付、付款、付款申请、员工报销、费用、订单利润、经营概况、利润表、月结检查、供应商对账单和资金流水在 `docs/finance.md`,账户余额、转账、其他收支和银行对账在 `docs/bank.md`。银行账户里的钱只认 `finance/cash.ts` 的 `MOVES`,新的收付款单据要加进去。仓库的页面(收货、配货出库、领料入库)和车间看板(`/board`)不带价格,看板也不显示客户。
- 报销(`finance/claims.ts`)批准时生成费用,由报销单生成的费用只能从报销单作废。利润表和经营概况用同一段 SQL(`finance/income.ts` 的 `INCOME`),改一处两边都变。采购价历史和涨价审批都从 `purchase/progress.ts` 的 `priceHistory`、`lastBasePrices` 取数。
- 订舱、船期、装柜计算、货代账单、报关单、单证跟踪、信用证、进项发票、退税率和出口退税在 `docs/customs.md`。信用证的核对规则只在 `shared/lc.ts`,装柜的算法只在 `shared/loading.ts`,前后端共用。船名、提单号、报关单号只存在发货单上。退税率由使用者录,不要写进代码;政策有变化先查官方文件再改。报价只有能订舱或看费用的人看得到。
- 会影响同一个客户欠款或订单数量的操作(订单、发货、退货、收款、退款)先 `lockCustomer`,一个一个来。锁账日期以前的单据不能再增加或作废(`checkOpenDate`)。
- 单据列表用 `web/src/ListPage.tsx`,打印页用 `PrintFrame`,提交表单用 `useSubmit`。
- 汇总类的查询要按几万行数据考虑:用一条 SQL 算完,不要逐张单据查。数据库连接关掉了 JIT(`api/src/db.ts`),不然小查询会慢几百毫秒。
- 验货(来料、生产、出货前)和 AQL 抽样的规则在 `docs/inspection.md`,抽样表在 `shared/inspection.ts`。
- 质量反馈的规则在 `docs/quality.md`，包括追溯、整改事项和给客户的处理报告（内部内容不能印上去）。状态流程在 `shared/quality.ts` 的 `QUALITY_FLOW`,前后端共用。照片存在数据库里,只按文件内容判断格式。使用者决定先不接 AI,没有要求前不要加。
- 错误只返回代码,文字在 `i18n.ts` 的 `err.*`,中英文都要有。文字的名称不能和别的模块重复,后面的会盖掉前面的(有测试)。

## 数据库迁移

```sh
npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script   # 在 apps/api 下,需要 shadow database
```

生成后逐行检查:部分唯一索引、触发器和 CHECK 是手写在迁移里的,Prisma 不认识,自动生成的 `DROP INDEX` 要去掉。
新权限要用迁移加给相应角色(老板角色是 `*`,不用加)。初始资料也写在迁移里,只执行一次,不会覆盖用户后来的修改。

## 完成一个功能之前

`npm run typecheck`、`npm test`、`npm run build && npm run test:e2e` 全部通过,并为新规则补测试(金额、数量、权限、重复提交、同时修改)。
单元测试共用一个模板数据库,同一时间只能跑一个 `vitest`。
改了库存、发货、退货或收付款的规则,多跑几个种子的随机操作测试:`SEED=数字 STEPS=100 npx vitest run apps/api/test/random.test.ts`。新的过账操作也加进去。
涉及数据库时再跑 `npm run rehearse`。先用中文把业务规则写进 `docs/`,请使用者确认。

## 版本选择

TypeScript 固定在 6(NestJS 12 要求),Prisma 三个包固定在同一个 7.x 版本。升级大版本前先看官方迁移说明并跑完全部测试。
