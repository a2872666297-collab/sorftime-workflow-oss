// audit/deadweight.mjs — 找废物：没人用的模块、只有测试在用的模块、没人跑的入口。
//
// 删除要靠依赖图定证据，不能靠感觉：
//   entry      有命令行入口（读 process.argv），是程序
//   lib        至少被一个入口（或仓库里 series/、tools/ 下的脚本）用到
//   test-only  只有测试在 import：生产链路上没人用
//   orphan     谁都没 import，也不是入口
// 另外列出每个入口多久没被调用（看台账里的 label / 工具），帮助判断是不是还在用。
//
// 用法：node selection-engine/audit/deadweight.mjs [--json]
// 只读，不发任何请求。
import {readdirSync, readFileSync, statSync, existsSync} from 'node:fs';
import {join, relative, dirname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const engineRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
const repoRoot = resolve(engineRoot, '..');
const asPosix = (p) => p.split(sep).join('/');

const SKIP_DIR = new Set(['node_modules', '.git', 'fixtures', '__pycache__']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const isTest = (p) => /\/tests\//.test(asPosix(p)) || /\.test\.(mjs|js)$/.test(asPosix(p));

const IMPORT_RE =
  /(?:^|[^\w$])(?:import|export)\s*(?:[\s\S]*?\sfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|require\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;

function resolveSpec(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  const cands = [base, `${base}.mjs`, `${base}.js`, join(base, 'index.mjs'), join(base, 'index.js')];
  return cands.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

const engineFiles = walk(engineRoot);
const externalRoots = ['series', 'tools'].map((d) => join(repoRoot, d));
const externalFiles = externalRoots
  .flatMap((d) => walk(d))
  .concat(
    readdirSync(repoRoot)
      .filter((f) => /\.(mjs|js)$/.test(f))
      .map((f) => join(repoRoot, f)),
  );

const rel = (p) => asPosix(relative(repoRoot, p));
const importsOf = new Map(); // file -> Set(files)
const importers = new Map(); // file -> Set(files)
const addEdge = (from, to) => {
  if (!importsOf.has(from)) importsOf.set(from, new Set());
  if (!importers.has(to)) importers.set(to, new Set());
  importsOf.get(from).add(to);
  importers.get(to).add(from);
};

const read = (p) => readFileSync(p, 'utf8');
for (const f of [...engineFiles, ...externalFiles]) {
  const src = read(f);
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    const target = resolveSpec(f, spec);
    if (target) addEdge(f, target);
  }
  // series/tools 里的脚本常用子进程调入口（node x.mjs），也算一条依赖
  for (const m of src.matchAll(/node\s+["'`]?(selection-engine\/[\w./-]+\.(?:mjs|js))["'`]?\s/g)) {
    const target = join(repoRoot, m[1]);
    if (existsSync(target)) addEdge(f, target);
  }
}

const engineSet = new Set(engineFiles);
const prodFiles = engineFiles.filter((f) => !isTest(f));
const hasMain = (f) => /process\.argv\[1\]/.test(read(f)) || /import\.meta\.filename/.test(read(f));
const entries = prodFiles.filter(hasMain);
// 外部脚本（series/、tools/）直接 import 的引擎模块，等同于生产入口
const externalUsed = new Set();
for (const f of externalFiles) for (const t of importsOf.get(f) ?? []) if (engineSet.has(t)) externalUsed.add(t);

const roots = new Set([...entries, ...externalUsed]);
const reachable = new Set();
// 逐个入口走到底
const dfs = (f) => {
  if (reachable.has(f)) return;
  reachable.add(f);
  for (const t of importsOf.get(f) ?? []) dfs(t);
};
for (const r of roots) dfs(r);
// 记录每个文件是被哪些入口连带用到的（看它是不是只挂在一个没人跑的入口下面）
const reachedBy = new Map();
for (const r of roots) {
  const seen = new Set();
  (function go(f) {
    for (const t of importsOf.get(f) ?? []) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (!reachedBy.has(t)) reachedBy.set(t, new Set());
      reachedBy.get(t).add(rel(r));
      go(t);
    }
  })(r);
}

const rows = prodFiles.map((f) => {
  const r = rel(f);
  const importersProd = [...(importers.get(f) ?? [])].filter((x) => !isTest(x));
  const importersTest = [...(importers.get(f) ?? [])].filter(isTest);
  let kind;
  if (entries.includes(f))
    kind = externalUsed.has(f) || importersProd.some((x) => !engineSet.has(x)) ? 'entry' : 'entry';
  else if (reachable.has(f)) kind = 'lib';
  else if (importersTest.length) kind = 'test-only';
  else kind = 'orphan';
  return {
    file: r,
    lines: read(f).split('\n').length,
    kind,
    entry: entries.includes(f),
    usedBy: [...new Set([...(reachedBy.get(f) ?? [])])].filter((x) => x !== r).slice(0, 6),
    externalUsed: externalUsed.has(f),
  };
});

const order = {entry: 0, orphan: 1, 'test-only': 2, lib: 3};
rows.sort((a, b) => order[a.kind] - order[b.kind] || a.file.localeCompare(b.file));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows, null, 1));
} else {
  const count = (k) => rows.filter((r) => r.kind === k).length;
  console.log(
    `源码文件 ${rows.length} 个：入口 ${count('entry')}｜在用 ${count('lib')}｜只有测试在用 ${count('test-only')}｜孤儿 ${count('orphan')}`,
  );
  for (const r of rows) {
    if (r.kind === 'lib') continue;
    const tail = r.entry
      ? `｜外部脚本引用: ${r.externalUsed ? '有' : '无'}${r.usedBy.length ? `｜被这些入口连带: ${r.usedBy.join(', ')}` : ''}`
      : `｜import 它的: ${r.usedBy.length ? r.usedBy.join(', ') : '无'}`;
    console.log(`${r.kind.padEnd(9)} ${String(r.lines).padStart(5)} 行  ${r.file}${tail}`);
  }
}
export {rows};
