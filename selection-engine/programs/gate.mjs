// programs/gate.mjs — 一键确定性发布闸门（先跑便宜的，再跑贵的）
//
// 闸门顺序：
//   1. catalog            校验 workflows.json 环节与参数目录
//   2. guarded-call       扫描生产代码是否绕过 guardedCall 裸调 callTool
//   2b. cli-egress        扫描生产代码是否绕过 cliCall 直接起 sorftime 进程
//   3. secret-scan        扫描代码与文档是否残留硬编码密钥/令牌
//   4. test-integrity     防止钻测试空子（拦截意外 skip / only / 测试数骤降）
//   4b. architecture      扫描分层依赖方向、静态循环依赖与审计边界（dependency-cruiser）
//   4c. module-health     模块健康门禁（禁机械拆分 *.part-NN.mjs + 函数分支复杂度 + 模块上限）
//   5. freshness          检查知识库新鲜度（默认提醒不阻断，--strict-freshness 可升为阻断）
//   6. unit-tests         全量离线单元测试 + 覆盖率阈值（拦截任何失败、测试数跌破基线或覆盖率下降）
//   7. agent-evals        Agent 回归评估套件（结果 + 轨迹 + 关键用例重复稳定性 + 成本闸门）
//
// 用法：node selection-engine/programs/gate.mjs [--fast] [--json] [--strict-freshness]

import {isMainModule} from '../platforms/core/is-main.mjs';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {spawnSync} from 'node:child_process';
import {loadCatalog, validateCatalog} from './catalog.mjs';
import {checkKnowledgeFreshness} from '../knowledge/freshness.mjs';
import {checkReviewProcess} from '../../scripts/ops/code-review-check.mjs';
import {blueoceanConsistencyIssues} from './blueocean/consistency.mjs';
import {blueoceanContradictionIssues} from './blueocean/contradictions.mjs';
import {validateCorrectionLedger} from '../audit/correction-ledger.mjs';
import {verifyRepositoryRuns} from '../audit/run-bundle.mjs';
import {latestBlueoceanIndexIssues} from '../audit/run-index-freshness.mjs';
import {scanModuleHealth, BRANCH_COMPLEXITY_LIMIT, MODULE_LINE_CEILING} from '../audit/module-health.mjs';
import {runEvalSuite} from '../evals/runner.mjs';

export const BASELINE = JSON.parse(readFileSync(join(repoRoot, 'quality-baseline.json'), 'utf8'));
export const MIN_TEST_COUNT_FLOOR = BASELINE.testCountFloor;
export const COVERAGE = BASELINE.coveragePercent;
export const ALLOWED_BARE_CALL = new Set(['platforms/core/mcp.mjs', 'platforms/core/budget.mjs']);
export const SECRET_PATTERNS = [
  {id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/},
  {id: 'github-pat', re: /\bghp_[A-Za-z0-9]{20,}\b/},
  {id: 'sk-token', re: /\bsk-[A-Za-z0-9_-]{24,}\b/},
  {id: 'bearer-literal', re: /Authorization["']?\s*[:=]\s*["']Bearer\s+[A-Za-z0-9._~+/=-]{20,}["']/i},
];
export function walkFiles(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.git', 'out', 'archive'].includes(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkFiles(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}
/** 闸门 2：生产代码裸调 callTool 扫描 */
export function scanBareCallTool(root = join(repoRoot, 'selection-engine')) {
  const findings = [];
  for (const file of walkFiles(root, ['.mjs'])) {
    const rel = relative(repoRoot, file).replace(/\\/g, '/');
    if (rel.includes('/tests/')) continue;
    if (ALLOWED_BARE_CALL.has(rel.replace(/^selection-engine\//, ''))) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      const staticImport = /import\s*\{[^}]*\bcallTool\b[^}]*\}\s*from\s*['"][^'"]*mcp\.mjs['"]/.test(line);
      const dynamicImport = /await\s+import\(\s*['"][^'"]*mcp\.mjs['"]\s*\)/.test(line) && /\bcallTool\b/.test(line);
      if (staticImport || dynamicImport)
        findings.push({rule: 'guarded-call', file: rel, line: idx + 1, detail: line.trim()});
    });
  }
  return findings;
}
/** 闸门 2 附：CLI 出口扫描（2026-12-09）——生产代码不许绕过 cliCall 直接起 sorftime 进程
 *
 * 由来：裸调守卫只盯 MCP 的 callTool，命令行那条通道只有"约定"没有闸。
 * 判法：先看这个文件提没提 CLI 入口（日志、文档里提到 sorftime-cli 不算），再找起进程的那一行。
 * 唯一合法出口是 platforms/core/cli.mjs（它自己也只调 cliCall 的下游，不在这里重复判）。
 */
export function scanBareCliSpawn(root = join(repoRoot, 'selection-engine')) {
  const findings = [];
  for (const file of walkFiles(root, ['.mjs'])) {
    const rel = relative(repoRoot, file).replace(/\\/g, '/');
    if (rel.includes('/tests/')) continue;
    if (rel.endsWith('platforms/core/cli.mjs')) continue; // 唯一合法的命令行出口
    const src = readFileSync(file, 'utf8');
    const lines = src.split('\n');
    const isComment = (line) => /^\s*(\/\/|\*)/.test(line);
    // 只查"代码里提到 CLI 入口"的文件：注释、日志里提一句不算，起进程才算
    if (!lines.filter((l) => !isComment(l)).some((l) => /sorftime-cli|dist[\\/]index\.js|resolveCliEntry/.test(l)))
      continue;
    lines.forEach((line, idx) => {
      if (isComment(line)) return;
      if (!/\b(execFileSync|execFile|spawnSync|spawn)\s*\(/.test(line) && !/\bresolveCliEntry\s*\(/.test(line)) return;
      // 起进程这一行（连后面几行参数）里提到 CLI 入口才算绕过 cliCall：
      // 别按整份文件判——扫描器自己的正则、日志里提到 sorftime-cli 都不是"起进程"
      const window = lines
        .slice(idx, idx + 5)
        .filter((l) => !isComment(l))
        .join('\n');
      if (/sorftime-cli|dist[\\/]index\.js|resolveCliEntry/.test(window)) {
        findings.push({rule: 'cli-egress', file: rel, line: idx + 1, detail: line.trim()});
      }
    });
  }
  return findings;
}
/** 闸门 3：硬编码密钥/令牌扫描 */
export function scanSecrets(dirs = [join(repoRoot, 'selection-engine'), join(repoRoot, 'docs')]) {
  const findings = [];
  for (const d of dirs) {
    for (const file of walkFiles(d, ['.mjs', '.json', '.md'])) {
      const rel = relative(repoRoot, file).replace(/\\/g, '/');
      if (rel.includes('/tests/') || rel.includes('/fixtures/')) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        for (const p of SECRET_PATTERNS) {
          if (p.re.test(line))
            findings.push({rule: `secret:${p.id}`, file: rel, line: idx + 1, detail: '检测到疑似硬编码密钥或令牌'});
        }
      });
    }
  }
  return findings;
}
/** 闸门 4：防止钻测试空子（意外 skip / only） */
export function scanTestIntegrity(testDir = join(repoRoot, 'selection-engine/tests')) {
  const findings = [];
  for (const file of walkFiles(testDir, ['.test.mjs'])) {
    const rel = relative(repoRoot, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (
        /^\s*(?:await\s+)?test\.(skip|only)\s*\(/.test(line) ||
        /\btest\s*\([^)]*\{\s*(?:skip|only)\s*:\s*true\b/.test(line)
      ) {
        findings.push({rule: 'test-integrity', file: rel, line: idx + 1, detail: line.trim()});
      }
    });
  }
  return findings;
}
/** 2026-12-23：测试子进程环境必须与 scripts/ci/run-tests.mjs 直跑一致。
 *  之前 gate 强行塞 SORFTIME_*_DISABLED=1 会让源码走离线早退分支；离线隔离由 tests/_offline.mjs 的桩保证。
 *  这里清掉宿主机可能带进来的开关/父 span，以及外部 NODE_V8_COVERAGE（避免嵌套覆盖率目录串写）。 */
export function offlineTestEnv(base = process.env) {
  const env = {...base};
  for (const k of [
    'SORFTIME_WEB_DISABLED',
    'SORFTIME_LOCAL_DISABLED',
    'SORFTIME_APPROVE_CREDITS',
    'TRACEPARENT',
    'NODE_V8_COVERAGE',
  ])
    delete env[k];
  return env;
}
/** 解析 node --test 输出里的测试计数（纯函数）。
 *  同时兼容 TAP（# pass N）与 spec（ℹ pass N）；剥 ANSI 颜色码；严格行首锚定（不匹配缩进的嵌套子测试汇总行或正文引用），
 *  同一指标出现多次时取最后一条（顶层总计在末尾）。没有对应摘要行时该字段为 null。 */
export function parseTestCounts(out = '') {
  const ansiRe = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
  const clean = String(out ?? '').replace(ansiRe, '');
  const res = {tests: null, pass: null, fail: null, cancelled: null, skipped: null, todo: null};
  const re = /^(?:ℹ|#)[ \t]+(tests|pass|fail|cancelled|skipped|todo)[ \t]+(\d+)[ \t]*$/gm;
  let m;
  while ((m = re.exec(clean)) !== null) res[m[1]] = Number(m[2]);
  return res;
}
export function runOfflineUnitTests() {
  const res = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'ci', 'run-tests.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: offlineTestEnv(),
    maxBuffer: 20 * 1024 * 1024,
  });
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const counts = parseTestCounts(out);
  const passCount = counts.pass ?? 0;
  const failCount = counts.fail ?? (res.status === 0 ? 0 : 1);
  const skipCount = counts.skipped ?? 0;
  const cancelCount = counts.cancelled ?? 0;
  const ok =
    res.status === 0 && failCount === 0 && skipCount === 0 && cancelCount === 0 && passCount >= MIN_TEST_COUNT_FLOOR;
  return {
    ok,
    passCount,
    failCount,
    skipCount,
    cancelCount,
    floor: MIN_TEST_COUNT_FLOOR,
    error: ok
      ? null
      : `status=${res.status}, pass=${passCount} (floor ${MIN_TEST_COUNT_FLOOR}), fail=${failCount}, skipped=${skipCount}, cancelled=${cancelCount}`,
  };
}
/** 闸门 4b：架构依赖约束（dependency-cruiser，规则在 .dependency-cruiser.cjs） */
export function runArchitectureCheck() {
  const bin = join(repoRoot, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs');
  if (!existsSync(bin)) {
    return {ok: false, detail: 'dependency-cruiser 未安装；先在仓库根跑 npm ci', findings: []};
  }
  const res = spawnSync(process.execPath, [bin, 'selection-engine', '--config', '.dependency-cruiser.cjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {...process.env, NO_COLOR: '1'},
    maxBuffer: 20 * 1024 * 1024,
  });
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  const lines = out.split(/\r?\n/).filter(Boolean);
  const summary = (lines.at(-1) ?? `exit ${res.status}`).replace(/^✔\s*/, '');
  if (res.error) return {ok: false, detail: `没跑起来：${res.error.message}`, findings: []};
  return {
    ok: res.status === 0,
    detail: summary,
    findings: res.status === 0 ? [] : lines.filter((line) => /^\s*error\s|violations?\b/i.test(line)),
  };
}
/** 最新一轮蓝海产出目录（out/blueocean 下按目录名倒序第一个有 blueocean.json 的；2026-12-18 审计修 F-009） */
export function latestBlueoceanRun(root = repoRoot) {
  const base = join(root, 'out', 'blueocean');
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base).sort().reverse()) {
    const p = join(base, d);
    if (existsSync(join(p, 'blueocean.json'))) return p;
  }
  return null;
}

/** 执行完整发布闸门流水线 */
export async function runGate({fast = false, strictFreshness = false, repeatCritical = 2} = {}) {
  const steps = [];
  const runStep = async (id, name, fn) => {
    const t0 = Date.now();
    const res = await fn();
    steps.push({id, name, ms: Date.now() - t0, ...res});
    return res;
  };

  await runStep('catalog', '目录与参数契约校验（workflows.json）', () => {
    const check = validateCatalog(loadCatalog());
    return {
      ok: check.ok,
      blocking: true,
      detail: check.ok ? '目录结构与参数全部有效' : check.errors.join('；'),
      findings: check.errors,
    };
  });

  await runStep('guarded-call', '裸调守卫扫描（强制走 guardedCall）', () => {
    const findings = scanBareCallTool();
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length ? `发现 ${findings.length} 处裸调` : '0 处裸调',
      findings,
    };
  });

  await runStep('cli-egress', '命令行出口扫描（CLI 只许走 cliCall）', () => {
    const findings = scanBareCliSpawn();
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length ? `发现 ${findings.length} 处绕过 cliCall` : '0 处绕过',
      findings,
    };
  });

  await runStep('secret-scan', '密钥与令牌泄露扫描', () => {
    const findings = scanSecrets();
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length ? `发现 ${findings.length} 处疑似密钥` : '0 处密钥泄露',
      findings,
    };
  });

  await runStep('test-integrity', '测试防作弊检查（禁 skip / only）', () => {
    const findings = scanTestIntegrity();
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length ? `发现 ${findings.length} 处跳过或独占测试` : '0 处异常跳过',
      findings,
    };
  });

  await runStep('module-health', '模块健康门禁（禁机械拆分 + 函数分支复杂度 + 模块上限）', () => {
    const r = scanModuleHealth({root: repoRoot});
    return {
      ok: r.findings.length === 0,
      blocking: true,
      detail: r.findings.length
        ? `${r.findings.length} 项越线（检查 ${r.checked} 个生产模块 / ${r.functions} 个函数）`
        : `0 项越线（${r.checked} 个生产模块 / ${r.functions} 个函数；分支复杂度上限 ${BRANCH_COMPLEXITY_LIMIT}，模块上限 ${MODULE_LINE_CEILING} 行，存量基线 ${r.baselineTotal} 项只降不涨）`,
      findings: r.findings,
    };
  });

  await runStep('architecture', '架构依赖约束（分层方向 + 静态循环依赖）', () => {
    const r = runArchitectureCheck();
    return {ok: r.ok, blocking: true, detail: r.detail, findings: r.findings};
  });

  await runStep('freshness', '知识库新鲜度检查', () => {
    const f = checkKnowledgeFreshness();
    const total = (f.items ?? []).length;
    const staleCount = (f.stale ?? []).length;
    const dueCount = (f.due ?? []).length;
    const ok = strictFreshness ? staleCount === 0 : true;
    return {
      ok,
      blocking: strictFreshness,
      detail: `共 ${total} 份，过期 ${staleCount}，临期 ${dueCount}`,
      findings: (f.stale ?? []).map((x) => `${x.file} (${x.asOf})`),
    };
  });

  await runStep('code-review-process', 'Code Review 固定流程资产（流程、模板、PR 模板、通过记录）', () => {
    const r = checkReviewProcess();
    return {
      ok: r.ok,
      blocking: true,
      detail: r.ok
        ? `流程/模板在位，${r.validRecords} 份有效评审记录`
        : `Code Review 流程缺件：${r.missing.join('；')}`,
      findings: r.missing,
    };
  });

  await runStep('delivery', '交付一致性（最新蓝海轮次 md/json/html 计数 + run bundle 封印 + 最新轮已登记）', () => {
    // 开源版不含私有交付记录（runs/ 与 out/ 不入库）：没有 runs/ 时跳过交付实物一致性校验。
    if (!existsSync(join(repoRoot, 'runs'))) {
      return {
        ok: true,
        blocking: true,
        detail: '开源版不含 runs/ 交付索引（私有交付记录未随仓库发布）：跳过交付实物一致性校验',
        findings: [],
      };
    }
    // 托管 CI 的 git 检出没有 out/（数据产物不入库，runs/ manifest 却指向 out/ 实物）：
    // 仅托管 CI（CI=true）的精简检出明确写明跳过；本地完整工作副本即使删除 out/ 也必须照常失败，防止绕过交付校验。
    if (process.env.CI === 'true' && !existsSync(join(repoRoot, 'out', 'blueocean'))) {
      return {
        ok: true,
        blocking: true,
        detail: '精简检出（无 out/ 产物目录，托管 CI）：跳过交付实物一致性校验；完整工作副本的 gate 必须执行',
        findings: [],
      };
    }
    const findings = [];
    const latest = latestBlueoceanRun();
    if (latest) {
      const tag = latest.split(/[\\/]/).pop();
      for (const x of blueoceanConsistencyIssues(latest)) findings.push(`最新蓝海轮次（${tag}）：${x}`);
      for (const x of latestBlueoceanIndexIssues(repoRoot, latest)) findings.push(x);
    }
    const v = verifyRepositoryRuns(repoRoot);
    for (const e of v.errors) findings.push(`run bundle：${e}`);
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length
        ? `${findings.length} 个交付一致性问题（最新蓝海轮次 md/json/html 计数必须一致、且必须已登记进 runs/current.json；runs/ manifest 必须与文件对得上）`
        : '最新蓝海轮次一致；run bundle verify 通过',
      findings,
    };
  });

  await runStep('contradictions', '自相矛盾巡检（最新蓝海轮次：估算/等级/状态/旧文案；缺数据不能写成 0）', () => {
    if (process.env.CI === 'true' && !existsSync(join(repoRoot, 'out', 'blueocean'))) {
      return {
        ok: true,
        blocking: true,
        detail: '精简检出（无 out/ 产物目录，托管 CI）：跳过自相矛盾巡检',
        findings: [],
      };
    }
    const latest = latestBlueoceanRun();
    if (!latest) {
      return {ok: true, blocking: true, detail: '没有蓝海轮次可检（交付步骤会检查 bundle）', findings: []};
    }
    const findings = blueoceanContradictionIssues(latest);
    return {
      ok: findings.length === 0,
      blocking: true,
      detail: findings.length
        ? `${findings.length} 条自相矛盾（广告估算/等级重算/旧派生文案必须一致）`
        : '最新蓝海轮次无自相矛盾（广告估算、等级重算、queue/qualification 文案一致）',
      findings,
    };
  });

  await runStep('correction-loop', '纠错闭环台账（每次纠错有回归测试和复盘；同一类第二次红灯）', () => {
    const r = validateCorrectionLedger();
    return {
      ok: r.ok,
      blocking: true,
      detail: r.ok ? `${r.entries} 条纠错全部有真实回归测试和通过复盘，无重复类` : r.problems.join('；'),
      findings: r.problems,
    };
  });

  if (!fast) {
    await runStep(
      'unit-tests',
      `全量离线单元测试（下限 ${MIN_TEST_COUNT_FLOOR} 条；覆盖率 行≥${COVERAGE.lines}/分支≥${COVERAGE.branches}/函数≥${COVERAGE.functions}）`,
      () => {
        const r = runOfflineUnitTests();
        return {
          ok: r.ok,
          blocking: true,
          detail: r.ok ? `${r.passCount} 通过 / 0 失败 / 0 跳过` : r.error,
          findings: r.ok ? [] : [r.error],
        };
      },
    );
  }

  await runStep('agent-evals', 'Agent 回归评估与发布闸门（结果 + 轨迹 + 重复稳定）', async () => {
    const ev = await runEvalSuite({repeatCritical});
    const m = ev.metrics;
    return {
      ok: ev.releaseGate.passed,
      blocking: true,
      detail: `关键 ${m.criticalPassed}/${m.criticalTotal}｜总体 ${m.passedCases}/${m.totalCases}｜轨迹 ${Math.round(m.trajectoryPassRate * 100)}%｜副作用错 ${m.sideEffectErrors}｜均耗 ${m.costPerSuccessfulTask} 次｜前沿 ${m.frontierPassed}/${m.frontierTotal}`,
      findings: ev.releaseGate.failed.map((x) => x.message),
    };
  });

  const failedBlocking = steps.filter((s) => s.blocking && !s.ok);
  return {
    at: new Date().toISOString(),
    passed: failedBlocking.length === 0,
    steps,
    failedBlocking,
  };
}
export function renderGateReport(res) {
  const L = [`# 确定性发布闸门（${res.passed ? '全部通过' : '拦截：存在阻断项'}）`, ''];
  for (const s of res.steps) {
    L.push(`- [${s.ok ? 'PASS' : 'FAIL'}] ${s.id}｜${s.name}：${s.detail}（${s.ms}ms）`);
    if (!s.ok && Array.isArray(s.findings) && s.findings.length) {
      for (const f of s.findings.slice(0, 5))
        L.push(`  - ${typeof f === 'string' ? f : `${f.file}:${f.line} [${f.rule}] ${f.detail}`}`);
    }
  }
  return L.join('\n');
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  runGate({
    fast: args.includes('--fast'),
    strictFreshness: args.includes('--strict-freshness'),
    repeatCritical: 2,
  })
    .then((res) => {
      console.log(args.includes('--json') ? JSON.stringify(res, null, 2) : renderGateReport(res));
      process.exitCode = res.passed ? 0 : 1;
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
