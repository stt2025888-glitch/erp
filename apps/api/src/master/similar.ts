import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { id as idField } from '@erp/shared';
import { z } from 'zod';
import type { Actor } from '../audit.js';
import { CurrentActor, Need } from '../auth/auth.guard.js';
import { ownerScope } from '../auth/scope.js';
import { Db } from '../db.js';
import { parse } from '../errors.js';

// 新建客户时查有没有同事已经在跟。只提醒,不拦。规则见 docs/phase-1.md

const LEGAL = new Set(
  'gmbh ltd limited co company inc incorporated corp corporation llc llp sa srl spa bv nv ag kg plc pty pvt sarl sas oy ab as aps the and'.split(' '),
);
/** 很多人共用的邮箱,域名一样不代表是同一家公司 */
const PUBLIC_MAIL = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com yahoo.co.uk ymail.com icloud.com me.com aol.com proton.me protonmail.com gmx.de gmx.net web.de mail.ru yandex.ru yandex.com qq.com foxmail.com 163.com 126.com sina.com sohu.com'.split(' '),
);

/** Nordwind Handels GmbH 和 NORDWIND HANDELS 算同一个名字 */
export function plainName(name: string) {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\./g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !LEGAL.has(w));
  return words.join('').replace(/(股份)?有限(责任)?公司$/, '');
}
export function site(url: string) {
  return url.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/?#:].*$/, '');
}
export function companyMail(email: string) {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  return PUBLIC_MAIL.has(domain) ? '' : domain;
}

const query = z.object({
  id: idField().optional(),
  name: z.string().max(200).default(''),
  website: z.string().max(200).default(''),
  /** 联系人的邮箱,逗号分开 */
  emails: z.string().max(4000).default(''),
});

@Injectable()
export class SimilarCustomersService {
  constructor(private readonly db: Db) {}

  async find(actor: Actor, input: unknown) {
    const { id, name, website, emails } = parse(query, input);
    const mails = emails.toLowerCase().split(',').map((m) => m.trim()).filter((m) => m.includes('@'));
    const own = { name: plainName(name), sites: [site(website), ...mails.map(companyMail)].filter((s) => s.includes('.')) };
    if (own.name.length < 3 && own.sites.length === 0 && mails.length === 0) return [];
    const [customers, visible] = await Promise.all([
      this.db.customer.findMany({
        where: { id: { not: id } },
        select: { id: true, name: true, website: true, contacts: true, active: true, owner: { select: { name: true } } },
        orderBy: { code: 'asc' },
      }),
      this.db.customer.findMany({ where: ownerScope(actor, 'customer'), select: { id: true } }),
    ]);
    const mine = new Set(visible.map((c) => c.id));
    return customers
      .flatMap((c) => {
        const theirs = (c.contacts as { email?: string }[]).map((x) => (x.email ?? '').toLowerCase()).filter(Boolean);
        const sites = [site(c.website), ...theirs.map(companyMail)].filter(Boolean);
        const by =
          own.name.length >= 3 && plainName(c.name) === own.name
            ? 'name'
            : theirs.some((m) => mails.includes(m))
              ? 'email'
              : sites.some((s) => own.sites.includes(s))
                ? 'site'
                : null;
        if (!by) return [];
        // 看不到的客户只说是谁在负责,不说是哪一家
        return [{ by, owner: c.owner.name, active: c.active, customer: mine.has(c.id) ? { id: c.id, name: c.name } : null }];
      })
      .slice(0, 5);
  }
}

@Controller('similar-customers')
export class SimilarCustomersController {
  constructor(private readonly similar: SimilarCustomersService) {}

  @Need('customer.edit')
  @Get()
  find(@CurrentActor() actor: Actor, @Query() input: unknown) {
    return this.similar.find(actor, input);
  }
}
