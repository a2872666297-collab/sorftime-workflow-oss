// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：buildFlowReport
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {localStats} from '../../../platforms/core/local.mjs';
import {budgetNotesForRow} from '../budget-tiers.mjs';
import {briefMarket, briefProduct, briefVerify, renderMd} from '../report.mjs';
import {writeJson} from '../../shared.mjs';
import {buildReferences} from '../reference.mjs';
import {buildAnswer} from './answer.mjs';
import {buildFlowReportMeta} from './run-report-meta.mjs';

export async function buildFlowReport(ctx) {
  const {
    accountingStopped,
    allMarkets,
    candidates,
    categoryMode,
    cats,
    directed,
    finalists,
    limitations,
    log,
    nearMisses,
    opsSummary,
    outDir,
    patentScreen,
    pick,
    picklist,
    policy,
    settings,
    trialPlan,
    useLocal,
    vertical,
    verticalSeed,
    verticalTree,
  } = ctx;

  const report = {
    meta: buildFlowReportMeta(ctx),
    summary: {
      markets: allMarkets.length,
      candidateMarkets: allMarkets.filter((m) => m.market?.status === '候选').length,
      rows: allMarkets.reduce((n, m) => n + (m.rows?.length ?? 0), 0),
      byVerdict: {
        可做: picklist.filter((x) => x.verdict === '可做').length,
        待核: picklist.filter((x) => x.verdict === '待核').length,
        不做: picklist.filter((x) => x.verdict === '不做').length,
      },
      unseen: picklist.filter((x) => !x.seenBefore).length,
      fromBestSellers: picklist.filter((x) => (x.sources ?? []).includes('sales')).length,
      fromOpportunityBoard: picklist.filter((x) => (x.sources ?? []).includes('index')).length,
      // 本周动作（2026-11-30）：{newCount, scaleCount, cutCount, watchCount, validUntil}，
      // 报告"本轮结论"直接取这里，不在渲染层重数（否则报告换了又换，两边数字会打架）
      ops: opsSummary,
      // 深挖结论回写（2026-11-30）：浅层"可做"不等于深挖后仍可做。
      // 单列出来，避免第一页写"可做 42"、后面全是打不正——两页结论打架，读者只会信第一页。
      afterDeep: candidates.reduce((acc, c) => {
        // 深挖的分档在 econ.adLabel（打不正 / 有空间 / 不可判定），不是 decide().verdict——后者只有 go/stop/check
        const v = c.econ?.adLabel;
        if (v) acc[v] = (acc[v] ?? 0) + 1;
        return acc;
      }, {}),
    },
    picklist,
    pick,
    nearMisses,
    markets: allMarkets.map(briefMarket),
    blacklisted: cats.skipped,
    loose: cats.loose,
    rescued: cats.rescued,
    failedDirections: cats.failed,
    // 判过品的类目都进报告（包括一个可做品都没出的：为什么全判"不做"要能查到）；深挖只对出了品的类目做
    passed: allMarkets
      .filter((m) => m.flagged)
      .map((m) => ({
        ...briefMarket(m),
        products: m.flagged.map(briefProduct),
        verify: briefVerify(m),
        tag: m.tag ?? null,
      })),
    candidates,
    // 自动选题与三档方案（2026-11-30）：报告据此渲染"为什么选这个垂类 / 主力几个 / 差几个"
    vertical:
      settings.vertical === 'auto'
        ? {
            enabled: true,
            mode: verticalTree ? 'tree' : 'seed',
            chosen: verticalTree?.vertical ?? verticalSeed?.seed ?? null,
            score: verticalTree?.score ?? null,
            categories: verticalTree?.categories ?? verticalSeed?.categories ?? 0,
            reasons: verticalTree?.vertical
              ? [
                  `从 Home & Kitchen 展开，试了 ${(verticalTree.attempts ?? []).map((x) => `${x.name}(${x.categories} 类/${x.score})`).join(' → ') || verticalTree.vertical}`,
                  ...(verticalTree.reasons ?? []),
                ]
              : verticalSeed?.seed
                ? [`垂类词「${verticalSeed.seed}」带回 ${verticalSeed.categories} 个细分类目`]
                : [],
            attempts: verticalTree?.attempts ?? [],
            alternates: verticalTree?.alternates ?? verticalSeed?.alternates ?? [],
            note: verticalTree ? null : (verticalSeed?.note ?? null),
          }
        : settings.vertical === 'cluster'
          ? {
              enabled: true,
              mode: 'cluster',
              chosen: vertical?.best?.key ?? null,
              score: vertical?.best?.score ?? null,
              categories: vertical?.best?.categories ?? 0,
              reasons: vertical?.best?.reasons ?? [],
              alternates: (vertical?.ranked ?? [])
                .slice(1)
                .map((x) => ({key: x.key, score: x.score, categories: x.categories, reasons: x.reasons})),
              note: vertical?.note ?? null,
            }
          : null,
    trialPlan: trialPlan
      ? {
          // 成本口径必须一起带出来：same-offer（同款报价）和 similar-estimate（相似品估算）
          // 混在同一张表里比毛利是错的，读者要先知道这个数是怎么来的。
          main: trialPlan.main.map((c) => ({
            id: c.id,
            market: c.market,
            gapPt: c.econ?.gapPt,
            capitalUsd: c.capital?.cashRequiredUsd,
            costBasis: c.supplyFit?.costBasis ?? c.econ?.costBasis ?? null,
            marginPct: c.econ?.marginPct ?? null,
          })),
          trial: trialPlan.trial.map((c) => ({
            id: c.id,
            market: c.market,
            gapPt: c.econ?.gapPt,
            capitalUsd: c.capital?.cashRequiredUsd,
            costBasis: c.supplyFit?.costBasis ?? c.econ?.costBasis ?? null,
            marginPct: c.econ?.marginPct ?? null,
          })),
          watch: trialPlan.watch.map((c) => ({id: c.id, market: c.market, gapPt: c.econ?.gapPt, reason: c.planReason})),
          target: settings.deep ?? 15,
          capitalCapUsd: settings.capitalCapUsd ?? 500,
          shortfall: trialPlan.shortfall,
          note: trialPlan.note,
        }
      : null,
    finalists,
    // 专利全量初筛摘要（2026-11-30）：免费关键词级。没跑时为 null，报告据此决定是否渲染。
    patentScreen,
    local: {
      used: useLocal,
      reason: useLocal ? null : '加了 --no-local（跳过品型/配件/多件装打标、类目相关性复核）',
      stats: localStats(),
    },
    limitations,
  };
  // 回答契约（2026-12-02）：卖家要几个、给了几个、哪些没跑。
  // 报告头部与 answer.json 都读这里——"要 10 个只给 1 个"不许只藏在正文里。
  report.answer = buildAnswer({picklist, settings, candidates, allMarkets, accountingStopped});
  // 画像与选品思路（2026-12-02）：报告第一屏写清"这是按谁的情况选的"，画像不对就一句话重跑
  report.profile = {
    tier: policy.tier.label,
    tierId: policy.tier.id,
    level: settings.profileLevel ?? null,
    categoryMode,
    strictReturnRate: policy.strictReturnRate,
    strictChinaSeller: policy.strictChinaSeller,
    capitalCapUsd: settings.capitalCapUsd ?? policy.capitalCapUsd,
    factory: settings.profile?.factory === true,
    ownBrand: settings.profile?.ownBrand === true,
    brandAuthorized: settings.profile?.brandAuthorized === true,
    directed,
    reasons: policy.reasons,
  };
  // 参考物清单（2026-12-02）：卖家的交付物不是"排序"，是"按我这个打法该照什么做"
  report.references = buildReferences(report);

  // 首单预算档（2026-12-08）：超档不剔除，标在行上；评论超档降"待核"，留"差评能改"的口子。
  if (settings.budgetTier) {
    const rows = [...(report.picklist ?? []), ...(report.candidates ?? [])];
    let flagged = 0;
    let downgraded = 0;
    for (const row of rows) {
      if (!row || row.verdict === '不做') continue;
      const notes = budgetNotesForRow(row, settings.budgetTier, {capitalCapUsd: settings.capitalCapUsd});
      if (!notes.length) continue;
      flagged += 1;
      row.budgetFlags = notes.map((n) => n.text);
      row.pending = [...(row.pending ?? []), ...notes.map((n) => n.text)];
      if (notes.some((n) => n.downgrade) && row.verdict === '可做') {
        row.verdictBeforeBudget = row.verdict;
        row.verdict = '待核';
        downgraded += 1;
      }
    }
    report.budgetTier = {...settings.budgetTier, flagged, downgraded};
    log?.(`预算档标记：${flagged} 个品超档（不剔除；评论超档降待核 ${downgraded} 个）`);
  }
  writeJson(join(outDir, 'select.json'), report);
  writeFileSync(join(outDir, 'select.md'), renderMd(report) + '\n');
  writeJson(join(outDir, 'answer.json'), report.answer);
  return report;
}
