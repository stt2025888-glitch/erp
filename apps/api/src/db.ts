import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from './config.js';
import { PrismaClient, type Prisma } from './generated/prisma/client.js';

@Injectable()
export class Db extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl, max: 20 }) });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

export type Tx = Prisma.TransactionClient;

/** 账号、角色和部门的改动逐个执行。否则两个老板同时互相停用,会一个都不剩 */
export const lockAccess = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(2)`;
