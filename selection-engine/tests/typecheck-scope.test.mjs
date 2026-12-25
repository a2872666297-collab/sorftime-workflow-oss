// typecheck-scope.test.mjs — 类型检查是渐进接入的：checkJs 关闭，只检查带 // @ts-check 的文件。
// 这份测试锁住已经接入的核心工程文件，防止有人删掉指令后 tsc 静默变成 0 错。
// 新接一个核心文件时，把它加到这里，并确认 npm run typecheck 真的检查它。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const CORE_FILES = [
  'scripts/ci/run-all.mjs',
  'scripts/ci/run-tests.mjs',
  'scripts/evals/model-goldens.mjs',
  'scripts/evals/fuzz.mjs',
  'scripts/evals/mutation-all.mjs',
  'scripts/evals/stryker-link-node-modules.mjs',
  'scripts/hooks/pre-commit.mjs',
  'scripts/ops/chaos-drill.mjs',
  'scripts/ops/export-otel.mjs',
  'scripts/release/release.mjs',
  'scripts/security/audit-deps.mjs',
  'scripts/security/sast.mjs',
  'scripts/security/secret-scan.mjs',
  'selection-engine/runtime/bounded-loop.mjs',
  'selection-engine/runtime/graph.mjs',
  'selection-engine/runtime/otel-export.mjs',
  'selection-engine/runtime/reviewer.mjs',
  'selection-engine/runtime/state.mjs',
  'selection-engine/runtime/trace.mjs',
  'selection-engine/platforms/core/budget.mjs',
  'selection-engine/audit/backup.mjs',
  'selection-engine/audit/notify.mjs',
  'selection-engine/audit/ops-health.mjs',
  'selection-engine/audit/log-retention.mjs',
  'selection-engine/audit/run-bundle.mjs',
  'selection-engine/audit/scratch-archive.mjs',
  'selection-engine/audit/series-commit.mjs',
  'selection-engine/evals/runner.mjs',
];

test('已经接入类型检查的核心文件不能悄悄退出检查', () => {
  for (const rel of CORE_FILES) {
    const source = readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
    assert.match(source, /^\s*\/\/ @ts-check\s*$/m, `${rel} 缺少 // @ts-check`);
    assert.doesNotMatch(source, /^\s*\/\/ @ts-nocheck\s*$/m, `${rel} 不能用 @ts-nocheck 绕过检查`);
  }
});
