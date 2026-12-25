// programs/dive/presenters.mjs — 图找同款/品牌画像的结果整理（从 dive/flow.mjs 拆出，行为不变）
import {imageRivalStructure, sameStyleKind} from '../../audit/same-style.mjs';

/**
 * 图找同款的结果 → 局面（2026-12-09，纯计算）：搜到的相似品全当对手看、本品自己不算；局面那句话和清单里按词找的对手
 * 用的是同一套线（audit/same-style.mjs，自定线），只是证据从"词对口"换成了"看着相似"——是不是同一种货要人看图定。
 * 图搜不回上架日期和月销，"新面孔卖不卖得动"这里盘不了，照实留空。搜到的只有本品自己的，算没出结果。
 */
export function imageRivalOf(res, {selfId = null, asOf = null} = {}) {
  if (!res || !res.ok) return res;
  const structure = imageRivalStructure(
    (res.rows ?? []).map((r) => ({
      asin: r.asin,
      title: r.title,
      brand: r.brand,
      price: r.price,
      reviewCount: r.ratings,
      star: r.star,
      image: r.image,
    })),
    {asOf, excludeId: selfId},
  );
  if (!structure.n)
    return {...res, ok: false, reason: '搜到的只有本品自己，没有别的相似品', structure: null, kind: null};
  return {...res, structure, kind: sameStyleKind(structure)};
}

/**
 * 品牌画像的结果 → 档案要的几样（2026-12-09，纯计算）：名下卖得最好的几个、本品在名下排第几、本品所在的细类它放了几个品。
 * 月销那两列没对上账时（platforms/amazon/cli.mjs 的 BRAND_NUMBER_COLUMNS）头部和排名都不出，只出品数。
 * 本品不在名下（品牌名写法不一样、或是新品）时，排名拿本品自己的月销去比，档案里照实标。
 */
export function brandProfileOf(res, {selfId = null, selfSales = null} = {}) {
  if (!res || !res.ok) return res;
  const products = res.products ?? [];
  const self = selfId ? (products.find((p) => p.asin === String(selfId)) ?? null) : null;
  const hasSales = products.some((p) => p.sales !== null);
  const toNum = (v) => (v === null || v === undefined ? null : Number(v));
  const own = toNum(self?.sales ?? selfSales);
  const nodes = new Set((self?.subCategories ?? []).map((s) => s.nodeId).filter(Boolean));
  const sorted = hasSales ? [...products].sort((a, b) => (b.sales ?? 0) - (a.sales ?? 0)) : [];
  return {
    ...res,
    self,
    top: sorted.filter((p) => (p.sales ?? 0) > 0).slice(0, 5),
    rank:
      hasSales && own !== null && Number.isFinite(own)
        ? {
            position: 1 + products.filter((p) => (p.sales ?? 0) > own).length,
            tied: products.filter((p) => p.sales === own).length,
            of: products.length,
            sales: own,
            listed: Boolean(self),
          }
        : null,
    selfSubCategories: (res.subCategories ?? []).filter((s) => nodes.has(s.nodeId)),
  };
}
