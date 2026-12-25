// cost-stack.mjs — 单品深挖的统一档案：把成本、需求、对手、广告四块拼成一份可核对的结论。
//
// 口径示例（洗衣篮，逐项核过源头）：
//   售价 23.96 − 货款 4.72 − 关税 1.27 − 头程 0.53 − 佣金 3.59 − 配送费 6.51 − 退货 1.10 = 毛利 6.24
// 本模块只做汇总与判定：每个数字都带 source/basis，缺的写 unknown，不补 0、不猜。
//
// 判定线（都是我们的经营线，不是平台规则）：
//   - 毛利 ≤ 0 → 不做；
//   - FBA/履约费占售价 >30% → 不做（《选品判据-中小卖家》硬线）；
//   - 月销口径是"本月至今" → 不能当完整月，标待核；
//   - 关税未算 → 标待核（未计 ≠ 免税）。
// 判定线与换算统一在子模块引用：SELECTION_LINES.fulfillmentShareMaxPct 见 cost-stack/dossier.mjs、refx.mjs。

export {buildDossier} from './cost-stack/dossier.mjs';
export {refx} from './cost-stack/refx.mjs';
export {renderDossierMarkdown} from './cost-stack/render.mjs';
export {shopSignalsOf} from './cost-stack/shared.mjs';
