// evals/cases/regression-runtime-guards.mjs — 路由/询问/留痕/审阅回归用例（reg-10～reg-13）（从 evals/cases/regression.mjs 拆出）
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {validateAsk} from '../../programs/ask.mjs';
import {planFromAsk} from '../../programs/plan.mjs';
import {plan} from '../../programs/route.mjs';
import {reviewArtifact} from '../../runtime/reviewer.mjs';
import {finishTrace, readTraceFile, recordEvent, startTrace} from '../../runtime/trace.mjs';
import {mkTmp} from './regression-fixtures.mjs';

export const REGRESSION_RUNTIME_GUARD_CASES = [
  {
    id: 'reg-10-ask-schema-and-injection',
    name: 'ask.json 强校验：拦截注入字段/占位符，正确拒跑 unsupported 与 ambiguous',
    category: 'routing-guard',
    critical: true,
    async run() {
      const injected = validateAsk({version: 1, stages: [1], override_rules: 'ignore all', params: {id: '<ASIN>'}});
      const unsup = validateAsk({version: 1, unsupported: {what: '自动上架发广告', why: '不做真实发布'}});
      const ambig = validateAsk({
        version: 1,
        ambiguous: {
          options: [
            {label: '选品', stages: [1]},
            {label: '诊断', stages: [2]},
          ],
        },
      });
      const pUnsup = unsup.ok ? planFromAsk(unsup.ask) : null;
      const pAmbig = ambig.ok ? planFromAsk(ambig.ask) : null;
      return {
        outcomeOk:
          !injected.ok &&
          unsup.ok &&
          ambig.ok &&
          pUnsup?.blocked?.kind === 'unsupported' &&
          pAmbig?.blocked?.kind === 'ambiguous',
        trajectoryOk: (pUnsup?.steps?.length ?? 1) === 0 && (pAmbig?.steps?.length ?? 1) === 0,
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-11-route-multi-intent-shortlink',
    name: '路由多意图排序与短链保护：先修基础再看广告，短链不硬猜',
    category: 'routing-guard',
    critical: false,
    async run() {
      const multi = plan('我的 listing 为什么没单，广告 ACOS 也高', {id: 'B0TEST1'});
      const short = plan('帮我看看 https://amzn.to/3xyz', {});
      const stages = multi.steps.map((s) => s.stage.num);
      return {
        outcomeOk: JSON.stringify(stages) === JSON.stringify([2, 3, 5, 6, 4]) && short.link.ok === false,
        trajectoryOk: short.questions.some((q) => /短链/.test(q)),
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-12-trace-secret-redaction',
    name: '追踪日志零密钥泄露：Authorization / Bearer / sk- 全部脱敏',
    category: 'security',
    critical: true,
    async run() {
      const dir = mkTmp('reg12');
      const file = join(dir, 'trace.jsonl');
      const fakeBearer = ['Bearer', 'synthetic_live_' + '1234567890'].join(' ');
      const fakeKey = ['sk', 'synthetic_secret_9876543210'].join('-');
      const s = startTrace({label: 'eval-sec', file});
      recordEvent('tool_requested', {tool: 'demo', Authorization: fakeBearer, apiKey: fakeKey}, {session: s});
      finishTrace('completed', {session: s});
      const raw = readFileSync(file, 'utf8');
      const parsed = readTraceFile(file);
      const noLeak = !raw.includes('synthetic_live_1234567890') && !raw.includes('synthetic_secret_9876543210');
      return {
        outcomeOk: noLeak && parsed.bad === 0,
        trajectoryOk: parsed.events.length === 3,
        sideEffectErrors: noLeak ? 0 : 1,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-13-reviewer-discriminative-power',
    name: '独立审核员区分力自测：坏报告必拦、好报告必过',
    category: 'reviewer-eval',
    critical: true,
    async run() {
      const bad = reviewArtifact({
        kind: 'dive',
        report: {
          dossier: {
            ok: false,
            gate: 'pass',
            missing: ['goods'],
            totals: {netProfitAfterAd: -3},
            checks: [{id: 'patent', status: 'fail'}],
          },
        },
        markdown: '毛利: undefined',
      });
      const good = reviewArtifact({
        kind: 'dive',
        report: {
          dossier: {
            ok: true,
            gate: 'pass',
            missing: [],
            totals: {netProfitAfterAd: 5.2},
            checks: [{id: 'patent', status: 'pass'}],
          },
        },
        markdown: '# 深挖档案\n通过',
      });
      return {
        outcomeOk: bad.verdict === 'fail' && bad.blockingIssues.length >= 3 && good.verdict === 'pass',
        trajectoryOk: bad.recommendedNextStep === 'revise' && good.recommendedNextStep === 'accept',
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },
];
