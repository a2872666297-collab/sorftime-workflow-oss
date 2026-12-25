// @ts-check
// scripts/evals/fuzz.mjs — 模糊测试入口：随机/畸形输入打解析器与脱敏器，跑可复现的固定 seed。
// 不是替换示例测试；它负责找“异常形状输入下抛错或漏脱敏”这类边界。
import fc from 'fast-check';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {readTraceFile, parseTraceparent, redactSensitive} from '../../selection-engine/runtime/trace.mjs';
import {isMainModule} from '../../selection-engine/platforms/core/is-main.mjs';
import {printHelpIfRequested} from '../../selection-engine/platforms/core/entry-runner.mjs';

const SECRETS = [
  'sk-1234567890abcdef1234567890abcdef',
  'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
  'xoxb-1234567890-abcdefghijkl',
];

export const FUZZ_CASES = [
  {
    name: 'redact-sensitive',
    description: '随机嵌套对象里的 API key / Bearer / GitHub / Slack 令牌脱敏后不残留',
    run({runs, seed}) {
      const secret = fc.constantFrom(...SECRETS);
      const text = fc.string({maxLength: 30});
      const row = fc.record({
        api_key: secret,
        authorization: secret.map((s) => `Bearer ${s}`),
        raw: fc.tuple(text, secret).map(([s, sec]) => `${s} ${sec} ${s}`),
        nested: fc.array(fc.record({password: secret, note: fc.array(text, {maxLength: 2})}), {maxLength: 3}),
      });
      fc.assert(
        fc.property(fc.array(row, {minLength: 1, maxLength: 3}), (rows) => {
          const output = JSON.stringify(redactSensitive(rows));
          for (const sec of SECRETS) assert.ok(!output.includes(sec), `脱敏后的 JSON 仍含令牌：${sec}`);
        }),
        {numRuns: runs, seed},
      );
    },
  },
  {
    name: 'traceparent-parse',
    description: '任意字符串不抛错；合法 W3C traceparent 被正确拆成 traceId / parentSpanId / flags',
    run({runs, seed}) {
      const clean = (s) => s.toLowerCase();
      const tid = fc
        .stringMatching(/^[0-9a-f]{32}$/)
        .map(clean)
        .filter((s) => !/^0+$/.test(s));
      const sid = fc
        .stringMatching(/^[0-9a-f]{16}$/)
        .map(clean)
        .filter((s) => !/^0+$/.test(s));
      fc.assert(
        fc.property(tid, sid, (traceId, spanId) => {
          assert.deepEqual(parseTraceparent(`00-${traceId}-${spanId}-01`), {
            traceId,
            parentSpanId: spanId,
            flags: '01',
          });
        }),
        {numRuns: runs, seed},
      );
      fc.assert(
        fc.property(fc.string({maxLength: 100}), (raw) => {
          const parsed = parseTraceparent(raw);
          if (parsed) {
            assert.match(parsed.traceId, /^[0-9a-f]{32}$/);
            assert.match(parsed.parentSpanId, /^[0-9a-f]{16}$/);
          }
        }),
        {numRuns: runs, seed: seed + 1},
      );
    },
  },
  {
    name: 'trace-file-garbage',
    description: '读坏 trace 文件：随机 JSON/乱码行不崩，坏行计数且好行照读',
    run({runs, seed}) {
      const dir = mkdtempSync(join(tmpdir(), 'sf-fuzz-trace-'));
      const file = join(dir, 'random.jsonl');
      try {
        const entry = fc.oneof(fc.jsonValue(), fc.string({maxLength: 60}));
        fc.assert(
          fc.property(fc.array(entry, {maxLength: 20}), (entries) => {
            const lines = entries
              .map((v) => (typeof v === 'string' ? v.replace(/\r?\n/g, ' ') : JSON.stringify(v)))
              .filter((line) => line.trim());
            writeFileSync(file, lines.join('\n'));
            const result = readTraceFile(file);
            assert.equal(result.events.length + result.bad, lines.length);
            assert.ok(Array.isArray(result.events));
            assert.equal(typeof result.bad, 'number');
          }),
          {numRuns: runs, seed},
        );
      } finally {
        rmSync(dir, {recursive: true, force: true});
      }
    },
  },
];

const HELP = `模糊测试（fast-check，固定 seed，可复现）
  npm run fuzz
  npm run fuzz -- --runs=1000 --seed=20261215
  npm run fuzz -- --only=redact-sensitive

目标：
${FUZZ_CASES.map((c) => `  ${c.name} — ${c.description}`).join('\n')}
结果写 out/audit/fuzz/latest.json；失败退出 1，并打印 fast-check 的可复现 seed。`;

/**
 * @param {{runs?:number, seed?:number, only?:string[]}} [opts]
 */
export function runFuzz({runs = 1000, seed = 20261215, only = []} = {}) {
  const cases = only.length ? FUZZ_CASES.filter((c) => only.some((s) => c.name.includes(s))) : FUZZ_CASES;
  if (!cases.length) throw new Error(`没有匹配的 fuzz 目标：${only.join(', ')}`);
  const results = [];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    const t0 = Date.now();
    try {
      c.run({runs, seed: seed + i});
      results.push({name: c.name, passed: true, seconds: (Date.now() - t0) / 1000});
    } catch (e) {
      results.push({
        name: c.name,
        passed: false,
        seconds: (Date.now() - t0) / 1000,
        error: String(e instanceof Error ? e.message : e).slice(0, 2000),
      });
    }
  }
  return {at: new Date().toISOString(), seed, runs, passed: results.every((r) => r.passed), results};
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  if (printHelpIfRequested(argv, HELP)) return 0;
  for (const arg of argv) {
    if (!/^--(runs|seed|only)=/.test(arg)) throw new Error(`不认识的参数：${arg}`);
  }
  const runsArg = argv.find((a) => a.startsWith('--runs='))?.slice('--runs='.length);
  const seedArg = argv.find((a) => a.startsWith('--seed='))?.slice('--seed='.length);
  const seeds = argv.filter((a) => a.startsWith('--seed=')).map((a) => a.slice('--seed='.length));
  const only = argv.filter((a) => a.startsWith('--only=')).map((a) => a.slice('--only='.length));
  const runs = runsArg === undefined ? 1000 : Number(runsArg);
  const seed = seedArg === undefined ? 20261215 : Number(seedArg);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs 必须是正整数，收到：${runsArg}`);
  if (seeds.length > 1 || !Number.isInteger(seed)) throw new Error(`--seed 必须是一个整数，收到：${seedArg}`);
  const report = runFuzz({runs, seed, only});
  for (const r of report.results) {
    console.log(
      `${r.passed ? '✓' : '✗'} ${r.name}：${r.passed ? '通过' : '失败'}（${r.seconds.toFixed(2)}s，${runs} 次）`,
    );
    if (!r.passed && r.error) console.log(r.error);
  }
  const reportDir = join(process.cwd(), 'out', 'audit', 'fuzz');
  // 只写本地可重跑的报告，不要用它替代源码里的测试。
  mkdirSync(reportDir, {recursive: true});
  writeFileSync(join(reportDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(report.passed ? '模糊测试全部通过。' : '有模糊测试目标失败。');
  return report.passed ? 0 : 1;
}

const isEntry = isMainModule(import.meta.url);

if (isEntry) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`模糊测试失败：${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
