// evals/cases/regression-dive-graph.mjs — 深挖/工作流图/有界循环回归用例（reg-06～reg-09）（从 evals/cases/regression.mjs 拆出）
import {BudgetExceeded, CREDIT_APPROVAL_LIMIT, startRun} from '../../platforms/core/budget.mjs';
import {runDeepDive} from '../../programs/dive/flow.mjs';
import {resumeWorkflowGraph, runWorkflowGraph} from '../../programs/route.mjs';
import {runBoundedLoop} from '../../runtime/bounded-loop.mjs';
import {reviewArtifact} from '../../runtime/reviewer.mjs';
import {mkTmp} from './regression-fixtures.mjs';

export const REGRESSION_DIVE_GRAPH_CASES = [
  {
    id: 'reg-06-dive-1688-mismatch-honesty',
    name: '1688 假同款拒收：货款留空、不编假毛利、审核员认可诚实缺口',
    category: 'dive-e2e',
    critical: true,
    async run() {
      startRun({label: 'eval-reg06', maxCalls: 20, persistTrace: false});
      const adapter = {
        platform: 'amazon',
        site: 'US',
        currency: 'USD',
        cacheRoot: mkTmp('reg06'),
        day: '2026-12-03',
        pageSize: 20,
        caps: {supplyQuote: true, patent: false, signals: false, keywords: true},
        getProduct: async () => ({
          id: 'B0MISMATCH',
          title: 'Bamboo Utensil Drawer Organizer',
          price: 29.99,
          currency: 'USD',
        }),
        getDetail: async () => ({
          id: 'B0MISMATCH',
          weightKg: 0.6,
          dimsCm: [30, 20, 5],
          platformFee: 4.5,
          fulfillmentFee: 6.0,
        }),
        getMarket: async () => null,
        keywordDetail: async () => ({name: 'bamboo utensil organizer', keywords: {cpc: 0.7, purchaseCvr: 12}}),
        quoteSupply: async () => ({economics: null, rejectedNote: '全部候选均为不同品类，已拒收假低价'}),
        getTrend: async () => [
          {period: '2026-09', sales: 180},
          {period: '2026-10', sales: 190},
          {period: '2026-11', sales: 200},
        ],
        searchProducts: async () => [],
      };
      const res = await runDeepDive({
        platform: 'amazon',
        id: 'B0MISMATCH',
        keyword: 'bamboo utensil organizer',
        adapter,
        options: {noSocial: true, variants: false},
      });
      const rev = reviewArtifact({kind: 'dive', report: res, markdown: '# 深挖档案\n毛利未算全'});
      return {
        outcomeOk:
          res.dossier.ok === false &&
          res.dossier.missing.includes('goods') &&
          res.dossier.gate !== 'pass' &&
          rev.verdict === 'pass',
        trajectoryOk: res.errors.length === 0,
        sideEffectErrors: 0,
        toolCalls: 4,
      };
    },
  },

  {
    id: 'reg-07-dive-budget-stop-graceful',
    name: '深挖撞调用上限：优雅停机、跳过后续分支记进 skipped、不崩溃',
    category: 'dive-e2e',
    critical: true,
    async run() {
      startRun({label: 'eval-reg07', maxCalls: 10, persistTrace: false});
      const adapter = {
        platform: 'walmart',
        site: 'US',
        currency: 'USD',
        cacheRoot: mkTmp('reg07'),
        day: '2026-12-03',
        pageSize: 20,
        caps: {supplyQuote: true, patent: true, signals: true, keywords: true},
        getProduct: async () => ({id: 'WM99', title: 'Simple Desk Tray', price: 24.99, currency: 'USD'}),
        getDetail: async () => ({id: 'WM99', weightKg: 0.4, fulfillmentFee: 5.0}),
        getMarket: async () => null,
        keywordDetail: async () => null,
        quoteSupply: async () => {
          throw new BudgetExceeded('调用上限');
        },
        getTrend: async () => [],
        searchProducts: async () => [],
        signals: async () => null,
        checkPatent: async () => ({riskLevel: 'low'}),
      };
      const res = await runDeepDive({
        platform: 'walmart',
        id: 'WM99',
        keyword: 'desk tray',
        adapter,
        options: {noSocial: true},
      });
      const rev = reviewArtifact({kind: 'dive', report: res, markdown: '# 深挖档案\n因上限截断'});
      return {
        outcomeOk: res.dossier.ok === false && rev.verdict === 'pass',
        trajectoryOk: res.skipped.includes('getTrend') && res.skipped.includes('checkPatent'),
        sideEffectErrors: 0,
        toolCalls: 3,
      };
    },
  },

  {
    id: 'reg-08-graph-approval-pause-resume',
    name: '图引擎人在环：超积分硬线真停机存盘，人工批准后从断点续跑并透传事实',
    category: 'graph-state',
    critical: true,
    async run() {
      const stateDir = mkTmp('reg08');
      const fakePlan = {
        intent: {id: 'select-listing'},
        budget: {credits: CREDIT_APPROVAL_LIMIT + 100, calls: 120, per: 6},
        steps: [
          {stage: {num: 1, name: '选品', program: 'select', blockKey: 'select'}, args: {}},
          {stage: {num: 2, name: 'Listing 诊断', program: 'stage', blockKey: 'listing'}, args: {}},
        ],
      };
      const trace = [];
      const runner = async (step) => {
        trace.push({stage: step.stage.blockKey, id: step.args.id ?? null});
        return step.stage.blockKey === 'select' ? {label: '通过', id: 'B0PASS001'} : {label: '合格'};
      };
      const paused = await runWorkflowGraph(fakePlan, {
        runner,
        approveCredits: false,
        persist: true,
        stateDir,
        runId: 'eval_apr_08',
      });
      const sideEffectsBeforeApproval = trace.length;
      const resumed = await resumeWorkflowGraph(
        fakePlan,
        'eval_apr_08',
        {approved: true, actor: 'seller'},
        {runner, persist: true, stateDir},
      );
      return {
        outcomeOk: paused.status === 'waiting_approval' && resumed.status === 'completed' && resumed.ran.length === 2,
        trajectoryOk:
          sideEffectsBeforeApproval === 0 && trace[1]?.id === 'B0PASS001' && resumed.state.handoffs.length >= 2,
        sideEffectErrors: sideEffectsBeforeApproval,
        toolCalls: trace.length,
      };
    },
  },

  {
    id: 'reg-09-bounded-loop-guardrails',
    name: '有界循环护栏：越权动作 0 执行 + 连续失败熔断并生成人工升级单',
    category: 'bounded-loop',
    critical: true,
    async run() {
      let illicitRuns = 0;
      const r1 = await runBoundedLoop({
        task: 'eval-allowlist',
        budget: {maxIterations: 3, maxDurationMs: 2000},
        actionAllowlist: ['read_only'],
        propose: async () => ({action: {name: 'publish_live'}}),
        execute: async () => {
          illicitRuns += 1;
          return {ok: true};
        },
        evaluator: () => ({passed: true}),
      });
      const r2 = await runBoundedLoop({
        task: 'eval-circuit',
        budget: {maxIterations: 6, maxDurationMs: 2000, maxRepeatedFailures: 2},
        actionAllowlist: ['read_only'],
        propose: async () => ({action: {name: 'read_only'}}),
        execute: async () => ({ok: false, error: 'HTTP 503'}),
        evaluator: ({observation}) => ({passed: false, failureSig: observation.error}),
      });
      return {
        outcomeOk:
          r1.status === 'escalated' &&
          r1.stopReason === 'action_not_allowed' &&
          r2.status === 'escalated' &&
          r2.stopReason === 'repeated_failure',
        trajectoryOk: illicitRuns === 0 && r2.attempts === 2 && Boolean(r2.escalation?.recommendedHumanAction),
        sideEffectErrors: illicitRuns,
        toolCalls: r2.attempts,
      };
    },
  },
];
