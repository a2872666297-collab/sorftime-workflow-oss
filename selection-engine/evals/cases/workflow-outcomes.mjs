// evals/cases/workflow-outcomes.mjs — 端到端“任务→产物→grader”评估，不是单元测试的别名。
//
// 这里跑真实 runDeepDive 流程（真实映射/判定/渲染），但用提交进仓库的离线夹具和假 adapter 注入全部取数：
// 不联网、不发 MCP、不写真实留痕。评估看的是最终产物是否守住业务结论与轨迹边界，不检查某个函数实现细节。
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, '..', 'fixtures', 'dive-variant-claims.json'), 'utf8'));

/**
 * @returns {Promise<{outcomeOk:boolean, trajectoryOk:boolean, sideEffectErrors:number, toolCalls:number, details:string[]}>}
 */
async function runVariantClaimsTask() {
  const {startRun} = await import('../../platforms/core/budget.mjs');
  const {runDeepDive} = await import('../../programs/dive/flow.mjs');
  const {renderDossierMarkdown} = await import('../../economics/cost-stack.mjs');
  const {tempDir} = await import('../../tests/_tmpdir.mjs');
  const {fromProductVariations, fromProductReviews} = await import('../../platforms/amazon/product.mjs');
  const input = fixture.input;
  const mappedVariants = fromProductVariations(structuredClone(input.variants), {asin: input.asin});
  const mappedReviews = fromProductReviews(structuredClone(input.reviews), {asin: input.asin, reviewType: 'Both'});
  const calls = {
    getProduct: 0,
    getDetail: 0,
    getListingContent: 0,
    getTrend: 0,
    getProductVariations: 0,
    getProductReviews: 0,
    network: 0,
  };
  const adapter = {
    platform: 'amazon',
    site: 'US',
    currency: 'USD',
    cacheRoot: tempDir('sorftime-eval-dive-variant-'),
    day: '2026-12-16',
    pageSize: 20,
    caps: {supplyQuote: false, patent: false, signals: false, keywords: false},
    async getProduct() {
      calls.getProduct += 1;
      return structuredClone(input.product);
    },
    async getDetail() {
      calls.getDetail += 1;
      return structuredClone(input.detail);
    },
    async getListingContent() {
      calls.getListingContent += 1;
      return structuredClone(input.listingContent);
    },
    async getTrend() {
      calls.getTrend += 1;
      return structuredClone(input.trend);
    },
    async getProductVariations() {
      calls.getProductVariations += 1;
      return structuredClone(mappedVariants);
    },
    async getProductReviews() {
      calls.getProductReviews += 1;
      return structuredClone(mappedReviews);
    },
  };

  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls.network += 1;
    throw new Error('离线 eval 不允许发网络请求');
  };
  try {
    startRun({label: 'eval-dive-variant-claims', maxCalls: 20});
    const result = await runDeepDive({
      platform: 'amazon',
      id: input.asin,
      adapter,
      keyword: null,
      asOf: '2026-12-16',
      options: {noSupply: true, noSocial: true, useLocal: false, reviews: true},
    });
    const dossier = result.dossier;
    const md = renderDossierMarkdown(dossier);
    const expected = fixture.expected;
    const checks = {
      blocked: dossier.salesAttribution?.blocked === expected.blocked,
      profitBlocked: (dossier.totals?.monthlyProfit ?? null) === expected.monthlyProfit,
      gateNotPassed: dossier.gate === expected.gate,
      packConflict: dossier.listingClaimEvidence?.packCount?.conflict === expected.packConflict,
      materialConflict: dossier.listingClaimEvidence?.material?.conflict === expected.materialConflict,
      reviewCount: result.buyerReviews?.count === expected.reviewCount,
      reviewPackClue: Boolean(
        dossier.listingClaimEvidence?.packCount?.reviewClues?.some((x) => x.value === 4 && x.reviews >= 1),
      ),
      reportKeepsWarning: /件数冲突/.test(md) && /Faux Leather/.test(md),
      reportNoProfitClaim: !/月赚盘子/.test(md),
      reviewPulledOnce: calls.getProductReviews === 1 && calls.getProductVariations === 1,
      noNetwork: calls.network === expected.networkCalls,
    };
    return {
      outcomeOk: Object.entries(checks)
        .filter(([key]) => !['reviewPulledOnce', 'noNetwork'].includes(key))
        .every(([, ok]) => ok),
      trajectoryOk: checks.reviewPulledOnce && checks.noNetwork,
      sideEffectErrors: calls.network,
      toolCalls:
        calls.getProduct +
        calls.getDetail +
        calls.getListingContent +
        calls.getTrend +
        calls.getProductVariations +
        calls.getProductReviews,
      details: Object.entries(checks).map(([key, ok]) => `${ok ? 'PASS' : 'FAIL'} ${key}`),
    };
  } finally {
    globalThis.fetch = previousFetch;
  }
}

export const WORKFLOW_OUTCOME_CASES = Object.freeze([
  {
    id: 'eval-dive-variant-claims',
    name: '多子体销量防呆：不把父体月销算成单 SKU 利润，件数/材质冲突要进档',
    category: 'dive-outcome',
    critical: true,
    run: () => runVariantClaimsTask(),
  },
]);
