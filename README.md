# 外贸 ERP

React + Vite + Ant Design(前端)、NestJS + Prisma + PostgreSQL(后端),全部用 TypeScript。
开发规则见 [CLAUDE.md](CLAUDE.md),业务规则见 [第一阶段](docs/phase-1.md)、[物料清单](docs/bom.md)、[报价和销售订单](docs/sales.md)、[订舱、报关和出口退税](docs/customs.md) 和 [客户质量反馈](docs/quality.md)。

## 试用

需要 Docker。

```sh
cp .env.example .env      # 填写 DB_PASSWORD
docker compose up --build
```

打开 http://localhost:3000 ,第一次会要求设定公司、本位币和老板账号。
**设定完成前不要让外人访问到这个地址**,因为最先打开的人可以建立老板账号。

不用 Docker 直接运行时,设 `HOST=127.0.0.1` 可以只让本机打开。

## 开发

需要 Node 22 和 PostgreSQL 16。

```sh
npm ci
export DATABASE_URL=postgresql://erp:erp@localhost:5432/erp
npm run build && npm run db:migrate
npm run dev               # 前端 http://localhost:5173,后端 3000
```

| 命令 | 作用 |
|---|---|
| `npm run typecheck` | 类型检查 |
| `npm test` | 规则和接口测试。用 `TEST_DATABASE_URL`(默认本机 erp/erp)建立临时数据库 |
| `npm run build && npm run test:e2e` | 在真实浏览器里走完整流程。已装 Chrome 时可设 `CHROME_PATH` |
| `npm run test:load` | 模拟 100 人同时使用,只能对测试环境执行 |
| `npm run rehearse` | 升级演练:在数据副本上执行迁移,核对旧数据没有变化 |
