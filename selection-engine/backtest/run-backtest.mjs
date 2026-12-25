// run-backtest.mjs — 历史回测：按现在的规则选出来的品，3–6 个月后是涨是跌？
//
// **内部校准工具**（2026-12-11 用户定调）：只给团队看，不进客户报告、不当卖点。
// 它回答"门槛筛出来的品是不是比不筛更好"，不回答"能不能赚钱"。
//
// 用法（仓库根目录）：
//   node selection-engine/backtest/run-backtest.mjs --node=3744031 --month=2026-08 --months=3 --top=50 --max=120
//
// 流程（严格执行这个顺序）：
//   取该月历史池（按 node / 词）→ 只留 top N（按月销降序）→ 逐个取 SalesVolume 走势（受 --max 限次）
//   → measureOutcome → computeHitRate → 阈值扫描（网格硬编码在 GRID）→ 存活率（同月 vs N 个月后同 node 快照）。
//   可选 --include-gated：额外给"池内过现行门槛、但不在 top N"的品取走势。默认关（纯 top N 流程）；
//   开的理由是实测 top N 全是评论几千的头部品，现行门槛（评论 ≤500）在它上面可能 0 样本，结论一没法算。
//
// 产物：out/backtest/<日期>-<node>.json 与 .md（日期用上海时区）。
//
// 成本：--max 是整轮调用上限（含快照分页、走势、下月快照）；默认 120。
//      每个品只取 1 个走势 type（SalesVolume）；失败/额度到顶记 note 继续，不中断整轮。
//
// 三个问题各对应报告一节：
//   ① 现在的门槛选出来的品，窗口内涨多少、跌多少、平均涨跌；
//   ② 不同阈值历史上哪个表现好（看 upRate，样本 <20 的标"样本不足"）；
//   ③ "低评论高月销"位置 N 个月后还留在同 node 快照前 P 页的比例（先验基准率）。

import {runMainOrExit} from '../platforms/core/entry-runner.mjs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {NARROW} from '../programs/select/rules.mjs';
import {MIN_SAMPLE, rankTopBySales, applyGates, computeBeatRate, computeHitRate, sweepThresholds} from './engine.mjs';
import {BudgetExceeded, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {parseArgs} from '../programs/shared.mjs';
import {createSource} from './source.mjs';
import {mkdirSync, writeFileSync} from 'node:fs';
import {
  renderBacktestOverview,
  renderHitSection,
  renderBeatSection,
  renderHitTable,
  renderGateDiagnosis,
  renderFailNotes,
  renderSweepSection,
  renderSurvivalSection,
  renderDetailSection,
  renderReproSection,
} from './run-backtest-render.mjs';
import {
  printBacktestHelp,
  resolveBacktestOptions,
  fetchInitialPool,
  buildSampleRows,
  collectTrendOutcomes,
  resolveSurvival,
  buildBacktestCommand,
} from './run-backtest-main.mjs';

export const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..');
/**
 * 现行门槛：直接取选品程序的 NARROW.product，不在回测里另抄一份。
 * 选品那边改线，回测自动跟着改——否则"按现在的规则"就是一句假话。
 * 注意 NARROW.product.salesMax=3000 在选品里只标不否决，所以这里也不设上限。
 */
export const CURRENT_GATES = Object.freeze({
  salesMin: NARROW.product.salesMin,
  reviewMax: NARROW.product.reviewMax,
  starMin: NARROW.product.starMin,
  priceMin: NARROW.product.priceMin,
  priceMax: NARROW.product.priceMax,
  revenueMin: NARROW.product.revenueMin,
});
/**
 * 阈值扫描网格（硬编码，2026-12-01 定）。
 * 三轴：评论上限 300/500（500=现行线，300=隐赚判据里"新手友好"的线）× 月销下限 100/300（100=现行线）
 *       × 售价下限 15/20（15=现行线，20=试更厚的价带）。
 * 为什么不用"进入余量"当轴：余量是类目级分档（analyzers/entry-headroom.mjs 从 category_report 的
 * ratings_list 算），单品行没有这个字段；硬塞会把"没算"当成"0"。priceMax/starMin/revenueMin
 * 固定为现行线，不扫——扫三轴 8 组已经够看方向，再多就是拿样本量换噪声。
 */
export const GRID = Object.freeze({
  base: {priceMax: NARROW.product.priceMax, starMin: NARROW.product.starMin, revenueMin: NARROW.product.revenueMin},
  salesMin: [100, 300],
  reviewMax: [300, 500],
  priceMin: [15, 20],
});
/** "低评论高月销"位置 = 隐赚榜式位置：评论 ≤300（NARROW.product.reviewComfort）、月销 ≥300（隐赚判据页下限）。 */
export const MARKER = Object.freeze({reviewMax: NARROW.product.reviewComfort, salesMin: 300});
export const pct = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v}%`);
export const rate = (v) => (v === null || v === undefined ? '—' : `${v}%`);
export const money = (v) => (v === null || v === undefined ? '—' : `$${v}`);
export const cell = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
export const esc = (v) =>
  String(v ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
/** 现行门槛命中率的记录：既过门槛、也有可用走势的品 */
export function gatedRecords(ranked, gateResult, outcomes) {
  const passed = new Set(gateResult.pass.map((row) => row.asin));
  const records = [];
  for (const row of ranked) {
    if (!passed.has(row.asin)) continue;
    const outcome = outcomes.get(row.asin);
    if (!outcome?.ok) continue;
    records.push({asin: row.asin, changePct: outcome.changePct});
  }
  return records;
}
/** 未通过现行门槛的记录：与通过组直接对照用（不能再拿"含通过组的全体"当对照组） */
export function rejectedRecordsOf(ranked, gateResult, outcomes) {
  const passed = new Set(gateResult.pass.map((row) => row.asin));
  const records = [];
  for (const row of ranked) {
    if (passed.has(row.asin)) continue;
    const outcome = outcomes.get(row.asin);
    if (!outcome?.ok) continue;
    records.push({asin: row.asin, changePct: outcome.changePct});
  }
  return records;
}
/** 简单基准：不套复杂门槛，直接按月销从同一候选池取前 N（N 与通过组有走势的条数一致） */
export function salesTopRecords(ranked, outcomes, n) {
  if (!(n > 0)) return [];
  return rankTopBySales(
    ranked.filter((row) => outcomes.get(row.asin)?.ok),
    n,
  ).map((row) => ({asin: row.asin, changePct: outcomes.get(row.asin).changePct}));
}
/** 命中率一句话（中文明细，报告和命令行共用） */
export function hitLine(label, hit) {
  if (!hit.n) return `${label}：没有可用样本（${hit.note ?? '0 条'}）`;
  const tail = hit.insufficient ? `，${hit.note}` : '';
  return `${label}：样本 ${hit.n} 条，涨 ${hit.up} / 没动 ${hit.flat} / 跌 ${hit.down}；上涨率 ${rate(hit.upRate)}、下跌率 ${rate(hit.downRate)}、平均 ${pct(hit.avgChangePct)}、中位 ${pct(hit.medianChangePct)}${tail}`;
}
/** 存活率一句话 */
export function survivalLine(label, s) {
  if (!s || s.total === 0) return `${label}：没有样本，判不了`;
  return `${label}：${s.kept}/${s.total} 还在（${rate(s.rate)}）`;
}
/** 报告表格里的一行（阈值扫描） */
export function sweepRow(row) {
  return `| ${row.gates.salesMin ?? '不限'} | ${row.gates.reviewMax ?? '不限'} | ${money(row.gates.priceMin)} | ${row.passCount} | ${row.withOutcome} | ${row.up} | ${row.flat} | ${row.down} | ${rate(row.upRate)} | ${pct(row.avgChangePct)} | ${pct(row.medianChangePct)} | ${row.insufficient ? `样本不足（n=${row.withOutcome}）` : '可读'} |`;
}
/**
 * 报告 markdown（人话表格；JSON 里放全量数据）。
 * @param {object} r buildReport 的返回
 */
export function renderMarkdown(r) {
  const lines = [];
  const fmt = {pct, rate, money, cell, esc, hitLine, survivalLine, sweepRow, CURRENT_GATES, GRID, MARKER, MIN_SAMPLE};
  renderBacktestOverview(lines, r, fmt);
  renderHitSection(lines, r, fmt);
  renderBeatSection(lines, r, fmt);
  renderHitTable(lines, r, fmt);
  renderGateDiagnosis(lines, r);
  renderFailNotes(lines, r);
  renderSweepSection(lines, r, fmt);
  renderSurvivalSection(lines, r, fmt);
  renderDetailSection(lines, r, fmt);
  renderReproSection(lines, r);
  return lines.join('\n');
}

/** 把一次回测的上下文收成落盘对象（JSON 用全量，md 用它的摘要） */
export function buildReport(ctx) {
  const {
    params,
    date,
    pool,
    poolGates,
    ranked,
    sampleRows,
    sampleInfo,
    outcomes,
    gateResult,
    hitAll,
    hitCurrent,
    hitRejected,
    hitSalesTop,
    beatAll,
    beatCurrent,
    beatRejected,
    beatSalesTop,
    sweeps,
    survival,
    notes,
    calls,
    command,
    upPct,
  } = ctx;
  const priceSources = {snapshot: 0, derived: 0, list_price: 0, missing: 0};
  for (const row of pool.rows) priceSources[row.priceSource] = (priceSources[row.priceSource] ?? 0) + 1;
  // 行结论按 ASIN 合并回明细（applyGates 产出的是副本，不回填原对象）
  const byAsin = new Map(gateResult.rows.map((row) => [row.asin, row]));
  return {
    tool: 'run-backtest',
    generatedAt: new Date().toISOString(),
    date,
    command,
    params: {...params, upPct},
    caliber: {
      sample: `当月快照前 ${pool.pagesFetched} 页（${pool.rows} 条）按月销取 top ${params.top}；${sampleInfo.extraGated ? `另补池内过现行门槛的 ${sampleInfo.extraGated} 条；` : ''}不是随机抽样，低销品被系统性排除`,
      sortedDesc: pool.sortedDesc,
      gates: CURRENT_GATES,
      grid: GRID,
      marker: MARKER,
      priceFallback: '快照 price>0 → 快照价；否则 月销售额÷月销；否则 list_price；都没有=null（门槛判"售价没采到"）',
      trend: 'product_trend type=SalesVolume；-1 跳过；窗口缺月即判不了；起点用走势序列自己的值',
      survival: `下月同 node 快照前 ${survival.pages ?? pool.pagesFetched} 页，只证明"还在榜前几页"`,
    },
    pool: {
      month: pool.month,
      rows: pool.rows.length,
      pagesFetched: pool.pagesFetched,
      pageCount: pool.pageCount,
      sortedDesc: pool.sortedDesc,
      priceSources,
      gatePassCount: poolGates.passCount,
      gatePassAsins: poolGates.pass.map((row) => row.asin),
      note: pool.note,
    },
    top: {
      requested: params.top,
      available: ranked.length,
      asins: ranked.map((row) => row.asin),
    },
    sample: {...sampleInfo, asins: sampleRows.map((row) => row.asin)},
    hit: {current: hitCurrent, rejected: hitRejected, salesTop: hitSalesTop, all: hitAll},
    // 第二个效标：跑赢同池中位数（2026-12-02）
    beat: {current: beatCurrent, rejected: beatRejected, salesTop: beatSalesTop, all: beatAll},
    gates: {current: CURRENT_GATES, fail: gateResult.fail, passCount: gateResult.passCount},
    sweeps,
    survival,
    detail: sampleRows.map((row) => {
      const gated = byAsin.get(row.asin) ?? {};
      return {
        asin: row.asin,
        title: row.title,
        brand: row.brand,
        salesMonthly: row.salesMonthly,
        price: row.price,
        priceSource: row.priceSource,
        reviewCount: row.reviewCount,
        star: row.star,
        gatePass: Boolean(gated.gatePass),
        gateFail: gated.gateFail ?? [],
        outcome: outcomes.get(row.asin) ?? null,
      };
    }),
    notes,
    calls,
  };
}
/** 取一个月快照并吞掉失败（存活率取不到就写"判不了"，不拖垮主报告） */
export async function tryHistory(source, month, nodeId, keyword, pages) {
  try {
    return await source.fetchHistoryPool({month, nodeId, keyword, pages});
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
    return {
      ok: false,
      month,
      rows: [],
      pagesFetched: 0,
      pageCount: null,
      sortedDesc: false,
      note: `历史快照没取到：${String(err?.message ?? err).slice(0, 160)}`,
    };
  }
}

/**
 * 跑一轮回测。
 * @param {string[]} [argv] 命令行参数（默认 process.argv.slice(2)）
 */
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printBacktestHelp();
    return null;
  }
  const opts = resolveBacktestOptions(args);
  const {
    quiet,
    date,
    site,
    tag,
    reviewPool,
    poolFilters,
    reviewMin,
    reviewMax,
    includeGated,
    upPct,
    pages,
    maxCalls,
    top,
    months,
    month,
    keyword,
    nodeId,
  } = opts;

  const source = createSource({site});
  const label = `backtest:${nodeId ?? keyword}@${month}`;
  startRun({label, maxCalls});
  if (!quiet)
    console.log(
      `[backtest] 起点 ${month}，窗口 ${months} 个月，node=${nodeId ?? '-'} 词=${keyword ?? '-'}，top=${top}，上限 ${maxCalls} 次，快照 ${pages} 页`,
    );

  // 1) 当月历史池（按 node / 词）
  const pool = await fetchInitialPool(source, {month, nodeId, keyword, pages, reviewPool, poolFilters});
  const ranked = rankTopBySales(pool.rows, top);
  const poolGates = applyGates(pool.rows, CURRENT_GATES);
  // 2) 取样：top N（流程默认）；--include-gated 时补入池内过现行门槛的品，否则"现行门槛"在 top N 上可能 0 样本。
  //    补样给下一月快照预留 pages 次调用，避免取到一半撞额度上限。
  const {sampleRows, sampleInfo} = buildSampleRows(pool, poolGates, ranked, {includeGated, maxCalls, pages, quiet});

  // 3) 逐个取走势（每品 1 次；失败记 note 继续）
  const {outcomes, failedNotes} = await collectTrendOutcomes(source, sampleRows, {month, months, maxCalls});

  // 4) 现行门槛 + 命中率（门槛套在取样上，只有拿到走势的才算分母）
  const gateResult = applyGates(sampleRows, CURRENT_GATES);
  const currentRecords = gatedRecords(sampleRows, gateResult, outcomes);
  const rejectedRecords = rejectedRecordsOf(sampleRows, gateResult, outcomes);
  const hitCurrent = computeHitRate(currentRecords, {upPct});
  const hitRejected = computeHitRate(rejectedRecords, {upPct});
  const salesTopRecordsList = salesTopRecords(sampleRows, outcomes, hitCurrent.n);
  const hitSalesTop = computeHitRate(salesTopRecordsList, {upPct});
  const allRecords = sampleRows.map((row) => outcomes.get(row.asin)).filter((o) => o?.ok);
  const hitAll = computeHitRate(allRecords, {upPct});
  // 第二个效标（2026-12-02）：跑赢同池中位数。基准率天然 50%，不受"涨 20% 只有 15% 能做到"这个坑影响。
  const beatCurrent = computeBeatRate(currentRecords, {baselinePct: hitAll.medianChangePct});
  const beatRejected = computeBeatRate(rejectedRecords, {baselinePct: hitAll.medianChangePct});
  const beatSalesTop = computeBeatRate(salesTopRecordsList, {baselinePct: hitAll.medianChangePct});
  const beatAll = computeBeatRate(allRecords, {baselinePct: hitAll.medianChangePct});

  // 5) 阈值扫描（样本 = 取样全体，保证同一批品上比较不同门槛）
  const sweeps = sweepThresholds(sampleRows, outcomes, GRID);

  // 6) 存活率：同月 vs N 个月后同 node 快照；该月档案还没出时退到窗口末月（写清是几个月）
  const survival = await resolveSurvival({
    source,
    month,
    months,
    nodeId,
    keyword,
    pages,
    maxCalls,
    MARKER,
    tryHistory,
    pool,
    ranked,
  });

  // 7) 落盘 + 摘要
  const calls = budgetStats();
  const nodeLabel = nodeId ?? String(keyword ?? 'keyword').replace(/[^\w-]+/g, '-');
  const baseDir = join(repoRoot, 'out/backtest');
  const command = buildBacktestCommand({
    nodeId,
    keyword,
    month,
    months,
    top,
    pages,
    maxCalls,
    includeGated,
    reviewMax,
    reviewMin,
    tag,
  });
  const report = buildReport({
    params: {
      nodeId,
      keyword,
      month,
      months,
      top,
      maxCalls,
      pages,
      site,
      includeGated,
      reviewPool,
      reviewMax,
      reviewMin,
      poolFilters,
    },
    date,
    pool,
    poolGates,
    ranked,
    sampleRows,
    sampleInfo,
    outcomes,
    gateResult,
    hitAll,
    hitCurrent,
    hitRejected,
    hitSalesTop,
    beatAll,
    beatCurrent,
    beatRejected,
    beatSalesTop,
    sweeps,
    survival,
    notes: {fail: failedNotes},
    calls,
    command,
    upPct,
  });
  mkdirSync(baseDir, {recursive: true});
  // 文件名必须能区分取样方式：同一 node 同一天，"月销 Top N"和"评论 ≤500 池"是两份不同证据，
  // 不能互相覆盖：评论池与月销 Top N 的产物要各留一份。
  const poolTag = reviewPool ? `-rev${reviewMax ?? 'x'}${reviewMin !== null ? `-${reviewMin}` : ''}` : '';
  const stem = `${date}-${nodeLabel}${poolTag}${tag}`;
  const jsonPath = join(baseDir, `${stem}.json`);
  const mdPath = join(baseDir, `${stem}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 1) + '\n');
  writeFileSync(mdPath, renderMarkdown(report) + '\n');

  console.log(
    `[backtest] 现行门槛：取样 ${sampleRows.length} 条里过门槛 ${gateResult.passCount} 条（池内 ${poolGates.passCount} 条）`,
  );
  console.log(`[backtest] ${hitLine('现行门槛命中率', hitCurrent)}`);
  console.log(`[backtest] ${hitLine('未通过门槛命中率', hitRejected)}`);
  console.log(`[backtest] ${hitLine('直接按月销挑（同 N）', hitSalesTop)}`);
  console.log(`[backtest] ${hitLine('取样全体（含通过组）', hitAll)}`);
  console.log('[backtest] 阈值表前 3 行：');
  for (const row of sweeps.slice(0, 3)) {
    console.log(
      `  - 月销≥${row.gates.salesMin} 评论≤${row.gates.reviewMax} 售价≥${money(row.gates.priceMin)}：过门槛 ${row.passCount}，有走势 ${row.withOutcome}，上涨率 ${rate(row.upRate)}，平均 ${pct(row.avgChangePct)}${row.insufficient ? `（样本不足 n=${row.withOutcome}）` : ''}`,
    );
  }
  console.log(
    `[backtest] ${survivalLine(`top ${top}`, survival.top)}；${survivalLine('低评论高月销', survival.marker)}`,
  );
  console.log(`[backtest] 报告：${jsonPath.replace(repoRoot + '\\', '')} / ${mdPath.replace(repoRoot + '\\', '')}`);
  console.log(`[backtest] 调用：${calls.calls}/${calls.maxCalls} 次（失败 ${calls.failed}，剩 ${calls.remaining}）`);
  return {report, jsonPath, mdPath};
}

runMainOrExit(import.meta.url, main);
