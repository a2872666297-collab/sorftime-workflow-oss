// report-core.mjs — 市场体检报告共用的小工具与类目记录表（从 report.mjs 按职责拆出）

import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';

export const MISSING = '缺';
export const cell = (v) =>
  v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? MISSING : String(v).slice(0, 90);
export const pct = (v) => (v === null || v === undefined ? MISSING : `${Math.round(v * 10) / 10}%`);
export const table = (headers, rows) =>
  ((rows ?? []).length
    ? [
        `| ${headers.join(' | ')} |`,
        `| ${headers.map(() => '---').join(' | ')} |`,
        ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
      ]
    : ['（没有数据）']
  ).join('\n');
export const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
/** 类目 / 关键词记录（marketRecord）里值得看的指标；路径不存在就是"缺" */
export const MARKET_ROWS = [
  ['月销量（类目口径见各平台说明）', 'demand.monthlySalesVolume'],
  ['月销售额', 'demand.monthlySalesAmount'],
  ['均价', 'demand.avgPrice'],
  ['Top3 品牌份额', 'competition.top3BrandShare', 'pct'],
  ['Top3 产品份额', 'competition.top3ProductShare', 'pct'],
  ['Top3 卖家份额', 'competition.top3SellerShare', 'pct'],
  ['Top10 产品份额', 'competition.top10ProductShare', 'pct'],
  ['Top10 卖家份额', 'competition.top10SellerShare', 'pct'],
  ['平台自营份额', 'competition.amazonOwnedShare', 'pct'],
  ['中国卖家份额', 'competition.chinaSellerShare', 'pct'],
  ['品牌数', 'competition.brandCount'],
  ['卖家数', 'competition.sellerCount'],
  ['平均评分', 'competition.avgStar'],
  ['平均评论数', 'competition.avgReviewCount'],
  // 2026-11-27 新增：评论不多（≤500 条）的品能分到多少类目月销——"新人还有没有位置"。
  // 跟"平均评论数"不是一回事：平均评论只说明门槛高，这个才说明进去能拿到量。
  ['进入余量：低评论品占月销', 'competition.reviewHeadroomPct', 'pct'],
  ['口碑壁垒：高评论品占月销', 'competition.reviewHeavyShare', 'pct'],
  ['近 3 个月新品份额', 'competition.newProduct3mShare', 'pct'],
  ['退货率', 'quality.returnRate', 'pct'],
  ['转化率', 'quality.conversionRate', 'pct'],
  ['价格带下限', 'economics.priceMin'],
  ['价格带上限', 'economics.priceMax'],
  ['单件利润均值（平台口径）', 'economics.profitAvg'],
  ['月环比', 'growth.momPct', 'pct'],
];
export function marketTable(rec, {currency = 'USD'} = {}) {
  if (!rec) return '（没取到类目大盘）';
  const sym = CURRENCY_SYMBOL[currency] ?? currency;
  const rows = MARKET_ROWS.map(([label, path, fmt]) => {
    const v = get(rec, path);
    return [
      label,
      v === null || v === undefined
        ? MISSING
        : fmt === 'pct'
          ? pct(v)
          : /额|价|利润/.test(label)
            ? `${sym}${Math.round(v * 100) / 100}`
            : cell(typeof v === 'number' ? Math.round(v * 10) / 10 : v),
    ];
  });
  if (rec.platformPeakSeason) rows.push(['旺季月份（平台给）', String(rec.platformPeakSeason).slice(0, 90)]);
  // 亚马逊类目报告对 Top3 产品/品牌/卖家份额回的是同一个数（2026-11-27 实测杯垫类目三个都是 24.41）：如实注明
  const c = rec.competition ?? {};
  if (
    c.top3ProductShare !== null &&
    c.top3ProductShare !== undefined &&
    c.top3ProductShare === c.top3BrandShare &&
    c.top3BrandShare === c.top3SellerShare
  ) {
    rows.push(['注意', '平台对 Top3 产品 / 品牌 / 卖家份额回的是同一个数，三条不能当成三个独立指标']);
  }
  return table(['指标', '数值'], rows);
}
export const productRows = (rows, {currency = 'USD', withRank = true} = {}) => {
  const sym = CURRENCY_SYMBOL[currency] ?? currency;
  return table(
    withRank
      ? ['名次', '编号', '标题', '售价', '月销', '评论', '评分', '上架月']
      : ['编号', '标题', '售价', '月销', '评论', '评分', '上架月'],
    (rows ?? []).map((r) => [
      ...(withRank ? [r.rank] : []),
      r.id,
      String(r.title ?? '').slice(0, 50),
      r.price === null || r.price === undefined ? MISSING : `${sym}${r.price}`,
      r.salesMonthly,
      r.reviewCount,
      r.star,
      r.ageMonths,
    ]),
  );
};
export function redditLines(r) {
  if (!r) return [];
  if (!r.ok) return [`- Reddit：${r.note ?? '没取到'}`];
  const lines = [
    `- Reddit：${r.total} 条帖，宽口径相关 ${r.relevant?.loose ?? '?'} 条、严口径 ${r.relevant?.strict ?? '?'} 条；负向占 ${r.negativeSharePct ?? '?'}%`,
  ];
  if (r.relevanceVerdict) lines.push(`- 怎么读：${r.relevanceVerdict}`);
  for (const s of r.samples?.slice(0, 5) ?? [])
    lines.push(
      `  - ${s.subreddit ?? '?'}｜${s.postType ?? '?'}｜${s.sentiment ?? '?'}｜赞 ${s.likes ?? '?'}/回 ${s.replies ?? '?'}：${String(s.summary ?? '').slice(0, 110)}`,
    );
  return lines;
}
export const prefTopicText = (items, key = 'positive') => {
  const list = (items ?? []).filter((t) => t?.topic);
  return list.length ? list.map((t) => `${t.topic}（${t?.[key] ?? t.mention ?? 0}）`).join('、') : MISSING;
};
