// walmart/keyword.mjs — Walmart 关键词证据
//
// 实测事实（2026-11-24 真实调用，夹具在 fixtures/）：
// A. 关键词族（keyword_list / keyword_search_from_name / keyword_extends / keyword_detail）回包都是
//    {doc, data:[行]}，每行只有需求侧与首页统计：keyword / keyword_cn_name / images / update(yyyyMMDD) /
//    rank / search_volume / product_count / search_first_page_avg_price|-reviews|-star。
//    **没有 CPC、没有点击量、没有搜索转化率、没有广告坑位** → 仍然不声明 keyword 能力（不参与利润建模）。
// B. `keyword_search_results` 的 data 是**商品行**（与 product_search 同构，node_tree 常为空数组），
//    不是关键词统计 → 复用 product.mjs 的商品映射，别把搜索结果的商品当关键词量。
// C. `product_traffic_terms` 是**反向查词**（listing → 曝光词）：show_share 是百分比（doc 原文 "in %"），
//    recently/organic/ad_position 格式 "page,row,total"；"0,0/0" = 该词下无该种曝光 → null，不是第 0 位。
// D. 空回包判定：字符串 "No data available." / "No relevant data." → 抛错（接口明确说没数据，
//    不能拿空数组冒充"查到了 0 条"）；真正的空数组 [] 才当"无结果"返回并带 noResults 标记。
import {num, int, money, pctPoints, provenance} from '../core/schema.mjs';
import {fromProductSearchItem} from './product.mjs';

const EMPTY_SENTINEL = /^(no data available|no relevant data)\.?$/i;
const nonEmpty = (v) => (v == null || String(v).trim() === '' ? null : String(v));

export const KEYWORD_EVIDENCE_LIMITS =
  'Walmart 关键词族（keyword_detail/keyword_list/keyword_search_from_name/keyword_extends）只有搜索量、' +
  'product_count 与首页均价/评论/星级，**无 CPC、无点击量、无搜索转化率、无广告坑位**，算不出购买转化率与 ACOS；' +
  '据此不声明 keyword 能力。product_traffic_terms 只有曝光份额与自然/广告位次字符串，同样不含 CPC/点击/转化。';

/** yyyyMMdd（整数或字符串，实测 "20261117"）→ "2026-11-17"；认不出返回 null，不猜 */
export function formatWalmartUpdate(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** 关键词行 → 证据对象（keyword_list / keyword_search_from_name / keyword_extends 同一形状） */
export function fromKeywordRow(row, {tool = 'walmart_keyword_list'} = {}) {
  if (!row || row.keyword == null) throw new Error(`${tool} 回包缺少 keyword 字段`);
  return {
    platform: 'walmart',
    keyword: String(row.keyword),
    keywordCnName: nonEmpty(row.keyword_cn_name),
    updateDate: formatWalmartUpdate(row.update),
    weeklyRank: int(row.rank),
    monthlySearchVolume: int(row.search_volume),
    productCount: int(row.product_count),
    // 实测 -1 = 该周期无数据 → schema.money 归一成 null
    firstPageAvgPrice: money(row.search_first_page_avg_price),
    firstPageAvgReviews: num(row.search_first_page_avg_reviews),
    firstPageAvgStar: num(row.search_first_page_avg_star),
    imageCount: Array.isArray(row.images) ? row.images.length : null,
    // 广告侧：walmart 全平台不存在，显式 null（不要用 0 占位）
    cpc: null,
    clickConversionRate: null,
    purchaseCvr: null,
    acosDerived: null,
    raw: row,
    provenance: provenance(tool, {}),
  };
}

export function fromKeywordDetail(raw) {
  const d = raw?.data ?? raw;
  if (!d || !d.keyword) throw new Error('walmart_keyword_detail 响应缺少 data.keyword');
  return {
    platform: 'walmart',
    kind: 'keyword-evidence',
    id: String(d.keyword),
    keywordCnName: d.keyword_cn_name ? String(d.keyword_cn_name) : null,
    updateDate: formatWalmartUpdate(d.update),
    // 需求侧：实测有值
    monthlySearchVolume: int(d.search_volume),
    weeklyRank: int(d.rank),
    productCount: int(d.product_count),
    // 首页竞争：实测有值
    firstPageAvgPrice: money(d.search_first_page_avg_price),
    firstPageAvgReviews: num(d.search_first_page_avg_reviews),
    firstPageAvgStar: num(d.search_first_page_avg_star),
    // 广告侧：不存在，显式 null（不要用 0 占位）
    cpc: null,
    clickConversionRate: null,
    purchaseCvr: null,
    acosDerived: null,
    limitation: KEYWORD_EVIDENCE_LIMITS,
    raw: d,
    provenance: provenance('walmart_keyword_detail', {}),
  };
}

/** 统一取 data 数组；平台用字符串表达"没数据"时抛错，避免下游把空数据当 0 条。 */
function dataRows(raw, tool) {
  if (typeof raw === 'string') {
    if (EMPTY_SENTINEL.test(raw)) {
      throw new Error(`${tool} 返回空数据标记「${raw}」：关键词/参数可能不存在，不能当 0 条结果`);
    }
    throw new Error(`${tool} 返回非数组字符串：${raw.slice(0, 60)}`);
  }
  const rows = raw?.data ?? raw;
  if (!Array.isArray(rows)) throw new Error(`${tool} 的 data 不是数组`);
  return rows;
}

/** 关键词列表（周榜 / 按名搜索 / 扩展词 三个接口共用这个映射） */
export function fromKeywordList(raw, {tool = 'walmart_keyword_list', keyword = null} = {}) {
  const rows = dataRows(raw, tool);
  const keywords = rows.map((r) => fromKeywordRow(r, {tool}));
  return {
    platform: 'walmart',
    kind: 'keyword-list',
    query: keyword == null ? null : String(keyword),
    keywords,
    count: keywords.length,
    noResults: keywords.length === 0,
    limitation: KEYWORD_EVIDENCE_LIMITS,
    raw,
    provenance: provenance(tool, keyword == null ? {} : {keyword}),
  };
}

/**
 * keyword_search_results → 该关键词自然位商品列表（data 是商品行，不是关键词行）。
 * 单条商品的 provenance 覆盖成真实工具名，避免沿用 product_search 的来源标签。
 */
export function fromKeywordSearchResults(raw, {keyword = null} = {}) {
  const tool = 'walmart_keyword_search_results';
  const rows = dataRows(raw, tool);
  const products = rows.map((p) => ({
    ...fromProductSearchItem(p),
    provenance: provenance(tool, keyword == null ? {} : {keyword: String(keyword)}),
  }));
  return {
    platform: 'walmart',
    kind: 'keyword-search-results',
    keyword: keyword == null ? null : String(keyword),
    products,
    count: products.length,
    noResults: products.length === 0,
    provenance: provenance(tool, keyword == null ? {} : {keyword: String(keyword)}),
  };
}

/**
 * "page,row,total" → {page,row,totalRows}；"0,0/0" 表示该词下没有这种曝光 → null。
 * 格式认不出也返回 null：不猜成第 0 页第 0 位。
 */
export function parsePosition(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d+),(\d+)\/(\d+)$/);
  if (!m) return null;
  const page = Number(m[1]);
  const row = Number(m[2]);
  const totalRows = Number(m[3]);
  if (page === 0 || row === 0) return null;
  return {page, row, totalRows, text: s};
}

/** 反向查词：listing → 曝光关键词 + 曝光份额 + 位次 */
export function fromProductTrafficTerms(raw) {
  const tool = 'walmart_product_traffic_terms';
  const rows = dataRows(raw, tool);
  const terms = rows.map((r) => {
    const k = r?.keyword;
    if (!k || k.keyword == null) throw new Error(`${tool} 行缺少 keyword.keyword`);
    return {
      keyword: String(k.keyword),
      keywordCnName: nonEmpty(k.keyword_cn_name),
      updateDate: formatWalmartUpdate(k.update),
      weeklyRank: int(k.rank),
      monthlySearchVolume: int(k.search_volume),
      productCount: int(k.product_count),
      firstPageAvgPrice: money(k.search_first_page_avg_price),
      firstPageAvgReviews: num(k.search_first_page_avg_reviews),
      firstPageAvgStar: num(k.search_first_page_avg_star),
      // doc: "exposure share ... in %" → 已是百分数，用 pctPoints（pct 会把 0.43 放大成 43）
      showSharePct: pctPoints(r.show_share),
      recentlyPosition: parsePosition(r.recently_position),
      organicPosition: parsePosition(r.organic_position),
      adPosition: parsePosition(r.ad_position),
      limitation: KEYWORD_EVIDENCE_LIMITS,
    };
  });
  return {
    platform: 'walmart',
    kind: 'product-traffic-terms',
    terms,
    count: terms.length,
    noResults: terms.length === 0,
    provenance: provenance(tool, {}),
  };
}
