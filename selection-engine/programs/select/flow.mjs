// flow.mjs — 选品流程（平台无关）：选市场 → 定词 → 拉榜 → 打标 → 验市场 → 判品 → 验证 → 深挖 → 记账。
//
// 方法与出处（用户 2026-11-25 定「全类目排序选品法」）：
//   排序看全貌 → 筛选收窄 → 没结果则放宽条件或换排序维度；先市场后产品（由面到点）；
//   推荐前必须过风险排除清单；榜单名次是同品类相对值，跨品类不比名次。
//
// 步骤（每一步都不删上一行的数据，被收窄掉的逐条列出）：
//   0 换批   方向词按种子洗牌取子集；畅销榜起页随种子轮换；往轮已选读台账
//   1 选市场 一个方向词 → 候选细分类目；先按共识黑名单剔，再按蓝海分排、按类目战绩加权
//   2 拉品   机会榜（有就拉）+ 畅销榜（按月销降序）；同一个品只留一条，来源与名次都记下
//   3 打标   本地模型给品型 / 配件 / 多件装打标（只出标签，数字由程序算）
//   4 验市场 类目大盘 + 细类集中度；硬线只有三条（禁区、退货率、中国卖家占比），其余打标
//   5 判品   共识否决 → 数据硬线（月销/售价/评论/评分/广告费占比/履约费占比）→ 可做 / 待核 / 不做，逐条原因
//   6 验证   主词 CPC 与转化率（平台有广告数据时）
//   7 深挖   1688 算账 → 销量走势 → 专利 → 对手信号 → 行动/停止条件
//   8 记账   选中的品追加进台账，下一轮排到后面（每轮不重样）
//
// 这个文件不认识任何平台：所有取数走 adapter（见 adapter.mjs），缺的数据按 caps 记"没采到"。
import {rotateDirections} from './rules.mjs';
import {pickDirectionWords} from './physical-prior.mjs';
import * as LIFECYCLE_RULES from '../../knowledge/lifecycle-rules.mjs';
import {buildTrialPlan} from './vertical.mjs';
import {applyAdmission} from './admission.mjs';
import {opsFields} from './flow/capital.mjs';
import {sellerSenseGateCore} from './flow/seller-sense.mjs';
import {stageIndexMarketsCore, probeDiscoveryCore} from './flow/index-discovery.mjs';
import {prepareFlowRun} from './flow/run-setup.mjs';
import {discoverVerticalMarkets} from './flow/discover-vertical.mjs';
import {discoverMarketPool} from './flow/discover-markets.mjs';
import {rankMarketPool} from './flow/rank-markets.mjs';
import {runMarketScan} from './flow/run-scan.mjs';
import {recordScanResults} from './flow/record-scan.mjs';
import {runDeepStage} from './flow/run-deep.mjs';
import {runPostAdmissionChecks} from './flow/run-checks.mjs';
import {buildFlowLimitations} from './flow/run-limitations.mjs';
import {buildPicklist} from './flow/run-picklist.mjs';
import {finishPicklist} from './flow/run-finalize.mjs';
import {buildFlowReport} from './flow/run-report.mjs';

// ── 运营循环接线（2026-11-30）──────────────────────────────────────────────
// 契约见 docs/ops-loop-contract.md：候选行追加 stage / layer / action / exitRules / validUntil / capital，
// report.summary.ops 汇总本周动作，--portfolio 时报告额外带 report.portfolio（只读台账，不重新选品）。
//
// 分工：signals.mjs 负责"手上的数 → 七个信号"，lifecycle.mjs 负责"信号 → 阶段与动作"，
// economics/capital-cycle.mjs 负责"钱压多少、几个月回来"，
// knowledge/lifecycle-rules.mjs 是规则数据（每条带 source 与 confidence）。这里只接线，不写阈值、不重算。

export {capitalOf, capitalSummary, opsFields, trialReadiness} from './flow/capital.mjs';
export {
  DEEP_CALLS_PER_PICK,
  SCAN_CALLS_PER_MARKET,
  MIN_SCAN_STAGE_CALLS,
  PRIOR_PAID_CALLS_PER_MARKET,
  BOARD_PULL_CALLS,
  deepReserveCalls,
  deepWordCap,
  summarizeOps,
  FINAL_CHECK_LAYERS,
  finalCheckTargets,
  deepQueue,
} from './flow/call-budget.mjs';
export {PATENT_SCREEN_CONCURRENCY, screenCandidatesPatents} from './flow/screen-patents.mjs';
export {tagProducts, rankCandidatesLocally} from './flow/local-model.mjs';
export {SELLER_SENSE_LEDGER, applySellerSense, sellerSenseSummary} from './flow/seller-sense.mjs';
export {
  looksHeavyOrBulkyTitle,
  maxTitleDimensionInches,
  looksLightSmallTitle,
  mergeMarketSeed,
  interleaveMarketsByDirection,
  interleaveByTierThenDirection,
  interleaveByDirectionThenTier,
  DEFAULT_TARGET_MARKETS,
  perIndustryCap,
  sortByIndustryProgress,
  discoveryPreFilter,
} from './flow/market-rules.mjs';
export {stageTopNodeMarkets} from './flow/market-discovery-top.mjs';
export {pullIndexPage, cheapJudgeable, stageDetails} from './flow/market-boards.mjs';
export {applyWeightTopup} from './flow/stage-economics.mjs';
export {runPortfolio} from './flow/portfolio.mjs';
export {moneyGap, buildAnswer} from './flow/answer.mjs';
export {pickDetailTargets, zeroStreakOf, scanDecision} from './flow/scan-decisions.mjs';

/**
 * 中国卖家常识闸（2026-12-06）：让本地模型用"从 1688 进货、发 FBA、贴自己牌"的眼光逐个看标题，这货做不做。
 * 两遍：初判 → 把初判结果交给它自己复审（review=true），只改判它认为初判错了的。
 * 返回 {byId: Map<行 id, {code, verdict, reason, first, changed}>, stats}。
 *   verdict：pass 普货 / veto 中国卖家不做 / check 有风险或拿不准
 * 没开本地模型、或第一块就没跑成 → byId 为空、stats.available=false，调用方按没有这一层处理（不拦任何品）。
 * 每一行的判定追加进台账（ledger），关键词当时拦没拦也一起记。
 */
export async function sellerSenseGate(rows, opts = {}) {
  return sellerSenseGateCore(rows, opts, recordSenseCall);
}

/** 记一次常识闸调用的耗时/用量/传输来源（报告口径依赖 stats.transports / stats.model） */
function recordSenseCall(stats, res) {
  stats.calls += 1;
  stats.ms += res.ms ?? 0;
  stats.tokens += (res.promptTokens ?? 0) + (res.evalTokens ?? 0);
  // 谁答的（2026-12-10）：报告要能看出这层是本地模型跑的还是云端补做的，不然只能靠猜
  const transport = String(res.transport ?? 'local');
  stats.transports ??= {};
  stats.transports[transport] = (stats.transports[transport] ?? 0) + 1;
  if (res.model) stats.model ??= String(res.model);
  if (res.cached) stats.cached = (stats.cached ?? 0) + 1;
}

// keepOrder：词池已经是抽好的顺序（验证词库）→ 直接取前几个；有实测表时按带取词（出得了货的 → 没数的 → 实测出货少的，
// 见 physical-prior.mjs）；没有表就是老行为：整个词池按种子轮换取前 N 个
function pickIndexWords({pool, keepOrder, takeN, start, wordPrior, priorKey}) {
  const picked = keepOrder
    ? pool.slice(0, takeN)
    : pickDirectionWords(pool, {seed: start, take: takeN, prior: wordPrior, key: priorKey});
  return picked;
}

export async function stageIndexMarkets(options = {}) {
  return stageIndexMarketsCore(options, pickIndexWords);
}

export async function probeDiscovery(options = {}) {
  return probeDiscoveryCore(options, pickIndexWords);
}

/** 同款已验证时写成本口径：B 级相似商品挂牌价中位数不能标 same-offer，按相似品估算标口径 */
function markSameOfferCostBasis(row, why) {
  if (row.priceBasis === 'similar-listing') {
    // B 级相似商品挂牌价中位数：不是已核验同款报价，按相似品估算标口径，不能标 same-offer
    row.costBasis = 'similar-estimate';
    row.caveats = [...(row.caveats ?? []), `1688 报价为 B 级相似商品挂牌价中位数（未验证同款）：${why ?? '无理由'}`];
  } else {
    row.costBasis = 'same-offer';
  }
}

/**
 * 串起第 0–8 步，落盘两份报告（JSON + Markdown），返回报告。
 * @param {string} outDir
 * @param {object} p
 * @param {Date} p.now
 * @param {Function} [p.log]
 * @param {boolean} [p.useLocal]
 * @param {object} p.settings  见 programs/select.mjs；product / market 两档收窄线可直接由预设覆盖
 * @param {object} p.adapter   见 adapter.mjs
 * @param {string} [p.platformName]  报告标题里的平台名（如「Amazon 美国站」）
 */
export async function runFlow(
  outDir,
  {now, log, useLocal, settings, adapter, platformName = adapter.platform, meta = {}},
) {
  // 每轮换批：方向词表固定时，蓝海分排前几的细分类目永远是那几个，跑几轮都是同一批品。
  const pool = settings.directions ?? [];
  const seed = settings.seed ?? '1';
  // 验证词库抽出来的词（select.mjs 已按种子抽好、排好：先抽到的在前、各行业交错）不再轮换，顺序照用
  const sampledDirections = settings.directionSample?.source === 'validated-bank';
  const shuffledDirections = sampledDirections ? [...pool] : rotateDirections(pool, {seed});
  const firstTake = settings.directionsPerRun ?? null;
  const directions = firstTake === null ? shuffledDirections : shuffledDirections.slice(0, firstTake);
  // 首批之外剩下的词：可用类目凑不够时接着抽（见 stageMarkets 的补抽）
  const spareDirections = firstTake === null ? [] : shuffledDirections.slice(firstTake);

  const state = {
    outDir,
    now,
    log,
    useLocal,
    settings,
    adapter,
    platformName,
    meta,
    seed,
    pool,
    sampledDirections,
    shuffledDirections,
    firstTake,
    directions,
    spareDirections,
  };
  const setup = await prepareFlowRun(state);
  if (setup.done) return setup.result;
  Object.assign(state, setup);
  Object.assign(state, await discoverVerticalMarkets(state));
  Object.assign(state, await discoverMarketPool({...state, keepOrder: sampledDirections, stageIndexMarkets}));
  Object.assign(
    state,
    await rankMarketPool({
      ...state,
      freshFirst: settings.freshFirst === true,
    }),
  );
  Object.assign(state, await runMarketScan({...state, sellerSenseGate}));
  Object.assign(state, await recordScanResults(state));
  Object.assign(state, await runDeepStage({...state, markSameOfferCostBasis}));

  const {candidates, allMarkets, latestLedger, ledger, day} = state;
  const finalists = candidates
    .filter((c) => c.decision)
    .sort(
      (a, b) => a.decision.stop.length - b.decision.stop.length || (b.econ?.gapPt ?? -1e9) - (a.econ?.gapPt ?? -1e9),
    );

  // 8.5 运营循环接线（2026-11-30）：候选行追加 stage / layer / action / exitRules / validUntil / capital。
  // 深挖过的品用深挖行算信号（有算账 / 专利 / 停止条件）；没深挖的清单行在下面单独算，用清单行自己的数。
  // seenBefore 老字段照旧保留：台账里第一次被选的日期 + 次数。
  const candidateById = new Map();
  const opsById = new Map();
  for (const c of candidates) {
    const id = String(c?.id ?? '').toUpperCase();
    if (!id) continue;
    const entry = latestLedger.get(id) ?? null;
    const fields = opsFields(c, entry, {rules: LIFECYCLE_RULES, today: day, settings, currency: adapter.currency});
    Object.assign(c, fields);
    const seen = ledger.get(id);
    c.seenBefore = seen ? {firstDay: seen.firstDay, times: seen.times} : null;
    candidateById.set(id, c);
    opsById.set(id, fields);
  }

  // 8.8 准入四问（2026-12-02）：钱/证/牌/货。放在 capital 算完之后、分档之前——
  // 钱不够/认证没确认/品牌没授权的一律改判"不做"，不再进 finalist 与试水清单。
  // 货源未核的只记录原因，不强行改判（数据问题 ≠ 品不行）。
  // 2026-12-02 补：没开深挖时 candidates 是空的，准入四问会静默空转——退到本轮候选（picks），
  // 至少把"品牌/资金"两关问了。实跑踩到：白牌预设把一个 3M Command 的品牌货判了"可做"。
  const admissionTargets = candidates.length
    ? candidates
    : allMarkets.flatMap((m) =>
        (m.picks ?? []).map((x) => {
          if (x.brand === undefined) x.brand = x.row?.brand ?? null;
          return x;
        }),
      );
  const admissionStats = applyAdmission(admissionTargets, {
    capitalCapUsd: settings.capitalCapUsd ?? 500,
    enforceCapital: settings.noCapitalCap !== true,
    budgetSoft: settings.budgetSoft === true,
    ownBrand: settings.ownBrand === true,
    brandAuthorized: settings.brandAuthorized === true,
  });
  if (admissionTargets.length)
    log?.(`准入四问：拦下 ${admissionStats.blocked} 个（钱/证/牌），${admissionStats.unknown} 个货源或资质待核`);

  // 老运营分档（2026-11-30）：主力（余量≥15）/ 试款（10–15）/ 观察（其余），首单超上限的不进主力。
  // 目标数 = --deep；凑不满就明说，不拿观察档凑数。
  // ⚠️ 必须放在 8.5 之后：分档要用 opsFields 算出来的 capital（首单占用），
  // 放在前面时 capital 还是 undefined，资金上限等于没生效。
  const trialPlan = settings.spread
    ? buildTrialPlan(candidates, {
        capitalCapUsd: settings.capitalCapUsd ?? 500,
        target: settings.deep ?? 15,
        // 分档阈值可配（2026-12-01）：15/10 是拿亚马逊校准的，精品和其他平台要能改
        mainGap: settings.mainGapPt ?? 15,
        trialGap: settings.trialGapPt ?? 10,
      })
    : null;

  Object.assign(state, {candidateById, opsById, trialPlan, finalists});
  Object.assign(state, await runPostAdmissionChecks(state));
  Object.assign(state, await buildFlowLimitations(state));
  Object.assign(state, await buildPicklist(state));
  Object.assign(state, await finishPicklist(state));
  return buildFlowReport(state);
}
