// tests/select-out-dir.test.mjs — 同一天再跑一轮，不盖上一轮的结果（2026-12-08）
//
// 由来：选品的默认输出目录是"当天 + 打法"（out/boards/<日期>/select-<预设>），同一天再跑一轮就把上一轮的 select.json 盖了。
// 并清单是从磁盘上各轮的输出重并的，被盖掉那一轮出的线索跟着从清单里掉——当天的四条沃尔玛层板线索就是这么掉的
//（记分牌里还登记着，清单里没了）。只打印一句提醒不管用，改成默认顺延到编号目录；要盖的人显式给 --out。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import './_offline.mjs';

const {nextFreeOutDir} = await import('../programs/select.mjs');

const mk = () => {
  const root = mkdtempSync(join(tmpdir(), 'select-out-'));
  return {root, base: join(root, 'select-walmart-blue-ocean')};
};
const withResult = (dir) => {
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'select.json'), '{}');
};

test('默认目录里还没有结果：就写它', () => {
  const {base} = mk();
  assert.equal(nextFreeOutDir(base), base);
});

test('默认目录里已经有今天的 select.json：顺延到 -2、-3 ……每一轮都留着', () => {
  const {base} = mk();
  withResult(base);
  assert.equal(nextFreeOutDir(base), `${base}-2`);
  withResult(`${base}-2`);
  assert.equal(nextFreeOutDir(base), `${base}-3`, '第二个也占了就接着往后');
  writeFileSync(join(base, 'select.json'), JSON.stringify({round: 1}));
  assert.equal(readFileSync(join(base, 'select.json'), 'utf8'), '{"round":1}', '上一轮的结果原样还在，没被碰');
});

test('目录在、但没有 select.json（探路 / 没跑完的那轮）：不算占着，照写它', () => {
  const {base} = mk();
  mkdirSync(base, {recursive: true});
  writeFileSync(join(base, 'probe.json'), '{}');
  assert.equal(nextFreeOutDir(base), base);
  // 中间空着的编号先用
  withResult(base);
  mkdirSync(`${base}-2`, {recursive: true});
  assert.equal(nextFreeOutDir(base), `${base}-2`);
});

test('入口接的是它：没给 --out 走顺延，给了 --out 才写点名的那个目录', () => {
  const src = readFileSync(fileURLToPath(new URL('../programs/select.mjs', import.meta.url)), 'utf8');
  assert.match(src, /const outDir = args\.out \? here\(String\(args\.out\)\) : nextFreeOutDir\(defaultOut\);/);
});
