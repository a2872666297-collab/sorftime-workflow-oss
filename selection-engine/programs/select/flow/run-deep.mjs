// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：runDeepStage
import {screenCandidatesPatents} from './screen-patents.mjs';
import {diveMarketPicks} from './deep-econ.mjs';
import {
  releaseDeepStageCeiling,
  buildDeepByMarket,
  fillMissingWeights,
  convertPricesToUsd,
  applyAssumedWeight,
  fillCandidateDetails,
  runImagePatentGate,
} from './run-deep-steps.mjs';

export async function runDeepStage(ctx) {
  const {
    adapter,
    allMarkets,
    caps,
    log,
    markSameOfferCostBasis,
    marketNarrow,
    now,
    productNarrow,
    settings,
    strictTrend,
  } = ctx;

  // 7 深挖：1688 算账 → 销量走势 → 专利 → 对手信号 → 行动/停止条件
  const candidates = [];
  // 算账用到的人工假设计数（放函数作用域：口径段在 deep=0、整段算账没跑时也要读得到，读到的就是 0）
  let assumedWeightUsed = 0;
  // 退货率的行业基准假设实际用上了没有（用了几个类目、哪几个）：报告口径段照实写，不写"默认会估"这种没发生的话
  let benchmarkReturnUsed = 0;
  const benchmarkReturnLabels = new Set();
  // 算账被调用上限掐断时记 {picks}：回答契约要写"深挖开了但账没算成"，不许写成"该跑的都跑了"
  let accountingStopped = null;
  const deepMarkets = allMarkets.filter((m) => m.market?.status === '候选' && m.picks?.length);
  if (settings.deep > 0) {
    releaseDeepStageCeiling(log);
    // 2026-11-30 修：以前是"逐个类目填满再下一个"，结果 15 个深挖全挤在前 3 个类目里
    // （杯垫 6 + 淋浴架 6 + 窗帘杆 3），根本不是精铺——精铺是跨类目各试一个，不把鸡蛋放一个篮子。
    // 现在按轮次取：每个类目先出第 1 个，再出第 2 个……直到凑满 deep 个。
    // 而且要多挖一批：深挖出来的品会被"试水线"刷掉（打不正/算不出），只挖 15 个很可能凑不满 15 个能试的。
    const byMarket = buildDeepByMarket(deepMarkets, settings);
    // 深挖的品可能没走过"单品事实"那一步（每个类目只查前 N 个），没有重量就算不出整包重，
    // 到岸成本一路断 → 毛利算不出 → 分档永远空。这里对缺重量的品各补 1 次详情（2026-12-01）。
    // 这是"数据根本没去取"，不是接口不给——和汇率、退货率那几条不同。
    await fillMissingWeights(byMarket, {adapter, caps, log});
    // 非美元站：售价先折成美元（config.usdOf，2026-12-01 中间价），到岸成本本来就是美元，
    // 折完两边同单位，毛利/首单/回本才谈得上。折不了（币种没进表）就保持缺——不拿 1:1 顶替。
    convertPricesToUsd(byMarket, adapter);
    // 平台不回重量的品（TikTok / Shopee / Temu）：卖家给了 --assume-weight-kg，就拿它当这条链接（一组 / 一包）的发货重量，
    // 头程和履约费才有的算（2026-12-08）。只用在算账上：品级判定那些"重货"线在更早的步骤已经跑完，不受它影响；
    // 候选上的重量字段照旧写 null（那是"实测重量"），用到的品各贴一句。不给就照旧"到岸成本算不出"。
    assumedWeightUsed = applyAssumedWeight(byMarket, settings);
    const dive = await diveMarketPicks({
      ...ctx,
      byMarket,
      candidates,
      accountingStopped,
      benchmarkReturnUsed,
      benchmarkReturnLabels,
      markSameOfferCostBasis,
    });
    accountingStopped = dive.accountingStopped;
    benchmarkReturnUsed = dive.benchmarkReturnUsed;
    await fillCandidateDetails(candidates, {adapter, caps, log, now, strictTrend, productNarrow, marketNarrow});
  }
  // 8.6 专利全量初筛（免费关键词级，2026-11-30 / 2026-12-03 扩展到普通初筛）：
  // 有深挖候选时在此跑（供后面 deepChecks / patentLegal 使用）；没开深挖时留到 picklist 建好后对 picklist 跑，
  // 避免 No.1 这类普通初筛里 0 积分免费专利初筛静默空转。
  let patentScreen = null;
  if (settings.patentScreen === true && candidates.length > 0) {
    patentScreen = await screenCandidatesPatents(candidates, {settings, log});
  }

  // 8.4c 图搜外观专利闸（2026-12-10 用户定调：宁可错杀，不能错放）——只查排最前面的 N 个候选。
  // 一次图搜 450 积分 + 状态核实 150/件，所以默认 3 个、每件核 2 条状态；查出身权命中就直接进双闸的"挂"。
  // 为什么加这道：关键词搜同名不同物（"squeegee" 会带出丝网印刷机的磨刀装置），免费关键词源又只给"命中几条"，
  // 真正的"这个品上架会不会被投诉"只有图搜能给。
  await runImagePatentGate(candidates, {adapter, settings, log});
  return {accountingStopped, assumedWeightUsed, benchmarkReturnLabels, benchmarkReturnUsed, candidates, patentScreen};
}
