// revenue-view.mjs — 报告里"月销额"与"变体销量分布"的渲染（2026-12-23 阶段 1，纯函数）
//
// 口径（用户 2026-12-23 确认）：
//   · 月销额 = 代表子体月销 × 售价（推算值）；接口原值单存 revenueRaw，不互相覆盖；
//   · 两者都有效且差异 ≥ REVENUE_DIFF_FLAG_PCT（自定线）→ 打 ⚠ 并写差多少，让人知道口径不一致；
//   · 月销额只做展示 + 交叉核对 + 排序参考，不设独立硬门（与月销 100 重复）。

export const REVENUE_DIFF_FLAG_PCT = 15;

// null / 空串是"没取到"，不能 Number(null) 成 0（0 只代表真实零）
const money = (v) =>
  v === null || v === undefined || v === ''
    ? null
    : Number.isFinite(Number(v))
      ? Math.round(Number(v) * 100) / 100
      : null;

/** 候选表「月销额」单元格 */
export function revenueCell(p, cur = '$') {
  const v = money(p?.revenue);
  if (v === null) return '缺';
  // 口径标注：推算值（实际月销×售价）才叫"推算"；没有推算、只剩接口原值时必须标出来，不能冒充推算
  const basis = p?.revenueBasis ?? null;
  const tag = basis === 'listing_row' ? '（接口原值）' : '';
  const diff = revenueDiffPctOf(p);
  const flagged = diff !== null && diff >= REVENUE_DIFF_FLAG_PCT;
  return `${cur}${v}${tag}${flagged ? ' ⚠' : ''}`;
}

/** 原值与推算值都有效且原值>0 时才算差异%（单一判定源，单元格与脚注共用） */
export function revenueDiffPctOf(p) {
  const raw = money(p?.revenueRaw);
  const derived = money(p?.revenueDerived);
  if (raw === null || derived === null || raw <= 0) return null;
  const diff = Number(p?.revenueDiffPct);
  return Number.isFinite(diff) ? diff : Math.round((Math.abs(derived - raw) / raw) * 1000) / 10;
}

/** 候选表脚注：月销额与变体分布的口径说明 */
export function revenueFootnote(picks = []) {
  const flagged = (picks ?? []).filter((p) => {
    const d = revenueDiffPctOf(p);
    return d !== null && d >= REVENUE_DIFF_FLAG_PCT;
  });
  const L = [
    '> 月销额 = 实际月销（多子体取代表子体）× 售价（推算值）；接口原值另存 `revenueRaw`，不互相覆盖。',
    '> 月销额只做展示与交叉核对、排序参考，不设独立硬门（与月销线重复）。',
  ];
  for (const p of flagged)
    L.push(
      `> ⚠ ${p.asin}：月销额接口原值 ${p.revenueRaw} 与推算值 ${p.revenueDerived} 差 ${revenueDiffPctOf(p)}%（口径不一致，以原值存疑、下单前人工核）`,
    );
  return L;
}

/**
 * 变体销量分布（用已存 salesChild.checked 渲染；父体合计不做相加、不进算账）
 * @param {Array} picks
 * @returns {string[]}
 */
export function variantDistributionLines(picks = []) {
  const withChild = (picks ?? []).filter(
    (p) => p?.salesChild && Array.isArray(p.salesChild.checked) && p.salesChild.checked.length,
  );
  if (!withChild.length) return [];
  const L = ['', '**变体销量分布（已查子体；父体合计不做相加、不进算账，防父子重复计数）**：', ''];
  L.push('| ASIN | 代表子体 | 规格 | 子体月销 | 是否代表 | 检查结果 |', '| --- | --- | --- | ---: | ---: | --- |');
  for (const p of withChild) {
    const c = p.salesChild;
    for (const ch of c.checked) {
      const ok = ch.ok === true;
      const unit = ok ? (Number.isFinite(Number(ch.monthlySales)) ? ch.monthlySales : '缺') : '查不到';
      L.push(
        `| ${p.asin} | ${ch.asin ?? '?'} | ${ch.property ?? '缺'} | ${unit} | ${ch.asin === c.asin ? '是' : '否'} | ${ok ? '已查' : `失败/待核（${ch.reason ?? '年轻或无趋势数据'}）`} |`,
      );
    }
  }
  for (const p of withChild) {
    const c = p.salesChild;
    L.push(
      '',
      `- ${p.asin}：代表子体 ${c.asin}（月销 ${c.monthlySales ?? '缺'}，${c.caliberLabel ?? '口径缺'}）；查了 ${c.childrenChecked ?? '?'}/${c.childrenTotal ?? '?'} 个子体，跳过 ${c.childrenOmitted ?? 0} 个，父体判定 ${c.parentCheck ?? '未知'}。`,
    );
  }
  return L;
}

/**
 * 自然关键词排名趋势（来自广告账已取的 product_ranking_trend_by_keyword，只覆盖已查的主词）
 * @param {Array} picks
 * @returns {string[]}
 */
export function keywordRankingLines(picks = []) {
  const rows = [];
  for (const p of Array.isArray(picks) ? picks : []) {
    const list = Array.isArray(p?.adBill?.ranking) ? p.adBill.ranking : [];
    for (const r of list) {
      if (r?.error) {
        rows.push(`| ${p.asin} | ${r.keyword ?? '缺'} | 判不了 | — | — | ${String(r.error).slice(0, 40)} |`);
        continue;
      }
      const sum = r?.summary ?? null;
      const b = sum?.bestOrganic ?? null;
      const best = !sum ? '缺（没有汇总）' : b ? `第 ${b.page} 页第 ${b.position} 位` : '未观测到自然位';
      const sample = !sum ? '缺' : `${sum.total ?? '缺'}（自然 ${sum.organic ?? '缺'} / 广告 ${sum.ad ?? '缺'}）`;
      rows.push(`| ${p.asin} | ${r?.keyword ?? '缺'} | ${best} | ${sum?.latestTime ?? '缺'} | ${sample} | — |`);
    }
  }
  if (!rows.length) return [];
  return [
    '',
    '**自然关键词排名（主词曝光位轨迹；只覆盖广告账已查的主词，每品最多 2 个词，不代表全词库）**：',
    '',
    '| ASIN | 关键词 | 自然最好排名 | 最新观测时间 | 样本（条） | 备注 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ];
}
