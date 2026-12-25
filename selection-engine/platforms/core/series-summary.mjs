// series-summary.mjs — 趋势点摘要（Shopee / TikTok / Walmart 趋势解析共用的纯函数）
// 缺值点保留在 points 里但不参与统计；latest 取“最后一个有值的点”，不是数组最后一项（尾部可能是 null）。
export function seriesSummary(points) {
  const valid = points.filter((p) => p.value !== null);
  if (!valid.length) {
    return {
      points: points.length,
      firstDate: null,
      latestDate: null,
      latest: null,
      min: null,
      max: null,
      avg: null,
      changePct: null,
    };
  }
  const values = valid.map((p) => p.value);
  const first = valid[0];
  const latest = valid[valid.length - 1];
  const changePct = first.value > 0 ? Math.round(((latest.value - first.value) / first.value) * 10000) / 100 : null;
  return {
    points: points.length,
    firstDate: first.date ?? first.label ?? null,
    latestDate: latest.date ?? latest.label ?? null,
    latest: latest.value,
    min: Math.min(...values),
    max: Math.max(...values),
    avg: Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100,
    changePct,
  };
}
