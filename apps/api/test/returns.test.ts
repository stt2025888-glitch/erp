import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { customer, product, useApp, type Client, type Json } from './helpers.js';

const ctx = useApp();
const today = new Date().toISOString().slice(0, 10);
let clerk: Client;
let keeper: Client;
let finance: Client;
let shelf: string;
let term: string;
let meId: string;

const ok = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const failed = async (sent: Promise<{ status: number; body: Json }>) => {
  const res = await sent;
  return res.body?.fields?.[0] ?? res.body?.code ?? res.status;
};

/** 做好一张已出货的订单:quantity 个,单价 10 USD,汇率 7,成本每个 30 */
async function shipped(quantity: string, extra: Json = {}, lots: Json[] = [{ quantity }], owner = meId) {
  const p = await ctx.boss.make('products', product(extra));
  const c = await ctx.boss.make('customers', customer(owner, { currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term }));
  await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '期初', lines: lots.map((l) => ({ productId: p.id, locationId: shelf, unitCost: '30', ...l })) }));
  const orderId = randomUUID();
  const lineId = randomUUID();
  await ok(
    ctx.boss.post('/sales/orders', {
      id: orderId, customerId: c.id, date: today, currencyCode: 'USD', tradeTerm: 'FOB', paymentTermId: term, deliveryDate: today,
      lines: [{ id: lineId, productId: p.id, quantity, unitPrice: '10' }],
    }),
  );
  await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: 1, action: 'SUBMIT' }));
  const s = await ship({ customerId: c.id, lineId, quantity, lots });
  return { product: p, customer: c, orderId, lineId, shipment: s };
}
async function ship({ customerId, lineId, quantity, lots }: { customerId: string; lineId: string; quantity: string; lots: Json[] }) {
  const id = randomUUID();
  const s = await ok(
    ctx.boss.post('/shipments', { id, date: today, customerId, currencyCode: 'USD', tradeTerm: 'FOB', lines: [{ id: randomUUID(), salesLineId: lineId, quantity }] }),
  );
  await ok(ctx.boss.post(`/shipments/${id}/status`, { version: 1, action: 'READY' }));
  await ok(keeper.post(`/deliveries/${id}/ship`, { id: randomUUID(), date: today, lines: lots.map((l) => ({ lineId: s.lines[0].id, locationId: shelf, ...l })) }));
  return s;
}
const draft = (s: Json, quantity: string, extra: Json = {}, credit = '0'): Json => ({
  id: randomUUID(), date: today, shipmentId: s.id, goodsBack: true, replace: false, reason: '杯口有裂纹',
  lines: [{ id: randomUUID(), shipmentLineId: s.lines[0].id, quantity, credit }], ...extra,
});
const act = async (id: string, action: string, client = finance, note = '') =>
  client.post(`/customer-returns/${id}/status`, { version: (await ctx.boss.get(`/customer-returns/${id}`)).body.version, action, note });
const receive = (r: Json, lines: Json[], extra: Json = {}) =>
  keeper.post(`/return-receiving/${r.id}/receive`, { id: randomUUID(), date: today, lines: lines.map((l) => ({ lineId: r.lines[0].id, locationId: shelf, ...l })), ...extra });
const profitOf = async (orderId: string) => {
  const { code } = (await ctx.boss.get(`/sales/orders/${orderId}`)).body;
  return (await ctx.boss.get(`/finance/order-profit?q=${code}`)).body.items[0];
};
const owedOf = async (orderId: string) => (await ctx.boss.get(`/sales-receipts/order/${orderId}`)).body;
const progressOf = async (orderId: string) => (await ctx.boss.get(`/stock/orders/${orderId}`)).body.lines[0];

beforeAll(async () => {
  [clerk, keeper, finance] = [await ctx.as('SHIPPING'), await ctx.as('WAREHOUSE'), await ctx.as('FINANCE')];
  meId = (await ctx.boss.get('/auth/me')).body.id;
  const w = await ctx.boss.make('warehouses', { code: 'WH1', nameZh: '主仓' });
  shelf = (await ctx.boss.make('locations', { warehouseId: w.id, code: 'A-01' })).id;
  term = (await ctx.boss.get('/lookups')).body.paymentTerms[0].id;
  await ctx.boss.make('exchange-rates', { currencyCode: 'USD', date: today, rate: '7' });
});

describe('退货登记和同意', () => {
  it('数量和金额不能超过出货的;重复提交只建立一张;同时修改只有一个成功', async () => {
    const { shipment: s } = await shipped('10');
    expect(await failed(clerk.post('/customer-returns', draft(s, '11')))).toEqual({ path: 'lines.0.quantity', code: 'overReturnedGoods' });
    expect(await failed(clerk.post('/customer-returns', draft(s, '1', {}, '100.01')))).toEqual({ path: 'lines.0.credit', code: 'overCredited' });
    expect(await failed(clerk.post('/customer-returns', draft(s, '1', { goodsBack: false })))).toBe('returnNothing');
    expect(await failed(clerk.post('/customer-returns', draft(s, '1', { date: '2020-01-01' })))).toEqual({ path: 'date', code: 'beforeShipped' });
    const input = draft(s, '6', {}, '60');
    const sent = await Promise.all([1, 2, 3].map(() => clerk.post('/customer-returns', input)));
    expect(new Set(sent.map((r) => r.body.code)).size).toBe(1);
    expect(sent[0]!.body).toMatchObject({ status: 'PENDING', total: '60', baseTotal: '420' });
    // 另一张退货单只剩 4 个、40 元
    expect(await failed(clerk.post('/customer-returns', draft(s, '5')))).toEqual({ path: 'lines.0.quantity', code: 'overReturnedGoods' });
    expect(await failed(clerk.post('/customer-returns', draft(s, '4', {}, '40.01')))).toEqual({ path: 'lines.0.credit', code: 'overCredited' });
    const both = await Promise.all(['甲', '乙'].map((reason) => clerk.patch(`/customer-returns/${input.id}`, { version: 1, reason })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    // 有退货单的发货单不能冲回
    expect(await failed(keeper.post(`/deliveries/${s.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' }))).toBe('shipmentHasReturns');
  });

  it('同意要单独的权限;看得到的范围跟客户一样;仓库看不到金额', async () => {
    const { shipment: s } = await shipped('5');
    const input = draft(s, '5', {}, '50');
    await ok(clerk.post('/customer-returns', input));
    expect((await act(input.id, 'APPROVE', clerk)).status).toBe(403);
    expect((await keeper.get('/customer-returns')).status).toBe(403);
    expect((await clerk.get('/return-receiving')).status).toBe(403);
    expect(await failed(receive(await ok(clerk.get(`/customer-returns/${input.id}`)), [{ quantity: '5' }]))).toBe('returnNotReady');
    await ok(act(input.id, 'APPROVE'));
    const seen = await ok(keeper.get(`/return-receiving/${input.id}`));
    expect(JSON.stringify(seen)).not.toMatch(/credit|unitPrice|total|rate/i);
    const other = await ctx.as('SALES');
    expect((await other.get('/customer-returns')).body.total).toBe(0);
    expect((await other.get(`/customer-returns/${input.id}`)).status).toBe(404);
    // 同意以后内容锁住,数据库也不让改
    expect(await failed(clerk.patch(`/customer-returns/${input.id}`, { version: 2, reason: 'x' }))).toBe('salesStatus');
    await expect(ctx.db.customerReturn.update({ where: { id: input.id }, data: { total: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.customerReturnLine.updateMany({ where: { returnId: input.id }, data: { credit: 1 } })).rejects.toThrow(/locked/);
    await expect(ctx.db.customerReturn.delete({ where: { id: input.id } })).rejects.toThrow();
  });
});

describe('退回来的货', () => {
  it('按出库成本进来,少收入、少成本、少应收;重复收货只收一次;冲回后还原', async () => {
    const { product: p, orderId, shipment: s } = await shipped('10');
    // 后来又进了一批便宜的,退货的成本仍然是当时出库的 30
    await ok(ctx.boss.post('/stock/documents', { id: randomUUID(), kind: 'IN', date: today, remark: '又进', lines: [{ productId: p.id, locationId: shelf, quantity: '10', unitCost: '20' }] }));
    const input = draft(s, '4', {}, '35.5');
    const r = await ok(clerk.post('/customer-returns', input));
    await ok(act(input.id, 'APPROVE'));
    expect(await owedOf(orderId)).toMatchObject({ credited: '0', outstanding: '100' }); // 货还没到,先不算
    expect(await failed(receive(r, [{ quantity: '3' }]))).toEqual({ path: 'lines.0.quantity', code: 'returnMismatch' });
    const body = { id: randomUUID(), date: today, lines: [{ lineId: r.lines[0].id, locationId: shelf, quantity: '4' }] };
    const sent = await Promise.all([1, 2].map(() => keeper.post(`/return-receiving/${r.id}/receive`, body)));
    expect(sent.map((x) => x.status)).toEqual([201, 201]);
    expect((await ctx.boss.get(`/stock/products/${p.id}`)).body).toMatchObject({ usable: '14', value: '320.00' });
    // 收入 700 - 248.5,成本 300 - 120
    expect(await profitOf(orderId)).toMatchObject({ revenue: '451.5', cost: '180', profit: '271.5' });
    expect(await owedOf(orderId)).toMatchObject({ credited: '35.5', outstanding: '64.5' });
    expect((await ctx.boss.get(`/sales-receipts?customerId=${s.customerId}&status=ALL`)).body.items[0]).toMatchObject({ credited: '35.5', outstanding: '64.5' });
    const statement = (await ctx.boss.get(`/sales-receipts/statement/${s.customerId}?from=${today}&to=${today}`)).body;
    expect(statement.accounts[0]).toMatchObject({ ordered: '100', received: '35.5', closing: '64.5' });
    expect(statement.accounts[0].rows[1].reference).toBe(`Credit note ${r.code}`);
    // 不补发,订单不会再要这些货
    expect(await progressOf(orderId)).toMatchObject({ shipped: '10', remaining: '0' });

    expect(await failed(act(r.id, 'VOID', finance, '录错'))).toBe('salesStatus');
    await ok(keeper.post(`/return-receiving/${r.id}/reverse`, { id: randomUUID(), date: today, reason: '收错货了' }));
    expect((await ctx.boss.get(`/stock/products/${p.id}`)).body).toMatchObject({ usable: '10', value: '200.00' });
    expect(await profitOf(orderId)).toMatchObject({ revenue: '700', cost: '300' });
    expect(await owedOf(orderId)).toMatchObject({ credited: '0', outstanding: '100' });
    expect(await ok(act(r.id, 'VOID', clerk, '客户不退了'))).toMatchObject({ status: 'VOID' });
  });

  it('管批次的用新批次待检;管序列号的只能收这次出去的', async () => {
    const lots = [{ quantity: '3', batchNo: 'B1' }];
    const a = await shipped('3', { trackBatch: true }, lots);
    const r = await ok(clerk.post('/customer-returns', draft(a.shipment, '2')));
    await ok(act(r.id, 'APPROVE'));
    expect((await ok(keeper.get(`/return-receiving/${r.id}`))).lines[0].batches).toEqual(['B1']);
    expect(await failed(receive(r, [{ quantity: '2', batchNo: 'B1' }]))).toEqual({ path: 'lines.0.batchNo', code: 'batchInspected' });
    await ok(receive(r, [{ quantity: '2', batchNo: r.code }]));
    expect((await ctx.boss.get(`/stock/products/${a.product.id}`)).body).toMatchObject({ usable: '0', hold: '2' });

    const b = await shipped('2', { trackSerial: true }, [{ serials: ['S1', 'S2'] }]);
    const back = await ok(clerk.post('/customer-returns', draft(b.shipment, '1')));
    await ok(act(back.id, 'APPROVE'));
    expect(await failed(receive(back, [{ serials: ['S9'] }]))).toEqual({ path: 'lines.0.serials', code: 'serialNotShipped' });
    await ok(receive(back, [{ serials: ['S2'] }]));
  });
});

describe('只扣款和补发', () => {
  it('不退货只扣款,同意就算数;作废要写原因和同意的权限', async () => {
    const { orderId, shipment: s } = await shipped('10');
    const input = draft(s, '10', { goodsBack: false }, '15');
    await ok(clerk.post('/customer-returns', input));
    expect(await ok(act(input.id, 'APPROVE'))).toMatchObject({ status: 'DONE', doneOn: today });
    expect(await profitOf(orderId)).toMatchObject({ revenue: '595', cost: '300', profit: '295' });
    expect(await owedOf(orderId)).toMatchObject({ credited: '15', outstanding: '85' });
    expect((await act(input.id, 'VOID', clerk, '录错')).status).toBe(403);
    expect(await failed(act(input.id, 'VOID'))).toEqual({ path: 'note', code: 'required' });
    await ok(act(input.id, 'VOID', finance, '客户同意不扣了'));
    expect(await owedOf(orderId)).toMatchObject({ credited: '0', outstanding: '100' });
  });

  it('补发时扣掉全部货款,订单要再出一次;补的货出了以后不能撤销', async () => {
    const { product: p, customer: c, orderId, lineId, shipment: s } = await shipped('10');
    // 补发的金额按原价算,填什么都一样
    const input = draft(s, '4', { replace: true }, '1');
    const r = await ok(clerk.post('/customer-returns', input));
    expect(r.total).toBe('40');
    await ok(act(r.id, 'APPROVE'));
    await ok(receive(r, [{ quantity: '4' }]));
    expect(await progressOf(orderId)).toMatchObject({ shipped: '6', remaining: '4' });
    expect(await owedOf(orderId)).toMatchObject({ credited: '0', outstanding: '100' }); // 补发会重新开票,总的不变
    expect(await profitOf(orderId)).toMatchObject({ revenue: '420', cost: '180' });
    await ship({ customerId: c.id, lineId, quantity: '4', lots: [{ quantity: '4' }] });
    expect(await progressOf(orderId)).toMatchObject({ shipped: '10', remaining: '0' });
    expect(await profitOf(orderId)).toMatchObject({ revenue: '700', cost: '300' });
    expect(await failed(keeper.post(`/return-receiving/${r.id}/reverse`, { id: randomUUID(), date: today, reason: 'x' }))).toBe('replacementShipped');
    expect((await ctx.boss.get(`/stock/products/${p.id}`)).body).toMatchObject({ usable: '0', value: '0.00' });
  });

  it('订单已经完成的不能补发;锁账后不能再扣款', async () => {
    const { orderId, shipment: s } = await shipped('3');
    const order = (await ctx.boss.get(`/sales/orders/${orderId}`)).body;
    await ok(ctx.boss.post(`/sales/orders/${orderId}/status`, { version: order.version, action: 'COMPLETE' }));
    const again = await ok(clerk.post('/customer-returns', draft(s, '1', { replace: true, goodsBack: false })));
    expect(await failed(act(again.id, 'APPROVE'))).toBe('replaceOrderClosed');
    const claim = await ok(clerk.post('/customer-returns', draft(s, '1', { goodsBack: false }, '5')));
    const { version } = (await ctx.boss.get('/finance/period')).body;
    await ok(ctx.boss.patch('/finance/period', { version, lockedThrough: today }));
    expect(await failed(act(claim.id, 'APPROVE'))).toEqual({ path: 'date', code: 'periodLocked' });
    await ok(ctx.boss.patch('/finance/period', { version: version + 1, lockedThrough: null, reason: '测试' }));
    await ok(act(claim.id, 'APPROVE'));
  });
});

describe('发货单和退货单的附件', () => {
  it('范围跟客户走:业务员只看得到自己客户的,仓库看不到;单证员能加', async () => {
    const [mine, other] = [await ctx.as('SALES'), await ctx.as('SALES')];
    const { shipment } = await shipped('10', {}, undefined, mine.userId);
    const back = await ok(clerk.post('/customer-returns', draft(shipment, '2')));
    for (const at of [`shipments/${shipment.id}`, `customer-returns/${back.id}`]) {
      const id = randomUUID();
      expect((await clerk.raw(`/sales-files/${at}?${new URLSearchParams({ id, name: '提单.pdf' })}`, Buffer.from('%PDF-1.4 test'))).status).toBe(201);
      expect([(await mine.get(`/sales-files/${at}/${id}`)).status, (await other.get(`/sales-files/${at}/${id}`)).status, (await keeper.get(`/sales-files/${at}`)).status]).toEqual([200, 404, 403]);
      expect((await mine.post(`/sales-files/${at}/${id}/remove`, {})).status).toBe(403);
    }
  });
});
