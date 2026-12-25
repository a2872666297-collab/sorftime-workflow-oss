// rules-common.mjs — 字段覆盖规则记录的统一形状（rules-data/domain/extra 共用）
export const R = (id, match, tags, evidenceTokens, note, evidenceAreas = null) => ({
  id,
  match,
  tags,
  evidenceTokens,
  note,
  evidenceAreas,
});
