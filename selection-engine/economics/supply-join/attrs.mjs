// economics/supply-join/attrs.mjs — 属性/重量解析与采购口径换算（从 supply-join.mjs 拆出，行为不变）
import {num} from '../../platforms/core/schema.mjs';
import {itemsPerPackageFrom} from '../pack-unit.mjs';

/** product_info / property 可能是字符串化 JSON 数组，也可能是真数组 → 统一成 [{name,value}] */
export function parseAttrPairs(raw) {
  let arr = raw;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (let i = 0; i + 1 < arr.length; i += 2) {
    if (arr[i] === null || arr[i] === undefined) continue;
    out.push({name: String(arr[i]).trim(), value: String(arr[i + 1] ?? '').trim()});
  }
  return out;
}

const WEIGHT_RE = /(-?[\d.]+)\s*(kg|kilograms?|g|grams?|lbs?|pounds?|oz|ounces?)\b/i;

/** 把 "3.21 kg" / "1.2 pounds" 解析成 kg */
export function parseWeightKg(text) {
  const m = String(text ?? '').match(WEIGHT_RE);
  if (!m) return null;
  const v = num(m[1]);
  if (v === null || v <= 0) return null;
  const unit = m[2].toLowerCase();
  if (unit.startsWith('kg') || unit.startsWith('kilogram')) return v;
  if (unit === 'g' || unit.startsWith('gram')) return v / 1000;
  if (unit.startsWith('lb') || unit.startsWith('pound')) return v * 0.45359237;
  if (unit === 'oz' || unit.startsWith('ounce')) return v * 0.028349523125;
  return null;
}

/**
 * 从 amazon_product_content 抽单件重量。
 * Item Weight 常是整包重量（如 6 件套共 3.21kg），必须除以 Number of Items。
 * @returns {{weightKgPerUnit:number|null, packageWeightKg:number|null, itemCount:number|null, rawText:string|null, basis:string}}
 */
export function extractWeightKg(contentRaw) {
  const d = contentRaw?.data ?? contentRaw ?? {};
  const pairs = [...parseAttrPairs(d.product_info), ...parseAttrPairs(d.property)];
  const find = (re) => pairs.find((p) => re.test(p.name));
  const w = find(/^(item\s*weight|product\s*weight|shipping\s*weight)$/i) ?? find(/weight/i);
  // 件数用统一口径：Number of Items / Pieces / Unit Count / Package Quantity 都认（旧代码漏了 Pieces）
  const count = itemsPerPackageFrom({attributes: pairs});
  const itemCount = count.source === 'assumed' ? null : count.itemsPerPackage;

  const packageWeightKg = w ? parseWeightKg(w.value) : null;
  const perUnit =
    packageWeightKg !== null && itemCount !== null && itemCount > 0
      ? Math.round((packageWeightKg / itemCount) * 10000) / 10000
      : packageWeightKg;

  return {
    weightKgPerUnit: perUnit,
    packageWeightKg,
    itemCount,
    itemCountSource: count.source,
    itemCountBasis: count.basis,
    itemCountWarnings: count.warnings,
    rawText: w ? `${w.name} = ${w.value}` : null,
    basis:
      packageWeightKg === null
        ? '未在商品属性里找到重量'
        : itemCount > 1
          ? `整包 ${packageWeightKg}kg ÷ ${itemCount} 件（${count.basis}）`
          : '整包重量即单件重量',
  };
}

/**
 * 从 1688 图搜原始响应里挑值得进一步查报价的 offer。
 * 说明：这里刻意用原始 data 而不是适配器归一化后的 productRecord，
 * 因为归一化记录里 minOrderQty/supplier 可能是 null（实测如此），而原始字段是齐的。
 */
export function pickCandidateOffers(searchRaw, {limit = 3} = {}) {
  const list = Array.isArray(searchRaw?.data) ? searchRaw.data : Array.isArray(searchRaw) ? searchRaw : [];
  return (
    list
      .filter((it) => it && it.product_id)
      .map((it) => ({
        productId: String(it.product_id),
        title: String(it.title ?? '').slice(0, 60),
        url: it.url ?? null,
        photo: it.photo ?? null,
        storeName: it.store_name ?? null,
        listedPrice: num(it.price),
        monthlySales: num(it.sales_of_30d),
        moq: num(it.min_order_quantity),
      }))
      // price=0 表示没采到，不是免费（实测相似品 17/20 条 price=0）；优先销量高的货源，销量相同时有挂牌价的排前面（避开 0 价空壳）
      .sort(
        (a, b) =>
          (b.monthlySales ?? 0) - (a.monthlySales ?? 0) || (b.listedPrice > 0 ? 1 : 0) - (a.listedPrice > 0 ? 1 : 0),
      )
      .slice(0, limit)
  );
}

/**
 * 采购口径换算（2026-12-03）：把"买多少"拆成两个口径，别再混成一个数。
 *
 * - `quantity` 是 1688 **散件数**，只决定走哪一档阶梯价；
 * - `packages` 是**采购组数**（零售单位），整票最低运费按它分摊，首单占用也认它。
 *
 * 由来：一组 31 件的钩针套装，`--qty=150` 被折成 floor(150/31)=4 组，
 * ¥470 整票最低运费全压在 4 组上，单件头程算出 $16（真实买 50 组时 $1.3），
 * 毛利直接由正转负、把品误判成不能做。多件装商品都会踩这一条。
 *
 * @param {{quantity?: number|null, packages?: number|null, itemsPerPackage?: number}} p
 * @returns {{packages:number, basis:string, quoteQty:number|null, itemsPerPackage:number}}
 *   quoteQty 非空表示"阶梯价改按 组数×每包件数（散件）查"；为空时沿用调用方给的 quantity。
 */
export function purchasePackages({quantity = null, packages = null, itemsPerPackage = 1} = {}) {
  const per = Number(itemsPerPackage) > 0 ? Math.floor(Number(itemsPerPackage)) : 1;
  const explicit = Number(packages);
  if (Number.isFinite(explicit) && explicit > 0) {
    const n = Math.max(1, Math.floor(explicit));
    return {packages: n, basis: '采购组数（显式给出）', quoteQty: n * per, itemsPerPackage: per};
  }
  const q = Number(quantity);
  const fallback = Number.isFinite(q) && q > 0 ? q : per;
  return {
    packages: Math.max(1, Math.floor(fallback / per)),
    basis: 'qty ÷ 每包件数',
    quoteQty: null,
    itemsPerPackage: per,
  };
}
