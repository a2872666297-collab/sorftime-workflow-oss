// thresholds.mjs — 选品判定线的唯一出处（2026-12-10 立）
//
// 为什么单独一个文件：同一个门槛在两个程序里写法不一样，结论就会互相打脸。
// 2026-12-10 实测到的两处：
//   · 履约费占售价：深挖判定写 30%（《选品判据-中小卖家》硬线），蓝海选品写 25%——
//     同一个品，选品说"过不了"，深挖说"通过"。
//   · 广告费占售价：蓝海写 35% 硬筛，老流程 50% 只提醒，深挖 50% 只报数——
//     三套并存，报告又不写用的哪套，历史结果没法横比。
// 现在统一放这里，程序引用同一处；每份报告必须写出本轮用的是哪套线、版本号多少。
//
// 性质：两条都是**自定线**（不是平台规则），用户随时可用参数改；
// 30% 那条与《选品判据-中小卖家》台账里的硬线取值一致，只是引用同一处，不代表它是行业强制标准。
export const THRESHOLDS_AS_OF = '2026-12-10';

export const SELECTION_LINES = Object.freeze({
  /** 履约费占售价上限（%）：选品与深挖判定同一条 */
  fulfillmentShareMaxPct: 30,
  /** 选品阶段的广告费占售价上限（%）：只有美国站算得出；深挖只报数、不拿它筛 */
  adShareMaxPct: 35,
});

/** 规则版本：改了哪条判定线的取值 / 语义，就 +1，报告里跟着写
 *  bo-3（2026-12-10）：蓝海加了"同款焊死"和"专利在权"两道出钱前的硬闸（线在 programs/blueocean/screening.mjs）
 *  bo-4（2026-12-21）：缺证据不再转人工/停损，写进 A/B/C/D 等级放行；已核实硬失败仍自动淘汰 */
export const RULES_VERSION = 'bo-4';

/**
 * 报告里那行"本轮用的是什么线"的唯一渲染函数。
 * 蓝海画像入口策略会把实际线覆盖成 35% 等值，调用方必须传本轮生效的 gates/policy；
 * 不传才回退到全局默认（深挖/旧调用）。
 */
export function linesSentence({fulfillmentShareMaxPct, adShareMaxPct} = {}) {
  fulfillmentShareMaxPct = fulfillmentShareMaxPct ?? SELECTION_LINES.fulfillmentShareMaxPct;
  adShareMaxPct = adShareMaxPct ?? SELECTION_LINES.adShareMaxPct;
  return `规则版本 ${RULES_VERSION}（${THRESHOLDS_AS_OF}）｜履约费 ≤ ${fulfillmentShareMaxPct}%｜广告费 ≤ ${adShareMaxPct}%（仅美国站）｜两条都是自定线，可用参数改`;
}
