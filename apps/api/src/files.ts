import type { QUALITY_FILE_TYPES, SALES_FILE_TYPES } from '@erp/shared';

/** 只按文件内容判断格式,不相信文件名和浏览器说的类型 */
export function sniff(b: Buffer): (typeof QUALITY_FILE_TYPES)[number] | null {
  const ascii = (from: number, to: number) => b.toString('latin1', from, to);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** 再加上 Excel 和 Word 的新格式。它们都是 ZIP,看里面有没有固定的文件名;带宏的不收 */
export function sniffDocument(b: Buffer): (typeof SALES_FILE_TYPES)[number] | null {
  const known = sniff(b);
  if (known) return known;
  if (b.toString('latin1', 0, 4) !== 'PK\x03\x04' || !b.includes('[Content_Types].xml') || b.includes('vbaProject.bin')) return null;
  if (b.includes('xl/workbook')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (b.includes('word/document')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return null;
}

/** 图片直接显示,其他的下载 */
export const disposition = (file: { mime: string; name: string }) =>
  `${file.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`;
