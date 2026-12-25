// economics/supply-join/landed.mjs — 到岸成本与头程敏感度（同 supply-join.mjs 原逻辑抽出）
import {estimateLandedCost} from '../../platforms/ali1688/cost.mjs';

export function computeLanded(ctx, quote) {
  const {
    weight,
    itemsPerPackageEarly,
    purchase,
    dimsCm,
    quoteBasis,
    channel,
    quoteCnyPerKg,
    textile,
    duty,
    origin,
    log,
  } = ctx;
  // ---- 4) 到岸成本 ----
  //
  // 口径（很关键）：
  //   亚马逊这个 listing 的**销售单位是整包**（如 6 件套 $26.34），履约费/佣金按包收一次；
  //   而 1688 报的是**单件**价。所以统一到"整包"这个单位上算：
  //     采购 = 单件价 × 每包件数；重量 = 整包重量；售价 = 整包价；履约 = 按整包重量挑档。
  //   两种错法：①整包价对单件成本（毛利虚高 6 倍）②单件价对单件履约（履约重复扣 6 次）。
  const itemsPerPackage = itemsPerPackageEarly;
  // 只有单件重量时，整包重量 = 单件 × 件数（旧代码直接把单件当整包，多件装低算一倍）
  const packageWeightKg =
    weight.packageWeightKg ?? (weight.weightKgPerUnit ? weight.weightKgPerUnit * itemsPerPackage : null);
  const packagesWanted = purchase.packages;

  let landed = null;
  const missing = [];
  if (quote && quote.placeholder !== true && (packageWeightKg || dimsCm)) {
    try {
      landed = estimateLandedCost({
        // 报价是单件价就乘件数；报价本身就是一组价（quoteBasis:'package'）就不再乘
        unitPriceCny: quoteBasis === 'package' ? quote.unitPriceCny : quote.unitPriceCny * itemsPerPackage,
        moq: 1,
        weightKg: packageWeightKg,
        dimsCm,
        quantity: packagesWanted,
        channel,
        quoteCnyPerKg,
        textile,
        priceBasis: quote.priceBasis ?? 'own-offer',
        duty,
        origin,
      });
      log.push({step: 'estimateLandedCost', ok: landed?.ok !== false && Boolean(landed?.landedCostPerUnit)});
    } catch (err) {
      log.push({step: 'estimateLandedCost', ok: false, error: String(err.message ?? err)});
    }
  }
  if (!quote || quote.placeholder === true) missing.push('1688 报价');
  if (!packageWeightKg) missing.push('整包重量');

  // 头程对采购量极敏感（整票最低收费摊到单件），摊开给人看
  const freightSensitivity = [];
  if (quote && quote.placeholder !== true && packageWeightKg) {
    for (const n of [1, 10, 50].filter((v, i, a) => a.indexOf(v) === i)) {
      try {
        const l = estimateLandedCost({
          unitPriceCny: quote.unitPriceCny * itemsPerPackage,
          moq: 1,
          weightKg: packageWeightKg,
          quantity: n,
          channel,
          quoteCnyPerKg,
          textile,
          priceBasis: quote.priceBasis ?? 'own-offer',
        });
        if (l?.ok !== false && l?.landedCostPerUnit) {
          freightSensitivity.push({
            packages: n,
            freightPerPackageUsd: l.freight?.perUnitUsd ?? null,
            landedPerPackageUsd: l.landedCostPerUnit.lowUsd ?? null,
          });
        }
      } catch {
        /* 单点失败不影响主结论 */
      }
    }
  }
  return {landed, missing, freightSensitivity, itemsPerPackage, packageWeightKg, packagesWanted};
}
