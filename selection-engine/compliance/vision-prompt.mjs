// vision-prompt.mjs — 外观专利图搜后的看图包统一指令（图搜桥接脚本与运行期看图回填共用）
// 只要求模型按图片判 A/B/C 或 unknown，并写进同目录 <ASIN>.result.json；不是法律意见。
export const APPEARANCE_VISION_INSTRUCTIONS = Object.freeze([
  '逐张看：第一张商品主图，第二张起是各件外观专利附图。',
  '对每件专利判 A/B/C：A=高度相似；B=有相近之处但实质差异；C=不是同一个外观（错配）。',
  '只按图片判，不要用标题、品牌或相似度分数。拿不准填 unknown。',
  '把结果写到同目录 <ASIN>.result.json：{"asin":"...","results":[{"no":"...","verdict":"C","confidence":0.8,"notes":"..."}]}',
]);
