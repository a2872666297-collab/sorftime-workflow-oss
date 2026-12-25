// run-weight-rank.mjs — 蓝海：入口候选最终排序、重量后本地排序、入池截断（从 blueocean.mjs 拆出，行为不变）
import {mod} from './run-paths.mjs';
import {compareSoftGateHits} from './entry-policy.mjs';
import {sortByReferenceScore} from '../../analyzers/reference-score.mjs';
import {stage34ScoreLines} from './stage34-config.mjs';
import {emptyRankingStatus} from './local-rank.mjs';

export async function runWeightRank(ctx) {
  const {poolTarget, log, beginSpan, endSpan, assertOnlyReordered, poolFrom} = ctx;
  let picks = ctx.picks;

  // 最终排序（2026-12-11 补）：**专利密集、在掉量、风险多的先沉底，但不砍**——
  // 专利是独立风险维度，不进"最弱项余量"；走势和看货信号同理，只决定先后，不改变谁进谁出。
  // 沉底之后仍按短板从宽到窄排；短板一样就看各项余量之和；都判不了的排最后。
  const spanWeightRank = beginSpan('weight_rank', {picks: picks.length});
  picks.sort(
    (a, b) =>
      compareSoftGateHits(a, b) ||
      Number(Boolean(a.patentFlagged ?? a.patentDense)) - Number(Boolean(b.patentFlagged ?? b.patentDense)) ||
      Number(Boolean(a.declining)) - Number(Boolean(b.declining)) ||
      (a.signalRisks?.length ?? 0) - (b.signalRisks?.length ?? 0) ||
      (a.marketRiskCount ?? 0) - (b.marketRiskCount ?? 0) ||
      (b.rank.weak ?? -9) - (a.rank.weak ?? -9) ||
      (b.rank.sum ?? -9) - (a.rank.sum ?? -9),
  );
  // 第二步排序（2026-12-17）：已经补完重量/变体/认证，预算下还没查 1688 账/广告/专利。
  // 本地模型只看已核过的字段，决定先给谁花后面的钱；只改顺序，不淘汰。
  let weightRanking = emptyRankingStatus();
  if (picks.length > 1) {
    const {rankBlueoceanWeighted} = await import(mod('selection-engine/programs/blueocean/weight-rank.mjs'));
    const beforeWeightRank = picks.slice();
    const ranked = await rankBlueoceanWeighted(picks, {
      sortFallback: (chunk) =>
        sortByReferenceScore(chunk, {
          salesMin: ctx.P_SALES_MIN ?? ctx.POLICY?.salesMin ?? 100,
          lines: stage34ScoreLines(ctx),
          guardCompare: compareSoftGateHits,
        }),
    });
    assertOnlyReordered(beforeWeightRank, ranked.order);
    // 2026-12-19 复核补：软门槛命中必须有确定性扣分——模型重排后再按命中数稳定排序，
    // 模型没装/失败时同样靠上面的确定性排序把软命中候选排后面。
    picks = ranked.order.slice().sort(compareSoftGateHits);
    for (const [i, p] of picks.entries()) {
      p.weightRank = i + 1;
      p.weightRankReason = ranked.notes.get(String(p.asin)) ?? null;
    }
    weightRanking = {...ranked.stats, notes: Object.fromEntries(ranked.notes)};
    log(
      ranked.stats.ok
        ? `   重量后排序：本地模型 ${ranked.stats.model ?? 'qwen4'} 排了 ${picks.length} 个候选（${weightRanking.calls} 次）`
        : `   重量后排序：本地模型没跑成（${String(ranked.stats.errors?.[0] ?? '未知原因').slice(0, 120)}）；按统一程序参考分兜底排序（软门槛风险优先沉底）`,
    );
  } else {
    for (const [i, p] of picks.entries()) {
      p.weightRank = i + 1;
      p.weightRankReason = null;
    }
  }
  const explorationCandidates = picks.filter((p) => p.exploration);
  const primaryPicks = picks.filter((p) => !p.exploration);
  const {pool: pickedPool, overflow: poolOverflow, scanned: poolScanned} = poolFrom(primaryPicks, poolTarget);
  endSpan(spanWeightRank, {
    data: {ranked: weightRanking.ranked ?? 0, pool: pickedPool.length, failed: weightRanking.failed ?? 0},
  });
  return {picks, weightRanking, explorationCandidates, primaryPicks, pickedPool, poolOverflow, poolScanned};
}
