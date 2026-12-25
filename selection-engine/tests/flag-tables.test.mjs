// flag-tables.test.mjs — 五个程序的参数表与程序真实读取必须一致（两个方向）。
//
// 为什么要盯（2026-12-08 核对时发现）：参数表是卖家入口（ask.json → route）的唯一白名单。
// 以前只有"workflows.json 里用到的参数必须在表里"这一个方向的检查，程序新加的参数没人登记——
// 选品有四十多个真实参数（含 --price-floor / --max-per-category / --from-history）从卖家入口传不进去，
// 日报连 --site / --fields 都传不进去，全被判成"不认识的参数"。登记了却没人读的（环节剧本的 --as-of）也在这里露馅。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PROGRAMS} from '../programs/catalog.mjs';
import {validateAsk} from '../programs/ask.mjs';

const here = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

/** 每个程序"读命令行参数"的源码：入口文件 + 入口所在的子目录（flow 一类从入口拿 args） */
const SOURCES = {
  select: ['programs/select.mjs', 'programs/select'],
  stage: ['programs/stage.mjs', 'programs/stage'],
  dive: ['programs/dive.mjs'],
  market: ['programs/market.mjs'],
  brief: ['programs/brief.mjs', 'programs/brief/flow.mjs'],
};
// help 各程序自己处理；node_id / name 是"发给接口的参数对象"里的键（collect.mjs 的 callOnce 里参数对象也叫 args）
const NOT_FLAGS = new Set(['help', 'node_id', 'name']);

const walk = (p) =>
  statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => walk(join(p, n))) : p.endsWith('.mjs') ? [p] : [];

/** 程序真实读取的参数名：args['x'] / args.x / 参数名表 ['x', 'camelKey']（循环读的） */
export function flagsReadBy(src) {
  const code = src
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
  return new Set([
    ...[...code.matchAll(/\bargs\['([a-z][a-z0-9-]*)'\]/g)].map((m) => m[1]),
    ...[...code.matchAll(/\bargs\.([a-z][a-z0-9-]*)\b/g)].map((m) => m[1]),
    ...[...code.matchAll(/\[\s*'([a-z][a-z0-9]*(?:-[a-z0-9]+)+)'\s*,\s*'[A-Za-z][A-Za-z0-9]*'\s*\]/g)].map((m) => m[1]),
  ]);
}

const sourceOf = (name) => {
  const files = SOURCES[name].flatMap((rel) => walk(here(rel)));
  // F-008 拆分出的同目录 *.part-*.mjs 属于同一程序的源码，参数读取检查要一起读
  const withParts = [...files];
  for (const f of files) {
    if (!f.endsWith('.mjs')) continue;
    const dir = dirname(f);
    const base = basename(f, '.mjs');
    for (const n of readdirSync(dir)) {
      if (n.startsWith(base + '.part-') && n.endsWith('.mjs')) withParts.push(join(dir, n));
    }
  }
  return withParts.map((f) => readFileSync(f, 'utf8')).join('\n');
};

for (const name of Object.keys(SOURCES)) {
  test(`${name}：程序读了哪些参数，参数表就得登记哪些（不然卖家入口传不进去）`, () => {
    const flags = PROGRAMS[name].flags;
    const read = [...flagsReadBy(sourceOf(name))].filter((f) => !NOT_FLAGS.has(f));
    const missing = read.filter((f) => !flags.includes(f));
    assert.deepEqual(
      missing,
      [],
      `这些参数程序在读、参数表没登记：${missing.join(' ')}——从卖家入口会被判成"不认识的参数"`,
    );
  });

  test(`${name}：参数表登记的每个参数，程序里都得有人读（不留"给了等于没给"的空壳）`, () => {
    const src = sourceOf(name);
    const aliases = /\ba\.([a-z][a-z0-9-]*)\b/g; // market 的视角用别名 a 读参数（a.voice / a.pages）
    const read = new Set([...flagsReadBy(src), ...[...src.matchAll(aliases)].map((m) => m[1])]);
    const dead = PROGRAMS[name].flags.filter((f) => !read.has(f) && !src.includes(`'${f}'`));
    assert.deepEqual(dead, [], `参数表登记了、程序里没人读：${dead.join(' ')}`);
  });
}

test('blueocean 的命令行白名单不能漏掉参数表里登记的蓝海参数（--max-variations 曾被白名单拒掉）', async () => {
  const {KNOWN_FLAGS} = await import('../programs/blueocean.mjs');
  const missing = PROGRAMS.blueocean.flags.filter((f) => !KNOWN_FLAGS.has(f));
  assert.deepEqual(missing, [], '参数表登记了、蓝海白名单没放行：' + missing.join(' '));
  assert.ok(KNOWN_FLAGS.has('help'), 'help 仍应由命令行白名单放行');
  assert.deepEqual(
    [...KNOWN_FLAGS].filter((f) => f !== 'help').sort(),
    [...PROGRAMS.blueocean.flags].sort(),
    '蓝海命令行白名单应与参数表 BLUEOCEAN_FLAGS 完全一致（除 help）',
  );
});

test('参数表没有重复项（重复说明补表时抄重了）', () => {
  for (const [name, p] of Object.entries(PROGRAMS)) {
    const dup = p.flags.filter((f, i) => p.flags.indexOf(f) !== i);
    assert.deepEqual(dup, [], `${name} 的参数表有重复：${dup.join(' ')}`);
  }
});

test('卖家入口放得进文档里天天在用的参数（以前全被拒）', () => {
  const sel = validateAsk({
    stages: [1],
    preset: 'selection-low-barrier',
    params: {
      'price-floor': 15,
      'price-ceiling': 60,
      'max-per-category': 1,
      'from-history': 0,
      'fresh-first': true,
      'ad-share-max': 50,
      'flop-skip': 2,
    },
  });
  assert.ok(sel.ok, sel.errors.join('；'));
  const brief = validateAsk({stages: [48], params: {platform: 'walmart', site: 'US', fields: 'markets', pages: 1}});
  assert.ok(brief.ok, brief.errors.join('；'));
  const dive = validateAsk({stages: [89], params: {id: 'B0TEST', 'discount-pct': 15, 'sales-history': true}});
  assert.ok(dive.ok, dive.errors.join('；'));
  // 不存在的参数照旧拒
  assert.equal(validateAsk({stages: [1], preset: 'selection-low-barrier', params: {'no-such-flag': 1}}).ok, false);
});
