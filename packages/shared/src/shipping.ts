import { z } from 'zod';
import { currencyCode, day, decimal, fromInteger, id, isZero, optionalDecimal, optionalRef, optionalText, ref, text, toInteger } from './fields.js';
import { INCOTERMS } from './resources.js';
import { batchNo, positiveQuantity, serialNos } from './stock.js';

// 发货单的字段和装箱算法,规则见 docs/shipping.md

/** DRAFT 草稿;READY 已通知仓库;SHIPPED 已出货;VOID 已作废 */
export const SHIPMENT_STATUSES = ['DRAFT', 'READY', 'SHIPPED', 'VOID'] as const;
export const SHIPMENT_ACTIONS = ['READY', 'WITHDRAW', 'VOID'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export type ShipmentAction = (typeof SHIPMENT_ACTIONS)[number];

const uniqueIds = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;
const shipmentLine = z.object({
  id: id(),
  salesLineId: ref(),
  quantity: positiveQuantity(),
  cartons: z.number({ error: 'invalid' }).int('integer').min(0, 'range').max(1_000_000, 'range').nullish().transform((v) => v ?? null),
  /** 这一行的总净重、总毛重(公斤)和总体积(立方米) */
  netWeight: optionalDecimal(18, 4),
  grossWeight: optionalDecimal(18, 4),
  volume: optionalDecimal(18, 6),
  remark: optionalText(500),
});
const charge = z.object({
  id: id(),
  name: text(100),
  amount: decimal(18, 4).refine((v) => !isZero(v), 'positive'),
});

export const shipmentSchema = z.object({
  /** 计划出货日期 */
  date: day(),
  customerId: ref(),
  currencyCode: currencyCode(),
  shipTo: optionalText(1000),
  notifyParty: optionalText(1000),
  tradeTerm: z.enum(INCOTERMS, { error: 'required' }),
  loadingPortId: optionalRef(),
  destinationPortId: optionalRef(),
  bankAccountId: optionalRef(),
  /** 唛头 */
  marks: optionalText(1000),
  discount: z.preprocess((v) => (v === '' || v == null ? '0' : v), decimal(18, 4)),
  charges: z.array(charge).max(20, 'range').refine(uniqueIds, 'duplicate').default([]),
  remark: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z
    .array(shipmentLine)
    .min(1, 'salesNoLines')
    .max(200, 'range')
    .refine(uniqueIds, 'duplicate')
    .refine((rows) => new Set(rows.map((r) => r.salesLineId)).size === rows.length, 'shipmentLineTwice'),
});
export type ShipmentInput = z.output<typeof shipmentSchema>;

/** 船务资料。出货以后也能补 */
export const logisticsSchema = z.object({
  forwarder: optionalText(200),
  bookingNo: optionalText(100),
  vessel: optionalText(200),
  containerNo: optionalText(500),
  sealNo: optionalText(500),
  blNo: optionalText(100),
  customsNo: optionalText(100),
  etd: day().nullish().transform((v) => v ?? null),
  eta: day().nullish().transform((v) => v ?? null),
  /** 单据(提单等)交给客户的日期 */
  docsReleasedOn: day().nullish().transform((v) => v ?? null),
});
export type Logistics = z.output<typeof logisticsSchema>;

export const shipSchema = z.object({
  id: id(),
  date: day(),
  remark: optionalText(500),
  lines: z
    .array(
      z
        .object({
          /** 发货单明细的 id。一行可以从几个仓位、几个批次拿 */
          lineId: ref(),
          locationId: ref(),
          batchNo: batchNo(),
          serials: serialNos(),
          quantity: optionalDecimal(18, 4),
        })
        .superRefine((l, ctx) => {
          if (l.serials.length === 0 && (l.quantity === null || isZero(l.quantity))) {
            ctx.addIssue({ code: 'custom', message: l.quantity === null ? 'required' : 'positive', path: ['quantity'] });
          }
        }),
    )
    .min(1, 'stockNoLines')
    .max(500, 'range'),
});

export interface PackingData {
  qtyPerCarton: string | null;
  cartonNetWeight: string | null;
  cartonGrossWeight: string | null;
  cartonVolume: string | null;
}
/** 按产品的装箱资料算箱数、重量和体积。不满一箱的算一箱;没有装箱资料的返回空 */
export function packingOf(quantity: string, p: PackingData) {
  if (p.qtyPerCarton === null || isZero(p.qtyPerCarton)) return { cartons: null, netWeight: null, grossWeight: null, volume: null };
  const per = toInteger(p.qtyPerCarton, 4);
  const cartons = (toInteger(quantity, 4) + per - 1n) / per;
  const total = (each: string | null, scale: number) => (each === null ? null : fromInteger(toInteger(each, scale) * cartons, scale));
  return {
    cartons: Number(cartons),
    netWeight: total(p.cartonNetWeight, 4),
    grossWeight: total(p.cartonGrossWeight, 4),
    volume: total(p.cartonVolume, 6),
  };
}

/** 凑满整箱的数量:12 个一箱,买 30 个就是 36 */
export function wholeCartons(quantity: string, qtyPerCarton: string) {
  const per = toInteger(qtyPerCarton, 4);
  if (per <= 0n) return quantity;
  return fromInteger(((toInteger(quantity, 4) + per - 1n) / per) * per, 4);
}
