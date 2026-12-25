// guarded-call.test.mjs — 铁律 7 的自动守卫：自动跑的代码只许走 guardedCall。
//
// 为什么专门写这条测试：
//   裸调 callTool 的调用不会进额度台账（见 out/audit/ledger-gaps.jsonl），
//   只写在文档里的规矩靠不住，必须有测试兜住。
//   历史违规：compliance/ip-check.mjs（生产代码）与两个抓夹具的 capture 脚本，同样是裸调。
//
// 规则：除 mcp.mjs（定义）和 budget.mjs（包装）之外，任何生产代码都不许 import callTool。
// 要调接口就用 budget.mjs 的 guardedCall——它管额度上限、逐次记账、抖动重试、留痕。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';

const ALLOWED = new Set(['platforms/core/mcp.mjs', 'platforms/core/budget.mjs']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p, out);
      continue;
    }
    if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

test('生产代码不许裸调 callTool：一律走 budget.mjs 的 guardedCall', () => {
  const root = join(repoRoot, 'selection-engine');
  const offenders = [];
  for (const file of walk(root)) {
    const rel = relative(repoRoot, file).replace(/\\/g, '/');
    if (rel.includes('/tests/')) continue; // 测试自己用假端点，不在此列
    if (ALLOWED.has(rel.replace('selection-engine/', ''))) continue;
    const src = readFileSync(file, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return; // 注释里提到不算
      // 静态 import：import {callTool} / import {a, callTool as x} from '…/mcp.mjs'
      const staticImport = /import\s*\{[^}]*\bcallTool\b[^}]*\}\s*from\s*['"][^'"]*mcp\.mjs['"]/.test(line);
      // 动态 import：const {callTool} = await import('…/mcp.mjs')
      const dynamicImport = /await\s+import\(\s*['"][^'"]*mcp\.mjs['"]\s*\)/.test(line) && /\bcallTool\b/.test(line);
      if (staticImport || dynamicImport) offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    `这些地方在裸调 callTool（绕过额度台账）：\n${offenders.join('\n')}\n改用 budget.mjs 的 guardedCall，并且 startRun 要在第一次调用之前。`,
  );
});

test('证明守卫真的能抓到违规：拿一段已知的坏代码试一下', () => {
  // 自测：把检测逻辑套在"会违规"的样本文本上，确认它报错——避免规则写错了却一直绿
  const sampleImport = "import {callTool} from '../core/mcp.mjs';";
  const sampleDynamic = "const {callTool} = await import('../platforms/core/mcp.mjs');";
  const sampleOk = "import {guardedCall as callTool} from '../core/budget.mjs';";
  const sampleComment = '// 别用 import {callTool} from mcp.mjs';
  const detect = (line) => {
    if (/^\s*(\/\/|\*)/.test(line)) return false;
    const a = /import\s*\{[^}]*\bcallTool\b[^}]*\}\s*from\s*['"][^'"]*mcp\.mjs['"]/.test(line);
    const b = /await\s+import\(\s*['"][^'"]*mcp\.mjs['"]\s*\)/.test(line) && /\bcallTool\b/.test(line);
    return a || b;
  };
  assert.equal(detect(sampleImport), true, '静态裸调要能抓到');
  assert.equal(detect(sampleDynamic), true, '动态裸调要能抓到');
  assert.equal(detect(sampleOk), false, '从 budget.mjs 起别名不算违规——那是本仓库的惯用写法');
  assert.equal(detect(sampleComment), false, '注释里提到不算');
});
