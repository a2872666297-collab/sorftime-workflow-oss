// programs/select/health.mjs — 数据自检
//
// 报告里最危险的是**静默失败**：不报错，只是数字不对、或者整段没了。例如：
//   ① 美国站 priceUsd 为空 → 被读成"售价没采到"，$29.99 的品误判进铺货
//   ② Number(null) === 0 → 没采到的类目数字读成 0，还排到第一
//   ③ briefMarket 是字段白名单，漏一个键 → 扫到的行静默丢失，排序排不出来
//   ④ 非亚马逊平台 candidates 为空（结果在 picklist）→ 方案卡一张都不渲染，也不报错
// 这类问题测试抓不到（测试验的是逻辑，不是数据通路），只有"把 null/0/空数组数出来"才能暴露。
//
// 本模块只做一件事：**在出报告之前，把这些"看不见的缺口"显式打在报告头上。**
// 不修数据、不改判据、不影响结论——只让人知道"这一段其实没数据支撑"。
//
// 严格区分三种情况（这是本模块的全部价值）：
//   - 没采到（null/undefined/''）：接口没给，对应判据实际没生效
//   - 真 0：确实采到了 0（比如份额 0% = 没人垄断），不能当缺失
//   - 整段缺失：结构层面的静默失败（候选为空、行没存、卡没渲染）

const isMissing = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));

/** 候选层面的关键字段（这些是"能不能做"的依据，缺了就等于这一段没判） */
const CANDIDATE_FIELDS = Object.freeze([
  // 售价有两个来源：priceUsd（折算）与 price（本位）。picklist 里只有 price，
  // 只认 priceUsd 会误报"整批没采到"——自检误报比不报更糟。
  {key: 'priceUsd', alt: 'price', label: '售价', why: '价格带判据'},
  {key: 'salesMonthly', label: '月销', why: '需求判据'},
  {key: 'reviewCount', label: '评论数', why: '门槛判据'},
  {key: 'star', label: '评分', why: '质量判据'},
  {key: 'weightKg', label: '重量', why: '运费与到岸成本'},
]);

const ECON_FIELDS = Object.freeze([
  {key: 'landedCost', label: '到岸成本', why: '毛利'},
  {key: 'marginPct', label: '毛利率', why: '广告可投性'},
]);

/**
 * @returns {{rows:Array, structural:string[], verdictLine:string, ok:boolean}}
 */
export function dataHealth(report) {
  const candidates =
    Array.isArray(report?.candidates) && report.candidates.length
      ? report.candidates
      : Array.isArray(report?.picklist)
        ? report.picklist
        : [];
  const markets = Array.isArray(report?.markets) ? report.markets : [];
  const rows = [];
  const total = candidates.length;

  for (const f of CANDIDATE_FIELDS) {
    const valOf = (c) => (isMissing(c?.[f.key]) && f.alt ? c?.[f.alt] : c?.[f.key]);
    const missing = candidates.filter((c) => isMissing(valOf(c))).length;
    const zero = candidates.filter((c) => !isMissing(valOf(c)) && Number(valOf(c)) === 0).length;
    // 重量没采到、但账按卖家给的假设算了的行数（平台不回重量 + --assume-weight-kg，2026-12-08）：自检照旧报"没采到"，但要说明账用了假设
    const assumed =
      f.key === 'weightKg' ? candidates.filter((c) => isMissing(valOf(c)) && !isMissing(c?.weightAssumedKg)).length : 0;
    rows.push({label: f.label, missing, zero, total, why: f.why, assumed});
  }
  for (const f of ECON_FIELDS) {
    const missing = candidates.filter((c) => isMissing(c?.econ?.[f.key])).length;
    rows.push({label: f.label, missing, zero: 0, total, why: f.why});
  }
  const noCapital = candidates.filter((c) => isMissing(c?.capital?.cashRequiredUsd)).length;
  rows.push({label: '首单占用', missing: noCapital, zero: 0, total, why: '钱够不够'});

  // 结构层面：整段静默失败的四种情况
  const structural = [];
  // 非亚马逊平台本来就把结果写在 picklist 里（2026-12-01 实测），方案卡两个都认——
  // 那不是故障，写在说明里就行，不用 ⚠️ 每轮喊一遍（喊多了真故障就没人看了）。
  const notes = [];
  const platform = String(report?.meta?.platform ?? report?.platform ?? 'amazon');
  if (!Array.isArray(report?.candidates) || !report.candidates.length) {
    if (!candidates.length) structural.push('candidates 与 picklist 都是空的：这一轮没有任何可排的品');
    else if (platform === 'amazon')
      structural.push(
        `candidates 为空（本次用 picklist 的 ${candidates.length} 行顶上）——如果是意外，说明上游没写候选`,
      );
    else notes.push(`${platform} 的候选写在 picklist 里（${candidates.length} 行），方案卡两个都认——不是故障`);
  }
  const ranked = markets.reduce((n, m) => n + (Array.isArray(m?.rankRows) ? m.rankRows.length : 0), 0);
  if (markets.length && !ranked) structural.push('markets[].rankRows 全空：排序名次印不出来（扫到的行没存下来）');
  const scanned = markets.reduce((n, m) => n + (Number(m?.rows) || 0), 0);
  if (markets.length && ranked && scanned && ranked < scanned * 0.5) {
    structural.push(`存下的行只有 ${ranked} 条、扫到 ${scanned} 条：名次只覆盖了一部分`);
  }
  const excluded = markets.filter((m) => String(m?.status ?? '').startsWith('排除')).length;
  if (excluded)
    structural.push(`${excluded} 个类目被一票排除（趋势退潮已改为降级，这里只算"退货率/中国卖家/广告费"这类不可逆的）`);

  // 一句话结论：只报"整批都缺"的字段——部分缺是常态，整批缺才是全批都拿不到
  const allMissing = rows.filter((r) => r.total > 0 && r.missing === r.total).map((r) => r.label);
  // 三态归因（2026-12-02）：深挖没开时，算账类字段"整批缺"是我们**没去取**，不是接口不给。
  // 上一轮就是这样把"没开深挖"写成了"接口没给"，误导读者。
  const deepOn = Number(report?.meta?.deep ?? 0) > 0;
  const econLabels = new Set([...ECON_FIELDS.map((f) => f.label), '首单占用']);
  const econMissing = allMissing.filter((l) => econLabels.has(l));
  const causeOf = (label) => (econLabels.has(label) && !deepOn ? '没去取（深挖未开）' : '接口没给');
  const verdictLine = allMissing.length
    ? `有 ${allMissing.length} 个关键字段整批都没采到：${allMissing.join('、')}——涉及这些字段的判据本轮**实际没生效**，别当"没问题"读`
    : '关键字段都有采到值（个别行缺属正常）';
  return {
    rows,
    structural,
    notes,
    verdictLine,
    causeOf,
    econMissing,
    deepOn,
    ok: allMissing.length === 0 && structural.length === 0,
  };
}

/** 渲染成报告头的一段（不回显所有字段，只回显有问题的） */
export function renderHealth(health) {
  const L = [];
  if (!health) return L;
  const bad = health.rows.filter((r) => r.total > 0 && r.missing > 0);
  L.push('## 数据自检（出报告前自动核对，防静默失败）', '');
  L.push(`- ${health.verdictLine}`);
  if (bad.length) {
    for (const r of bad) {
      const pct = Math.round((r.missing / r.total) * 100);
      L.push(
        `- ${r.label}：${r.missing}/${r.total} 行没采到（${pct}%），影响「${r.why}」${r.missing === r.total ? `——整批缺，${health.causeOf ? health.causeOf(r.label) : '原因待核'}` : ''}${r.assumed ? `；其中 ${r.assumed} 行的账按你给的重量假设算了（见口径段），拿样称重后再核` : ''}`,
      );
    }
  }
  for (const s of health.structural) L.push(`- ⚠️ ${s}`);
  for (const n of health.notes ?? []) L.push(`- 说明：${n}`);
  if (!bad.length && !health.structural.length && !(health.notes ?? []).length)
    L.push('- 没有发现整批缺失或结构缺口。');
  L.push('');
  return L;
}
