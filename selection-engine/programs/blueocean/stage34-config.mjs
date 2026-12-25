// stage34-config.mjs — blueocean 主流程接入阶段 3/4 的开关与默认值（纯函数，可传自定义 argv 测试）
//
// 默认值（2026-12-23 用户确认接进主流程）：
//   · 阶段 3 类目竞争结构：默认开，最多取 8 个不同类目（按 nodeId 去重，10 积分/类目；--no-competition-structure 关）；
//     >3000 爆款标签候选所在类目优先安排，拿到真实低评论份额/品牌份额/集中度回应，不再只写一句提示文字。
//   · 阶段 4 入围口碑补充：默认开，只对最终 picks 前 3 名查差评页（25 积分）+ 客户之声（1 积分，若未被 --buyer-voice 查过），
//     约 26 积分/候选；默认不查卖点分布（--voice-features 开，5 积分/词）；
//     默认不建买家问答 QA（--voice-qa 显式开，且复用已有任务不重复建任务）。
//   · 以上全部为参考信号/风险标签，不进硬门、不删候选；受 --credit-budget 与 --max 调用余量约束，不够就跳过并写明原因。

const readRaw = (argv, name) => {
  const hit = (argv ?? []).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.split('=').slice(1).join('=') : '';
};
const isOn = (argv, name) => {
  const v = readRaw(argv, name);
  if (v === null) return false;
  return ['1', 'true', 'yes', 'y', 'on', ''].includes(String(v).toLowerCase());
};
const isOff = (argv, name, negName) => {
  if (readRaw(argv, negName) !== null && isOn(argv, negName)) return true;
  const v = readRaw(argv, name);
  if (v === null) return false;
  return ['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
};
const intIn = (argv, name, dflt, min, max) => {
  const v = readRaw(argv, name);
  if (v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

export const STAGE34_DEFAULTS = Object.freeze({
  competitionMaxCats: 8, // 自定预算线：单轮最多为 8 个不同类目拉 category_products（8×10=80 积分封顶，去重后只少不多）
  voiceTop: 3, // 默认只对最终前 3 名补口碑（差评页 25 + 客户之声 1 ≈ 26 积分/候选）
  voiceFeatures: false, // 卖点分布 5 积分/词，默认不自动查（--voice-features 开）
  voiceQa: false, // QA 建任务实测约 5 积分/个但采集常超 10–30 分钟，默认不自动建（--voice-qa 开）
  voiceQaPolls: 10, // 显式开 QA 时默认最多轮询 10 轮（约 5 分钟）就收尾标 pending，不拖死主流程
  voiceQaPollMs: 30000,
  reviewsUnitCredits: 25, // 2026-12-23 实测 product_reviews 单价
  customersSayUnitCredits: 1, // 2026-12-23 实测 product_customers_say 单价
  featuresUnitCredits: 5, // 2026-12-23 实测 similar_product_feature 单价
  categoryProductsUnitCredits: 10, // 2026-12-23 实测 category_products 单价
  qaSubmitUnitCredits: 5, // 2026-12-23 实测 QA 新建任务后台扣费约 5 积分/个（复用已有任务 0）
});

export function resolveStage34Config(argv = process.argv) {
  const av = Array.isArray(argv) ? argv : [];
  const competitionEnabled = !isOff(av, 'competition-structure', 'no-competition-structure');
  const voiceEnabled = !isOff(av, 'voice-pack', 'no-voice-pack');
  return {
    competitionEnabled,
    competitionMaxCats: competitionEnabled
      ? intIn(av, 'competition-max-cats', STAGE34_DEFAULTS.competitionMaxCats, 0, 50)
      : 0,
    voiceEnabled,
    voiceTop: voiceEnabled ? intIn(av, 'voice-top', STAGE34_DEFAULTS.voiceTop, 0, 20) : 0,
    voiceFeatures: isOn(av, 'voice-features'),
    voiceQa: isOn(av, 'voice-qa'),
    voiceQaPolls: intIn(av, 'voice-qa-polls', STAGE34_DEFAULTS.voiceQaPolls, 1, 40),
    voiceQaPollMs: intIn(av, 'voice-qa-poll-ms', STAGE34_DEFAULTS.voiceQaPollMs, 1000, 120000),
    lines: {},
  };
}

/** 挂接给 ctx 用的阈值线（把本轮实际生效的 MARKET_SIGNAL_LINES / TOP3_MAX / HEADROOM_MIN 映射成参考分线） */
export function stage34ScoreLines(ctx = {}) {
  const ml = ctx.MARKET_LINES ?? ctx.MARKET_SIGNAL_LINES ?? {};
  const out = {};
  if (Number.isFinite(Number(ml.top3BrandMaxPct))) out.top3BrandMaxPct = Number(ml.top3BrandMaxPct);
  if (Number.isFinite(Number(ml.amazonOwnedMaxPct))) out.amazonOwnedMaxPct = Number(ml.amazonOwnedMaxPct);
  if (Number.isFinite(Number(ml.newProductMinPct))) out.newProductMinPct = Number(ml.newProductMinPct);
  if (Number.isFinite(Number(ctx.TOP3_MAX))) out.top3MaxPct = Number(ctx.TOP3_MAX);
  if (Number.isFinite(Number(ctx.HEADROOM_MIN))) out.headroomMinPct = Number(ctx.HEADROOM_MIN);
  return out;
}
