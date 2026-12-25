// compliance/legal-bucket.mjs — 法律状态统一桶（2026-12-11 审计后新增）
//
// 为什么要有这一层：`patent-legal.mjs` 输出 active/expired/unknown，`ip-check.mjs` 的 judgeRisk
// 只认 blocking/expired/undetermined。两边直接对接时，核出来的 active 永远不算 blocking——
// 关键词专利闸从上线起就是哑的（2026-12-11 审计用 8,100 积分实证：12 次核实、0 次拦截，
// 3 件有效专利从统计里消失）。所以这里集中做一次归一化，**所有模块只认这一套桶**：
//   blocking（有效 / 审中 / 在权）｜expired（过期）｜undetermined（没核到 / 认不出）
//
// 原始状态不丢：调用方对象上的 bucket/normalized/code/note 原样保留，只把判定用的桶换掉。
// 认不出不等于没问题——一律 undetermined，绝不落 blocking 也不落 expired。

export const RISK_BUCKETS = Object.freeze(['blocking', 'expired', 'undetermined']);

const BLOCKING_WORDS = new Set([
  'blocking',
  'active',
  'effective',
  'granted',
  'in-force',
  'in force',
  'enforceable',
  'valid',
  'pending',
  'pct-pending',
  'pct pending',
  '审查中',
  '审中',
  '实审',
  '申请中',
  '有效',
  '维持有效',
  '授权',
  '在权',
  '有效专利',
]);
const EXPIRED_WORDS = new Set([
  'expired',
  'pct-expired',
  'pct expired',
  'lapsed',
  'abandoned',
  'invalid',
  'expir',
  '失效',
  '过期',
  '届满',
  '终止',
  '未缴年费',
]);

/** 数字编码（工具清单）：1 过期 / 2 有效 / 3 审中 / 4 PCT 过期 / 5 PCT 审中 / 6 未确认 */
function bucketOfCode(code) {
  if (code === 1 || code === 4) return 'expired';
  if (code === 2 || code === 3 || code === 5) return 'blocking';
  return 'undetermined';
}

/**
 * 把任意形态的法律状态归一成三个桶之一。
 * 入参可以是：数字编码、字符串、null，或已经归一化过的 `{bucket, normalized, code}` 对象
 * （`patent-legal.mjs` 与 `ip-check.mjs` 两种对象都吃）。
 * @returns {'blocking'|'expired'|'undetermined'}
 */
export function riskBucketOf(legalStatus) {
  if (legalStatus === null || legalStatus === undefined) return 'undetermined';

  if (typeof legalStatus === 'number') return bucketOfCode(legalStatus);

  if (typeof legalStatus === 'string') {
    const s = legalStatus.trim().toLowerCase();
    if (!s) return 'undetermined';
    if (/^-?\d+$/.test(s)) return bucketOfCode(Number(s));
    if (BLOCKING_WORDS.has(s)) return 'blocking';
    if (EXPIRED_WORDS.has(s)) return 'expired';
    return 'undetermined';
  }

  if (typeof legalStatus !== 'object') return 'undetermined';

  const bucket = String(legalStatus.bucket ?? '')
    .trim()
    .toLowerCase();
  if (bucket === 'blocking' || bucket === 'active' || bucket === 'effective') return 'blocking';
  if (bucket === 'expired') return 'expired';

  // bucket 认不出时再看 normalized：patent-legal 把"审中"放进 unknown 桶，
  // 但按文档口径"审中 = 不进候选"，这里按 blocking 算。
  const normalized = String(legalStatus.normalized ?? '')
    .trim()
    .toLowerCase();
  if (normalized) {
    if (BLOCKING_WORDS.has(normalized)) return 'blocking';
    if (EXPIRED_WORDS.has(normalized)) return 'expired';
  }
  return 'undetermined';
}

/**
 * 一组命中按统一桶计数。判定和报告都用这一份，别再各算各的。
 * @param {Array<{legalStatus?:object}>} hits
 * @returns {{total:number, blocking:number, expired:number, undetermined:number}}
 */
export function countRiskBuckets(hits) {
  const list = Array.isArray(hits) ? hits : [];
  const out = {total: list.length, blocking: 0, expired: 0, undetermined: 0};
  for (const h of list) {
    const bucket = riskBucketOf(h?.legalStatus ?? h);
    out[bucket] += 1;
  }
  return out;
}
