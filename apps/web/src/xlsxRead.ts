// 读 Excel 文件(.xlsx)的工作表,变成一行行文字。只取内容,不管格式;日期在 Excel 里是数字,由用的人自己换算。

async function inflate(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** zip 文件末尾有目录,按目录取出要的几个文件 */
async function unzip(bytes: Uint8Array<ArrayBuffer>, wanted: (name: string) => boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const [method, size] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true)];
    const [nameLength, extra, comment, local] = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (wanted(name)) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.slice(start, start + size);
      files[name] = new TextDecoder().decode(method === 0 ? data : await inflate(data));
    }
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

/** A → 0,AB → 27 */
const columnOf = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
/** Excel 里的小数是二进制存的,0.1 可能写成 0.10000000000000001,按 15 位有效数字还原 */
const numberText = (v: string) => (v.replace(/[-.]/g, '').length > 15 || /e/i.test(v) ? String(Number(Number(v).toPrecision(15))) : v);

/** 只要第一张工作表 */
export const readXlsx = async (bytes: Uint8Array<ArrayBuffer>) => (await readSheets(bytes))[0]!;

/** 所有工作表,按文件里的先后 */
export async function readSheets(bytes: Uint8Array<ArrayBuffer>): Promise<string[][][]> {
  const files = await unzip(bytes, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sheets = Object.keys(files).filter((n) => n.includes('sheet') && n.includes('worksheets')).sort((a, b) => a.length - b.length || a.localeCompare(b));
  if (sheets.length === 0) throw new Error('no sheet');
  const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
  // 注音(rPh)不是内容
  const textOf = (e: Element) => [...e.getElementsByTagName('t')].filter((x) => x.parentElement?.tagName !== 'rPh').map((x) => x.textContent ?? '').join('');
  const shared = files['xl/sharedStrings.xml'] ? [...parse(files['xl/sharedStrings.xml']).getElementsByTagName('si')].map(textOf) : [];
  const rowsOf = (xml: string) => [...parse(xml).getElementsByTagName('row')].map((row) => {
    const cells: string[] = [];
    [...row.getElementsByTagName('c')].forEach((c, i) => {
      const at = c.getAttribute('r') ? columnOf(c.getAttribute('r')!) : i;
      const value = c.getElementsByTagName('v')[0]?.textContent ?? '';
      const type = c.getAttribute('t');
      cells[at] = (type === 's' ? (shared[Number(value)] ?? '') : type === 'inlineStr' ? textOf(c) : type === 'str' ? value : value && numberText(value)).trim();
    });
    return Array.from(cells, (v) => v ?? '');
  });
  return sheets.map((name) => rowsOf(files[name]!));
}
