import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// 各模块的文字最后合在一起,名称重复时后面的会盖掉前面的:客户退款报错时可能显示成出口退税的说明
it('界面文字的名称在各个文件里不重复', () => {
  const src = new URL('../src/', import.meta.url);
  const names = (file: string) => [...readFileSync(new URL(file, src), 'utf8').matchAll(/^ {2}'?([\w.-]+)'?: ?(?:\[|'|"|`|$)/gm)].map((m) => m[1]!);
  const modules = readdirSync(new URL('texts/', src)).map((f) => `texts/${f}`);
  const seen = new Map<string, string>();
  const repeated: string[] = [];
  for (const file of ['i18n.ts', ...modules]) {
    // i18n.ts 里中文和英文各写一遍
    for (const name of new Set(names(file))) {
      if (seen.has(name)) repeated.push(`${name}: ${seen.get(name)}, ${file}`);
      seen.set(name, file);
    }
  }
  expect(modules.length).toBeGreaterThan(5);
  expect(repeated).toEqual([]);
});
