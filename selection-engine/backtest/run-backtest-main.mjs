// run-backtest-main.mjs — main 的参数解析/取数/存活率/命令拼装 helper（从 run-backtest.mjs 拆出，字段顺序与文案逐字不变）
import {BudgetExceeded, stats as budgetStats} from '../platforms/core/budget.mjs';
import {measureOutcome, addMonths, survivalRate} from './engine.mjs';
import {intArg, shanghaiDay} from '../programs/shared.mjs';

export function printBacktestHelp() {
  console.log(
    '用法: node selection-engine/backtest/run-backtest.mjs --node=3744031 --month=2026-08 --months=3 --top=50 --max=120',
  );
  console.log('  --node           类目 node_id（与 --keyword 二选一）');
  console.log('  --keyword        按词取历史池（与 --node 二选一）');
  console.log('  --month          历史月份 yyyy-MM（快照起点）');
  console.log('  --months         回测窗口月数，默认 3（2–6）');
  console.log('  --top            按月销取前几条取走势，默认 50');
  console.log('  --max            整轮调用上限，默认 120');
  console.log('  --pages          历史快照取几页，默认 ceil(top/20)+1（上限 5）');
  console.log('  --up             涨跌阈值百分比，默认 20');
  console.log('  --include-gated  额外给"池内过现行门槛但不在 top N"的品取走势（让结论一有样本；会多花调用）');
  console.log('  --review-max=<N> 按评论段取池（评论 ≤N）。默认池是月销头部，评论几千，现行门槛在里面 0 样本——');
  console.log('                   要验"评论 ≤500"这类线，必须用这个把池换成低评论长尾。可配 --review-min');
  console.log('  --tag            产物文件名后缀（同一天跑多组对比时别互相覆盖，如 --tag=gated）');
  console.log('  --quiet          只打印摘要行');
}

export function resolveBacktestOptions(args) {
  const nodeId = args.node === undefined || args.node === true ? null : String(args.node);
  const keyword = typeof args.keyword === 'string' && args.keyword.trim() ? args.keyword.trim() : null;
  if (!nodeId && !keyword) throw new Error('必须给 --node=<node_id> 或 --keyword=<词>');
  const month = String(args.month ?? '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('--month 要 yyyy-MM，例如 --month=2026-08');
  const months = Math.min(6, Math.max(2, intArg(args.months, 3)));
  const top = Math.max(1, intArg(args.top, 50));
  const maxCalls = Math.max(1, intArg(args.max, 120));
  const pages = Math.min(5, Math.max(1, intArg(args.pages, Math.ceil(top / 20) + 1)));
  const upPct = Math.max(0, intArg(args.up, 20));
  const includeGated = Boolean(args['include-gated']);
  // 取样方式（2026-12-01）：默认池是"按月销降序的类目头部"，评论区动辄几千，
  // 现行门槛（评论 ≤500）在里面天然 0 样本——2026-08/3744031 实测 80 条池只有 1 条过线，
  // 于是回测永远"样本不足"，等于没验。--review-max / --review-min 改成按评论段取池：
  // 把门槛放到它本来就该验的人群里（低评论长尾）。
  const reviewMax = args['review-max'] === undefined ? null : Math.max(0, intArg(args['review-max'], 0));
  const reviewMin = args['review-min'] === undefined ? null : Math.max(0, intArg(args['review-min'], 0));
  const poolFilters = {
    ...(reviewMin !== null ? {comment_count_range_min: reviewMin} : {}),
    ...(reviewMax !== null ? {comment_count_range_max: reviewMax} : {}),
  };
  const reviewPool = Object.keys(poolFilters).length > 0;
  const tag = typeof args.tag === 'string' && args.tag.trim() ? `-${args.tag.trim().replace(/[^\w-]+/g, '-')}` : '';
  const site = String(args.site ?? 'US');
  const date = shanghaiDay();
  const quiet = Boolean(args.quiet);
  return {
    nodeId,
    keyword,
    month,
    months,
    top,
    maxCalls,
    pages,
    upPct,
    includeGated,
    reviewMax,
    reviewMin,
    poolFilters,
    reviewPool,
    tag,
    site,
    date,
    quiet,
  };
}

export async function fetchInitialPool(source, {month, nodeId, keyword, pages, reviewPool, poolFilters}) {
  let pool;
  try {
    pool = await source.fetchHistoryPool({month, nodeId, keyword, pages, filters: reviewPool ? poolFilters : null});
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
    throw new Error(`当月历史快照没取到：${String(err?.message ?? err)}`, {cause: err});
  }
  if (!pool.ok) throw new Error(`当月历史快照没取到：${pool.note ?? '空池'}（不是"这个类目没货"，是这期档案取不到）`);
  return pool;
}

export function buildSampleRows(pool, poolGates, ranked, {includeGated, maxCalls, pages, quiet}) {
  const topAsins = new Set(ranked.map((row) => row.asin));
  // 2) 取样：top N（流程默认）；--include-gated 时补入池内过现行门槛的品，否则"现行门槛"在 top N 上可能 0 样本。
  //    补样给下一月快照预留 pages 次调用，避免取到一半撞额度上限。
  const remaining = Math.max(0, maxCalls - budgetStats().calls);
  const extraCandidates = includeGated ? poolGates.pass.filter((row) => !topAsins.has(row.asin)) : [];
  const extraRows = extraCandidates.slice(0, Math.max(0, remaining - pages));
  const sampleRows = [...ranked, ...extraRows];
  const sampleInfo = {
    top: ranked.length,
    extraGated: extraRows.length,
    extraSkipped: extraCandidates.length - extraRows.length,
    total: sampleRows.length,
  };
  if (!quiet) {
    console.log(
      `[backtest] 当月池 ${pool.rows.length} 条（${pool.pagesFetched} 页，接口降序=${pool.sortedDesc}）→ top ${ranked.length}；池内过现行门槛 ${poolGates.passCount} 条`,
    );
    if (includeGated)
      console.log(
        `[backtest] 补样 ${extraRows.length} 条（池内过门槛但不在 top N${sampleInfo.extraSkipped ? `，${sampleInfo.extraSkipped} 条因额度预留没取` : ''}）`,
      );
  }
  return {sampleRows, sampleInfo};
}

export async function collectTrendOutcomes(source, sampleRows, {month, months, maxCalls}) {
  const outcomes = new Map();
  const failedNotes = [];
  let trendCalls = 0;
  for (const row of sampleRows) {
    let trend;
    try {
      trend = await source.fetchTrend(row.asin, 'SalesVolume');
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        failedNotes.push(
          `调用上限 ${maxCalls} 到了：${row.asin} 起还有 ${sampleRows.length - trendCalls} 个品没取走势`,
        );
        break;
      }
      failedNotes.push(`${row.asin}：走势请求异常（${String(err?.message ?? err).slice(0, 120)}）`);
      outcomes.set(row.asin, {ok: false, note: '走势请求异常'});
      continue;
    }
    trendCalls += 1;
    if (!trend.ok) {
      outcomes.set(row.asin, {ok: false, note: trend.note});
      failedNotes.push(`${row.asin}：${trend.note}`);
      continue;
    }
    const outcome = measureOutcome(trend.points, {startMonth: month, months});
    outcomes.set(row.asin, outcome);
    if (!outcome.ok) failedNotes.push(`${row.asin}：${outcome.note}`);
  }
  return {outcomes, failedNotes};
}

export async function resolveSurvival({
  source,
  month,
  months,
  nodeId,
  keyword,
  pages,
  maxCalls,
  pool,
  ranked,
  MARKER,
  tryHistory,
}) {
  const requestedMonth = addMonths(month, months);
  const fallbackMonth = addMonths(month, Math.max(1, months - 1));
  let survivalMonth = requestedMonth;
  let nextPool = null;
  let survivalNote = null;
  let fallbackUsed = false;
  try {
    nextPool = await tryHistory(source, requestedMonth, nodeId, keyword, pages);
    if (!nextPool?.ok || !nextPool.rows.length) {
      const firstNote = `${requestedMonth} 快照取不到（${nextPool?.note ?? '空池'}）`;
      if (fallbackMonth && fallbackMonth !== requestedMonth) {
        const fallbackPool = await tryHistory(source, fallbackMonth, nodeId, keyword, pages);
        if (fallbackPool?.ok && fallbackPool.rows.length) {
          nextPool = fallbackPool;
          survivalMonth = fallbackMonth;
          fallbackUsed = true;
          survivalNote = `${firstNote}，退到窗口末月 ${fallbackMonth}（${months - 1} 个月后）算存活率；不是原定的 ${months} 个月`;
        } else {
          survivalNote = `${firstNote}；窗口末月 ${fallbackMonth} 也取不到（${fallbackPool?.note ?? '空池'}），存活率判不了，不猜`;
        }
      } else {
        survivalNote = `${firstNote}，存活率判不了，不猜`;
      }
    }
  } catch (err) {
    if (!(err instanceof BudgetExceeded)) throw err;
    survivalNote = `额度上限 ${maxCalls} 到了，${requestedMonth} 的快照没取，存活率判不了`;
  }

  let survival = {
    requestedMonth,
    month: survivalMonth,
    fallback: fallbackUsed,
    pages,
    top: {kept: 0, total: 0, rate: null},
    marker: {kept: 0, total: 0, rate: null},
    note: survivalNote,
  };
  if (nextPool?.ok && nextPool.rows.length) {
    const nextAsins = nextPool.rows.map((row) => row.asin);
    const markerRows = pool.rows.filter(
      (row) =>
        row.reviewCount !== null &&
        row.reviewCount <= MARKER.reviewMax &&
        row.salesMonthly !== null &&
        row.salesMonthly >= MARKER.salesMin,
    );
    const topSurvival = survivalRate(
      ranked.map((row) => row.asin),
      nextAsins,
    );
    const markerSurvival = survivalRate(
      markerRows.map((row) => row.asin),
      nextAsins,
    );
    const baseNote = `快照 ${survivalMonth} 共 ${nextPool.rows.length} 条（前 ${nextPool.pagesFetched} 页）；低评论高月销位置当月池内 ${markerRows.length} 条。只证明"还在前 ${pages} 页"，掉到深页也算掉榜。`;
    survival = {
      ...survival,
      top: topSurvival,
      marker: markerSurvival,
      note: survivalNote ? `${survivalNote}；${baseNote}` : baseNote,
    };
  }
  return survival;
}

export function buildBacktestCommand({
  nodeId,
  keyword,
  month,
  months,
  top,
  maxCalls,
  pages,
  includeGated,
  reviewMax,
  reviewMin,
  tag,
}) {
  return `node selection-engine/backtest/run-backtest.mjs${nodeId ? ` --node=${nodeId}` : ''}${keyword ? ` --keyword="${keyword}"` : ''} --month=${month} --months=${months} --top=${top} --max=${maxCalls}${pages !== Math.ceil(top / 20) + 1 ? ` --pages=${pages}` : ''}${includeGated ? ' --include-gated' : ''}${reviewMax !== null ? ` --review-max=${reviewMax}` : ''}${reviewMin !== null ? ` --review-min=${reviewMin}` : ''}${tag ? ` --tag=${tag.slice(1)}` : ''}`;
}
