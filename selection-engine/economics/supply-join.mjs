// supply-join.mjs — 把 1688 实测采购成本 + 商品实测重量，接进利润链路（五个平台通用；重量与主图只有亚马逊能从接口拿到）
//
// 为什么需要它：在此之前利润模型缺 cogs / freight / fulfillment，只能停在 partial，
// 净利率全靠 config 假设。本模块补上三个"真实"来源：
//   cogs      ← ali1688_product_request 的 wholesale_price_range（真实阶梯价数组）+ min_order_quantity
//   weightKg  ← amazon_product_content.product_info 的 "Item Weight" ÷ "Number of Items"（真实毛重）
//   freight   ← estimateLandedCost 用上面的重量与阶梯价按物流假设摊到单件
// 其中 cogs 与 weightKg 是平台实测（source:'mcp'），物流单价仍是 config 假设（必须标明）。
//
// 关键实现细节：
//   - product_info / property 是**字符串化的 JSON 数组**，要先 JSON.parse 再两两配对
//   - 1688 的 wholesale_price_range 是**对象数组** [{price:"77",purchase_quantity:"≥1"}]，
//     不是字符串；传成字符串会得到 [object Object]
//   - 1688 不返回重量，所以重量必须来自 Amazon 或显式传入，拿不到就只能 partial

export {
  parseAttrPairs,
  parseWeightKg,
  extractWeightKg,
  pickCandidateOffers,
  purchasePackages,
} from './supply-join/attrs.mjs';
import {prepareSupplyJoin} from './supply-join/prep.mjs';
import {findSupplyQuote} from './supply-join/search.mjs';
import {applyBGradeQuote} from './supply-join/b-grade.mjs';
import {gradeQuote} from './supply-join/grade.mjs';
import {computeLanded} from './supply-join/landed.mjs';
import {computeEconomics} from './supply-join/economics.mjs';
import {buildJoinResult} from './supply-join/result.mjs';

/**
 * 端到端：给一个商品（id / platform / site），拿到实测重量（仅亚马逊）+ 1688 阶梯价 + 到岸成本 + 单件经济。
 *
 * @param {object} opts
 * @param {string} opts.id          商品编号（亚马逊传 asin 也行）
 * @param {string} [opts.platform='amazon']
 * @param {string} [opts.site]
 * @param {string} [opts.imageUrl]   非亚马逊平台：商品主图（1688 以图搜货用）
 * @param {string} [opts.asin]       旧参数名，照认
 * @param {object} [opts.marketRec]  amazon marketRecord（提供退货率、类目均价等）
 * @param {object} [opts.keywordRec] amazon keyword marketRecord（提供 CPC/转化）
 * @param {object} [opts.product]    amazon productRecord（提供真实售价）
 * @param {number} [opts.quantity]   1688 散件数（只决定阶梯价），默认取 1688 MOQ
 * @param {number} [opts.packages]   采购组数（零售单位，整票头程按它分摊）；给了就优先于 quantity 折算
 * @param {string} [opts.channel='海运普船'] 头程渠道（海运快船/海运普船/空派专线/商业快递，见 economics/freight-rates.mjs）
 * @param {number} [opts.quoteCnyPerKg] 货代报价（元/kg），给了就以它为准
 * @param {boolean} [opts.textile] 纺织品（普船参考价加 2 元/kg）
 * @param {number} [opts.weightKg]   显式给定重量（会覆盖 Amazon 属性里的重量）
 * @param {number} [opts.maxOffers=3]
 */
export async function joinSupply(opts = {}) {
  const ctx = await prepareSupplyJoin(opts);
  let quote = await findSupplyQuote(ctx);
  const b = applyBGradeQuote(ctx, quote);
  quote = b.quote;
  const g = gradeQuote(ctx, {quote, bGrade: b.bGrade});
  quote = g.quote;
  const l = computeLanded(ctx, quote);
  const economics = computeEconomics(ctx, {
    quote,
    bGrade: b.bGrade,
    landed: l.landed,
    itemsPerPackage: l.itemsPerPackage,
    packageWeightKg: l.packageWeightKg,
  });
  return buildJoinResult(ctx, {
    quote,
    quoteGrade: g.quoteGrade,
    supplyMatch: g.supplyMatch,
    supplyEstimate: g.supplyEstimate,
    bGrade: b.bGrade,
    bGradeSkipReason: b.bGradeSkipReason,
    landed: l.landed,
    missing: l.missing,
    freightSensitivity: l.freightSensitivity,
    itemsPerPackage: l.itemsPerPackage,
    packageWeightKg: l.packageWeightKg,
    packagesWanted: l.packagesWanted,
    economics,
  });
}
