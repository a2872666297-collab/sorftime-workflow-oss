// @ts-check
// budget.mjs — 额度守卫
// 全平台流水线一旦循环起来能在几分钟内烧光额度，所以任何"自动跑"的代码
// 都不许直接裸调 callTool，必须走 guardedCall：
// 超预算立即停、每次调用记账、失败可复盘。

import {callTool, repoRoot} from './mcp.mjs';
import {
  recordEvent,
  inheritedTraceId,
  newRunId,
  newTraceId,
  setTraceStopReason,
  startTrace,
  redactSensitive,
} from '../../runtime/trace.mjs';
import {join, dirname} from 'node:path';
import {setCurrentRunId} from './run-scope.mjs';
import {appendFileSync, mkdirSync} from 'node:fs';

// @ts-check
// 调用台账落点（离线测试用环境变量指到临时目录，别把假调用混进真实台账）
// 不在模块加载时把路径钉死：测试/诊断可能在模块已导入后才把 SORFTIME_CALL_LEDGER 指到临时目录，
// 若继续写旧常量，假记录就会混进真实审计台账（2026-12-16 实测 pick-scoreboard 测试泄漏 5 条 B0AAAAAAAA）。
export function callLedgerFile() {
  return process.env.SORFTIME_CALL_LEDGER ?? join(repoRoot, 'out/audit/call-ledger.jsonl');
}
/** @type {{runId:string, traceId:string, maxCalls:number|null, maxDurationMs:number|null, maxConsecutiveFailures:number|null, maxLocalTokens:number|null, calls:number, planned:number, failed:number, consecutiveFailures:number, lastErrorSig:string|null, startedAt:string, startedAtMs:number, label:string, dryRun:boolean, stopReason:string|null, platform:string|null, creditUsed:number, creditUsedMeasured:number, creditEstimate:number, creditApproved:boolean, noCreditCap:boolean, stageCeiling:number|null, creditBudgetLimit:number|null, creditBudgetCalibration:number}} */
export const state = {
  runId: newRunId('boot'),
  traceId: newTraceId(),
  maxCalls: null,
  maxDurationMs: null,
  maxConsecutiveFailures: null,
  maxLocalTokens: null,
  calls: 0,
  planned: 0,
  failed: 0,
  consecutiveFailures: 0,
  lastErrorSig: null,
  startedAt: new Date().toISOString(),
  startedAtMs: Date.now(),
  label: 'unnamed',
  dryRun: false,
  stopReason: null,
  platform: null,
  creditUsed: 0,
  creditUsedMeasured: 0,
  creditEstimate: 0,
  creditApproved: false,
  noCreditCap: false,
  // 分段额度线（见 reserveCallsForLater）：不等于 null 时，调用累计到这个数就先停，给后面的步骤留着
  stageCeiling: null,
  // 可选本轮自定积分硬预算（2026-12-24）：不设（null）时行为与原来完全一致；blueocean 显式 --credit-budget 或自动预算时设置
  creditBudgetLimit: null,
  // 记账价与真实余额差的偏差校准（2026-12-26）：measured 累计比实际余额差保守高估时，预算线改用扣掉差额的口径；0 = 不校准
  creditBudgetCalibration: 0,
};
/**
 * 单轮硬约束：任何预估超过这个数的活，必须先向用户请示、拿到明确同意才准跑（2026-12-01 立）。
 * 2026-12-09 用户定调：500 → 1500（1500 分够 12–15 个类目、出 3–5 个可测品）。
 * 2026-12-10 用户定调：1500 → 3000。理由：蓝海选品一轮真跑 230 次调用就花到 2076 积分，
 *   卡在 1500 只能靠程序里写死"已授权"绕过，那条线就白设了——线要设在真跑得到的地方。
 * 2026-12-10 晚用户明确同意"跑 100 个类目"后：3000 → 6000。
 *   100 个类目要把走势全查一遍（每个类目三次调用、约 43.5 分），3000 会在第 70 个类目左右掐断，
 *   跑一半的结果比不跑更误导。线仍然生效，到 6000 一样自动停。
 * 预估值 = 调用上限 × 平台粗估单价（偏保守），真正的累计由 guardedCall 按工具真实单价把关。
 */
export const CREDIT_PER_CALL_ESTIMATE = 5;
export const CREDIT_APPROVAL_LIMIT = 6000;
/**
 * 生产默认护栏（自定线，调用方可显式覆盖；传 null 表示关掉对应那一条）。
 * 2026-12-15：之前 startRun 支持这三项，但生产入口一个都没传，等于只有单测在用。
 */
export const RUN_MAX_DURATION_MS = 4 * 60 * 60 * 1000;
export const RUN_MAX_CONSECUTIVE_FAILURES = 5;
export const RUN_MAX_LOCAL_TOKENS = 2_000_000;
/**
 * 按平台分的单次调用积分（2026-12-01 实测）：
 *   Amazon 三次完整跑的实测是 4.0 / 6.6 / 5.2 积分每次（搜索类接口明显更贵）；
 *   TikTok / Walmart / Temu / Shopee 各跑一轮实测 1.1–1.75。
 * 用一个 5 通吃会把非 Amazon 高估近 3 倍。没有平台信息时仍按 5（保守）。
 */
export const CREDIT_PER_CALL_BY_PLATFORM = Object.freeze({
  amazon: 6,
  walmart: 2,
  temu: 2,
  tiktok: 2,
  shopee: 2,
  ali1688: 2,
  default: 5,
});
/** 这个平台的单次调用按多少积分估（不知道是哪个工具时用：保守） */
export function creditPerCallFor(platform = null) {
  const key = String(platform ?? '').toLowerCase();
  return CREDIT_PER_CALL_BY_PLATFORM[key] ?? CREDIT_PER_CALL_ESTIMATE;
}
/**
 * 按工具分的单次积分（2026-12-04 实测：跑前跑后免费查余额的差）。
 * 用户同日定调"保护线按真实价格算"：以前亚马逊每次调用一律按 6 估，500 的线只够 83 次；而翻页 2 积分、查详情 1 积分，
  力大飞砖卡在次数上，不是卡在积分上。表里没有的工具（新接口、站外情报线、没列进来的 CLI 端点）按平台的保守单价估。
 * 单价会变：怀疑变了就免费查余额对一次账，再更新这里和 CREDIT_PER_TOOL_AS_OF。
 */
export const CREDIT_PER_TOOL_AS_OF = '2026-12-23';
export const CREDIT_PER_TOOL = Object.freeze({
  common_usage_query: 0,
  product_detail: 1,
  category_keywords: 1,
  potential_product: 2,
  category_report: 2,
  product_search: 2,
  category_search_from_product_name: 2,
  category_trend: 25,
  // 2026-12-08 对账补的：亚马逊日常档一轮 25 次调用实扣 32 分，其中这个工具 8 次。按上面几个单价扣掉，这 8 次加 1 次
  // seller_search 一共只占 10 分——以前它不在表里、每次按亚马逊保守单价 6 记，一轮虚记 54 分，报告写"约 87"、实际 32
  category_search_from_top_node: 1,
  // 2026-12-09 补：命令行通道里“状态查询 / 取结果”这几步，接口说明写的是不计、留痕里每次也是 0。
  // 不记成 0 的话一次图搜要按保守单价虚记三次（提交 + 查状态 + 取结果）
  'cli:SimilarProductRealtimeRequestStatusQuery': 0,
  'cli:SimilarProductRealtimeRequestCollection': 0,
  'cli:AlexaQuestionsCollectionStatusQuery': 0,
  'cli:AlexaQuestionsCollectionResultQuery': 0,
  // 平台 AI 解读的取结果、实时刷新的查状态、品牌画像：留痕 2026-11-27 里每次是 0，2026-12-09 真跑二十多次回包都是 0、
  // 余额只掉了别的调用的那几分（接口说明写的不是 0，以留痕为准）
  'cli:AIResult': 0,
  'cli:ProductRealtimeRequestStatusQuery': 0,
  'cli:BrandRequest': 0,
  // 2026-12-09 真跑（回包的 RequestConsumed）：实时刷新触发了扣 1（日本站接口说明写 2，没测到）；AI 解读纯文字版扣 125——
  // 接口说明标的是另一个数，差好几倍，以回包为准。图文版（type 1）程序不提交：留痕 2026-11-27 实扣更贵，正文却一样
  'cli:ProductRealtimeRequest': 1,
  'cli:ProductAssistant': 125,
  // 2026-12-15 新增 10 个 MCP 工具实测（每个工具调用前后 free 的 common_usage_query 余额差）：
  // 类目报告/低价商城产品/月销序列是按数据的；三个分析"技能"只回指令文本，各 1 分；
  // category_voc_basedata 一次 200 分（类目月销 Top200 底数）——所以它只做显式选项，默认不跑。
  walmart_category_report: 5,
  shopee_category_report: 10,
  temu_category_report: 5,
  tiktok_category_report: 5,
  category_low_price_products: 5,
  variation_sales_trend: 10,
  category_voc: 1,
  category_voc_basedata: 200,
  product_financial_analysis: 1,
  global_consumer_preference_analysis: 1,
  // 2026-12-15 复核：product_reviews 新必填 page，三次有效调用（Negative/Positive/Both，各 100 条）
  // 余额从 77184 → 77109，共 75 分，登记 25 分/次（之前不在表里按平台保守单价记）
  product_reviews: 25,
  // 2026-12-23 阶段 3/4 小样本实测（调用前后 common_usage_query 免费查余额，逐笔差值 3–5 次完全一致）：
  category_products: 10, // 5 次全部扣 10（Top100 一页 100 条）
  product_customers_say: 1, // 3 次全部扣 1（含正常回包与 No relevant data. 前查询口径）
  similar_product_feature: 5, // 3 个不同词各扣 5
  // CLI 买家问答新建采集任务：提交回包 RequestConsumed=0、RequestLeft 当刻不变，平台在后台开始抓取阶段扣费；
  // 实测并发新建 3 个任务，提交前余额 35535、首轮查询起变为 35520，随后 12 分钟纯轮询（StatusQuery/ResultQuery）余额纹丝不动 →
  // 3 个任务共扣 15（5 积分/个任务），轮询两步确认 0 积分。重跑复用已有任务（reuseExisting）不新建则不扣。
  'cli:AlexaQuestionsCollection': 5,
});
/** 逐次累计时在实测单价上留的余量（防涨价、防个别调用偏贵）；实际花费以跑前跑后的余额差为准 */
export const CREDIT_TOOL_MARGIN = 1.5;
/**
 * 工具清单标了价的工具（2026-12-08 补）：专利三件套。它们不在上面的实测表里（实测一次要真花 60–450 分），
 * 以前被当成"表外工具"按平台的保守单价记账——亚马逊每次只记 9 分，清单标价却是按词 60 / 图搜 450 / 状态核实 150。
 * 后果："累计到 500 积分自动停"对专利检索是瞎的：批量深挖十几个品，光专利就几百上千分，账面只记一百多。
 * 这几个价来自工具清单的说明，不是跑前跑后余额的差；怀疑变了先免费查余额对账再改。
 */
export const CREDIT_PER_TOOL_MANIFEST_AS_OF = '2026-12-23';
export const CREDIT_PER_TOOL_MANIFEST = Object.freeze({
  patent_search_from_keyword: 60,
  patent_search_from_image: 450,
  patent_request: 150,
  // 2026-12-09 补：图搜相似品的提交一步，接口说明标价 5 积分（日本站 6，这里按低的记）；同样是标价，不是余额差
  'cli:SimilarProductRealtimeRequest': 5,
  // 2026-12-23 实测（余额差口径 5 积分/任务，已同步进上方实测表）：提交回包 RequestConsumed=0、抓取阶段后台才扣。
  // 放进本表不是改成「标价口径」，而是让 recordCliConsumed 走与图搜提交同一豁免——不用回包里的 0 把守卫预记冲成 0。
  'cli:AlexaQuestionsCollection': 5,
});
/** 这个工具按哪个单价记：实测表 → 清单标价表 → 没有就 undefined（调用方退回平台的保守单价） */
export function listedUnitOf(tool) {
  const key = String(tool ?? '');
  const measured = CREDIT_PER_TOOL[key];
  if (measured !== undefined) return measured;
  return CREDIT_PER_TOOL_MANIFEST[key];
}
/** 实测 / 清单单价口径（不留余量）：表里没有的工具按平台的保守单价 */
export function creditMeasuredForTool(tool, {platform = null} = {}) {
  const unit = listedUnitOf(tool);
  return unit === undefined ? creditPerCallFor(platform) : unit;
}
/** 某个工具这一调用按多少积分累计：表里的单价留余量；表外的本来就是保守单价，不再叠加 */
export function creditForTool(tool, {platform = null} = {}) {
  const unit = listedUnitOf(tool);
  return unit === undefined ? creditPerCallFor(platform) : unit * CREDIT_TOOL_MARGIN;
}
/** 跑前粗估用的单价：亚马逊按最常见的单价粗估（便宜调用占大头），别的平台照旧；跑起来由逐次累计兜底 */
export function creditFloorPerCallFor(platform = null) {
  return String(platform ?? '').toLowerCase() === 'amazon' ? 2 : creditPerCallFor(platform);
}
/**
 * 预估这次要花多少积分（只用于跑前拦截，不是账单）。
 * 默认是保守口径（每次调用都按贵的那档）；floor=true 是跑前粗估口径，真实的额度线由 guardedCall 逐次累计把关。
 */
export function estimateCredits(maxCalls, {platform = null, floor = false} = {}) {
  return Math.round((Number(maxCalls) || 0) * (floor ? creditFloorPerCallFor(platform) : creditPerCallFor(platform)));
}
/**
 * 各程序 --max 的默认调用上限（2026-12-04）：程序入口和"跑前积分预估"都从这里取，别各写一份——
 * 以前计划里的预估另写了一张"选品 60 次"的表，选品默认上限放到 250 之后两边就对不上了。
 */
export const DEFAULT_MAX_CALLS = Object.freeze({select: 250, dive: 40, market: 30, stage: 20, blueocean: 600});
/** 蓝海主线的自定积分硬预算默认值（与 blueocean.mjs 的 arg('credit-budget', 15000) 同值）：
 *  蓝海按这个预算控上限，不是按 --max 调用数；跑前预估必须按它报，否则会低报成 600 次×单价、绕过 6000 审批闸。 */
export const BLUEO_CREDIT_BUDGET = 15000;
/** 某个程序的默认调用上限；不认识的程序按环节程序（stage）的默认算 */
export function defaultMaxCalls(program = null) {
  return DEFAULT_MAX_CALLS[String(program ?? '').toLowerCase()] ?? DEFAULT_MAX_CALLS.stage;
}
export function startRun({
  label = 'unnamed',
  maxCalls = 50,
  dryRun = false,
  approveCredits = false,
  // 2026-12-11 用户定调"删掉积分线"：蓝海闭环这一条线不再按 6000 硬停；
  // 仍逐次记账、仍受 --max 调用上限和时长/失败熔断管。
  noCreditCap = false,
  platform = null,
  maxDurationMs = RUN_MAX_DURATION_MS,
  maxConsecutiveFailures = RUN_MAX_CONSECUTIVE_FAILURES,
  maxLocalTokens = RUN_MAX_LOCAL_TOKENS,
  runId = null,
  traceId = null,
  persistTrace = undefined,
} = {}) {
  const perCall = creditFloorPerCallFor(platform);
  const estimate = estimateCredits(maxCalls, {platform, floor: true});
  const approved = approveCredits || process.env.SORFTIME_APPROVE_CREDITS === '1';
  if (!noCreditCap && !dryRun && estimate > CREDIT_APPROVAL_LIMIT && !approved) {
    const safeMax = Math.floor(CREDIT_APPROVAL_LIMIT / perCall);
    const err = new Error(
      `预估消耗 ${estimate} 积分（${maxCalls} 次 × ${perCall}${platform ? `，平台 ${platform}` : ''}），超过 ${CREDIT_APPROVAL_LIMIT} 积分硬线：\n` +
        `必须先向用户请示并拿到明确同意，再加 --approve-credits 重跑；或把 --max 降到 ${safeMax} 次以内。`,
    );
    err.name = 'CreditApprovalRequired';
    throw err;
  }
  const nowMs = Date.now();
  state.runId = runId ?? newRunId();
  state.traceId = traceId ?? inheritedTraceId() ?? newTraceId();
  // 原始留痕按 run 切文件（2026-12-14）：这一轮之后的写入落到这一轮的文件里
  setCurrentRunId(state.runId);
  state.label = label;
  state.maxCalls = maxCalls;
  state.maxDurationMs =
    Number.isFinite(Number(maxDurationMs)) && Number(maxDurationMs) > 0 ? Number(maxDurationMs) : null;
  state.maxConsecutiveFailures =
    Number.isInteger(Number(maxConsecutiveFailures)) && Number(maxConsecutiveFailures) > 0
      ? Number(maxConsecutiveFailures)
      : null;
  state.maxLocalTokens =
    Number.isFinite(Number(maxLocalTokens)) && Number(maxLocalTokens) > 0 ? Number(maxLocalTokens) : null;
  state.calls = 0;
  state.planned = 0;
  state.failed = 0;
  state.consecutiveFailures = 0;
  state.lastErrorSig = null;
  state.startedAt = new Date(nowMs).toISOString();
  state.startedAtMs = nowMs;
  state.dryRun = dryRun;
  state.creditEstimate = estimate;
  state.creditApproved = approved;
  state.noCreditCap = Boolean(noCreditCap);
  state.platform = platform;
  state.creditUsed = 0;
  state.creditUsedMeasured = 0;
  state.stopReason = null;
  state.stageCeiling = null;
  state.creditBudgetLimit = null;
  state.creditBudgetCalibration = 0;
  const shouldPersistTrace =
    persistTrace !== undefined ? Boolean(persistTrace) : !dryRun && process.env.SORFTIME_TRACE_PERSIST !== '0';
  startTrace({
    runId: state.runId,
    traceId: state.traceId,
    label: state.label,
    persist: shouldPersistTrace,
    meta: {
      platform,
      maxCalls,
      maxDurationMs: state.maxDurationMs,
      maxConsecutiveFailures: state.maxConsecutiveFailures,
      dryRun,
    },
  });
}
export function currentRunIds() {
  return {runId: state.runId, traceId: state.traceId};
}
/** 设置本轮可选积分硬预算（limit 非正或 null/NaN = 不设限）。按未加余量的实测/清单单价逐次累计硬停，0 积分查询不拦。 */
export function setRunCreditBudget(limit = null) {
  const n = Number(limit);
  state.creditBudgetLimit = Number.isFinite(n) && n > 0 ? n : null;
  return state.creditBudgetLimit;
}
/**
 * 记账价→真实扣费的偏差校准（2026-12-26）：creditUsedMeasured 按单价表累计，实测比真实余额差高估约 14%
 * （2026-12-26 轮：7,997 记账 vs 6,859 实扣），会让真实余额还没到线就先停。余额差刷新成功后由
 * credit-keeper 写入「measured − actual」的差额；判预算线时改用 creditUsedMeasured − 差额 与上限比。
 * 只认大于 0 的有限值；没校准（0）时与旧行为完全一致。
 */
export function setCreditBudgetCalibration(delta = 0) {
  const n = Number(delta);
  state.creditBudgetCalibration = Number.isFinite(n) && n > 0 ? n : 0;
  return state.creditBudgetCalibration;
}
export function recordStopReason(reason) {
  state.stopReason = reason ?? null;
  setTraceStopReason(state.stopReason);
}
/**
 * 给后面的步骤预留调用次数（2026-12-08）。
 *
 * 由来：选品开了深挖算账（--deep）时，前面的"选类目 → 扫类目"能把整轮上限吃光，算账一次调用都轮不到，
 * 日志却写着"留出剩余预算给深挖算账"。靠各处自己判断"用了多少、该不该停"拦不住——调用是从适配器里发出去的。
 * 这里在守卫上直接卡一条线：设了预留之后，调用累计到（总上限 − 预留）就先停；后面的步骤开工前把预留还回去（传 null）。
 * 预留最多占一半：上限本身就小的时候，不能让前面的步骤一步都迈不出去。
 *
 * @param {number|null} reserve 要给后面留多少次调用；null / 0 = 取消
 * @returns {number|null} 现在的分段额度线（没设就是 null）
 */
export function reserveCallsForLater(reserve = null) {
  const n = Math.ceil(Number(reserve));
  if (!(n > 0) || state.maxCalls === null) {
    state.stageCeiling = null;
    return null;
  }
  state.stageCeiling = Math.max(0, state.maxCalls - Math.min(n, Math.floor(state.maxCalls / 2)));
  return state.stageCeiling;
}
export function stats() {
  return {
    ...state,
    elapsedMs: Date.now() - state.startedAtMs,
    // dry-run 不花额度，所以真实用量只算 calls；planned 用来看"打算发多少次"
    remaining: state.maxCalls === null ? null : Math.max(0, state.maxCalls - state.calls),
  };
}
export class BudgetExceeded extends Error {
  constructor(message) {
    super(message);
    this.name = 'BudgetExceeded';
  }
}
/** 连续失败熔断错误（继承 BudgetExceeded，现有外层捕获逻辑自动优雅停机） */
export class CircuitOpenError extends BudgetExceeded {
  constructor(message) {
    super(message);
    this.name = 'CircuitOpenError';
  }
}
/**
 * 这次报错是不是额度/护栏停机（调用上限、分段留额、积分线、连续失败熔断、账号额度耗尽）。
 * 外层必须整轮优雅停机，不能当成"这个接口/子体没数据"继续往下花钱。
 * 2026-12-17 评审补：以前调用点各写一份 `name === 'BudgetExceeded' || /积分硬线|调用上限/`，
 * 漏了 CircuitOpenError（继承 BudgetExceeded 但 name 是 'CircuitOpenError'）和 QuotaExceeded（mcp / cli）。
 */
export function isBudgetStopError(err) {
  if (!err) return false;
  if (err instanceof BudgetExceeded) return true;
  const name = String(err.name ?? '');
  if (name === 'BudgetExceeded' || name === 'CircuitOpenError' || name === 'QuotaExceeded') return true;
  if (err.quota === true) return true;
  return /积分硬线|调用上限/.test(String(err.message ?? ''));
}
export function checkGuards(tool = null) {
  // 免费余额查询（0 积分）不占调用名额、也不吃分段线：它只用来对账，不消耗任何额度（2026-12-26 校准）。
  const freeQuery = tool === 'common_usage_query';
  if (!freeQuery && state.maxCalls !== null && state.calls >= state.maxCalls) {
    state.stopReason = 'max_calls';
    setTraceStopReason(state.stopReason);
    throw new BudgetExceeded(
      `本次运行已达调用上限 ${state.maxCalls}（label=${state.label}）。要更多请显式调高 maxCalls。`,
    );
  }
  // 分段额度线（2026-12-08）：前面的步骤用到这条线就停，留给后面步骤的额度不动。抛的还是 BudgetExceeded，
  // 外层照"到上限"的路径优雅收工；不记 stopReason——整轮并没有到上限，后面的步骤接着跑。
  if (!freeQuery && state.stageCeiling !== null && state.calls >= state.stageCeiling) {
    throw new BudgetExceeded(
      `本段额度到线（已用 ${state.calls}/${state.stageCeiling} 次）：剩下的留给后面的步骤，整轮上限 ${state.maxCalls} 没到`,
    );
  }
  if (state.maxDurationMs !== null && Date.now() - state.startedAtMs >= state.maxDurationMs) {
    state.stopReason = 'max_duration';
    setTraceStopReason(state.stopReason);
    throw new BudgetExceeded(`本次运行已达最长时长上限 ${state.maxDurationMs}ms（label=${state.label}），已自动停机。`);
  }
  if (state.maxConsecutiveFailures !== null && state.consecutiveFailures >= state.maxConsecutiveFailures) {
    state.stopReason = 'repeated_failure';
    setTraceStopReason(state.stopReason);
    throw new CircuitOpenError(
      `接口已连续失败 ${state.consecutiveFailures} 次（上限 ${state.maxConsecutiveFailures}，最近错误：${state.lastErrorSig ?? '未知'}），已熔断停机，避免继续空烧额度。`,
    );
  }
  // 额度线（2026-12-04 用户定调"按真实价格算"）：这一调用按工具单价（留余量）累计，累计预估要越过硬线就停。
  // 继承 BudgetExceeded，外层照"到调用上限"的路径优雅停机、报告照写；stopReason 记 credit_line 供顶层说明原因。
  const cost = creditForTool(tool, {platform: state.platform});
  if (!state.noCreditCap && !state.creditApproved && state.creditUsed + cost > CREDIT_APPROVAL_LIMIT) {
    state.stopReason = 'credit_line';
    setTraceStopReason(state.stopReason);
    throw new BudgetExceeded(
      `本轮按工具真实单价累计的预估已到 ${CREDIT_APPROVAL_LIMIT} 积分硬线（已累计 ${state.creditUsed}，下一次「${tool ?? 'cli'}」约 ${cost}），已自动停机。\n` +
        `必须先向用户请示并拿到明确同意，再加 --approve-credits 重跑；实际花费以跑前跑后的余额差为准。`,
    );
  }
  // 本轮自定积分硬预算（可选）：按不加余量的实测/清单单价累计，不用 1.5 倍余量提前卡死；0 积分查询放行对账
  const lim = state.creditBudgetLimit,
    nextU = creditMeasuredForTool(tool, {platform: state.platform});
  const spentForBudget = Math.max(0, state.creditUsedMeasured - (Number(state.creditBudgetCalibration) || 0));
  if (lim !== null && nextU > 0 && spentForBudget + nextU > lim + 1e-9) {
    state.stopReason = 'run_credit_budget';
    setTraceStopReason(state.stopReason);
    const msg = `本轮积分预算 ${lim} 到线（已用 ${Math.round(spentForBudget)}，下次约 ${nextU}）：硬停不加钱，未核完可 --resume-run`;
    throw new BudgetExceeded(msg);
  }
  return cost;
}
/** 网络抖动（连接被重置、超时、网关 5xx）：重试能救；业务错误（参数非法、没数据）不重试 */
export const TRANSIENT =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|disconnected before secure TLS|HTTP 5\d\d|MCP 请求超时|TimeoutError|AbortError/i;
/** 抖动最多重试几次；重试不占调用上限（没连上服务端就不会扣额度），但每次都记账（retry 字段） */
export const NETWORK_RETRIES = 2;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// @ts-check
export function log(entry) {
  try {
    const ledgerFile = callLedgerFile();
    mkdirSync(dirname(ledgerFile), {recursive: true});
    const safe = redactSensitive(entry);
    appendFileSync(
      ledgerFile,
      JSON.stringify({
        at: new Date().toISOString(),
        runId: state.runId,
        traceId: state.traceId,
        label: state.label,
        seq: state.calls,
        ...safe,
      }) + '\n',
    );
  } catch {
    // 记账失败不能拖垮主流程，但也不能静默：打到 stderr
    console.error('[budget] 记账写入失败', entry.tool);
  }
}
/**
 * CLI 调用也进同一本账（2026-11-30）。
 * 之前 CLI 自己记一份（transport: cli），不走这里的 maxCalls 上限：一旦把日销这类 CLI 动作塞进
 * 选品流水线，账面就会少算——你以为花了 100，实际花了 150。
 * 这里按"一次调用"占一个名额；实际额度以回包 RequestConsumed 对账（recordCliConsumed）。
 * 额度线累计（2026-12-04）：先按平台的保守单价记一笔，回包带 RequestConsumed 时换成实际值。
 */
export function chargeCli(endpoint) {
  if (state.dryRun) {
    state.planned += 1;
    return Date.now();
  }
  const tool = `cli:${endpoint}`;
  const cost = checkGuards(tool);
  // 不计费的命令行端点（异步任务的查状态 / 取结果，单价表里实测是 0）不占调用上限（2026-12-09 真跑实测：买家问答一轮轮询 2 次调用，
  // 等了 12 轮；图搜加买家问答光轮询就能吃掉五六十次——深挖默认上限才 40 次，占的话后面的步骤全被"调用上限用完"跳掉）。
  // 轮询的次数由取数封装自己的 maxPolls 兜着，不会无限打
  if (creditMeasuredForTool(tool, {platform: state.platform}) === 0) return Date.now();
  state.calls += 1;
  state.creditUsed += cost;
  state.creditUsedMeasured += cost;
  recordEvent('tool_requested', {tool, transport: 'cli', seq: state.calls});
  return Date.now();
}
/**
 * 现在是不是演练（--dry）模式。
 * 2026-12-09 补：dry-run 以前只有 MCP 侧认（guardedCall 直接返回假包），命令行出口照样起进程——
 * 账面上 calls=0、实际发了请求。cliCall 起进程之前必须问这一句。
 */
export function isDryRun() {
  return state.dryRun;
}
/**
 * 命令行进程级失败（超时 / stdout 不是 JSON / 起不来）记账（2026-12-09 补）。
 * 以前这几种失败只写一行台账就抛，state.failed 和连续失败熔断都看不到它：
 * MCP 连续挂会熔断，CLI 连续挂不会，只能靠调用上限兜着。
 * 额度不退款：进程级失败也可能已经在服务端计费（超时尤其分不清），按 chargeCli 记的那笔留着。
 */
export function recordCliFailure(endpoint, {ms = null, error = null} = {}) {
  const text = String(error ?? '');
  state.failed += 1;
  state.consecutiveFailures += 1;
  state.lastErrorSig = `cli:${endpoint}:${text.slice(0, 60)}`;
  log({tool: `cli:${endpoint}`, args: {}, transport: 'cli', ms, ok: false, error: text.slice(0, 300)});
  recordEvent('tool_completed', {tool: `cli:${endpoint}`, transport: 'cli', ok: false, ms, error: text.slice(0, 160)});
}
/** 回包里带 RequestConsumed 时记实际消耗，供对账；没带就不记，不猜 */
export function recordCliConsumed(endpoint, consumed, {ms = null, ok = true} = {}) {
  const n = Number(consumed);
  if (ok) {
    state.consecutiveFailures = 0;
    state.lastErrorSig = null;
  } else {
    state.failed += 1;
    state.consecutiveFailures += 1;
    state.lastErrorSig = `cli:${endpoint}`;
  }
  // 标价表里的命令行端点除外（2026-12-09 真跑实测：图搜实扣 5 分，提交回包的 RequestConsumed 却写 0——扣分发生在任务完成时）。
  // 拿这个 0 换掉按标价记的那笔，守卫对图搜就是瞎的
  if (Number.isFinite(n) && CREDIT_PER_TOOL_MANIFEST[`cli:${endpoint}`] === undefined) {
    // 把 chargeCli 记的保守那笔换成实际值
    const provisional = creditForTool(`cli:${endpoint}`, {platform: state.platform});
    state.creditUsed += n - provisional;
    state.creditUsedMeasured += n - provisional;
  }
  log({
    tool: `cli:${endpoint}`,
    args: {},
    transport: 'cli',
    ms,
    ok,
    ...(Number.isFinite(n) ? {consumed: n} : {}),
  });
  recordEvent('tool_completed', {
    tool: `cli:${endpoint}`,
    transport: 'cli',
    ok,
    ms,
    ...(Number.isFinite(n) ? {consumed: n} : {}),
  });
}

/**
 * 记账后的调用。
 * dryRun=true 时不真的发请求，返回 {__dryRun:true}，用于编排联调不烧额度。
 * 网络抖动自动重试（2026-11-27 冒烟时实测 ECONNRESET 一次就整轮崩，报告全丢）。
 */
export async function guardedCall(tool, args = {}, opts = {}) {
  if (state.dryRun) {
    // 演练不发请求、不花额度，所以只记 planned，不动 calls
    state.planned += 1;
    log({tool, args, dryRun: true});
    recordEvent('tool_completed', {tool, args, dryRun: true, ok: true});
    return {__dryRun: true, tool, args};
  }
  const cost = checkGuards(tool);
  // common_usage_query 是 0 积分的免费对账查询：不占 --max 调用名额（2026-12-26 校正；以前一轮能吃掉上百个名额）。
  if (tool !== 'common_usage_query') state.calls += 1;
  state.creditUsed += cost;
  state.creditUsedMeasured += creditMeasuredForTool(tool, {platform: state.platform});
  recordEvent('tool_requested', {tool, args, seq: state.calls});
  const t0 = Date.now();
  let attempt = 0;
  for (;;) {
    try {
      const res = await callTool(tool, args, opts);
      state.consecutiveFailures = 0;
      state.lastErrorSig = null;
      const ms = Date.now() - t0;
      log({tool, args, ms, ok: true, ...(attempt ? {retries: attempt} : {})});
      recordEvent('tool_completed', {tool, ok: true, ms, ...(attempt ? {retries: attempt} : {})});
      return res;
    } catch (err) {
      const message = String(err?.message ?? err);
      if (attempt < NETWORK_RETRIES && TRANSIENT.test(message)) {
        attempt += 1;
        log({tool, args, ms: Date.now() - t0, ok: false, retry: attempt, error: message});
        await sleep(1500 * attempt);
        continue;
      }
      state.failed += 1;
      state.consecutiveFailures += 1;
      state.lastErrorSig = `${tool}:${message.slice(0, 80)}`;
      const ms = Date.now() - t0;
      log({tool, args, ms, ok: false, ...(attempt ? {retries: attempt} : {}), error: message});
      recordEvent('tool_completed', {
        tool,
        ok: false,
        ms,
        error: message.slice(0, 160),
        consecutiveFailures: state.consecutiveFailures,
      });
      throw err;
    }
  }
}
