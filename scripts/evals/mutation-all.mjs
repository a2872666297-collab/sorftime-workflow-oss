// @ts-check
// scripts/evals/mutation-all.mjs — 全仓库变异测试的分片、可续跑执行器。
//
// 每个有直接测试或子进程测试的生产文件单独跑 Stryker：只带直接 import 它的测试（Test 文件显式 import 的模块，或经 tests/_*-helpers.mjs 等测试夹具链 import 的模块）；
// 顶层执行、不能安全 import 的 CLI 目标，认“测试源码里明确写出目标仓库相对路径、由子进程真实执行”的用例（mode=spawn）；
// 只有传递覆盖（没有直接/子进程测试）的生产文件不单独作为变异目标；没有可用测试的记 no-tests（不假装覆盖）。
// 测试过滤：不跑依赖沙箱外 out/ 产物的 gate.test.mjs；源码断言用例（读生产源码文本并断言）按目标用 --test-skip-pattern 跳过。
// Stryker JSON 显示 0 个变异体的纯转出口 barrel 标 skipped-no-mutants，不算失败。
// 注释会先被剥掉再匹配 import / 路径：写成 "// import 'x'" 的注释不算关联。
// 结果写 out/audit/mutation/all/raw/<hash>.json，汇总写 summary-latest.json。
// 全量运行很久（不同模块 5 分钟到几小时不等），所以按文件落盘、默认跳过已有结果，可 --shard 分片。

import {isMainModule} from '../../selection-engine/platforms/core/is-main.mjs';
import {findSourceAssertionCases} from './mutation-source-asserts.mjs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync, readFileSync, readdirSync, statSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

// @ts-check
export const repoRoot = join(fileURLToPath(new URL('../..', import.meta.url)));
export const WORK_ROOT = join(repoRoot, 'out', 'audit', 'mutation', 'all');
export const REPORT_DIR = join(WORK_ROOT, 'raw');
export const CONFIG_DIR = join(WORK_ROOT, 'configs');
export const LOG_DIR = join(WORK_ROOT, 'logs');
export const STRYKER_BIN = join(repoRoot, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js');
export const SOURCE_ROOTS = ['selection-engine', 'scripts'];
export const GATE_TEST = 'selection-engine/tests/gate.test.mjs';
export const IMPORT_RE = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
export const STRING_RE = /(['"`])([^'"`\r\n]+)\1/g;
// spawn 关联只认会起子进程的测试文件：只是把路径列在清单里（如 typecheck-scope 的 CORE_FILES）或当断言夹具的测试不算。
export const SPAWN_CALL_RE = /\b(?:runNode|spawnSync|spawn|execFileSync|execFile)\s*\(/;
export const HELP = `全仓库变异测试（按文件分片、可续跑）
  npm run mutation:all
  npm run mutation:all -- --list
  npm run mutation:all -- --only=runtime/trace.mjs
  npm run mutation:all -- --shard=1/4
  npm run mutation:all -- --limit=5 --force

选项：
  --list               只看计划（每个目标文件有多少关联测试），不跑 Stryker
  --only=<子串>        只跑路径包含该子串的模块（可多次给）
  --exclude=<子串>     排除路径包含该子串的模块（可多次给；先筛 only 再排 exclude）
  --shard=<第几>/<共几份>  按排序后的文件序号取模分片，从 1 开始
  --limit=<N>          最多跑 N 个（在 shard/only 之后）
  --force              重跑已有结果（默认跳过已有结果，可断点续跑）
  --concurrency=<N>    单个 Stryker 进程的并发，默认 2
  --file-timeout-min=<N> 单个文件的硬超时，默认 30 分钟
  --help

范围：${SOURCE_ROOTS.join('、')} 下的 .mjs（排除 tests、fixtures）；测试是 selection-engine/tests/*.test.mjs，共用夹具是 tests/_*.mjs。
直接测试 = 测试文件或其 tests/_*-helpers.mjs 测试夹具链显式 import 该模块；顶层执行的 CLI 目标（不能安全 import）另外认 spawn 测试：
测试源码（剥掉注释后）里明确写出目标的仓库相对路径（如 'selection-engine/audit/xxx.mjs'），且该测试里有子进程执行调用（runNode/spawnSync 等）。
只有传递覆盖（没有直接/spawn 测试）的生产文件不单独作为变异目标；没有可用测试的 → no-tests。
测试过滤：不跑 gate.test.mjs（它依赖沙箱忽略的 out/ 产物）；源码断言用例（读生产源码文本并断言）按目标映射后用 --test-skip-pattern 跳过。
Stryker JSON 显示 0 个变异体的纯转出口 barrel 文件标 skipped-no-mutants，不算失败。
每个目标生成独立配置、原始 JSON 在 out/audit/mutation/all/raw/，日志在 logs/，汇总写 out/audit/mutation/all/summary-latest.json。
完整跑完可能很久；先 --list 看规模，再 --shard 分给不同时段/机器。`;
/** @param {string} abs @param {string} root @returns {string} */
export function relPath(abs, root) {
  return relative(root, abs).split(sep).join('/');
}
/** @param {string} dir @param {string[]} out */
export function walkMjs(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'tests' || name === 'fixtures') continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walkMjs(abs, out);
    else if (name.endsWith('.mjs')) out.push(abs);
  }
  return out;
}
/**
 * 剥掉 JS 源码里的行注释 // 与块注释 /* *\/（保留字符串/模板字符串/正则字面量里的内容）。
 * 只给“静态 import / 路径字符串”关联识别用：注释里的 import 或路径字符串不能伪装成测试关联。
 * @param {string} source @returns {string}
 */
export function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  let lastSig = '';
  const n = source.length;
  const REGEX_PREFIX = new Set([
    '',
    '(',
    ',',
    '=',
    ':',
    '[',
    '!',
    '&',
    '|',
    '?',
    '{',
    '}',
    ';',
    '+',
    '-',
    '*',
    '%',
    '<',
    '>',
    '~',
    '^',
  ]);
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      lastSig = ch;
      continue;
    }
    // 正则字面量：按前一个有效字符判断（避免把 /['"]/ 里的引号当字符串开头而吞掉后面的注释）
    if (ch === '/' && REGEX_PREFIX.has(lastSig)) {
      out += ch;
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\') {
          out += source[i + 1] ?? '';
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          break;
        } else if (c === '\n') {
          i += 1;
          break;
        }
        i += 1;
      }
      lastSig = '/';
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) lastSig = ch;
    i += 1;
  }
  return out;
}
/**
 * 子进程真实执行型关联：测试源码（剥注释后）既出现目标仓库相对路径的完整字符串字面量，
 * 又含子进程执行调用（runNode / spawnSync / spawn / execFileSync / execFile）。
 * 口径：测试明确写出 'selection-engine/audit/xxx.mjs' 或 'scripts/ci/xxx.mjs' 并把该路径交给子进程跑；
 * 只列文件清单、不执行子进程的测试不算。
 * @param {string} file @param {Set<string>} prodSet @returns {string[]}
 */
export function spawnRefsOf(file, prodSet) {
  const source = stripComments(readFileSync(file, 'utf8'));
  const refs = new Set();
  if (!SPAWN_CALL_RE.test(source)) return [];
  for (const match of source.matchAll(STRING_RE)) {
    const spec = match[2].replaceAll('\\\\', '/');
    if (prodSet.has(spec)) refs.add(spec);
  }
  return [...refs];
}
/** @param {string} file @param {Set<string>} known @param {string} root @returns {string[]} */
export function importsOf(file, known, root) {
  const source = stripComments(readFileSync(file, 'utf8'));
  const deps = new Set();
  for (const match of source.matchAll(IMPORT_RE)) {
    const spec = match[1];
    if (!spec.startsWith('.')) continue;
    let abs = resolve(dirname(file), spec);
    if (!abs.endsWith('.mjs')) {
      if (existsSync(`${abs}.mjs`)) abs = `${abs}.mjs`;
      else if (existsSync(join(abs, 'index.mjs'))) abs = join(abs, 'index.mjs');
    }
    if (!existsSync(abs)) continue;
    const rel = relPath(abs, root);
    if (known.has(rel)) deps.add(rel);
  }
  return [...deps];
}
/** @param {string} root */
export function buildMutationPlan(root = repoRoot) {
  /** @type {string[]} */
  const allAbs = [];
  for (const dir of SOURCE_ROOTS) {
    const abs = join(root, dir);
    if (existsSync(abs)) walkMjs(abs, allAbs);
  }
  const testsAbs = [];
  const testsRoot = join(root, 'selection-engine', 'tests');
  if (existsSync(testsRoot)) {
    for (const name of readdirSync(testsRoot)) {
      if (name.endsWith('.mjs')) testsAbs.push(join(testsRoot, name));
    }
  }
  const all = [...allAbs, ...testsAbs].map((abs) => relPath(abs, root));
  const known = new Set(all);
  const edges = new Map();
  for (const rel of all) edges.set(rel, importsOf(join(root, rel), known, root));
  const prod = all
    .filter((rel) => !rel.startsWith('selection-engine/tests/') && !rel.split('/').includes('fixtures'))
    .sort();
  const prodSet = new Set(prod);
  const tests = all.filter((rel) => rel.endsWith('.test.mjs')).sort();
  const direct = new Map(prod.map((rel) => [rel, /** @type {string[]} */ ([])]));
  // 测试共用夹具抽到 tests/_*-helpers.mjs 后，helper 链上的生产模块仍算这些测试的直接覆盖。
  const isTestHelper = (rel) =>
    rel.startsWith('selection-engine/tests/') && rel.endsWith('.mjs') && !rel.endsWith('.test.mjs');
  const directDepsOfTest = (test) => {
    const found = new Set();
    const seen = new Set();
    const stack = [...(edges.get(test) ?? [])];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      if (direct.has(cur)) {
        found.add(cur);
        continue;
      }
      if (isTestHelper(cur)) {
        for (const dep of edges.get(cur) ?? []) if (!seen.has(dep)) stack.push(dep);
      }
    }
    return found;
  };
  for (const test of tests) {
    for (const dep of directDepsOfTest(test)) direct.get(dep).push(test);
  }
  const spawn = new Map(prod.map((rel) => [rel, /** @type {string[]} */ ([])]));
  /** @type {Map<string, string[]>} */
  const spawnTargetsByTest = new Map();
  for (const test of tests) {
    const spawned = spawnRefsOf(join(root, test), prodSet);
    spawnTargetsByTest.set(test, spawned);
    for (const dep of spawned) spawn.get(dep).push(test);
  }
  const transitive = new Map(prod.map((rel) => [rel, /** @type {string[]} */ ([])]));
  for (const test of tests) {
    const seen = new Set();
    // 子进程测试真实执行目标脚本，脚本 import 的拆分模块同样被覆盖：把 spawn 目标也纳入传递闭包。
    const stack = [test, ...(spawnTargetsByTest.get(test) ?? [])];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      if (prodSet.has(cur)) transitive.get(cur).push(test);
      for (const dep of edges.get(cur) ?? []) if (!seen.has(dep)) stack.push(dep);
    }
  }
  const sourceAssertions = findSourceAssertionCases({root, prod});
  /** @type {Map<string, Map<string, Set<string>>>} */
  const skipByTargetFile = new Map();
  for (const item of sourceAssertions) {
    for (const target of item.targets) {
      if (!skipByTargetFile.has(target)) skipByTargetFile.set(target, new Map());
      const byFile = skipByTargetFile.get(target);
      if (!byFile.has(item.file)) byFile.set(item.file, new Set());
      byFile.get(item.file).add(item.name);
    }
  }
  /** @type {Array<{target: string, tests: string[], mode: string, skipTests?: string[]}>} */
  const targets = [];
  let excludedTransitive = 0;
  for (const target of prod) {
    const rawDirect = direct.get(target) ?? [];
    const rawSpawn = spawn.get(target) ?? [];
    const directTests = rawDirect.filter((t) => t !== GATE_TEST);
    const spawnTests = rawSpawn.filter((t) => t !== GATE_TEST);
    if (!directTests.length && !spawnTests.length) {
      if (!rawDirect.length && !rawSpawn.length && (transitive.get(target) ?? []).length) {
        excludedTransitive += 1;
        continue;
      }
      targets.push({target, tests: [], mode: 'no-tests'});
      continue;
    }
    const selectedTests = directTests.length ? directTests : spawnTests;
    const skipTests = new Set();
    const byFile = skipByTargetFile.get(target);
    if (byFile) {
      for (const test of selectedTests) {
        for (const name of byFile.get(test) ?? []) skipTests.add(name);
      }
    }
    /** @type {{target: string, tests: string[], mode: string, skipTests?: string[]}} */
    const entry = {target, tests: selectedTests, mode: directTests.length ? 'direct' : 'spawn'};
    if (skipTests.size) entry.skipTests = [...skipTests].sort();
    targets.push(entry);
  }
  return {
    targets,
    scope: {
      sources: SOURCE_ROOTS,
      testRoot: 'selection-engine/tests',
      totalTargets: prod.length,
      plannedTargets: targets.length,
    },
    stats: {
      direct: targets.filter((t) => t.mode === 'direct').length,
      spawn: targets.filter((t) => t.mode === 'spawn').length,
      transitive: excludedTransitive,
      noTests: targets.filter((t) => t.mode === 'no-tests').length,
    },
  };
}
/** @param {string} target */
export function hashTarget(target) {
  return createHash('sha1').update(target).digest('hex').slice(0, 16);
}
/** 把用例名编成精确匹配的正则；引号/% 走十六进制转义，避免 Windows cmd 解析出错。 @param {string[]} skipTests */
export function skipPatternFor(skipTests) {
  const escape = (name) =>
    name
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replaceAll('"', '\\x22')
      .replaceAll('%', '\\x25');
  const names = [...new Set(skipTests)].map(escape);
  return `^(?:${names.join('|')})$`;
}
/** @param {string[]} tests @param {string[]} [skipTests] */
export function commandFor(tests, skipTests = []) {
  const quote = (s) => `"${s.replaceAll('"', '\\"')}"`;
  const skip = skipTests.length ? ` --test-skip-pattern=${quote(skipPatternFor(skipTests))}` : '';
  return `node --test${skip} ${tests.map(quote).join(' ')}`;
}
/** @param {Record<string, number>} counts */
export function summarizeCounts(counts) {
  const killed = counts.Killed ?? 0;
  const survived = counts.Survived ?? 0;
  const timeout = counts.Timeout ?? 0;
  const noCoverage = counts.NoCoverage ?? 0;
  const runtimeError = counts.RuntimeError ?? 0;
  const compileError = counts.CompileError ?? 0;
  const relevant = killed + survived + timeout + noCoverage + runtimeError + compileError;
  return {killed, relevant, score: relevant ? Math.round((killed / relevant) * 10000) / 100 : 0};
}

// @ts-check

/**
 * Stryker JSON 没有目标条目、且日志写明 0 个变异体（纯转出口 barrel / 无可变异代码）。
 * @param {any} report @param {string} logText @returns {boolean}
 */
export function isZeroMutantRun(report, logText) {
  return Object.keys(report?.files ?? {}).length === 0 && /with 0 mutant\(s\)/.test(logText);
}

/**
 * @param {{root?:string, targets:Array<{target:string,tests:string[],mode:string,skipTests?:string[]}>, concurrency?:number, fileTimeoutMin?:number, force?:boolean}} opts
 */
export function runMutationPlan({root = repoRoot, targets, concurrency = 2, fileTimeoutMin = 30, force = false}) {
  mkdirSync(REPORT_DIR, {recursive: true});
  mkdirSync(CONFIG_DIR, {recursive: true});
  mkdirSync(LOG_DIR, {recursive: true});
  const results = [];
  let index = 0;
  for (const item of targets) {
    index += 1;
    const hash = hashTarget(item.target);
    const reportPath = join(REPORT_DIR, `${hash}.json`);
    const errorPath = join(REPORT_DIR, `${hash}.error.json`);
    if (item.mode === 'no-tests') {
      results.push({target: item.target, mode: item.mode, tests: 0, status: 'no-tests'});
      console.log(`[${index}/${targets.length}] ${item.target} — no-tests（跳过）`);
      continue;
    }
    if (!force && existsSync(reportPath)) {
      results.push({target: item.target, mode: item.mode, tests: item.tests.length, status: 'cached'});
      console.log(`[${index}/${targets.length}] ${item.target} — 已有结果，跳过（--force 重跑）`);
      continue;
    }
    rmSync(reportPath, {force: true});
    rmSync(errorPath, {force: true});
    // 临时沙箱放到系统临时目录，绝不在仓库根下：Stryker 找 node_modules 的 findNodeModulesList()
    // 会遍历整个 process.cwd()，并不会看 ignorePatterns；并发的 .stryker-tmp-* 被另一个进程清掉时
    // 就会 ENOENT（2026-12-15 实测：一轮 4 shard 里 2 个目标因此失败）。同时不再复制 out/series。
    // 用 pid 隔离；万一上一轮超时后文件系统还短暂锁着旧目录，也不会挡住这次重跑。
    const tempDirName = join(tmpdir(), 'sorftime-stryker', `${hash}-${process.pid}`);
    try {
      rmSync(tempDirName, {recursive: true, force: true});
    } catch {
      // 新的唯一目录一般不存在；清不掉就交给系统临时目录打扫。
    }
    const configPath = join(CONFIG_DIR, `${hash}.json`);
    /** @type {any} */
    const config = {
      $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
      packageManager: 'npm',
      testRunner: 'command',
      commandRunner: {command: commandFor(item.tests, item.skipTests)},
      mutate: [item.target],
      coverageAnalysis: 'off',
      concurrency,
      timeoutMS: 60000,
      dryRunTimeoutMinutes: 10,
      tempDirName,
      // 关掉 Stryker 的全仓 node_modules 扫描（慢且并发时会被别的 shard 删除临时目录搞挂）；
      // 改为 sandbox 建好后用 buildCommand 自己建一个到根 node_modules 的 junction。
      symlinkNodeModules: false,
      // Stryker 默认 disableTypeChecks=true：会在沙箱里给每个 JS 文件顶上补一行 // @ts-nocheck，
      // 把测试镜像里复制出去的仓库源码改花（pre-commit 执行/prettier 全库检查因此失败）。本项目测试用纯 node 跑，不靠 Stryker 关类型检查。
      disableTypeChecks: false,
      buildCommand: 'node scripts/evals/stryker-link-node-modules.mjs',
      // 不要把几百 MB 的 out/备份、series 视频素材或别的 shard 的临时沙箱复制 300 多次。
      // 这些目录不是测试依赖；之前把它们复制进多个并发沙箱时，Stryker 扫描消失的临时子目录会 ENOENT。
      ignorePatterns: ['series', 'archive', 'out', 'demo_raw', 'demo_raw.jsonl', '.stryker-tmp*', '.worktrees'],
      reporters: ['json'],
      jsonReporter: {fileName: reportPath},
      thresholds: {high: 99, low: 80, break: 0},
    };
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const t0 = Date.now();
    const res = spawnSync(process.execPath, [STRYKER_BIN, 'run', configPath], {
      cwd: root,
      encoding: 'utf8',
      env: {...process.env, NO_COLOR: '1', SORFTIME_REPO_ROOT: root},
      maxBuffer: 64 * 1024 * 1024,
      timeout: fileTimeoutMin * 60 * 1000,
    });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const logText = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trimEnd() + '\n';
    writeFileSync(join(LOG_DIR, `${hash}.log`), logText);
    try {
      rmSync(tempDirName, {recursive: true, force: true});
    } catch {
      // Windows 上测试刚退出时偶尔还锁着文件；清理失败不能把整个 shard 带崩、丢掉已完成的报告。
    }
    if (res.error || res.status !== 0 || !existsSync(reportPath)) {
      const reason = res.error ? res.error.message : `exit=${res.status}，没有产出 JSON（看 logs/${hash}.log）`;
      writeFileSync(errorPath, `${JSON.stringify({target: item.target, reason, seconds}, null, 2)}\n`);
      results.push({
        target: item.target,
        mode: item.mode,
        tests: item.tests.length,
        status: 'error',
        error: reason,
        seconds,
      });
      console.log(`[${index}/${targets.length}] ${item.target} — ERROR ${reason}（${seconds}s）`);
      continue;
    }
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const entries = Object.entries(report.files ?? {});
    const entry = entries.find(([key]) => key === item.target || key.endsWith(item.target));
    const mutants = entry?.[1].mutants ?? [];
    const zeroMutantRun = isZeroMutantRun(report, logText);
    if (!entry && !zeroMutantRun) {
      const reason = 'Stryker JSON 里找不到目标文件';
      writeFileSync(errorPath, `${JSON.stringify({target: item.target, reason, seconds}, null, 2)}\n`);
      results.push({
        target: item.target,
        mode: item.mode,
        tests: item.tests.length,
        status: 'error',
        error: reason,
        seconds,
      });
      console.log(`[${index}/${targets.length}] ${item.target} — ERROR ${reason}`);
      continue;
    }
    if (!mutants.length) {
      rmSync(errorPath, {force: true});
      results.push({
        target: item.target,
        mode: item.mode,
        tests: item.tests.length,
        status: 'skipped-no-mutants',
        seconds,
      });
      console.log(`[${index}/${targets.length}] ${item.target} — skipped-no-mutants（无可变异代码）`);
      continue;
    }
    /** @type {Record<string, number>} */
    const counts = {};
    for (const m of mutants) counts[m.status] = (counts[m.status] ?? 0) + 1;
    const score = summarizeCounts(counts).score;
    results.push({
      target: item.target,
      mode: item.mode,
      tests: item.tests.length,
      status: 'ok',
      seconds,
      counts,
      score,
    });
    console.log(
      `[${index}/${targets.length}] ${item.target} — score ${score}%（${summarizeCounts(counts).killed}/${summarizeCounts(counts).relevant}），${seconds}s`,
    );
  }
  return results;
}
/** @param {ReturnType<typeof buildMutationPlan>} plan */
export function buildMutationSummary(plan) {
  /** @type {any[]} */
  const files = [];
  const total = {killed: 0, relevant: 0};
  for (const item of plan.targets) {
    const hash = hashTarget(item.target);
    const reportPath = join(REPORT_DIR, `${hash}.json`);
    const errorPath = join(REPORT_DIR, `${hash}.error.json`);
    const base = {
      target: item.target,
      mode: item.mode,
      tests: item.tests.length,
      skippedTests: (item.skipTests ?? []).length,
    };
    if (item.mode === 'no-tests') {
      files.push({...base, status: 'no-tests'});
      continue;
    }
    if (!existsSync(reportPath)) {
      if (existsSync(errorPath)) {
        files.push({...base, status: 'error', ...JSON.parse(readFileSync(errorPath, 'utf8'))});
      } else {
        files.push({...base, status: 'pending'});
      }
      continue;
    }
    try {
      const report = JSON.parse(readFileSync(reportPath, 'utf8'));
      const entries = Object.entries(report.files ?? {});
      const entry = entries.find(([key]) => key === item.target || key.endsWith(item.target));
      if (!entry) {
        if (entries.length === 0) {
          files.push({...base, status: 'skipped-no-mutants'});
          continue;
        }
        throw new Error('JSON 里找不到目标');
      }
      const mutants = entry[1].mutants ?? [];
      if (!mutants.length) {
        files.push({...base, status: 'skipped-no-mutants'});
        continue;
      }
      /** @type {Record<string, number>} */
      const counts = {};
      for (const m of mutants) counts[m.status] = (counts[m.status] ?? 0) + 1;
      const s = summarizeCounts(counts);
      total.killed += s.killed;
      total.relevant += s.relevant;
      files.push({...base, status: 'ok', counts, killed: s.killed, relevant: s.relevant, score: s.score});
    } catch (e) {
      files.push({...base, status: 'error', error: String(e instanceof Error ? e.message : e)});
    }
  }
  const okFiles = files.filter((f) => f.status === 'ok');
  return {
    at: new Date().toISOString(),
    scope: plan.scope,
    planStats: plan.stats,
    files,
    totals: {
      files: files.length,
      ok: okFiles.length,
      pending: files.filter((f) => f.status === 'pending').length,
      error: files.filter((f) => f.status === 'error').length,
      noTests: files.filter((f) => f.status === 'no-tests').length,
      skippedNoMutants: files.filter((f) => f.status === 'skipped-no-mutants').length,
      killed: total.killed,
      relevant: total.relevant,
      score: total.relevant ? Math.round((total.killed / total.relevant) * 10000) / 100 : 0,
    },
    noTests: files.filter((f) => f.status === 'no-tests').map((f) => f.target),
  };
}
export function writeSummary(plan) {
  const summary = buildMutationSummary(plan);
  writeFileSync(join(WORK_ROOT, 'summary-latest.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}
/** @param {string[]} argv @param {string} name */
export function multiValue(argv, name) {
  const prefix = `--${name}=`;
  return argv.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
}
/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const allowedPrefixes = ['--only=', '--shard=', '--limit=', '--concurrency=', '--file-timeout-min='];
  allowedPrefixes.push('--exclude=');
  for (const arg of argv) {
    if (arg === '--list' || arg === '--force') continue;
    if (!allowedPrefixes.some((p) => arg.startsWith(p))) throw new Error(`不认识的参数：${arg}`);
  }
  const plan = buildMutationPlan();
  console.log(
    `全仓库变异计划：${plan.stats.direct} 个有直接测试、${plan.stats.spawn} 个由子进程测试执行、${plan.stats.noTests} 个无可用测试；${plan.stats.transitive} 个只有传递覆盖（不单独作为变异目标）——计划 ${plan.targets.length} 个目标，共 ${plan.scope.totalTargets} 个生产 .mjs（不含 tests/fixtures 和 series 视频子项目）`,
  );
  if (argv.includes('--list')) {
    for (const t of plan.targets) console.log(`${t.target}\t${t.mode}\t${t.tests.length}`);
    return 0;
  }
  let selected = plan.targets;
  const only = multiValue(argv, 'only');
  if (only.length) selected = selected.filter((t) => only.some((s) => t.target.includes(s)));
  const shardArg = argv.find((a) => a.startsWith('--shard='))?.slice('--shard='.length);
  if (shardArg) {
    const [shardN, shardOf] = shardArg.split('/').map(Number);
    if (!Number.isInteger(shardN) || !Number.isInteger(shardOf) || shardN < 1 || shardOf < 1 || shardN > shardOf) {
      throw new Error(`--shard 要写成 1/4 这种格式，收到：${shardArg}`);
    }
    selected = selected.filter((_, idx) => idx % shardOf === shardN - 1);
  }
  // exclude 必须在 shard 之后：否则少一个目标会把整个取模分片错位（2026-12-15 实测踩过）。
  const exclude = multiValue(argv, 'exclude');
  if (exclude.length) selected = selected.filter((t) => !exclude.some((s) => t.target.includes(s)));
  const limitArg = argv.find((a) => a.startsWith('--limit='))?.slice('--limit='.length);
  if (limitArg !== undefined) {
    const n = Number(limitArg);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--limit 必须是正整数，收到：${limitArg}`);
    selected = selected.slice(0, n);
  }
  const concurrency = Number(argv.find((a) => a.startsWith('--concurrency='))?.slice('--concurrency='.length) ?? 2);
  const fileTimeoutMin = Number(
    argv.find((a) => a.startsWith('--file-timeout-min='))?.slice('--file-timeout-min='.length) ?? 30,
  );
  console.log(`本次准备跑 ${selected.length} 个目标（已有结果默认跳过；--force 重跑）`);
  const results = runMutationPlan({
    targets: selected,
    concurrency,
    fileTimeoutMin,
    force: argv.includes('--force'),
  });
  const summary = writeSummary(plan);
  const errors = results.filter((r) => r.status === 'error');
  const skippedNoMutants = results.filter((r) => r.status === 'skipped-no-mutants').length;
  console.log(
    `\n已落盘 ${results.filter((r) => r.status === 'ok').length} 个成功、${skippedNoMutants} 个 skipped-no-mutants、${errors.length} 个失败；全局汇总 ${summary.totals.ok}/${summary.totals.files} 个文件完成（${summary.totals.score}%）`,
  );
  console.log(`汇总：${relPath(join(WORK_ROOT, 'summary-latest.json'), repoRoot)}`);
  return errors.length ? 1 : 0;
}

const isEntry = isMainModule(import.meta.url);

if (isEntry) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`变异测试执行失败：${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
