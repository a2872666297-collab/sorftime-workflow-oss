// tasks.patent-utility.mjs — 发明专利/实用新型权利要求的自动第二遍对照（2026-12-21 用户要求，不再等人工）
// 只做文本比对线索，不代替律师意见。模型只能选三档并给理由/置信度，数字与是否淘汰由程序按阈值判。
import {validateById, squeeze, stripIndex} from './tasks-helpers.mjs';

export const PATENT_UTILITY_REVIEW_VERDICTS = Object.freeze(['no_corresponding_features', 'weak', 'strong']);
/** 自动第二遍结论要够确定才算；低于这个置信度仍按未核缺口继续。 */
export const PATENT_UTILITY_AUTO_MIN_CONFIDENCE = 0.75;

const arr = (v, max = 6) =>
  (Array.isArray(v) ? v : [])
    .map((x) => squeeze(x))
    .filter(Boolean)
    .slice(0, max)
    .map((x) => [...x].slice(0, 120).join(''));

export const patentUtilityReviewTask = Object.freeze({
  name: 'patent-utility-review',
  version: 1,
  count: (input) => (Array.isArray(input?.patents) ? input.patents.length : 0),
  build({product, patents}) {
    return [
      {
        role: 'system',
        content:
          '你是自动专利权利要求对照的第二遍复核员。只依据给定的独立权利要求文字与商品证据做技术特征比对，不是法律意见。' +
          '逐条看：strong=商品证据明确具备给出的某一项独立权利要求的全部必要技术特征；' +
          'no_corresponding_features=给出的每一项独立权利要求都至少有一个必要技术特征与商品结构明确不对应（例如权利要求要求螺纹环/对齐标记/密封，商品是普通卡扣盖储物箱）；' +
          'weak=有部分对应但证据不足，不能确认也不能排除必要特征。' +
          '同一专利可能给了多项独立权利要求（用空行分隔）；不要只看第一项。' +
          '不要把“商品标题没写到”直接当成“产品没有”；要看商品属性/描述能确定的整体结构，以及权利要求的技术特征。' +
          'confidence: 0到1的小数；reason: 30字内中文；matching_features/missing_features: 各最多5条短语。只输出JSON。',
      },
      {
        role: 'user',
        content:
          JSON.stringify({product, patents}) +
          '\nSchema: {"items":[{"id":"US...","verdict":"no_corresponding_features|weak|strong","confidence":0.9,"reason":"...","matching_features":["..."],"missing_features":["..."]}]}',
      },
    ];
  },
  validate(output, input) {
    return validateById({
      output,
      outputKey: 'items',
      sources: Array.isArray(input?.patents) ? input.patents : [],
      check: (row) => {
        const verdict = String(row?.verdict ?? '').toLowerCase();
        if (!PATENT_UTILITY_REVIEW_VERDICTS.includes(verdict))
          return {error: `verdict 只能是 ${PATENT_UTILITY_REVIEW_VERDICTS.join(' / ')}`};
        const confidence = typeof row?.confidence === 'string' ? Number(row.confidence) : row?.confidence;
        if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)
          return {error: 'confidence 必须是 0 到 1 的数字'};
        const matchingFeatures = arr(row?.matching_features);
        const missingFeatures = arr(row?.missing_features);
        if (verdict === 'no_corresponding_features' && !missingFeatures.length)
          return {error: 'no_corresponding_features 必须至少列出 1 条对不上的必要技术特征'};
        if (verdict === 'strong' && !matchingFeatures.length)
          return {error: 'strong 必须至少列出 1 条对应的必要技术特征'};
        const reason = squeeze(row?.reason);
        if (!reason || [...reason].length > 80) return {error: 'reason 必须是 1 到 80 字'};
        return {
          value: {
            verdict,
            confidence,
            reason: [...reason].slice(0, 80).join(''),
            matchingFeatures,
            missingFeatures,
            source: 'auto',
          },
        };
      },
      pack: (rows) => ({items: rows.map(stripIndex)}),
    });
  },
});
