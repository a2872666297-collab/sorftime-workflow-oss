// programs/select/one-page.mjs — 一页结论版
//
// 完整报告太长（上千行），这一页只给结论。
// 这一页只回答四件事：**这周做什么（上新/加注/砍）→ 最值得看的三个品 → 每个品的退出线 → 花了多少、什么时候过期**。
// 口径纪律：只搬报告里已经算好的数，不在这里重算、不加新判断；缺数据就写"缺"。
// 方案卡汇总（2026-12-01）：这一页只放"四种选品策略各能做几个"，数据支撑在完整报告的「方案卡」段。
// "只提醒"的标签（大词广告打不动 / 配送费偏贵 / 比同类贵）：只是提醒，不改判定；和品级 notes、完整报告共用同一句
export {patentHitNote, patentRiskSplit} from './one-page-common.mjs';
import {onePageContext} from './one-page-context.mjs';
import {renderOnePageIntro} from './one-page-intro.mjs';
import {renderOnePageProducts} from './one-page-products.mjs';
import {renderOnePageFooter} from './one-page-footer.mjs';

/**
 * @param {object} o
 * @param {object} o.report select.json 的内容（summary / vertical / trialPlan / candidates / limitations）
 * @param {object} [o.stats] budget.mjs 的 stats()（calls / failed）
 * @param {string} [o.day]
 * @param {number} [o.creditsEstimate] 本次按调用数估算的积分（不传就不写）
 * @returns {string} markdown
 */
export function buildOnePage({report = {}, stats = {}, day = null, creditsEstimate = null} = {}) {
  const ctx = onePageContext({report, stats, day, creditsEstimate});

  const L = [];
  const push = (...xs) => L.push(...xs);
  renderOnePageIntro(ctx, push);
  renderOnePageProducts(ctx, push);
  renderOnePageFooter(ctx, push);

  return L.join('\n');
}
