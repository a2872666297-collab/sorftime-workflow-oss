// compare-runs.mjs — 跨轮候选对账（2026-12-12）
//
// 目的：回答"这条工作流稳不稳"——同一个 ASIN 在多轮里是否重复出现、状态是否漂移、
// 漂移是广告数据、库存、还是新专利造成的。纯函数，不调接口。
export function compareRuns(runs = []) {
  const byAsin = new Map();
  for (const run of runs) {
    const label =
      run.label ??
      String(run.dir ?? '')
        .split(/[\\/]/)
        .filter(Boolean)
        .pop() ??
      'run';
    for (const c of run.candidates ?? []) {
      const asin = c?.asin;
      if (!asin) continue;
      if (!byAsin.has(asin)) byAsin.set(asin, {asin, title: String(c.title ?? '').slice(0, 70), appearances: []});
      const row = byAsin.get(asin);
      row.appearances.push({
        run: label,
        queue: c.queueStatus ?? null,
        workflow: c.workflowStatus ?? null,
        margin: c.account?.grossMarginPct ?? null,
        ad: c.adBill?.level ?? null,
        stock: c.account?.quote?.stock ?? null,
        patents: (c.patentImage?.allBlocking ?? []).map((h) => h.no),
        reason: String(c.queueReason ?? '').slice(0, 60),
      });
    }
  }
  const rows = [...byAsin.values()].map((row) => {
    const states = new Set(row.appearances.map((a) => a.workflow ?? a.queue ?? '?'));
    const ads = new Set(row.appearances.map((a) => a.ad));
    const stocks = new Set(row.appearances.map((a) => a.stock));
    const patents = new Set(row.appearances.flatMap((a) => a.patents));
    const variability = [];
    if (states.size > 1) variability.push(`状态漂移：${[...states].join(' / ')}`);
    if (ads.size > 1) variability.push(`广告数据：${[...ads].map(String).join(' / ')}`);
    if (stocks.size > 1) variability.push(`库存：${[...stocks].map(String).join(' / ')}`);
    if (patents.size > row.appearances[0]?.patents.length) variability.push(`新专利：${patents.size} 件`);
    return {...row, times: row.appearances.length, variability};
  });
  rows.sort((a, b) => b.times - a.times || String(a.asin).localeCompare(String(b.asin)));
  return {runs: runs.length, candidates: rows.length, rows};
}
