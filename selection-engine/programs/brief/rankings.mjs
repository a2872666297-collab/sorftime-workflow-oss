// rankings.mjs — 两张只按实测值排序的榜单：类目增幅榜、周销爆款榜
//
// 它们接手的是原 boards/category-growth.mjs（类目周/月销量增幅榜）和 boards/weekly-hot.mjs（本周爆款榜）问的问题。
// 那两个脚本靠 spawn 已删除的 collectors/mcp-call.mjs 每次现拉接口，已经跑不了；而且"每次拉一遍"和快照层重复。
// 现在改成读快照里已有的数据：--collect 采一次，这里随时能看，不额外花额度。
//   buildCategoryGrowth  哪些类目在涨（月环比 / 周环比都是 tiktok_category_search 的实测字段）
//   buildHotProducts     哪些商品这周卖得多（weekly_sale_count）
//
// 两张榜都只排序、不筛选、不打分：
//   - 不设"星级 ≥ 4.3、价格 5–200、周销 ≥ 100"这类门槛。那几条线是已删除的评分线用的，留着就是换个地方打分；
//     而且静默剔除会让人以为榜外没有别的品。价格、星级做成列摆出来，读者自己看。
//   - 周销 / 环比缺失的行不补 0，只在榜下注明"有多少条缺、没入榜"。
// 目前只有 TikTok 的快照带这些字段：Amazon 类目报表没有"已实现的环比"（只有平台给的销量预测，这里不收），
// Amazon / Walmart 的商品行没有周销。别的平台接上采集、行里带上这些字段后，会自动出现在榜里。
import {compactSource, rankedMarkets, rankedProducts} from './load.mjs';
import {MISSING, fmtInt, fmtMoney, fmtSignedPct, fmtPct, mdTable} from './format.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 近周加速比 = 周销 × 4.35 ÷ 月销（4.35 = 一个平均月的周数）。大于 1 说明最近一周卖得比月均快；缺一个数就不算 */
const accelRatio = (weekly, monthly) =>
  isNum(weekly) && isNum(monthly) && monthly > 0 ? (weekly * 4.35) / monthly : null;

/**
 * 类目增幅榜（纯函数）：各平台有环比字段的类目，按月环比降序。
 * @returns {{platforms:object[], markdown:string}}
 *   platforms[] 每个有数据的平台一项：{platform, label, date, scope, total, growing, withoutMom, rows}
 *   rows 是全部可排序的类目（Markdown 只列前 limit 个，JSON 给全量，周环比排序可从这里自己排）
 */
export function buildCategoryGrowth(all, {limit = 10} = {}) {
  const groups = all.map((day) => {
    const rows = rankedMarkets(day).map(({view, metrics}) => ({
      id: view.id,
      name: metrics.displayName,
      currency: metrics.currency,
      scope: metrics.scope,
      monthlySalesVolume: metrics.demand.monthlySalesVolume,
      monthlyMomPct: view.monthlyMomPct,
      weeklySalesVolume: view.weeklySalesVolume,
      weeklyMomPct: view.weeklyMomPct,
      avgPrice: metrics.demand.avgPrice,
      top10ProductShare: view.top10ProductShare,
      shopCount: view.shopCount,
      provenance: compactSource(view.provenance),
    }));
    const rankable = rows.filter((r) => isNum(r.monthlyMomPct)).sort((a, b) => b.monthlyMomPct - a.monthlyMomPct);
    return {
      platform: day.platform,
      label: day.label,
      date: day.kinds.markets.date,
      scope: rows[0]?.scope ?? null,
      currency: day.spec.currency ?? null,
      tools: [...new Set(rows.map((r) => r.provenance?.tool).filter(Boolean))],
      total: rows.length,
      growing: rankable.filter((r) => r.monthlyMomPct > 0).length,
      withoutMom: rows.length - rankable.length,
      rows: rankable,
    };
  });

  const lines = [];
  const push = (s = '') => lines.push(s);
  const withData = groups.filter((g) => g.rows.length);
  push('## 类目增幅榜');
  push();
  if (!withData.length) {
    push('（没有任何类目带环比字段。本期看不出谁在涨——这不代表没有类目在涨，只代表没采到。）');
    push();
  }
  for (const g of withData) {
    const money = (v) => fmtMoney(v, {currency: g.currency});
    push(
      `### ${g.label}：${g.total} 个类目，按月环比降序${g.rows.length > limit ? `（只列前 ${limit} 个）` : ''} · 数据 ${g.date}`,
    );
    push();
    push(
      `月环比、周环比是 ${g.tools.length ? g.tools.join(' / ') : '平台'} 给的实测值，口径：${g.scope ?? '未标'}。` +
        '月环比在月中是不完整月，只能看方向，不能当完整月证据。',
    );
    push();
    push(
      mdTable(
        ['#', '类目', '月销（件）', '月环比', '周销（件）', '周环比', '均价', '店铺数', 'top10 商品份额'],
        g.rows
          .slice(0, limit)
          .map((r, i) => [
            i + 1,
            r.name ?? `类目 ID ${r.id}`,
            fmtInt(r.monthlySalesVolume),
            fmtSignedPct(r.monthlyMomPct),
            fmtInt(r.weeklySalesVolume),
            fmtSignedPct(r.weeklyMomPct),
            money(r.avgPrice),
            fmtInt(r.shopCount),
            fmtPct(r.top10ProductShare),
          ]),
      ),
    );
    push();
    const byWeekly = g.rows
      .filter((r) => isNum(r.weeklyMomPct))
      .sort((a, b) => b.weeklyMomPct - a.weeklyMomPct)
      .slice(0, 3);
    push(
      `- ${g.total} 个类目里 ${g.growing} 个月环比为正。按周环比排前三：${byWeekly.map((r) => `${r.name ?? `类目 ID ${r.id}`}（${fmtSignedPct(r.weeklyMomPct)}）`).join('、') || '周环比都缺'}。`,
    );
    if (g.withoutMom > 0) push(`- ${g.withoutMom} 个类目没有环比字段，没入榜。`);
    push();
  }
  return {platforms: groups, markdown: lines.join('\n')};
}

/**
 * 周销爆款榜（纯函数）：各平台有周销字段的商品，按周销降序。
 * @returns {{platforms:object[], markdown:string}}
 *   platforms[] 每个有商品快照的平台一项：{platform, label, date, total, withoutWeekly, rows}
 *   rows 是全部有周销的商品（Markdown 只列前 limit 个）
 */
export function buildHotProducts(all, {limit = 10} = {}) {
  const groups = all.map((day) => {
    const views = rankedProducts(day);
    const rows = views
      .filter((p) => isNum(p.weeklySales))
      .map((p) => ({
        id: p.id,
        title: p.title,
        seller: p.seller,
        price: p.price,
        star: p.star,
        reviewCount: p.reviewCount,
        weeklySales: p.weeklySales,
        monthlySales: p.monthlySales,
        accelRatio: accelRatio(p.weeklySales, p.monthlySales),
        categoryName: p.categoryName,
        provenance: compactSource(p.provenance),
      }))
      .sort((a, b) => b.weeklySales - a.weeklySales);
    return {
      platform: day.platform,
      label: day.label,
      date: day.kinds.products.date,
      currency: day.spec.currency ?? null,
      tools: [...new Set(rows.map((r) => r.provenance?.tool).filter(Boolean))],
      total: views.length,
      withoutWeekly: views.length - rows.length,
      rows,
    };
  });

  const lines = [];
  const push = (s = '') => lines.push(s);
  // 只给"有周销字段"的平台出榜：Amazon / Walmart 的商品行本来就没有周销，列出来只是一张空表
  const withData = groups.filter((g) => g.rows.length);
  push('## 周销爆款榜');
  push();
  if (!withData.length) {
    push('（没有任何商品带周销字段。本期看不出这周谁卖得多——这不代表没有爆款，只代表没采到。）');
    push();
  }
  for (const g of withData) {
    const money = (v) => fmtMoney(v, {currency: g.currency});
    push(
      `### ${g.label}：${g.total} 条商品快照，按周销降序${g.rows.length > limit ? `（只列前 ${limit} 个）` : ''} · 数据 ${g.date}`,
    );
    push();
    push(
      `周销、月销是 ${g.tools.length ? g.tools.join(' / ') : '平台'} 给的实测值。本榜只按周销排序；价格和星级摆在旁边，自己看。`,
    );
    push();
    push(
      mdTable(
        ['#', '商品', '售价', '星级', '周销（件）', '月销（件）', '近周加速比', '类目'],
        g.rows
          .slice(0, limit)
          .map((r, i) => [
            i + 1,
            r.title.slice(0, 40),
            money(r.price),
            isNum(r.star) ? r.star.toFixed(1) : MISSING,
            fmtInt(r.weeklySales),
            fmtInt(r.monthlySales),
            isNum(r.accelRatio) ? r.accelRatio.toFixed(2) : MISSING,
            r.categoryName ?? MISSING,
          ]),
      ),
    );
    push();
    push('- 近周加速比 = 周销 × 4.35 ÷ 月销，大于 1 说明最近一周卖得比月均快（派生值；周销、月销是平台实测）。');
    if (g.withoutWeekly > 0) push(`- ${g.withoutWeekly} 条商品没有周销字段，没入榜。`);
    push();
  }
  const note = groups.filter((g) => g.total && !g.rows.length).map((g) => `${g.label}（${g.total} 条）`);
  if (note.length) {
    push(`${note.join('、')}的商品快照没有周销字段，所以没有周销榜。`);
    push();
  }
  return {platforms: groups, markdown: lines.join('\n')};
}
