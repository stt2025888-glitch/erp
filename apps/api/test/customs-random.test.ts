import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { taxOf } from '@erp/shared';
import { customer, product, supplier, useApp, type Json } from './helpers.js';

// 很多人同时乱点:报关、放行、改回、录发票、勾选、作废、做退税申报、到账。
// 单个操作可以被拒绝,但不能出现系统错误;最后报关数量、发票数量不能重复用,金额一分不差。
// 失败时用输出的种子重跑:SEED=数字 STEPS=100 npx vitest run apps/api/test/customs-random.test.ts

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
const SEED = Number(process.env.SEED ?? 20270101);
const [WORKERS, STEPS] = [8, Number(process.env.STEPS ?? 60)];

const randomOf = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const cents = (v: unknown) => BigInt(Math.round(Number(v) * 100)); // 只在测试里核对小金额用

it(`随机操作以后,报关、发票和退税都对得上(种子 ${SEED})`, { timeout: 120_000 }, async () => {
  const ok = async (sent: Promise<{ status: number; body: Json }>) => {
    const res = await sent;
    if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const boss = ctx.boss;
  const meId = (await boss.get('/auth/me')).body.id;
  const term = (await boss.get('/lookups')).body.paymentTerms[0].id;
  await boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7.0913' });
  await boss.make('refund-rates', { hsCode: '9617', nameZh: '保温容器', vatRate: '13', refundRate: '9', effectiveFrom: '2020-01-01' });
  const vendor = await boss.make('suppliers', supplier());
  const buyer = await boss.make('customers', customer(meId, { currencyCode: 'USD', tradeTerm: 'CIF', paymentTermId: term }));
  const goods: Json[] = [];
  for (const nameZh of ['水杯', '杯盖']) goods.push(await boss.make('products', product({ nameZh, hsCode: '9617001900' })));
  const shipments: string[] = [];
  for (const price of ['0.01', '3.17', '7.77']) {
    const orderId = randomUUID();
    await ok(
      boss.post('/sales/orders', {
        id: orderId, customerId: buyer.id, date: today, currencyCode: 'USD', tradeTerm: 'CIF', paymentTermId: term, deliveryDate: today,
        lines: goods.map((p) => ({ id: randomUUID(), productId: p.id, quantity: '90', unitPrice: price })),
      }),
    );
    const order = await ok(boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
    const id = randomUUID();
    await ok(boss.post('/shipments', { id, date: today, customerId: buyer.id, currencyCode: 'USD', tradeTerm: 'CIF', discount: '0.37', lines: order.lines.map((l: Json) => ({ id: randomUUID(), salesLineId: l.id, quantity: '90' })) }));
    await ok(boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
    shipments.push(id);
  }

  const counts: Record<string, [done: number, refused: number]> = {};
  const crashes: string[] = [];
  let serial = 0;

  const worker = async (random: () => number) => {
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
    const upTo = (max: number) => String(1 + Math.floor(random() * max));
    const send = async (name: string, path: string, body: Json, method: 'post' | 'patch' = 'post') => {
      const res = await boss[method](path, body);
      (counts[name] ??= [0, 0])[res.status < 300 ? 0 : 1]++;
      if (res.status >= 500 || (res.status >= 300 && !res.body?.code)) crashes.push(`${name} ${res.status} ${JSON.stringify(res.body)}`);
      return res.status < 300 ? res.body : null;
    };
    const any = async (path: string) => pick((await ok(boss.get(`${path}?pageSize=100`))).items as Json[]);
    const declaration = async () => {
      const row = await any('/declarations');
      return row && ok(boss.get(`/declarations/${row.id}`));
    };
    const linesOf = (start: Json) =>
      start.lines
        .filter((l: Json) => Number(l.available) > 0)
        .map((l: Json) => ({ id: randomUUID(), shipmentLineId: l.shipmentLineId, hsCode: l.hsCode, nameZh: l.nameZh, quantity: random() < 0.4 ? l.available : upTo(Math.min(Number(l.available), 30)) }));
    const actions: Record<string, () => Promise<unknown>> = {
      declare: async () => {
        const shipmentId = pick(shipments)!;
        const start = await ok(boss.get(`/declarations/start/${shipmentId}`));
        const lines = linesOf(start);
        if (lines.length) await send('报关单', '/declarations', { id: randomUUID(), shipmentId, tradeMode: '0110', tradeTerm: 'CIF', exitPort: 'Ningbo', freight: random() < 0.3 ? '0.05' : '', insurance: '', lines });
      },
      editDeclaration: async () => {
        const d = await declaration();
        if (d) await send('改报关单', `/declarations/${d.id}`, { version: d.version, lines: d.lines.map((l: Json) => ({ id: randomUUID(), shipmentLineId: l.shipmentLineId, hsCode: l.hsCode, nameZh: l.nameZh, quantity: upTo(40) })) }, 'patch');
      },
      release: async () => {
        const d = await declaration();
        if (d) await send('放行', `/declarations/${d.id}/action`, { version: d.version, action: 'RELEASE', declarationNo: `9999${String(SEED % 1e6).padStart(6, '0')}${String(++serial).padStart(8, '0')}`, declaredOn: today, exportedOn: today });
      },
      undeclare: async () => {
        const d = await declaration();
        if (d) await send(d.status === 'DRAFT' ? '作废报关单' : '改回报关单', `/declarations/${d.id}/action`, { version: d.version, action: d.status === 'DRAFT' ? 'VOID' : 'REOPEN', note: '随机' });
      },
      invoice: async () => {
        const amount = pick(['0.05', '0.11', '33.33', '1000'])!;
        const taxRate = pick(['13', '3'])!;
        await send('发票', '/tax-invoices', {
          id: randomUUID(), invoiceNo: `27${String(SEED % 1e6).padStart(6, '0')}${String(++serial).padStart(12, '0')}`, kind: 'SPECIAL', date: today, supplierId: vendor.id,
          lines: goods.map((p) => ({ id: randomUUID(), productId: p.id, nameZh: p.nameZh, quantity: upTo(40), amount, taxRate, tax: taxOf(amount, taxRate) })),
        });
      },
      mark: async () => {
        const i = await any('/tax-invoices');
        const usage = pick(['REFUND', 'REFUND', 'REFUND', 'NONE', 'DEDUCT']);
        if (i) await send('勾选', '/tax-invoices/usage', { items: [{ id: i.id, version: i.version }], usage, usageOn: usage === 'NONE' ? null : today });
      },
      voidInvoice: async () => {
        const i = await any('/tax-invoices');
        if (i) await send('作废发票', `/tax-invoices/${i.id}/void`, { version: i.version, reason: '随机' });
      },
      claim: async () => {
        const { lines } = await ok(boss.get('/refund-claims/candidates'));
        const some = (lines as Json[]).filter(() => random() < 0.5).flatMap((l) => l.matches.map((m: Json) => ({ declarationLineId: l.declarationLineId, invoiceLineId: m.invoiceLineId, quantity: random() < 0.5 ? m.quantity : upTo(Number(m.quantity)) })));
        if (some.length) await send('退税申报', '/refund-claims', { id: randomUUID(), period: today.slice(0, 7), batchNo: '1', lines: some });
      },
      claimAct: async () => {
        const c = await any('/refund-claims');
        if (!c) return;
        const action = pick({ DRAFT: ['SUBMIT', 'SUBMIT', 'SUBMIT', 'VOID'], SUBMITTED: ['APPROVE', 'APPROVE', 'REOPEN'], APPROVED: ['REFUND', 'REOPEN'], REFUNDED: ['FILE', 'UNREFUND'] }[c.status as string] ?? ['VOID'])!;
        const done = await send(`退税 ${action}`, `/refund-claims/${c.id}/action`, { version: c.version, action, on: today, note: '随机', place: '柜子', amount: c.refund });
        if (!done && action === 'SUBMIT') await send('重新保存申报', `/refund-claims/${c.id}`, { version: c.version }, 'patch');
      },
    };
    const names = ['declare', 'declare', 'release', 'release', 'release', 'invoice', 'mark', 'mark', 'claim', 'claim', 'claimAct', 'claimAct', 'claimAct', 'editDeclaration', 'undeclare', 'voidInvoice'];
    for (let i = 0; i < STEPS; i++) await actions[pick(names)!]!();
  };
  await Promise.all(Array.from({ length: WORKERS }, (_, n) => worker(randomOf(SEED + n * 7919))));
  // 主要的操作都真的成功过。几个人同时做时可能每次都刚好撞上别人在改,没轮到的就一个人接着做
  // 作废、改回这些少见的在 customs.test.ts 里单独测
  const main = ['发票', '勾选', '报关单', '放行', '退税申报', '退税 SUBMIT', '退税 APPROVE', '退税 REFUND'];
  const missing = () => main.filter((name) => !counts[name]?.[0]);
  for (let round = 1; round <= 10 && missing().length; round++) await worker(randomOf(SEED + round * 104_729));
  if (process.env.VERBOSE) console.log(counts);
  expect(crashes).toEqual([]);
  expect(missing(), JSON.stringify(counts)).toEqual([]);

  // 报关数量和金额不超过发货单;报完的刚好相等
  for (const id of shipments) {
    const shipment = await ctx.db.shipment.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    const declared = await ctx.db.declarationLine.findMany({ where: { declaration: { shipmentId: id, status: { not: 'VOID' } } } });
    for (const l of shipment.lines) {
      const quantity = declared.filter((d) => d.shipmentLineId === l.id).reduce((n, d) => n + Number(d.quantity), 0);
      expect(quantity).toBeLessThanOrEqual(Number(l.quantity));
    }
    const total = cents(shipment.total);
    expect(declared.reduce((n, d) => n + cents(d.amount), 0n) <= total).toBe(true);
    const live = await ctx.db.customsDeclaration.findMany({ where: { shipmentId: id, status: { not: 'VOID' } }, include: { lines: true } });
    for (const d of live) {
      expect(d.lines.reduce((n, l) => n + cents(l.amount), 0n)).toBe(cents(d.total));
      expect(d.lines.reduce((n, l) => n + cents(l.fob), 0n)).toBe(cents(d.fob));
      if (d.status === 'RELEASED') expect(d.lines.reduce((n, l) => n + cents(l.fobBase), 0n)).toBe(cents(d.fobBase));
    }
    // 发货单上的报关单号跟有效的报关单一致
    const numbers = live.filter((d) => d.status !== 'DRAFT').sort((a, b) => a.code.localeCompare(b.code)).map((d) => d.declarationNo).join(' ');
    expect(shipment.customsNo).toBe(numbers.slice(0, 100).trim());
  }
  // 报关明细和发票明细都没有重复用;用完的发票,计税依据加起来刚好等于发票金额
  const used = await ctx.db.refundClaimLine.findMany({ where: { claim: { status: { not: 'VOID' } } }, include: { claim: true } });
  const declaredLines = await ctx.db.declarationLine.findMany({ include: { declaration: true } });
  const invoiceLines = await ctx.db.taxInvoiceLine.findMany({ include: { invoice: true } });
  const groups = (key: 'declarationLineId' | 'invoiceLineId') => [...new Set(used.map((u) => u[key]!))].map((id) => used.filter((u) => u[key] === id));
  for (const rows of groups('declarationLineId')) {
    const line = declaredLines.find((l) => l.id === rows[0]!.declarationLineId)!;
    expect(rows.reduce((n, r) => n + Number(r.quantity), 0)).toBeLessThanOrEqual(Number(line.quantity));
    expect(line.declaration.status).toBe('RELEASED');
  }
  for (const rows of groups('invoiceLineId')) {
    const line = invoiceLines.find((l) => l.id === rows[0]!.invoiceLineId)!;
    const [quantity, base] = [rows.reduce((n, r) => n + Number(r.quantity), 0), rows.reduce((n, r) => n + cents(r.base), 0n)];
    expect(quantity).toBeLessThanOrEqual(Number(line.quantity));
    expect(base <= cents(line.amount)).toBe(true);
    // 都登记申报了的才是重新算过的
    if (quantity === Number(line.quantity) && rows.every((r) => r.claim.status !== 'DRAFT')) expect(base).toBe(cents(line.amount));
    expect(line.invoice.status).toBe('VALID');
    expect(line.invoice.usage).not.toBe('DEDUCT');
    if (rows.some((r) => r.claim.status !== 'DRAFT')) expect(line.invoice.usage).toBe('REFUND');
  }
  for (const c of await ctx.db.refundClaim.findMany({ include: { lines: true } })) {
    expect(c.lines.reduce((n, l) => n + cents(l.amount), 0n)).toBe(cents(c.refund));
    expect(c.lines.reduce((n, l) => n + cents(l.base), 0n)).toBe(cents(c.base));
  }
});
