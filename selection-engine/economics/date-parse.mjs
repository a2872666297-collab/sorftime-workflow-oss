// date-parse.mjs — 关税/履约费率表日期入参统一解析
/** Date / 可解析字符串或数字 → Date；认不出时回当前时间（沿用原有行为） */
export function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}
