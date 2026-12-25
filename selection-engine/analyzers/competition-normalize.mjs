// competition-normalize.mjs — 阶段 3 类目竞争结构的数据清洗与统计小工具（纯函数，0 接口调用）
export const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

export const nonNeg = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export const posNum = (v) => {
  const n = nonNeg(v);
  return n !== null && n > 0 ? n : null;
};

export function shiftMonth(curMonth, delta) {
  const y = Number(curMonth.slice(0, 4));
  const m = Number(curMonth.slice(5, 7));
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}`;
}

/** 严格校验并规范化上架日期 → 'YYYY-MM-DD' 或 null（2026-02-30 这种假日期判 null） */
function normDate(v) {
  const m = String(v ?? '')
    .trim()
    .match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const maxD = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > maxD) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function monthOfAsOf(asOf) {
  if (asOf instanceof Date && !Number.isNaN(asOf.getTime())) {
    return `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, '0')}`;
  }
  const s = String(asOf ?? '');
  const m = s.match(/^(\d{4})-(\d{2})/);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${m[2]}` : null;
}

export function median(vals) {
  const xs = vals.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function quantileSorted(sortedAsc, q) {
  if (!sortedAsc.length) return null;
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const val = sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
  return Math.round(val * 100) / 100;
}

/** 统一 category_products 原始行（或带 raw 的映射行）字段；-1/-9999 哨兵、负值、非正价格一律转 null */
export function normalizeCategoryRows(rows = []) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const raw = r.raw && typeof r.raw === 'object' ? r.raw : r;
    const buyboxSeller = raw.buybox_seller ?? r.buyboxSeller ?? null;
    const bc = raw.buybox_seller_country ?? raw.seller_country ?? null;
    const buyboxCountry = bc && /^[A-Za-z]{2}$/.test(String(bc).trim()) ? String(bc).trim().toUpperCase() : null;
    const sellerFlag = typeof raw.is_chinese_seller === 'boolean' ? raw.is_chinese_seller : null;
    out.push({
      asin: raw.asin ? String(raw.asin) : r.id ? String(r.id) : null,
      brand: typeof raw.brand === 'string' && raw.brand.trim() ? raw.brand.trim() : null,
      price: posNum(raw.price ?? r.price),
      sales: nonNeg(raw.monthly_sales_volume ?? r.salesMonthly),
      reviews: nonNeg(raw.rating_count ?? r.reviewCount),
      onlineDate: normDate(raw.online_date ?? r.onlineDate),
      buyboxSeller: buyboxSeller ? String(buyboxSeller) : null,
      amazonOwned: typeof buyboxSeller === 'string' && buyboxSeller.trim().toLowerCase() === 'amazon',
      chineseSeller: sellerFlag === true || buyboxCountry === 'CN',
      sellerKnown: sellerFlag !== null || buyboxCountry !== null,
    });
  }
  return out;
}

/** 新进入者窗口统计：分母 = 有效上架日期（且不晚于观察月）的商品子集，baseCount=0 时全写 null 不补 0 */
export function buildNewWindow(curMonth, monthSpan, dateKnownRows) {
  const startMonth = shiftMonth(curMonth, -(monthSpan - 1));
  const sel = dateKnownRows.filter((r) => r.period >= startMonth && r.period <= curMonth);
  const baseCount = dateKnownRows.length;
  const baseSales = round1(dateKnownRows.reduce((s, r) => s + (r.sales ?? 0), 0));
  const sumSel = round1(sel.reduce((s, r) => s + (r.sales ?? 0), 0));
  if (!baseCount) {
    return {
      windowMonths: monthSpan,
      startMonth,
      endMonth: curMonth,
      count: null,
      countSharePct: null,
      salesSharePct: null,
      baseCount: 0,
      baseSales: 0,
    };
  }
  return {
    windowMonths: monthSpan,
    startMonth,
    endMonth: curMonth,
    count: sel.length,
    countSharePct: round1((sel.length / baseCount) * 100),
    salesSharePct: baseSales > 0 ? round1((sumSel / baseSales) * 100) : null,
    baseCount,
    baseSales,
  };
}
