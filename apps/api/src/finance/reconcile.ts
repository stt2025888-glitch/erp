import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { bankIgnoreSchema, bankImportSchema, bankMatchSchema, id as idField, type MoveKind } from '@erp/shared';
import { z } from 'zod';
import { writeAudit, type Actor } from '../audit.js';
import { Db, type Tx } from '../db.js';
import { D, dayOf, sum, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, notFound, parse } from '../errors.js';
import { Prisma, type BankEntry } from '../generated/prisma/client.js';
import { addEntry } from './bank-entry.js';
import { MOVES, type Move } from './cash.js';

// 银行流水对账。规则见 docs/bank.md

/** 自动对账时,账上的日期和银行的日期最多差几天 */
const NEAR_DAYS = 10;
/** 提示可能是哪一笔时放宽到几天 */
const HINT_DAYS = 45;
const DAY = 86_400_000;
const accountQuery = z.object({ accountId: idField() });
const linesQuery = accountQuery.extend({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).default(''),
  status: z.enum(['OPEN', 'MATCHED', 'IGNORED', 'all']).default('OPEN'),
});
const movesQuery = accountQuery.extend({ q: z.string().trim().max(100).default('') });

type State = 'OPEN' | 'MATCHED' | 'IGNORED';
interface Line {
  id: string;
  accountId: string;
  date: Date;
  amount: D;
  balance: D | null;
  party: string;
  reference: string;
  remark: string;
  ignoredReason: string;
  ignoredByName: string;
  state: State;
}
interface OpenMove extends Move {
  bankAccountId: string;
}

/**
 * 流水和它的状态。期初余额那天和以前的不用对。
 * 对上的几笔加起来要正好等于流水的金额才算对上:其中一笔后来作废了,这一行自动变回没对上。
 */
const LINES = Prisma.sql`
  SELECT l.id, l."accountId", l."importId", l.position, l.date, l.amount, l.balance, l.party, l.reference, l.remark, l."ignoredReason", l."ignoredByName",
    CASE WHEN l."ignoredReason" <> '' THEN 'IGNORED' WHEN x.matched = l.amount THEN 'MATCHED' ELSE 'OPEN' END AS state
  FROM "BankLine" l
  LEFT JOIN "BankEntry" o ON o."accountId" = l."accountId" AND o.kind = 'OPENING' AND o.status = 'VALID'
  LEFT JOIN (
    SELECT b."lineId", sum(m.amount) AS matched
    FROM "BankMatch" b JOIN "BankLine" k ON k.id = b."lineId" JOIN (${MOVES}) m ON m.kind = b."moveKind" AND m.id = b."moveId" AND m."bankAccountId" = k."accountId"
    WHERE b.active GROUP BY 1
  ) x ON x."lineId" = l.id
  WHERE l.active AND (o.date IS NULL OR l.date > o.date)`;

/** 账里还没对上流水的,只看期初余额以后、币种和账户一样的 */
const OPEN_MOVES = Prisma.sql`
  SELECT m.* FROM (${MOVES}) m JOIN "CompanyBankAccount" a ON a.id = m."bankAccountId" AND a."currencyCode" = m."currencyCode"
  LEFT JOIN "BankEntry" o ON o."accountId" = a.id AND o.kind = 'OPENING' AND o.status = 'VALID'
  WHERE (o.date IS NULL OR m.date > o.date)
    AND NOT EXISTS (SELECT 1 FROM "BankMatch" b JOIN (${LINES}) l ON l.id = b."lineId" AND l.state = 'MATCHED' WHERE b.active AND b."moveKind" = m.kind AND b."moveId" = m.id)`;

const viewMove = (m: Move) => ({ kind: m.kind, type: m.type, id: m.id, date: dayOf(m.date), code: m.code, targetId: m.targetId, party: m.party, reference: m.reference, amount: new D(m.amount).toFixed(), currencyCode: m.currencyCode });
const key = (m: { kind: string; id: string }) => `${m.kind} ${m.id}`;
const plain = (v: string) => v.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');

@Injectable()
export class ReconcileService {
  constructor(private readonly db: Db) {}

  /** 每个账户的流水导入到哪天、银行余额多少、两边各有几笔没对上 */
  async states() {
    const rows = await this.db.$queryRaw<
      { accountId: string; firstOn: Date; lastOn: Date; openLines: number; openAmount: D; lines: D; balance: D | null; balanceOn: Date | null; opening: D | null; openMoves: number; movesAmount: D }[]
    >`
      WITH line AS MATERIALIZED (${LINES}), bounds AS (
        SELECT "accountId", min(date) AS "firstOn", max(date) AS "lastOn", count(*) FILTER (WHERE state = 'OPEN')::int AS "openLines",
          COALESCE(sum(amount) FILTER (WHERE state = 'OPEN'), 0) AS "openAmount", sum(amount) AS lines
        FROM line GROUP BY 1
      )
      SELECT b.*, s.balance, s.date AS "balanceOn", o.amount AS opening, COALESCE(m.count, 0)::int AS "openMoves", COALESCE(m.amount, 0) AS "movesAmount"
      FROM bounds b
      LEFT JOIN "BankEntry" o ON o."accountId" = b."accountId" AND o.kind = 'OPENING' AND o.status = 'VALID'
      LEFT JOIN LATERAL (
        SELECT l.balance, l.date FROM line l JOIN "BankImport" i ON i.id = l."importId"
        WHERE l."accountId" = b."accountId" AND l.balance IS NOT NULL ORDER BY l.date DESC, i."createdAt" DESC, l.position DESC LIMIT 1
      ) s ON true
      LEFT JOIN (
        SELECT m."bankAccountId", count(*) AS count, sum(m.amount) AS amount FROM (${OPEN_MOVES}) m JOIN bounds b ON b."accountId" = m."bankAccountId" AND m.date BETWEEN b."firstOn" AND b."lastOn" GROUP BY 1
      ) m ON m."bankAccountId" = b."accountId"`;
    return new Map(
      rows.map((r) => [
        r.accountId,
        {
          firstOn: dayOf(r.firstOn),
          lastOn: dayOf(r.lastOn),
          openLines: r.openLines,
          openAmount: new D(r.openAmount).toFixed(),
          openMoves: r.openMoves,
          movesAmount: new D(r.movesAmount).toFixed(),
          balance: r.balance === null ? null : new D(r.balance).toFixed(),
          balanceOn: dayOf(r.balanceOn),
          /** 期初加上全部流水应该等于银行的余额。不等说明流水中间缺了几天,或者期初不对 */
          gap: r.balance === null || r.opening === null || dayOf(r.balanceOn) !== dayOf(r.lastOn) ? null : new D(r.balance).minus(r.opening).minus(r.lines).toFixed(),
        },
      ]),
    );
  }

  async lines(query: unknown) {
    const { accountId, page, pageSize, q, status } = parse(linesQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const from = Prisma.sql`(${LINES}) l WHERE l."accountId" = ${accountId}::uuid
      ${status === 'all' ? Prisma.empty : Prisma.sql`AND l.state = ${status}`}
      ${q ? Prisma.sql`AND (l.party ILIKE ${like} OR l.reference ILIKE ${like} OR l.remark ILIKE ${like} OR trim_scale(abs(l.amount))::text = ${q.replace(/[,，-]/g, '')})` : Prisma.empty}`;
    const [rows, [count]] = await Promise.all([
      this.db.$queryRaw<Line[]>`SELECT l.* FROM ${from} ORDER BY l.date DESC, l."importId", l.position DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM ${from}`,
    ]);
    const matched = rows.filter((r) => r.state === 'MATCHED').map((r) => r.id);
    const open = rows.filter((r) => r.state === 'OPEN');
    const [moves, hints] = await Promise.all([
      matched.length
        ? this.db.$queryRaw<(Move & { lineId: string; auto: boolean; by: string })[]>`
            SELECT b."lineId", b.auto, b."createdByName" AS by, m.* FROM "BankMatch" b JOIN (${MOVES}) m ON m.kind = b."moveKind" AND m.id = b."moveId"
            WHERE b.active AND b."lineId" = ANY(${matched}::uuid[]) ORDER BY m.date, m.code`
        : [],
      open.length
        ? this.db.$queryRaw<OpenMove[]>`SELECT m.* FROM (${OPEN_MOVES}) m WHERE m."bankAccountId" = ${accountId}::uuid AND m.amount = ANY(${open.map((r) => r.amount.toFixed())}::numeric[])`
        : [],
    ]);
    return {
      items: rows.map((r) => ({
        ...r,
        date: dayOf(r.date),
        amount: r.amount.toFixed(),
        balance: r.balance?.toFixed() ?? null,
        moves: moves.filter((m) => m.lineId === r.id).map((m) => ({ ...viewMove(m), auto: m.auto, by: m.by })),
        hints:
          r.state === 'OPEN'
            ? hints
                .filter((m) => m.amount.equals(r.amount) && Math.abs(m.date.getTime() - r.date.getTime()) <= HINT_DAYS * DAY)
                .sort((a, b) => Math.abs(a.date.getTime() - r.date.getTime()) - Math.abs(b.date.getTime() - r.date.getTime()))
                .slice(0, 3)
                .map(viewMove)
            : [],
      })),
      total: count!.total,
    };
  }

  /** 可以用来对账的:这个账户里还没对上的 */
  async openMoves(query: unknown) {
    const { accountId, q } = parse(movesQuery, query);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await this.db.$queryRaw<OpenMove[]>`
      SELECT m.* FROM (${OPEN_MOVES}) m WHERE m."bankAccountId" = ${accountId}::uuid
        ${q ? Prisma.sql`AND (m.code ILIKE ${like} OR m.party ILIKE ${like} OR m.reference ILIKE ${like} OR trim_scale(abs(m.amount))::text = ${q.replace(/[,，-]/g, '')})` : Prisma.empty}
      ORDER BY m.date DESC, m."createdAt" DESC LIMIT 200`;
    return rows.map(viewMove);
  }

  async imports(query: unknown) {
    const { accountId } = parse(accountQuery, query);
    return this.db.bankImport.findMany({ where: { accountId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  // ───────────── 导入 ─────────────

  async import(actor: Actor, body: unknown) {
    const input = parse(bankImportSchema, body);
    return this.db.$transaction(
      async (tx) => {
        const account = await this.lock(tx, input.accountId);
        const before = await tx.bankImport.findUnique({ where: { id: input.id } });
        if (before && before.createdById !== actor.id) throw conflict();
        if (before) return { added: before.added, skipped: before.skipped, early: 0, matched: 0 };
        const opening = await tx.bankEntry.findFirst({ where: { accountId: account.id, kind: 'OPENING', status: 'VALID' } });
        const openedOn = opening && dayOf(opening.date)!;
        const seen = new Map<string, number>();
        const all = input.lines.map((l, position) => {
          const content = [l.date, new D(l.amount).toFixed(), l.balance && new D(l.balance).toFixed(), l.party, l.reference, l.remark].join('\u0001');
          const nth = (seen.get(content) ?? 0) + 1;
          seen.set(content, nth);
          return { ...l, position, fingerprint: createHash('sha256').update(`${content}\u0001${nth}`).digest('hex') };
        });
        const late = all.filter((l) => !openedOn || l.date > openedOn);
        const known = new Set((await tx.bankLine.findMany({ where: { accountId: account.id, active: true, fingerprint: { in: late.map((l) => l.fingerprint) } }, select: { fingerprint: true } })).map((l) => l.fingerprint));
        const fresh = late.filter((l) => !known.has(l.fingerprint));
        const result = { added: fresh.length, skipped: known.size, early: all.length - late.length, matched: 0 };
        if (fresh.length === 0) return result;
        await tx.bankImport.create({ data: { id: input.id, accountId: account.id, fileName: input.fileName, added: fresh.length, skipped: all.length - fresh.length, createdById: actor.id, createdByName: actor.name } });
        await tx.bankLine.createMany({ data: fresh.map((l) => ({ ...l, date: toDate(l.date), importId: input.id, accountId: account.id })) });
        result.matched = await this.autoMatch(tx, actor, account.id);
        await writeAudit(tx, actor, {
          entity: 'bank-lines', entityId: account.id, label: account.label, action: 'BANK_IMPORT',
          changes: { ...(input.fileName && { fileName: [null, input.fileName] }), statementLines: [null, result.added], ...(result.matched && { autoMatched: [null, result.matched] }) },
        });
        return result;
      },
      { timeout: 60_000 },
    );
  }

  /** 导错了整批作废,已经对上的一起取消。再导入正确的就行 */
  async voidImport(actor: Actor, id: string) {
    if (!idField().safeParse(id).success) throw notFound();
    await this.db.$transaction(async (tx) => {
      const found = await tx.bankImport.findUnique({ where: { id } });
      if (!found) throw notFound();
      const account = await this.lock(tx, found.accountId);
      const { count } = await tx.bankImport.updateMany({ where: { id, status: 'VALID' }, data: { status: 'VOID', voidedByName: actor.name, voidedAt: new Date() } });
      if (count === 0) throw new AppError(422, 'salesStatus');
      await this.undo(tx, actor, { line: { importId: id } });
      await tx.bankLine.updateMany({ where: { importId: id, active: true }, data: { active: false } });
      await writeAudit(tx, actor, { entity: 'bank-lines', entityId: account.id, label: account.label, action: 'BANK_VOID_IMPORT', changes: { fileName: [found.fileName || null, null], statementLines: [found.added, null] } });
    });
    return { ok: true };
  }

  // ───────────── 对账 ─────────────

  auto(actor: Actor, accountId: string) {
    if (!idField().safeParse(accountId).success) throw notFound();
    return this.db.$transaction(async (tx) => {
      const account = await this.lock(tx, accountId);
      const matched = await this.autoMatch(tx, actor, accountId);
      if (matched) await writeAudit(tx, actor, { entity: 'bank-lines', entityId: accountId, label: account.label, action: 'BANK_MATCH', changes: { autoMatched: [null, matched] } });
      return { matched };
    });
  }

  /**
   * 只对有把握的:金额一样、日期差不超过 10 天,而且两边都只有对方一个可能。
   * 有几个可能时,先看参考号出现在流水里的,再看同一天的;还是分不清就留给人。
   */
  private async autoMatch(tx: Tx, actor: Actor, accountId: string) {
    const lines = await tx.$queryRaw<Line[]>`SELECT l.* FROM (${LINES}) l WHERE l."accountId" = ${accountId}::uuid AND l.state = 'OPEN'`;
    if (lines.length === 0) return 0;
    const moves = await tx.$queryRaw<OpenMove[]>`SELECT m.* FROM (${OPEN_MOVES}) m WHERE m."bankAccountId" = ${accountId}::uuid`;
    const byAmount = new Map<string, OpenMove[]>();
    for (const m of moves) byAmount.set(m.amount.toFixed(), [...(byAmount.get(m.amount.toFixed()) ?? []), m]);
    const pairs = lines.flatMap((line) => {
      const text = plain(`${line.reference}${line.remark}${line.party}`);
      return (byAmount.get(line.amount.toFixed()) ?? [])
        .filter((m) => Math.abs(m.date.getTime() - line.date.getTime()) <= NEAR_DAYS * DAY)
        .map((move) => ({ line, move, named: plain(move.reference).length >= 4 && text.includes(plain(move.reference)) }));
    });
    const found: typeof pairs = [];
    const used = new Set<string>();
    for (const candidates of [pairs.filter((p) => p.named), pairs.filter((p) => p.line.date.getTime() === p.move.date.getTime()), pairs]) {
      const free = candidates.filter((p) => !used.has(p.line.id) && !used.has(key(p.move)));
      const count = new Map<string, number>();
      for (const p of free) for (const k of [p.line.id, key(p.move)]) count.set(k, (count.get(k) ?? 0) + 1);
      for (const p of free) {
        if (count.get(p.line.id) !== 1 || count.get(key(p.move)) !== 1) continue;
        found.push(p);
        used.add(p.line.id).add(key(p.move));
      }
    }
    if (found.length === 0) return 0;
    await this.clear(tx, actor, found.map((p) => p.line.id), found.map((p) => p.move));
    await tx.bankMatch.createMany({ data: found.map((p) => ({ lineId: p.line.id, moveKind: p.move.kind, moveId: p.move.id, auto: true, createdByName: actor.name })) });
    return found.length;
  }

  async match(actor: Actor, lineId: string, body: unknown) {
    const { moves, feeId } = parse(bankMatchSchema, body);
    await this.db.$transaction(async (tx) => {
      const { line, label } = await this.openLine(tx, lineId);
      await this.link(tx, actor, line, label, moves, feeId);
    });
    return { ok: true };
  }

  /** 从流水登记的其他收支,登记好直接对上 */
  async matchOne(tx: Tx, actor: Actor, lineId: string, entry: BankEntry) {
    const { line, label } = await this.openLine(tx, lineId);
    await this.link(tx, actor, line, label, [{ kind: entry.toAccountId === line.accountId ? 'TRANSFER_IN' : 'ENTRY', id: entry.id }], null);
  }

  private async link(tx: Tx, actor: Actor, line: Line, label: string, wanted: { kind: MoveKind; id: string }[], feeId: string | null) {
    const open = async (list: { kind: MoveKind; id: string }[]) => {
      const rows = await tx.$queryRaw<OpenMove[]>`SELECT m.* FROM (${OPEN_MOVES}) m WHERE m."bankAccountId" = ${line.accountId}::uuid AND m.id = ANY(${list.map((m) => m.id)}::uuid[])`;
      return rows.filter((m) => list.some((w) => key(w) === key(m)));
    };
    let moves = await open(wanted);
    if (moves.length !== new Set(wanted.map(key)).size) throw fieldError('moves', 'bankMoveTaken');
    const difference = line.amount.minus(sum(moves.map((m) => m.amount)));
    if (!difference.isZero()) {
      if (!feeId || !difference.isNegative()) throw fieldError('moves', 'bankNotEqual');
      await addEntry(tx, actor, feeId, { kind: 'OUT', type: 'BANK_FEE', date: dayOf(line.date), accountId: line.accountId, amount: difference.negated().toFixed(), reference: line.reference.slice(0, 100), remark: moves.map((m) => m.code).join(', ').slice(0, 500) });
      moves = [...moves, ...(await open([{ kind: 'ENTRY', id: feeId }]))];
    }
    await this.clear(tx, actor, [line.id], moves);
    await tx.bankMatch.createMany({ data: moves.map((m) => ({ lineId: line.id, moveKind: m.kind, moveId: m.id, createdByName: actor.name })) });
    await writeAudit(tx, actor, { entity: 'bank-lines', entityId: line.accountId, label, action: 'BANK_MATCH', changes: { matchedTo: [null, moves.map((m) => m.code)] } });
  }

  async unmatch(actor: Actor, lineId: string) {
    await this.db.$transaction(async (tx) => {
      const { line, label } = await this.line(tx, lineId);
      if (line.state !== 'MATCHED') throw new AppError(422, 'bankLineOpen');
      const moves = await tx.$queryRaw<Move[]>`SELECT m.* FROM "BankMatch" b JOIN (${MOVES}) m ON m.kind = b."moveKind" AND m.id = b."moveId" WHERE b.active AND b."lineId" = ${lineId}::uuid`;
      await this.undo(tx, actor, { lineId });
      await writeAudit(tx, actor, { entity: 'bank-lines', entityId: line.accountId, label, action: 'BANK_UNMATCH', changes: { matchedTo: [moves.map((m) => m.code), null] } });
    });
    return { ok: true };
  }

  async ignore(actor: Actor, lineId: string, body: unknown) {
    const { reason } = parse(bankIgnoreSchema, body);
    await this.db.$transaction(async (tx) => {
      const { line, label } = await this.openLine(tx, lineId);
      await this.undo(tx, actor, { lineId });
      await tx.bankLine.update({ where: { id: lineId }, data: { ignoredReason: reason, ignoredByName: actor.name } });
      await writeAudit(tx, actor, { entity: 'bank-lines', entityId: line.accountId, label, action: 'BANK_IGNORE', changes: { reason: [null, reason] } });
    });
    return { ok: true };
  }

  async restore(actor: Actor, lineId: string) {
    await this.db.$transaction(async (tx) => {
      const { line, label } = await this.line(tx, lineId);
      if (line.state !== 'IGNORED') throw new AppError(422, 'bankLineOpen');
      await tx.bankLine.update({ where: { id: lineId }, data: { ignoredReason: '', ignoredByName: '' } });
      await writeAudit(tx, actor, { entity: 'bank-lines', entityId: line.accountId, label, action: 'BANK_RESTORE', changes: { reason: [line.ignoredReason, null] } });
    });
    return { ok: true };
  }

  // ───────────── 共用 ─────────────

  /** 同一个账户的导入和对账一个一个来 */
  private async lock(tx: Tx, accountId: string) {
    const [row] = await tx.$queryRaw<{ id: string; code: string; bankName: string }[]>`SELECT id, code, "bankName" FROM "CompanyBankAccount" WHERE id = ${accountId}::uuid FOR NO KEY UPDATE`;
    if (!row) throw fieldError('accountId', 'reference');
    return { ...row, label: `${row.code} ${row.bankName}` };
  }

  private async line(tx: Tx, lineId: string) {
    if (!idField().safeParse(lineId).success) throw notFound();
    const found = await tx.bankLine.findUnique({ where: { id: lineId } });
    if (!found) throw notFound();
    const account = await this.lock(tx, found.accountId);
    const [line] = await tx.$queryRaw<Line[]>`SELECT l.* FROM (${LINES}) l WHERE l.id = ${lineId}::uuid`;
    if (!line) throw notFound();
    return { line, label: `${account.label} ${dayOf(line.date)} ${line.amount.toFixed()}` };
  }

  private async openLine(tx: Tx, lineId: string) {
    const found = await this.line(tx, lineId);
    if (found.line.state !== 'OPEN') throw new AppError(422, 'bankLineDone');
    return found;
  }

  /** 有一笔作废后留下的旧对应先取消,这一行和这几笔才能重新对 */
  private async clear(tx: Tx, actor: Actor, lineIds: string[], moves: { kind: string; id: string }[]) {
    await this.undo(tx, actor, { OR: [{ lineId: { in: lineIds } }, ...moves.map((m) => ({ moveKind: m.kind, moveId: m.id }))] });
  }

  private undo(tx: Tx, actor: Actor, where: Prisma.BankMatchWhereInput) {
    return tx.bankMatch.updateMany({ where: { ...where, active: true }, data: { active: false, undoneByName: actor.name, undoneAt: new Date() } });
  }
}
