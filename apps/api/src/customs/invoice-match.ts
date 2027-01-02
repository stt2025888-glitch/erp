import { z } from 'zod';
import { day, id as idField, multiply, TAX_INVOICE_KINDS } from '@erp/shared';
import { D } from '../decimal.js';

// 从税务平台导入的发票,跟供应商和采购单对上。规则见 docs/customs.md

const decimalText = z.string().regex(/^\d{1,14}(\.\d{1,8})?$/);
export const matchInput = z.object({
  invoices: z
    .array(
      z.object({
        invoiceNo: z.string().min(1).max(40),
        kind: z.enum(TAX_INVOICE_KINDS),
        date: day(),
        sellerName: z.string().max(300),
        sellerTaxNo: z.string().max(50),
        /** 名称对不上时,人选的供应商 */
        supplierId: idField().nullish(),
        lines: z.array(z.object({ nameZh: z.string().max(300), spec: z.string().max(300), quantity: decimalText.nullable(), amount: decimalText, tax: decimalText })).max(200),
      }),
    )
    .min(1)
    .max(500),
});
export type MatchInput = z.output<typeof matchInput>;

/** 比名称时不管全角半角、空格和大小写 */
export const plain = (v: string) => v.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
/** 数电票的品名前面带着税收分类,例如 *塑料制品*水杯 */
export const goodsName = (v: string) => plain(v.replace(/^\s*[*＊][^*＊]*[*＊]/, ''));

export interface Candidate {
  id: string;
  supplierId: string;
  productCode: string;
  nameZh: string;
  spec: string;
  /** 含税单价;外币采购的没有 */
  unitPrice: string | null;
  /** 收了货还没开票的数量 */
  left: string;
}
interface InvoiceLine {
  nameZh: string;
  spec: string;
  quantity: string | null;
  amount: string;
  tax: string;
}
/** 含税金额跟采购价算出来的差多少:1% 以内当作一样 */
function samePrice(l: InvoiceLine, unitPrice: string | null) {
  if (!unitPrice || !l.quantity) return null;
  const expected = new D(multiply(l.quantity, unitPrice, 2));
  const total = new D(l.amount).plus(l.tax);
  return total.minus(expected).abs().lte(D.max(expected.times('0.01'), '0.1'));
}

/**
 * 每行找一条采购明细:品名或货号要对得上,价格也一样的优先,再按采购单先后。
 * 数量超过还没开票的不配。同一条采购明细可以分几张发票开,配掉多少就少多少。candidates 按采购单先后排好。
 */
export function matchLines(lines: (InvoiceLine & { supplierId: string | null })[], candidates: Candidate[]) {
  const left = new Map(candidates.map((c) => [c.id, new D(c.left)]));
  return lines.map((l) => {
    if (!l.supplierId || !l.quantity) return null;
    const [name, spec] = [goodsName(l.nameZh), plain(l.spec)];
    let best: { c: Candidate; score: number; price: boolean | null } | null = null;
    for (const c of candidates) {
      if (c.supplierId !== l.supplierId || left.get(c.id)!.lt(l.quantity)) continue;
      const [own, code, ownSpec] = [plain(c.nameZh), plain(c.productCode), plain(c.spec)];
      const named = own === name ? 6 : code && (name.includes(code) || spec.includes(code)) ? 5 : own.length > 1 && name.length > 1 && (own.includes(name) || name.includes(own)) ? 2 : 0;
      if (!named) continue;
      const price = samePrice(l, c.unitPrice);
      const score = named * 10 + (price ? 25 : 0) + (ownSpec && spec && (ownSpec.includes(spec) || spec.includes(ownSpec)) ? 5 : 0) + (left.get(c.id)!.eq(l.quantity) ? 2 : 0);
      if (!best || score > best.score) best = { c, score, price };
    }
    if (!best) return null;
    left.set(best.c.id, left.get(best.c.id)!.minus(l.quantity));
    // 品名一样、价格也一样的不用再看;其他的请人核对
    return { purchaseLineId: best.c.id, sure: plain(best.c.nameZh) === name && best.price !== false, samePrice: best.price };
  });
}
