// programs/blueocean/funnel.mjs — 这一轮的漏斗计数与文案（2026-12-11 审计后补）
//
// 审计发现：日志里的"过品级 N 条"统计的是 `kept`＝候选数，报告又写"没有品同时满足品级线"，
// 读的人会以为 1,915 行全被品级线筛死。真实链路是：
//   榜上行 → 过品级线（gateProduct）→ 进深检查（反查/详情/走势）→ 专利闸 → 候选
// 这里把每一步单独计数、单独措辞，纯函数，方便离线测试。

/**
 * @param {{rows?:number, gatePassed?:number, deepChecked?:number, taboo?:number,
 *          welded?:number, keywordBlocked?:number, imageChecked?:number, imagePaused?:number,
 *          imageGraded?:number, released?:number, cheapDrops?:number, skipped?:number}} input
 */
export function funnelCounts({
  rows = 0,
  gatePassed = 0,
  deepChecked = 0,
  taboo = 0,
  welded = 0,
  keywordBlocked = 0,
  imageChecked = 0,
  imagePaused = 0,
  imageGraded = 0,
  released = 0,
  cheapDrops: inheritedCheapDrops = null,
  skipped: inheritedSkipped = null,
} = {}) {
  const cheapDrops = inheritedCheapDrops ?? taboo + welded;
  // 过了品级线、但因为"每类目 8 个贵检查 / 出满 want 就停手"没轮到的
  const skipped = inheritedSkipped ?? Math.max(0, gatePassed - deepChecked - cheapDrops);
  return {
    rows,
    gatePassed,
    deepChecked,
    cheapDrops,
    skipped,
    keywordBlocked,
    imageChecked,
    imagePaused,
    imageGraded,
    released,
  };
}

/** 漏斗表（Markdown 行）：报告里固定出一块，数字全部来自本轮计数 */
export function funnelLines(c) {
  return [
    '| 阶段 | 数量 | 说明 |',
    '| --- | ---: | --- |',
    `| 过闸类目里的榜上行 | ${c.rows} | 只算过了类目闸的类目 |`,
    `| 过品级线 | ${c.gatePassed} | 价/月销/评论/评分/上架/大牌/节日都过 |`,
    `| 便宜闸淘汰 | ${c.cheapDrops ?? 0} | 过了品级线，被同款/有效报价/经济预检等便宜闸拦下 |`,
    `| 进了深检查 | ${c.deepChecked} | 反查词 + 详情 + 单品走势（每品约 3 次调用） |`,
    `| 被关键词专利拦 | ${c.keywordBlocked} | 只认强相关命中在权 |`,
    ...(c.imagePaused > 0
      ? [`| 被外观图搜暂停（旧流程） | ${c.imagePaused} | 旧数据兼容：新流程有在权命中不再直接暂停 |`]
      : []),
    `| 外观风险结论/未核完按等级继续 | ${c.imageGraded ?? 0} | 查了 ${c.imageChecked} 个；A/B/C 风险是结论另列，真正没核完才记证据缺口，不转人工、不暂停 |`,
    `| 最终放行 | ${c.released} | 过了这些闸也不等于"值得做" |`,
    `| 过了品级线没轮到深检查 | ${c.skipped} | 每类目 8 个贵检查上限 + 出满 want 就停手 |`,
  ];
}

/** 0 候选时的一句话：分开写"过品级线"和"被哪道闸拦"，不再笼统说"没有品满足品级线" */
export function emptyCandidateLines(c) {
  if (c.released > 0) return [];
  const imageNote =
    (c.imageGraded ?? 0) > 0 ? `${c.imageGraded} 个外观风险/缺口按等级继续，` : `${c.imagePaused} 个被外观专利暂停、`;
  return [
    `这一轮最终 0 个候选：过品级线 ${c.gatePassed} 个，其中 ${imageNote}` +
      `${c.keywordBlocked} 个被关键词专利拦、${c.cheapDrops} 个被禁忌/同款拦、` +
      `${c.skipped} 个没轮到深检查；其余进了深检查、被运费/广告/季节等拦下。`,
  ];
}
