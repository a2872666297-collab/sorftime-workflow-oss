// programs/stage/metrics.mjs — 环节判线的共用阈值与取数小工具（从 flow.mjs 拆出，行为不变）

export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** "[\"Color\",\"white\",\"Material\",\"Bamboo\"]" 或数组 → 键值对条数 */
export function pairCount(v) {
  let arr = v;
  if (typeof v === 'string') {
    try {
      arr = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr)) return null;
  return Math.floor(arr.length / 2);
}

/** feature 字段：实测多数 listing 是空对象；有内容时可能是数组或 {bullets:[...]} */
export function bulletCountOf(content) {
  const f = content?.feature;
  if (Array.isArray(f)) return f.length || null;
  if (f && typeof f === 'object') {
    if (Array.isArray(f.bullets)) return f.bullets.length || null;
    const vals = Object.values(f).filter((x) => typeof x === 'string' && x.trim());
    if (vals.length) return vals.length;
    const keys = Object.keys(f).filter((k) => f[k] !== null && f[k] !== undefined && String(f[k]).trim());
    return keys.length || null;
  }
  if (typeof f === 'string' && f.trim()) return 1;
  return null;
}

/** product_traffic_terms 回包 → 规整的曝光词行（按搜索量降序，缺量的排后面）
 *  注意：平台层 fetchTrafficTerms 已经归一化成 {asin, rows, summary}，不是原始 data 数组。
 *  直接按 raw.data 读会得到 0 个词 → 报告写"曝光词 0 个"，其实是读错了层。两种形态都认。 */
export function trafficRows(raw) {
  // 三种形态：原始 data[]、归一化 {rows}（Amazon）、归一化 {terms}（Walmart）
  const list = Array.isArray(raw?.data)
    ? raw.data
    : Array.isArray(raw?.rows)
      ? raw.rows
      : Array.isArray(raw?.terms)
        ? raw.terms
        : Array.isArray(raw)
          ? raw
          : [];
  const seen = new Set();
  const rows = [];
  for (const x of list) {
    const keyword = x?.keyword ? String(x.keyword) : null;
    if (!keyword || seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    const volume = num(x.monthlySearchVolume ?? x.monthly_search_volume);
    const bid = num(x.recommendedBid ?? x.recommended_bid) ?? num(String(x.recommended_bid_range ?? '').split('-')[0]);
    const organic = x.organic ?? x.latest_organic_position ?? null;
    rows.push({
      keyword,
      volume,
      bid,
      organic,
      ad: x.ad ?? x.latest_ad_position ?? null,
      hasAd: Boolean(x.hasAd),
      hasOrganic: Boolean(x.hasOrganic),
    });
  }
  return rows.sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1));
}

/** Walmart 的 attribute 是 [{name, value}]；按名字取某个属性（如 Description） */
export function attrValueOf(content, re) {
  const list = Array.isArray(content?.attributes)
    ? content.attributes
    : Array.isArray(content?.attribute)
      ? content.attribute
      : [];
  const hit = list.find((x) => x && re.test(String(x.name ?? '')));
  return hit ? String(hit.value ?? '') : null;
}

/** 旧名字保留（测试与别处可能引用） */
export const walmartAttrOf = attrValueOf;

/** 关键词是否出现在一段文字里：整串命中，或所有词都命中（顺序不限） */
export function hasKeyword(text, keyword) {
  if (typeof text !== 'string' || !text.trim() || !keyword) return null;
  const t = text.toLowerCase();
  const k = String(keyword).toLowerCase().trim();
  if (!k) return null;
  if (t.includes(k)) return true;
  const words = k.split(/\s+/).filter((w) => w.length > 2);
  if (!words.length) return false;
  return words.every((w) => t.includes(w));
}

/** 五点原文（feature 有内容时才有；多数 listing 该字段是空对象） */
export function bulletTexts(content) {
  const f = content?.feature;
  if (!f) return null;
  if (Array.isArray(f)) return f.map(String);
  if (typeof f === 'object') {
    if (Array.isArray(f.bullets)) return f.bullets.map(String);
    const vals = Object.values(f).filter((x) => typeof x === 'string' && x.trim());
    if (vals.length) return vals;
  }
  return null;
}

/** 上架月数：有 ageMonths 用；没有就用上架日期现算（Temu/Shopee 商品行常只给日期）。now 是起算点（--as-of），不给就是现在 */
export function ageMonthsOf(product, now = Date.now()) {
  const v = num(product?.ageMonths);
  if (v !== null) return v;
  const od = product?.onlineDate;
  if (!od) return null;
  const d = new Date(
    String(od)
      .replace(/[^\d-]/g, '-')
      .replace(/-+$/, '-'),
  );
  if (Number.isNaN(d.getTime())) return null;
  return Math.round(((now - d.getTime()) / 86400000 / 30) * 10) / 10;
}

/** 销量走势：近 3 个月均值 vs 前 3 个月均值，涨跌百分比。点数不足 6 个完整月就是 null（不猜） */
export function growthPctOf(points) {
  const list = (Array.isArray(points) ? points : [])
    .map((x) => ({period: String(x?.period ?? ''), sales: num(x?.sales)}))
    .filter((x) => /^\d{4}-\d{2}$/.test(x.period) && x.sales !== null)
    .sort((a, b) => a.period.localeCompare(b.period));
  if (list.length < 6) return null;
  const last3 = list.slice(-3).map((x) => x.sales);
  const prior3 = list.slice(-6, -3).map((x) => x.sales);
  const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  const now = avg(last3);
  const before = avg(prior3);
  if (before === null || before === 0 || now === null) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

/** 差多少：max 线看超了多少，min 线看差多少（相对阈值） */
export function shortfallOf(line, value) {
  const t = num(line?.value);
  const v = num(value);
  if (t === null || v === null || t === 0) return null;
  if (line.op === 'max') return v > t ? Math.round(((v - t) / t) * 1000) / 1000 : 0;
  if (line.op === 'min') return v < t ? Math.round(((t - v) / t) * 1000) / 1000 : 0;
  return null;
}
