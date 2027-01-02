import { DOC_TYPE_KEYS, DOC_TYPES, type DocType } from '@erp/shared';
import { diff, writeAudit, type Actor } from '../audit.js';
import type { Db, Tx } from '../db.js';
import { dayOf } from '../decimal.js';
import { AppError, conflict } from '../errors.js';
import type { Prisma } from '../generated/prisma/client.js';

// 发货单和订舱、报关、单证之间的联系。发货模块也用这里的函数,所以不引用别的业务模块。规则见 docs/customs.md

type Shipment = Prisma.ShipmentGetPayload<object>;
const label = (s: { code: string; customerName: string }) => `${s.code} ${s.customerName}`;

/** 做了报关单的发货单不能撤回,免得报关资料和实物对不上。released:只拦已放行的 */
export async function rejectDeclared(tx: Tx, shipmentId: string, released = false) {
  const found = await tx.customsDeclaration.findFirst({ where: { shipmentId, status: released ? 'RELEASED' : { not: 'VOID' } }, select: { id: true } });
  if (found) throw new AppError(422, released ? 'shipmentReleased' : 'shipmentDeclared');
}

const LOGISTICS = ['forwarder', 'bookingNo', 'vessel', 'containerNo', 'sealNo', 'blNo', 'customsNo', 'etd', 'eta', 'docsReleasedOn'] as const;
type LogisticsPatch = Partial<Record<(typeof LOGISTICS)[number], string | null>>;

/** 订舱、报关时顺便更新发货单上的船务资料,发货单也留下记录。发货单要先锁住 */
export async function patchLogistics(tx: Tx, actor: Actor, shipment: Shipment, patch: LogisticsPatch) {
  const keys = LOGISTICS.filter((k) => patch[k] !== undefined);
  const before = Object.fromEntries(keys.map((k) => [k, shipment[k] instanceof Date ? dayOf(shipment[k]) : shipment[k]]));
  const changes = diff(before, Object.fromEntries(keys.map((k) => [k, patch[k]])));
  if (Object.keys(changes).length === 0) return;
  const data = Object.fromEntries(
    keys.map((k) => [k, ['etd', 'eta', 'docsReleasedOn'].includes(k) ? (patch[k] ? new Date(`${patch[k]}T00:00:00Z`) : null) : patch[k]]),
  );
  const { count } = await tx.shipment.updateMany({ where: { id: shipment.id, version: shipment.version }, data: { ...data, version: { increment: 1 } } });
  if (count === 0) throw conflict();
  await writeAudit(tx, actor, { entity: 'shipments', entityId: shipment.id, label: label(shipment), action: 'UPDATE', changes });
}

/** 这票货一般要办哪些单证:同一个客户上一票要过的,加上贸易条款和付款方式要的 */
export async function usualDocTypes(client: Db | Tx, shipment: { id: string; customerId: string; tradeTerm: string; paymentTerm: Prisma.JsonValue }): Promise<DocType[]> {
  const last = await client.shipment.findFirst({
    where: { customerId: shipment.customerId, id: { not: shipment.id }, tradeDocuments: { some: {} } },
    orderBy: [{ date: 'desc' }, { code: 'desc' }],
    select: { tradeDocuments: { where: { status: { not: 'SKIP' }, type: { not: 'OTHER' } }, select: { type: true } } },
  });
  const types = new Set<string>(DOC_TYPE_KEYS.filter((k) => DOC_TYPES[k].usual));
  for (const d of last?.tradeDocuments ?? []) types.add(d.type);
  if (['CIF', 'CIP'].includes(shipment.tradeTerm)) types.add('INSURANCE');
  if ((shipment.paymentTerm as { balanceTrigger?: string } | null)?.balanceTrigger === 'LC_SIGHT') types.add('LC');
  // 信用证上要求提交的
  const required = await lcDocuments(client, shipment.id);
  if (required) for (const d of [{ type: 'LC' }, ...required]) if (d.type !== 'OTHER') types.add(d.type);
  return DOC_TYPE_KEYS.filter((k) => types.has(k));
}

/** 这票货的订单用了信用证时,信用证要求的单证。没有信用证是 null */
async function lcDocuments(client: Db | Tx, shipmentId: string) {
  const lines = await client.shipmentLine.findMany({ where: { shipmentId }, select: { orderId: true } });
  const credits = await client.letterOfCredit.findMany({ where: { orderIds: { hasSome: [...new Set(lines.map((l) => l.orderId))] }, status: { in: ['DRAFT', 'ACTIVE'] } }, select: { documents: true } });
  return credits.length ? credits.flatMap((c) => c.documents as { type: DocType; note: string }[]) : null;
}

/** 向银行交单以后,单证清单里的“信用证交单”跟着标成已交。发货单要先锁住 */
export async function sendLcDocument(tx: Tx, actor: Actor, shipment: Shipment, sent: { sentOn: string; courier: string; trackingNo: string }) {
  const doc = await tx.tradeDocument.findFirst({ where: { shipmentId: shipment.id, type: 'LC', status: { in: ['TODO', 'DOING', 'GOT'] } } });
  if (!doc) return;
  const on = new Date(`${sent.sentOn}T00:00:00Z`);
  await tx.tradeDocument.update({ where: { id: doc.id }, data: { ...sent, status: 'SENT', sentOn: on, gotOn: doc.gotOn ?? on, updatedByName: actor.name, version: { increment: 1 } } });
  await writeAudit(tx, actor, { entity: 'trade-documents', entityId: shipment.id, label: label(shipment), action: 'UPDATE', changes: { docType: [null, 'LC'], docStatus: [doc.status, 'SENT'], sentOn: [dayOf(doc.sentOn), sent.sentOn] } });
}

/** 通知仓库出货时建立单证清单。已经有的不动 */
export async function startDocList(tx: Tx, actor: Actor, shipment: Shipment) {
  if (await tx.tradeDocument.count({ where: { shipmentId: shipment.id } })) return;
  await addDocs(tx, actor, shipment, await usualDocTypes(tx, shipment));
  const others = ((await lcDocuments(tx, shipment.id)) ?? []).filter((d) => d.type === 'OTHER').map((d) => d.note.slice(0, 100));
  for (const name of new Set(others)) await addDocs(tx, actor, shipment, ['OTHER'], name);
}

export async function addDocs(tx: Tx, actor: Actor, shipment: Shipment, types: DocType[], name = '') {
  await tx.tradeDocument.createMany({
    data: types.map((type) => ({ id: crypto.randomUUID(), shipmentId: shipment.id, type, name: type === 'OTHER' ? name : '', updatedByName: actor.name })),
  });
  await writeAudit(tx, actor, {
    entity: 'trade-documents',
    entityId: shipment.id,
    label: label(shipment),
    action: 'CREATE',
    changes: { docTypes: [null, types.map((x) => (x === 'OTHER' && name ? name : x))] },
  });
}
