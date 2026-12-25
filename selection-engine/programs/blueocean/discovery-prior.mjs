// discovery-prior.mjs — 蓝海发现层 0 成本粗排与类目覆盖统计（2026-12-20，纯函数，可离线测）
// 粗排只改先验先后（送给类目预排模型之前 / 模型失败时的顺序），不改后面的类目硬门与验证数量。

/** 0 成本粗排分：命中数 × 方向词数（多方向词共同指向的类目优先；0 词按 1 词算）。 */
export function marketPriorScore(market = {}) {
  const hits = Math.max(0, Number(market?.hits) || 0);
  const rawWords = market?.words;
  const words = Number(
    rawWords && typeof rawWords !== 'string' && typeof rawWords.length === 'number'
      ? rawWords.length
      : rawWords instanceof Set
        ? rawWords.size
        : (rawWords?.size ?? 0),
  );
  return hits * Math.max(1, Number.isFinite(words) ? words : 1);
}

/** 按 命中数×方向词数 降序；同分再按命中数降序（保持确定性）。 */
export function sortMarketsByPrior(markets = []) {
  return [...(Array.isArray(markets) ? markets : [])].sort(
    (a, b) => marketPriorScore(b) - marketPriorScore(a) || (Number(b?.hits) || 0) - (Number(a?.hits) || 0),
  );
}

/** 类目覆盖：总数 / 已验 / 未验（没验的类目不进本轮判断，不是不合格）。 */
export function marketCoverage(total, paid) {
  const t = Math.max(0, Number(total) || 0);
  const p = Math.max(0, Math.min(t, Number(paid) || 0));
  return {total: t, paid: p, unverified: t - p};
}
