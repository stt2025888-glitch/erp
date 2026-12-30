import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { RESOURCES, type ResourceKey } from '@erp/shared';
import type { Actor } from '../audit.js';
import { CurrentActor, SignedIn } from '../auth/auth.guard.js';
import { notFound } from '../errors.js';
import { MasterService } from './master.service.js';
import type { Row } from './registry.js';

const resourceKey = (name: string): ResourceKey => {
  if (!Object.hasOwn(RESOURCES, name)) throw notFound();
  return name as ResourceKey;
};

/** 基础资料接口:/api/master/customers、/api/master/products …… 权限在 MasterService 里按资料检查 */
@Controller('master/:resource')
@SignedIn()
export class MasterController {
  constructor(private readonly master: MasterService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Param('resource') name: string, @Query() query: Row) {
    return this.master.list(resourceKey(name), actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Param('resource') name: string, @Body() body: unknown) {
    return this.master.create(resourceKey(name), actor, body);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('resource') name: string, @Param('id') id: string) {
    return this.master.get(resourceKey(name), actor, id);
  }

  @Get(':id/history')
  history(@CurrentActor() actor: Actor, @Param('resource') name: string, @Param('id') id: string) {
    return this.master.history(resourceKey(name), actor, id);
  }

  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('resource') name: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.master.update(resourceKey(name), actor, id, body);
  }

  @Post(':id/active')
  @HttpCode(200)
  setActive(
    @CurrentActor() actor: Actor,
    @Param('resource') name: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.master.setActive(resourceKey(name), actor, id, body);
  }
}
