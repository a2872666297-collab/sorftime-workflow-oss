// audit/parse-verify-core.mjs — parse-verify 的纯函数与字段判定（从 audit/parse-verify.mjs 拆出）

/** 原始回包到底有没有数据：字符串式的"No relevant data."算没有 */
export const rawHasData = (raw) => {
  if (raw == null) return false;
  if (typeof raw === 'string') return !looksLikeNoDataText(raw);
  // 只有 doc（字段说明）没有 data：那是空回包，别把说明文本当数据
  if (raw.doc && raw.data === undefined) return false;
  const d = raw.data ?? raw;
  // data 本身是字符串（分析指令类工具：category_voc / product_financial_analysis /
  // global_consumer_preference_analysis 的 data 就是一大段 Markdown 指令）：
  // 以前只认对象和数组，把这三种有内容的回包一律判成"原始没数据"。
  if (typeof d === 'string') {
    return !looksLikeNoDataText(d);
  }
  if (Array.isArray(d)) return d.length > 0;
  if (d && typeof d === 'object') {
    // 有的接口把"没有数据"放在 data 对象里（{code:-1, message:"No data available."}）
    if (/no data available|no reviews found/i.test(String(d.message ?? d.Message ?? ''))) return false;
    return Object.keys(d).length > 0;
  }
  return false;
};

/**
 * 字符串型的"没数据"只能是整句式的短文本；长文本（分析指令 / 文档）里出现"无数据""缺数据"
 * 是正文语义，不是空回包。2026-12-15：global_consumer_preference_analysis 的 57KB 指令里
 * 有"keyword_detail 无数据时"这种话，旧的全串正则把它判成"原始没数据"。
 */
function looksLikeNoDataText(value) {
  const t = String(value ?? '').trim();
  if (!t) return true;
  if (/^an error occurred/i.test(t)) return true;
  if (t.length > 500) return false;
  return /^(no (relevant )?data|no\b.*(data was found|found)|not found|无数据|未返回)/i.test(t);
}

const META_KEYS = new Set([
  'provenance',
  'page',
  'pageCount',
  'site',
  'source',
  'platform',
  'currency',
  'locale',
  'notes',
  'reviewType',
  'meta',
  'caveats',
  'label',
]);
/**
 * 解析结果里有几条记录：先认常见的集合字段，再退到"有任何非元信息的值就算 1 条"。
 * 这条兜底不完美——空对象配一个 totals 也会算 1 条；对不上的工具在 CONTRACTS 里单独给 count。
 */
export function countOf(parsed) {
  if (parsed == null) return 0;
  if (Array.isArray(parsed)) return parsed.length;
  if (typeof parsed !== 'object') return parsed === false || parsed === '' ? 0 : 1;
  // 集合键取最长的一个：一个对象里可能同时有 variants: [] 和 photos: [8 张]，
  // 先认空数组就返回 0，会把"读到了"误判成"读空"（2026-12-07 Walmart 内容接口踩到）
  let best = 0;
  for (const k of [
    'products',
    'rows',
    'items',
    'keywords',
    'sellers',
    'markets',
    'categories',
    'matches',
    'nodes',
    'points',
    'terms',
    'topics',
    'reviews',
    'variants',
    'features',
    'results',
    'entries',
    'hits',
    'answers',
    'questions',
    'posts',
    'videos',
    'authors',
    'shops',
    'brands',
    'offers',
    'photos',
    'attributes',
  ]) {
    if (Array.isArray(parsed[k])) best = Math.max(best, parsed[k].length);
  }
  if (best > 0) return best;
  return Object.entries(parsed).some(
    ([k, v]) => !META_KEYS.has(k) && v != null && v !== '' && !(Array.isArray(v) && !v.length),
  )
    ? 1
    : 0;
}

export const site = (a) => a?.amz_site ?? a?.site ?? 'US';
export const asin = (a) => String(a?.asin ?? a?.product_id ?? '');
export const kw = (a) => a?.keyword ?? null;

/** 测试夹具用的假编号（B0AAAAAAAA、5123483181 这类）：留痕里混进来的不参与核对 */
export const isSyntheticArgs = (a) => {
  const text = JSON.stringify(a ?? {});
  return (
    /"B0([A-Z])\1{7}"/.test(text) ||
    /"B0(AAAA|FFFF|ZZZZ|IIII|HHHH)"/.test(text) ||
    /"(5123483181|601104418958077|0345453743)"/.test(text)
  );
};

const FIRST_KEYS = [
  'products',
  'rows',
  'items',
  'keywords',
  'terms',
  'topics',
  'reviews',
  'variants',
  'campaigns',
  'features',
  'results',
  'entries',
  'sellers',
  'markets',
  'categories',
  'matches',
  'nodes',
  'points',
  'searchVolumeTrend',
  'rankTrend',
  'cpcTrend',
  'posts',
  'videos',
  'authors',
  'shops',
  'brands',
  'offers',
  'tags',
  'hits',
  'answers',
];

/** 取"第一条记录"：数组取第一个；对象里找第一个集合的第一条；都不是就用对象本身 */
export function firstRecord(parsed) {
  if (parsed == null) return null;
  if (Array.isArray(parsed)) return parsed[0] ?? null;
  if (typeof parsed !== 'object') return parsed;
  for (const k of FIRST_KEYS) if (Array.isArray(parsed[k])) return parsed[k][0] ?? null;
  return parsed;
}

export const pickPath = (obj, dotted) => {
  let cur = obj;
  for (const part of String(dotted).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
};
export const present = (v) =>
  v !== null &&
  v !== undefined &&
  v !== '' &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === 'number' && !Number.isFinite(v));

/** 一条记录里有几个"像样的字段"：非元信息、非空；嵌一层对象（demand.monthlySalesVolume 这种）也算 */
export function fieldCountOf(rec) {
  if (rec == null) return 0;
  if (typeof rec !== 'object') return 1;
  let n = 0;
  for (const [k, v] of Object.entries(rec)) {
    if (META_KEYS.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (Object.values(v).some(present)) n += 1;
      continue;
    }
    if (present(v)) n += 1;
  }
  return n;
}
