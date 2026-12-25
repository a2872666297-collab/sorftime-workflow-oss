// raw-log-readers.test.mjs — 生产代码不许各自打开原始留痕：读一律走 audit/raw-log-store.mjs（2026-12-14）
//
// 为什么：留痕切分成多份之后，读取方如果还各自 open demo_raw.jsonl，就只能看见遗留文件里
// 那点历史，新写进 demo_raw/ 的记录一条都读不到——报告里的数字就断了溯源。
// 这条测试把"读取方都走统一入口"钉死：14 个审计脚本必须 import 留痕模块、不许自己开文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {basename, dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const engineRoot = fileURLToPath(new URL('../', import.meta.url));

// 唯一允许自己碰留痕文件的地方：统一读写口、迁移工具、守卫、两个写入端
const ALLOW = new Set([
  'audit/raw-log-store.mjs',
  'audit/raw-log-migrate.mjs',
  'audit/rawlog-guard.mjs',
  'platforms/core/mcp.mjs',
  'platforms/core/cli.mjs',
]);

// 读留痕的审计脚本（一个不少）
const READERS = [
  'audit/ali1688-health.mjs',
  'audit/cli-verify.mjs',
  'audit/conclusion-half-life.mjs',
  'audit/entry-headroom-research.mjs',
  'audit/index-price-holdout.mjs',
  'audit/index-profile-crosscheck.mjs',
  'audit/light-form-prior.mjs',
  'audit/nonamazon-word-bank-build.mjs',
  'audit/parse-verify.mjs',
  'audit/physical-prior-build.mjs',
  'audit/picks-provenance.mjs',
  'audit/tool-usage.mjs',
  'audit/trend-cache-from-raw.mjs',
  'audit/word-bank-build.mjs',
];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, {withFileTypes: true})) {
    if (['node_modules', '.git', 'out', 'archive', 'fixtures', 'tests'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

const codeOf = (src) =>
  src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

test('14 个读取方都走留痕模块：不许自己开文件、不许自己用 readline', () => {
  const problems = [];
  for (const rel of READERS) {
    const abs = join(engineRoot, rel);
    const dir = dirname(abs);
    const prefix = basename(abs, '.mjs') + '.part-';
    const family = [
      abs,
      ...readdirSync(dir)
        .filter((n) => n.startsWith(prefix) && n.endsWith('.mjs'))
        .map((n) => join(dir, n)),
    ];
    const src = family.map((f) => readFileSync(f, 'utf8')).join('\n');
    if (!/raw-log-store\.mjs/.test(src)) problems.push(rel + ' 没有 import raw-log-store.mjs');
    if (/createReadStream\s*\(/.test(src)) problems.push(rel + ' 还在自己 createReadStream');
    if (/createInterface\s*\(/.test(src)) problems.push(rel + ' 还在自己用 readline');
  }
  assert.deepEqual(problems, []);
});

test('生产代码里没有别处直接打开 demo_raw.jsonl', () => {
  const problems = [];
  // 按模块家族扫描：入口 + *.part-*.mjs 属于同一逻辑模块（拆分后单看 part 会误报）
  const families = new Map();
  for (const file of walk(engineRoot)) {
    const rel = relative(engineRoot, file).replace(/\\/g, '/');
    if (ALLOW.has(rel)) continue;
    const key = rel.replace(/\.part-\d+\.mjs$/, '.mjs');
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(file);
  }
  for (const [rel, familyFiles] of families) {
    const src = familyFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
    const code = familyFiles.map((f) => codeOf(readFileSync(f, 'utf8'))).join('\n');
    if (!/demo_raw/.test(code)) continue;
    if (/createReadStream\s*\([^)]*demo_raw|readFileSync\s*\([^)]*demo_raw|openSync\s*\([^)]*demo_raw/.test(code)) {
      problems.push(rel + ' 直接打开了 demo_raw.jsonl');
      continue;
    }
    // 提到留痕路径、又不是统一入口、却自己读文件（变量名不一定是 demo_raw）：一律判不合格
    if (!/raw-log-store\.mjs/.test(src) && /createReadStream\s*\(|createInterface\s*\(/.test(code)) {
      problems.push(rel + ' 提到留痕却自己读文件');
    }
  }
  assert.deepEqual(problems, []);
});
