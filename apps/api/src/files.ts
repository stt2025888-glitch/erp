import type { QUALITY_FILE_TYPES } from '@erp/shared';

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
