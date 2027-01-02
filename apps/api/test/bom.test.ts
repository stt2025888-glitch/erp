import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { product, supplier, useApp, type Client, type Json } from './helpers.js';

const app = useApp();
const fieldCode = (res: { body: Json }, path: string) => res.body.fields?.find((f: Json) => f.path === path)?.code;
const make = (type: string, extra: Json = {}) => app.boss.make('products', product({ type, nameZh: `${type} 料`, ...extra }));
const line = (productId: string, quantity: string, extra: Json = {}): Json => ({ id: randomUUID(), productId, quantity, ...extra });
const operation = (name: string, extra: Json = {}): Json => ({ id: randomUUID(), name, type: 'INHOUSE', ...extra });
const post = (input: Json, client: Client = app.boss) => client.post('/boms', { id: randomUUID(), outputQty: '1', ...input });
const draft = async (input: Json): Promise<Json> => {
  const res = await post(input);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body;
};
const status = (bom: Json, action: string, client: Client = app.boss) =>
  client.post(`/boms/${bom.id}/status`, { version: bom.version, action });
const active = async (input: Json): Promise<Json> => {
  const res = await status(await draft(input), 'ACTIVATE');
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body;
};

let production: Client;
let finance: Client;
beforeAll(async () => {
  production = await app.as('PRODUCTION');
  finance = await app.as('FINANCE');
});

describe('建立和修改', () => {
  it('同一张表单同时提交 5 次,只建立一张', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const input = { id: randomUUID(), productId: cup.id, outputQty: '1', lines: [line(steel.id, '0.35')] };
    const results = await Promise.all(Array.from({ length: 5 }, () => app.boss.post('/boms', input)));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await app.db.bom.count({ where: { productId: cup.id } })).toBe(1);
    expect(await app.db.auditLog.count({ where: { entityId: input.id } })).toBe(1);
  });

  it('原料不能建 BOM;同一产品只能有一份草稿,同时建也一样', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    expect(fieldCode(await post({ productId: steel.id }), 'productId')).toBe('bomProductType');
    const results = await Promise.all([post({ productId: cup.id }), post({ productId: cup.id })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(fieldCode(results.find((r) => r.status === 422)!, 'productId')).toBe('bomDraftExists');
  });

  it('引用必须存在、启用;加工厂必须是外加工厂', async () => {
    const [cup, gone] = [await make('FINISHED'), await make('MATERIAL')];
    await app.boss.post(`/master/products/${gone.id}/active`, { version: 1, active: false });
    const shop = await app.boss.make('suppliers', supplier());
    expect(fieldCode(await post({ productId: cup.id, lines: [line(gone.id, '1')] }), 'lines.0.productId')).toBe('referenceInactive');
    expect(fieldCode(await post({ productId: cup.id, lines: [line(randomUUID(), '1')] }), 'lines.0.productId')).toBe('reference');
    const operations = [operation('电镀', { type: 'OUTSOURCED', supplierId: shop.id })];
    expect(fieldCode(await post({ productId: cup.id, operations }), 'operations.0.supplierId')).toBe('notSubcontractor');
    expect(fieldCode(await post({ productId: cup.id, outputQty: '0.5' }), 'outputQty')).toBe('scale');
  });

  it('两个人同时改,后保存的被拒绝;没有实际改动不增加版本号', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const bom = await draft({ productId: cup.id, lines: [line(steel.id, '1')] });
    const results = await Promise.all(
      ['2', '3'].map((quantity) =>
        app.boss.patch(`/boms/${bom.id}`, { version: 1, lines: [{ ...bom.lines[0], quantity }] }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const same = await app.boss.patch(`/boms/${bom.id}`, { version: 2, remark: '' });
    expect(same.body.version).toBe(2);
    expect(same.body.lines).toHaveLength(1);
    expect(await app.db.auditLog.count({ where: { entityId: bom.id } })).toBe(2);
  });

  it('300 行用料也能保存', async () => {
    const cup = await make('FINISHED');
    const steel = await make('MATERIAL');
    const operations = Array.from({ length: 100 }, (_, i) => operation(`工序 ${i}`));
    const lines = operations.flatMap((o) => [line(steel.id, '1', { operationId: o.id, remark: '备注'.repeat(200) })]);
    const others = await Promise.all(Array.from({ length: 200 }, () => make('MATERIAL')));
    const res = await post({ productId: cup.id, operations, lines: [...lines, ...others.map((o) => line(o.id, '1'))] });
    expect(res.status).toBe(201);
    expect(res.body.lines).toHaveLength(300);
  });

  it('没有删除接口', async () => {
    const bom = await draft({ productId: (await make('FINISHED')).id });
    expect((await app.boss.call('DELETE', `/boms/${bom.id}`)).status).toBe(404);
    await expect(app.db.$executeRaw`DELETE FROM "Bom" WHERE id = ${bom.id}::uuid`).rejects.toThrow();
  });
});

describe('版本和状态', () => {
  it('生效后锁定;新版本生效时旧版本变成历史,可以再换回来', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const v1 = await active({ productId: cup.id, lines: [line(steel.id, '1')] });
    expect(v1).toMatchObject({ status: 'ACTIVE', revision: 1 });
    expect((await app.boss.patch(`/boms/${v1.id}`, { version: v1.version, remark: 'x' })).body.code).toBe('bomStatus');

    const copyId = randomUUID();
    const copies = await Promise.all([1, 2].map(() => app.boss.post(`/boms/${v1.id}/copy`, { id: copyId })));
    expect(copies.map((c) => c.status)).toEqual([201, 201]);
    const v2 = copies[0]!.body;
    expect(v2).toMatchObject({ status: 'DRAFT', revision: 2, lines: [{ quantity: '1' }] });
    expect(fieldCode(await app.boss.post(`/boms/${v1.id}/copy`, { id: randomUUID() }), 'productId')).toBe('bomDraftExists');

    const edited = await app.boss.patch(`/boms/${copyId}`, { version: 1, lines: [{ ...v2.lines[0], quantity: '2' }] });
    expect((await status(edited.body, 'ACTIVATE')).body.status).toBe('ACTIVE');
    const old = (await app.boss.get(`/boms/${v1.id}`)).body;
    expect(old).toMatchObject({ status: 'RETIRED', lines: [{ quantity: '1' }] });
    expect((await status(old, 'ACTIVATE')).body.status).toBe('ACTIVE');
    expect((await app.boss.get(`/boms/${copyId}`)).body.status).toBe('RETIRED');
    expect(await app.db.bom.count({ where: { productId: cup.id, status: 'ACTIVE' } })).toBe(1);
    const actions = ((await app.boss.get(`/boms/${v1.id}/history`)).body as unknown as Json[]).map((h) => h.action);
    expect(actions).toEqual(['EFFECTIVE', 'RETIRE', 'EFFECTIVE', 'CREATE']);
  });

  it('数据库也拦住对已生效内容的修改', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const bom = await active({ productId: cup.id, lines: [line(steel.id, '1')], operations: [operation('装配')] });
    await expect(app.db.bomLine.updateMany({ where: { bomId: bom.id }, data: { quantity: '9' } })).rejects.toThrow();
    await expect(app.db.bomLine.deleteMany({ where: { bomId: bom.id } })).rejects.toThrow();
    await expect(app.db.bomOperation.updateMany({ where: { bomId: bom.id }, data: { name: 'x' } })).rejects.toThrow();
    await expect(app.db.bom.update({ where: { id: bom.id }, data: { outputQty: '9' } })).rejects.toThrow();
    await expect(app.db.bom.update({ where: { id: bom.id }, data: { status: 'DRAFT' } })).rejects.toThrow();
  });

  it('没有用料、有停用的料或停用的加工厂时不能生效', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const shop = await app.boss.make('suppliers', supplier({ isSubcontract: true }));
    let bom = await draft({ productId: cup.id, operations: [operation('电镀', { type: 'OUTSOURCED', supplierId: shop.id })] });
    expect((await status(bom, 'ACTIVATE')).body.code).toBe('bomNoLines');
    bom = (await app.boss.patch(`/boms/${bom.id}`, { version: 1, lines: [line(steel.id, '1')] })).body;
    await app.boss.post(`/master/products/${steel.id}/active`, { version: 1, active: false });
    expect((await status(bom, 'ACTIVATE')).body.code).toBe('bomInactiveProduct');
    // 原来就选着的停用料可以先留在草稿里
    bom = (await app.boss.patch(`/boms/${bom.id}`, { version: 2, remark: '待换料' })).body;
    expect(bom.version).toBe(3);
    await app.boss.post(`/master/products/${steel.id}/active`, { version: 2, active: true });
    await app.boss.post(`/master/suppliers/${shop.id}/active`, { version: 1, active: false });
    expect((await status(bom, 'ACTIVATE')).body.code).toBe('bomInactiveSupplier');
  });

  it('作废的草稿不能恢复,版本号不重复使用', async () => {
    const cup = await make('FINISHED');
    const bom = await draft({ productId: cup.id });
    const voided = (await status(bom, 'VOID')).body;
    expect(voided.status).toBe('VOID');
    for (const action of ['ACTIVATE', 'RETIRE', 'VOID']) expect((await status(voided, action)).body.code).toBe('bomStatus');
    expect((await app.boss.post(`/boms/${bom.id}/copy`, { id: randomUUID() })).body.code).toBe('bomStatus');
    expect((await draft({ productId: cup.id })).revision).toBe(2);
  });

  it('绕圈会被拦住,两边同时生效也一样', async () => {
    const [a, b, c] = [await make('SEMI'), await make('SEMI'), await make('SEMI')];
    await active({ productId: a.id, lines: [line(b.id, '1')] });
    await active({ productId: b.id, lines: [line(c.id, '1')] });
    expect(fieldCode(await post({ productId: c.id, lines: [line(a.id, '1')] }), 'lines.0.productId')).toBe('bomCycle');

    const [x, y] = [await make('SEMI'), await make('SEMI')];
    const drafts = [
      await draft({ productId: x.id, lines: [line(y.id, '1')] }),
      await draft({ productId: y.id, lines: [line(x.id, '1')] }),
    ];
    const results = await Promise.all(drafts.map((d) => status(d, 'ACTIVATE')));
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(results.find((r) => r.status === 422)!.body.code).toBe('bomCycle');
  });
});

describe('用料展开', () => {
  it('多层展开:损耗、每批产量、逐层向上取整、同一种料合计', async () => {
    const cup = await make('FINISHED');
    const body = await make('SEMI');
    const steel = await make('MATERIAL', { unitCode: 'KG' });
    const screw = await make('MATERIAL');
    const carton = await make('PACKAGING');
    await active({ productId: body.id, lines: [line(steel.id, '0.35', { scrapPercent: '3' }), line(screw.id, '2')] });
    const bom = await active({
      productId: cup.id,
      outputQty: '24',
      lines: [line(body.id, '24', { scrapPercent: '2' }), line(screw.id, '24'), line(carton.id, '1')],
    });
    const { body: result, status: code } = await app.boss.get(`/boms/${bom.id}/explosion?quantity=100`);
    expect(code).toBe(200);
    // 100 个杯身加 2% 损耗 = 102;钢 102×0.35×1.03 = 36.771;纸箱 100/24 → 5
    expect(result.tree.map((n: Json) => n.required)).toEqual(['102', '100', '5']);
    expect(result.tree[0]).toMatchObject({ revision: 1, children: [{ required: '36.771' }, { required: '204' }] });
    const totals = Object.fromEntries(result.totals.map((x: Json) => [x.product.id, x.required]));
    expect(totals).toEqual({ [steel.id]: '36.771', [screw.id]: '304', [carton.id]: '5' });
    expect(fieldCode(await app.boss.get(`/boms/${bom.id}/explosion?quantity=1.5`), 'quantity')).toBe('scale');
    expect(fieldCode(await app.boss.get(`/boms/${bom.id}/explosion?quantity=0`), 'quantity')).toBe('positive');
  });

  it('半成品没有生效的 BOM 时标出来', async () => {
    const [cup, semi] = [await make('FINISHED'), await make('SEMI')];
    const bom = await draft({ productId: cup.id, lines: [line(semi.id, '1')] });
    const { body } = await app.boss.get(`/boms/${bom.id}/explosion?quantity=1`);
    expect(body.totals).toMatchObject([{ missingBom: true, required: '1' }]);
  });

  it('替代料:缺料时列出来;重复提交只登记一次,同一对不能重复,停用后不再提示,数据库不许改', async () => {
    const [cup, steel, other] = [await make('FINISHED'), await make('MATERIAL'), await make('MATERIAL')];
    const bom = await active({ productId: cup.id, lines: [line(steel.id, '2')] });
    const body = { id: randomUUID(), substituteId: other.id, ratio: '1.25', note: '客户同意过' };
    const add = (extra: Json = {}, client: Client = production) => client.post(`/substitutes/${steel.id}`, { ...body, ...extra });
    expect((await Promise.all([add(), add(), add()])).map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await app.db.auditLog.count({ where: { entity: 'substitutes', entityId: steel.id } })).toBe(1);
    expect(fieldCode(await add({ id: randomUUID() }), 'substituteId')).toBe('duplicate');
    expect(fieldCode(await add({ id: randomUUID(), substituteId: steel.id }), 'substituteId')).toBe('bomSameMaterial');
    expect((await add({ id: randomUUID() }, finance)).status).toBe(403);
    const total = async () => (await app.boss.get(`/boms/${bom.id}/explosion?quantity=3`)).body.totals[0];
    // 要 6,一件都没有;替代料要 6 × 1.25 = 7.5,按它单位的小数位进位
    expect((await total()).substitutes).toMatchObject([{ product: { id: other.id }, available: '0' }]);
    expect(Number((await total()).substitutes[0].required)).toBeGreaterThanOrEqual(7.5);
    await expect(app.db.materialSubstitute.update({ where: { id: body.id }, data: { ratio: '9' } })).rejects.toThrow(/locked/);
    expect((await production.post(`/substitutes/${steel.id}/${body.id}/stop`, {})).status).toBe(200);
    expect((await production.post(`/substitutes/${steel.id}/${body.id}/stop`, {})).status).toBe(409);
    expect((await total()).substitutes).toBeUndefined();
    expect((await add({ id: randomUUID() })).status).toBe(201);
  });

  it('按用到的料反查', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const bom = await draft({ productId: cup.id, lines: [line(steel.id, '1')] });
    const { body } = await app.boss.get(`/boms?componentId=${steel.id}`);
    expect(body).toMatchObject({ total: 1, items: [{ id: bom.id, _count: { lines: 1 } }] });
  });
});

describe('产品资料的限制', () => {
  it('在 BOM 里的产品不能改单位,有 BOM 的不能改成原料;作废后可以', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const bom = await draft({ productId: cup.id, lines: [line(steel.id, '1')] });
    const change = (p: Json, body: Json) => app.boss.patch(`/master/products/${p.id}`, { version: 1, ...body });
    expect(fieldCode(await change(steel, { unitCode: 'KG' }), 'unitCode')).toBe('productInBom');
    expect(fieldCode(await change(cup, { unitCode: 'SET' }), 'unitCode')).toBe('productInBom');
    expect(fieldCode(await change(cup, { type: 'MATERIAL' }), 'type')).toBe('productInBom');
    await status(bom, 'VOID');
    expect((await change(steel, { unitCode: 'KG' })).status).toBe(200);
    expect((await app.boss.get(`/boms/${bom.id}`)).body.lines[0].unitCode).toBe('PCS');
  });

  it('改单位和加进 BOM 同时发生时,单位不会对不上', async () => {
    for (let i = 0; i < 8; i++) {
      const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
      await Promise.all([
        app.boss.patch(`/master/products/${steel.id}`, { version: 1, unitCode: 'KG' }),
        draft({ productId: cup.id, lines: [line(steel.id, '1')] }),
      ]);
      const used = await app.db.bomLine.findFirstOrThrow({ where: { productId: steel.id }, include: { product: true } });
      expect(used.unitCode).toBe(used.product.unitCode);
    }
  });
});

describe('权限和加工费', () => {
  it('各角色的权限', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const sales = await app.as('SALES');
    const buyer = await app.as('PURCHASE');
    expect((await sales.get('/boms')).status).toBe(403);
    expect((await buyer.get('/boms')).status).toBe(200);
    expect((await post({ productId: cup.id }, buyer)).status).toBe(403);
    const res = await post({ productId: cup.id, lines: [line(steel.id, '1')] }, production);
    expect(res.status).toBe(201);
    expect((await status(res.body, 'ACTIVATE', finance)).status).toBe(403);
    expect((await status(res.body, 'ACTIVATE', production)).status).toBe(200);
    expect((await production.get('/boms/options/suppliers')).status).toBe(200);
  });

  it('生产看不到也改不了加工费,改用料时不会弄丢它;操作记录也不泄露', async () => {
    const [cup, steel] = [await make('FINISHED'), await make('MATERIAL')];
    const operations = [operation('冲压'), operation('电镀', { type: 'OUTSOURCED' })];
    const bom = await draft({ productId: cup.id, lines: [line(steel.id, '1')], operations });
    const fees = [{ id: operations[1]!.id, unitFee: '1.250', currencyCode: 'CNY' }];
    expect((await production.post(`/boms/${bom.id}/fees`, { version: 1, fees })).status).toBe(403);
    const set = await finance.post(`/boms/${bom.id}/fees`, { version: 1, fees });
    expect(set.body.operations[1]).toMatchObject({ unitFee: '1.25', currencyCode: 'CNY' });

    const seen = (await production.get(`/boms/${bom.id}`)).body;
    expect(JSON.stringify(seen)).not.toMatch(/unitFee|1\.25/);
    const edited = await production.patch(`/boms/${bom.id}`, {
      version: 2,
      operations: [
        { ...seen.operations[1], name: '镀铬', unitFee: '99' },
        seen.operations[0],
      ],
    });
    expect(edited.status).toBe(200);
    expect(JSON.stringify(edited.body)).not.toContain('unitFee');
    const full = (await finance.get(`/boms/${bom.id}`)).body;
    expect(full.operations).toMatchObject([{ name: '镀铬', unitFee: '1.25' }, { name: '冲压', unitFee: null }]);

    await status(full, 'ACTIVATE');
    const changed = await finance.post(`/boms/${bom.id}/fees`, { version: 4, fees: [{ ...fees[0], unitFee: '1.3' }] });
    expect(changed.status).toBe(200);
    const copyId = randomUUID();
    const copy = await production.post(`/boms/${bom.id}/copy`, { id: copyId });
    expect(JSON.stringify(copy.body)).not.toContain('unitFee');
    expect((await finance.get(`/boms/${copyId}`)).body.operations[0].unitFee).toBe('1.3');

    for (const id of [bom.id, copyId]) {
      expect(JSON.stringify((await production.get(`/boms/${id}/history`)).body)).not.toMatch(/bom-fees|CNY/);
      expect(JSON.stringify((await finance.get(`/boms/${id}/history`)).body)).toContain('1.3 CNY');
    }
    const admin = await app.as('ADMIN');
    expect((await admin.get('/audit?entity=bom-fees')).body.total).toBe(0);
    expect(JSON.stringify((await admin.get('/audit?pageSize=100')).body)).not.toContain('bom-fees');
    expect((await finance.get('/audit?entity=bom-fees')).body.total).toBeGreaterThan(0);
  });

  it('批量换料:各建一份草稿,用量乘倍数,加工费照抄;换不了的说明原因', async () => {
    const [old, next, screw] = [await make('MATERIAL'), await make('MATERIAL'), await make('MATERIAL')];
    const [cup, lid, box, other] = [await make('FINISHED'), await make('FINISHED'), await make('FINISHED'), await make('FINISHED')];
    const paint = operation('喷涂');
    const first = await active({
      productId: cup.id,
      operations: [paint],
      lines: [line(old.id, '0.333333', { operationId: paint.id, scrapPercent: '3' }), line(screw.id, '2')],
    });
    await finance.post(`/boms/${first.id}/fees`, { version: first.version, fees: [{ id: paint.id, unitFee: '1.25', currencyCode: 'CNY' }] });
    const second = await active({ productId: lid.id, lines: [line(old.id, '1'), line(next.id, '1')] }); // 换了就重复
    const third = await active({ productId: box.id, lines: [line(old.id, '1')] });
    await production.post(`/boms/${third.id}/copy`, { id: randomUUID() }); // 已经有草稿
    const fourth = await active({ productId: other.id, lines: [line(screw.id, '1')] }); // 没用到旧料
    const body = {
      fromId: old.id,
      toId: next.id,
      ratio: '1.5',
      boms: [first, second, third, fourth].map((b) => ({ id: b.id, draftId: randomUUID() })),
    };
    const res = await production.post('/boms/replace', body);
    expect(res.status).toBe(200);
    expect(res.body.map((r: Json) => r.error)).toEqual([null, 'bomLineDuplicate', 'bomDraftExists', 'bomNotUsed']);
    expect(JSON.stringify(res.body)).not.toContain('1.25');
    // 重复提交不会多建
    expect((await production.post('/boms/replace', body)).body[0]).toEqual(res.body[0]);
    expect(await app.db.bom.count({ where: { productId: cup.id } })).toBe(2);

    const made = (await finance.get(`/boms/${res.body[0].draftId}`)).body;
    expect(made).toMatchObject({ status: 'DRAFT', revision: 2 });
    expect(made.lines).toMatchObject([
      { productId: next.id, quantity: '0.5', scrapPercent: '3', operationId: paint.id },
      { productId: screw.id, quantity: '2' },
    ]);
    expect(made.operations[0].unitFee).toBe('1.25');
    expect((await finance.get(`/boms/${first.id}`)).body).toMatchObject({ status: 'ACTIVE', lines: [{ productId: old.id }, {}] });

    expect(fieldCode(await production.post('/boms/replace', { ...body, toId: old.id }), 'toId')).toBe('bomSameMaterial');
    expect(fieldCode(await production.post('/boms/replace', { ...body, ratio: '0' }), 'ratio')).toBe('positive');
    expect((await finance.post('/boms/replace', body)).status).toBe(403);
    // 换成自己或者会绕圈的不行
    const loop = await production.post('/boms/replace', { ...body, toId: cup.id, boms: [{ id: first.id, draftId: randomUUID() }] });
    expect(loop.body[0].error).toMatch(/bomDraftExists|bomCycle/);
  });

  it('加工费的校验', async () => {
    const o = operation('冲压');
    const bom = await draft({ productId: (await make('FINISHED')).id, operations: [o] });
    const send = (fee: Json) => finance.post(`/boms/${bom.id}/fees`, { version: 1, fees: [{ id: o.id, ...fee }] });
    expect(fieldCode(await send({ unitFee: '1', currencyCode: null }), 'fees.0.currencyCode')).toBe('required');
    expect(fieldCode(await send({ unitFee: '1', currencyCode: 'XXX' }), 'fees.0.currencyCode')).toBe('reference');
    expect(fieldCode(await send({ unitFee: '-1', currencyCode: 'CNY' }), 'fees.0.unitFee')).toBe('number');
    expect(fieldCode(await send({ id: randomUUID(), unitFee: '1', currencyCode: 'CNY' }), 'fees.0.id')).toBe('reference');
    expect((await send({ unitFee: '', currencyCode: 'CNY' })).body.version).toBe(1);
  });
});

describe('按 BOM 估算成本', () => {
  it('一层一层往下算,损耗、每批产量和外币加工费都算进去;缺成本的列出来', async () => {
    await app.boss.make('exchange-rates', { currencyCode: 'USD', date: '2026-01-01', rate: '7' });
    const setCost = async (p: Json, cost: string) =>
      expect((await finance.patch(`/sales-costs/${p.id}`, { version: 0, cost })).status).toBe(200);
    const [cup, body, steel, box] = [await make('FINISHED'), await make('SEMI'), await make('MATERIAL'), await make('PACKAGING')];
    await setCost(steel, '20');
    await setCost(body, '999'); // 有生效的 BOM,不用这个
    const [press, pack] = [operation('冲压'), operation('包装')];
    const inner = await active({ productId: body.id, lines: [line(steel.id, '0.35', { scrapPercent: '3' })], operations: [press] });
    const outer = await active({ productId: cup.id, outputQty: '24', lines: [line(body.id, '24'), line(box.id, '1')], operations: [pack] });
    const fee = async (b: Json, o: Json, unitFee: string, currencyCode: string) =>
      expect((await finance.post(`/boms/${b.id}/fees`, { version: b.version, fees: [{ id: o.id, unitFee, currencyCode }] })).status).toBe(200);
    await fee(inner, press, '0.5', 'USD');

    const at = `/sales-costs/${cup.id}/estimate`;
    // 0.35 × 1.03 × 20 + 0.5 × 7 = 10.71
    expect((await finance.get(at)).body).toMatchObject({
      cost: '10.71', missing: [{ id: box.id }], missingRates: [], noFee: [`${cup.code} 包装`],
      lines: [{ quantity: '1', unitCost: '10.71', fromBom: true }, { unitCost: null }],
    });
    await setCost(box, '4.8');
    await fee(outer, pack, '0.1', 'CNY');
    expect((await finance.get(at)).body).toMatchObject({ cost: '11.01', missing: [], noFee: [] }); // + 4.8 ÷ 24 + 0.1
    expect((await finance.get(`/sales-costs/${steel.id}/estimate`)).body.code).toBe('noActiveBom');
    expect((await production.get(at)).status).toBe(403);

    // 钢材 20 涨 10% 是 22,每个杯子用 0.35 × 1.03 = 0.3605,多 0.721
    const impact = (p: Json, percent: string) => finance.get(`/sales-costs/${p.id}/impact?percent=${percent}`);
    const risen = (await impact(steel, '10')).body;
    expect(risen).toMatchObject({ cost: '20', after: '22', items: [{ id: cup.id, used: '0.3605', extra: '0.721', cost: null, after: null, margin: null }] });
    expect(risen.items).toHaveLength(1); // 半成品不列
    await setCost(cup, '12');
    expect((await impact(steel, '-10')).body.items[0]).toMatchObject({ extra: '-0.721', cost: '12', after: '11.279' });
    expect((await impact(cup, '10')).body.items).toEqual([]);
    expect((await impact(await make('MATERIAL'), '10')).body.code).toBe('impactNoCost');
    expect((await impact(steel, 'abc')).status).toBe(422);
    expect((await production.get(`/sales-costs/${steel.id}/impact?percent=10`)).status).toBe(403);
    expect((await finance.get(`/sales-costs?q=${cup.code}`)).body.items[0].hasBom).toBe(true);
  });
});
