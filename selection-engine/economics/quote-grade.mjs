// quote-grade.mjs — 1688 报价 A/B/C/D 分级（2026-12-18 重写）
//
// 价格等级只描述“这条 1688 报价有多可信”，库存状态单独记：
//   A 级｜同款实价：1688 详情阶梯价可用 + 本地筛选判为同类 + 件数/材质匹配通过 + 接口库存 > 0
//   B 级｜参考价：有可用价格但未全部验证——① 详情价但库存未返回/0 或同类判断未完成；② 无详情价，取图搜/词搜过筛同类挂牌价中位（未验证同款）
//   C 级｜匹配不确定：有价但疑似单件/配件（拿货价 < 售价 2%）、件数/材质不符、或过筛挂牌价全被判为 C 级可疑低价；不作采购报价
//   D 级｜没有可用价格
//
// 说明：A 级也只表示接口与规则核到的“同款实价”，不等于实物/授权验证；采购前仍需拿样/问厂。
export const QUOTE_GRADE_LABELS = Object.freeze({
  A: 'A级｜同款实价（详情价+匹配/规格通过+接口有货）',
  B: 'B级｜参考价（未验证同款或库存/规格未全核实）',
  C: 'C级｜匹配不确定（疑似单件/配件或规格不符，不作采购报价）',
  D: 'D级｜没有可用价格',
});

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * @param {object|null} quote joinSupply 的报价对象
 * @param {{retailUnitCny?:number|null, itemsPerPackage?:number, cDropped?:number, detailRejected?:number}} [opts]
 */
export function quoteGradeOf(quote, opts = {}) {
  const {retailUnitCny = null, itemsPerPackage = 1, cDropped = 0, detailRejected = 0} = opts;
  const labelOf = (g) => QUOTE_GRADE_LABELS[g];
  if (!quote || !(num(quote.unitPriceCny) > 0)) {
    if (quote?.placeholder === true) {
      return {
        grade: 'D',
        label: labelOf('D'),
        reasons: [
          '1688 详情返回全零占位（价格/阶梯/库存/起订都未返回）：按 unknown 处理，不是“没有这个货”，也不是 0 元报价',
        ],
      };
    }
    if (cDropped > 0 || detailRejected > 0) {
      return {
        grade: 'C',
        label: labelOf('C'),
        reasons: [
          cDropped > 0 ? `过筛同类挂牌价全部低于售价 2%（疑似单件/配件价）${cDropped} 条` : null,
          detailRejected > 0 ? `详情核规格/材质不符被剔除 ${detailRejected} 条` : null,
        ].filter(Boolean),
      };
    }
    return {grade: 'D', label: labelOf('D'), reasons: ['1688 没有可用报价（详情未返回/过筛无同类/没有价格）']};
  }

  const unit = num(quote.unitPriceCny);
  const n = Math.max(1, Math.floor(Number(itemsPerPackage) || 1));
  const retail = num(retailUnitCny);
  const retailPackage = retail !== null && retail > 0 ? retail * n : null;
  const goodsPackage = unit * n;
  const tooCheap = retailPackage !== null && goodsPackage < retailPackage * 0.02;
  const quoteMismatch = quote.quoteFit?.fit === 'mismatch' || quote.materialFit?.fit === 'mismatch';

  if (tooCheap || quoteMismatch) {
    const reasons = [];
    if (tooCheap)
      reasons.push(`拿货价 ¥${goodsPackage}/包 只有售价 ¥${retailPackage}/包 的 2% 以下：疑似单件/配件报价`);
    if (quoteMismatch) reasons.push('报价件数或材质与商品不一致');
    return {grade: 'C', label: labelOf('C'), reasons};
  }

  if (quote.priceBasis === 'similar-listing') {
    return {
      grade: 'B',
      label: labelOf('B'),
      reasons: ['1688 详情价未拿到；取图搜/词搜过筛同类挂牌价中位（未验证同款）'],
    };
  }

  const sameJudged = Boolean(quote.matchReason);
  const stock = num(quote.stockCount);
  const stockOk = stock !== null && stock > 0;
  if (sameJudged && stockOk) {
    return {grade: 'A', label: labelOf('A'), reasons: ['详情阶梯价可用 + 同类判断通过 + 接口库存 > 0']};
  }
  const reasons = [];
  if (!sameJudged) reasons.push('没有本地同类判断（未验证同款）');
  if (!stockOk) reasons.push(stock === 0 ? '1688 库存显示 0/未提供' : '1688 库存未返回');
  if (num(quote.tierCount) > 0 || num(quote.detailPriceCny) > 0) {
    return {grade: 'B', label: labelOf('B'), reasons};
  }
  return {grade: 'C', label: labelOf('C'), reasons: [...reasons, '没有可用的详情阶梯价']};
}
