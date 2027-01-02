import { compareDecimal, normalizeDecimal } from '@erp/shared';
import { parseTable } from '../master/table';

export interface PastedLine {
  key: string;
  quantity: string | null;
  unitPrice: string | null;
}

/** 客户的数字常带千分位、币种或单位:1,200 pcs、US$ 3.50。看不懂的返回 null */
export function pastedNumber(text: string | undefined, places: number) {
  const found = /^[^\d.,-]*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?[^\d.,-]*$/.exec((text ?? '').trim());
  if (!found) return null;
  const value = normalizeDecimal(`${found[1]!.replaceAll(',', '')}${found[2] ?? ''}`);
  return (value.split('.')[1]?.length ?? 0) > places || value.split('.')[0]!.length > 12 || compareDecimal(value, '0') < 0 ? null : value;
}

/** 从 Excel 粘贴的明细:第一列产品编号或客户货号,第二列数量,第三列单价(可以没有)。第一行是标题就跳过 */
export function pastedLines(text: string): PastedLine[] {
  return parseTable(text)
    .map((r) => ({ key: r[0] ?? '', quantity: pastedNumber(r[1], 4), unitPrice: pastedNumber(r[2], 6) }))
    .filter((r, i) => r.key && !(i === 0 && r.quantity === null));
}
