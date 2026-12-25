// numbers.mjs — 回测共用的数值归一：空值不当 0、非数归 null
export const num = (v) => {
  // Number(null) === 0、Number('') === 0：在回测里会让"没设置的门槛"变成 0 门槛、
  // "没采到"变成 0。空值一律先挡在外面（见 knowledge/data-caliber.mjs）。
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export const nonNeg = (v) => {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
};
