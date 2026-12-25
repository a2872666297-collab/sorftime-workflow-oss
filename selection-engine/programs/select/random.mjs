// random.mjs — 选品方向词/垂类取样的确定性伪随机（同一种子可复现）
/** 字符串种子 → 32 位无符号整数（FNV-1a） */
export function seedNumber(seed) {
  const s = String(seed ?? '1');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32：给定 32 位整数种子，返回 [0,1) 伪随机数发生器 */
export function mulberry32(a) {
  let s = a >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 同一种子的随机数发生器（seedNumber + mulberry32） */
export function seeded(seed) {
  return mulberry32(seedNumber(seed));
}
