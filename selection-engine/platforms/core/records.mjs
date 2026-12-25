// records.mjs — 平台回包空值与单对象校验（Shopee / Temu 等共用）
/** 平台回“没数据”的几种说法（空哨兵，不当 0/空数组处理） */
export const EMPTY_SENTINEL = /^(no data available|no relevant data)\.?$/i;

/** 空串 / null / undefined → null，其余转字符串（平台常见“空串代替缺失”） */
export const nonEmpty = (v) => (v == null || String(v).trim() === '' ? null : String(v));

/**
 * 单对象回包校验：data 或裸对象；空哨兵字符串、非对象数组、缺主键都按原有口径抛错。
 * @param {any} raw 原始回包
 * @param {{tool: string, idField: string, invalidHint: string}} opts
 */
export function requireSingleRecord(raw, {tool, idField, invalidHint}) {
  const d = raw?.data ?? raw;
  if (typeof d === 'string') {
    if (EMPTY_SENTINEL.test(d)) throw new Error(`${tool} 返回空数据标记「${d}」：${invalidHint}`);
    throw new Error(`${tool} 返回非预期字符串：${d.slice(0, 60)}`);
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(`${tool} 的 data 不是单个对象`);
  if (d[idField] == null) throw new Error(`${tool} 响应缺 ${idField}`);
  return d;
}

/** 列表回包（data 数组/单对象，或裸字符串空哨兵）→ {ok, items} 或 {ok:false, error}（TikTok 等列表解析共用） */
export function unwrapListResponse(raw) {
  if (typeof raw === 'string') return {ok: false, error: {reason: 'no-data-or-not-enabled', detail: raw.slice(0, 80)}};
  const d = raw?.data;
  const items = Array.isArray(raw) ? raw : Array.isArray(d) ? d : d && typeof d === 'object' ? [d] : null;
  if (!items) return {ok: false, error: {reason: 'unexpected-shape', detail: JSON.stringify(raw ?? null).slice(0, 80)}};
  return {ok: true, items};
}
