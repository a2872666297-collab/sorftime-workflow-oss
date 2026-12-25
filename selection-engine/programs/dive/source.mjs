// source.mjs — 货源检索与比价（1688）：以图搜货或按词搜货 → 逐个取阶梯报价 → 按采购量算单价 → 比价表。
//
// 只做"货源侧"：1688 不给重量，所以这里不算头程、关税、到岸成本（那是单品深挖里 joinSupply 的事）。
// 报价口径：每个 offer 自己的挂牌阶梯价，不等于与你的目标款同款——拿样比对前只能当成本数量级。
import {guardedCall} from '../../platforms/core/budget.mjs';
import {fromImageSearch, fromSimilarProduct} from '../../platforms/ali1688/product.mjs';
import {parseWholesaleTiers, unitPriceAtQty} from '../../platforms/ali1688/price-tiers.mjs';
import {num} from '../../platforms/core/schema.mjs';
// 货源判断（2026-11-27 接）：比价只回答"哪家便宜"，回答不了"便宜那家会不会把你坑死"。
// 规则全部来自卖家语料，见 knowledge/supplier-diligence.mjs 顶部说明。
import {SUPPLIER_CHECKS, sourcingWarnings} from '../../knowledge/supplier-diligence.mjs';

/**
 * @param {object} p
 * @param {string} [p.imageUrl]  以图搜货的图片链接
 * @param {string} [p.keyword]   按词搜货的产品词（中文效果最好）
 * @param {number} [p.page=1]
 * @param {number} [p.maxOffers=6]   最多逐个取几个 offer 的阶梯报价（每个一次调用）
 * @param {number} [p.quantity=150]  按多少件采购来比单价
 * @param {Function} [p.query]      只给测试用：换成不发请求的假调用
 */
export async function sourceSearch({
  imageUrl = null,
  keyword = null,
  page = 1,
  maxOffers = 6,
  quantity = 150,
  scanLimit = 18,
  query = guardedCall,
} = {}) {
  if (!imageUrl && !keyword) throw new Error('货源检索需要图片链接或产品词');
  // 按词搜货只有 ali1688_similar_product 认产品名（参数 search_name）。ali1688_product_search 是"按类目节点 + 条件筛"，
  // 没有关键词参数——2026-11-27 实测把词传给它会被静默忽略，回来的是全站销量最高的胶带和塑料袋。
  const tool = imageUrl ? 'ali1688_product_search_from_image' : 'ali1688_similar_product';
  const raw = await query(tool, imageUrl ? {image_url: imageUrl, page} : {search_name: keyword, page});
  const res = imageUrl ? fromImageSearch(raw, {page}) : fromSimilarProduct(raw, {page});
  const out = {
    imageUrl,
    keyword,
    page,
    quantity,
    source: imageUrl ? 'image' : 'keyword',
    ok: true,
    found: 0,
    offers: [],
    notes: [],
  };
  if (!res.dataAvailable) {
    return {...out, ok: false, notes: [`1688 没返回货源：${res.error?.detail ?? '没数据'}`]};
  }
  out.found = res.products.length;
  // 1688 的搜索结果里混着大量"死链/空壳"：只有标题和图，店铺名、起订量、价格、库存全空。
  // 2026-11-30 实测：按词搜 73–100 条里只有 9–39 条带价，而且相关性最前的前 6 条可能全是空壳。
  // 所以不能只取前 maxOffers 条——要顺着 1688 自己的相关性顺序往后扫，凑够有效报价为止；
  // 扫到 scanLimit 条就停，别为了一个品烧掉几十次详情调用。
  const scanCap = Math.min(res.products.length, Math.max(maxOffers, scanLimit));
  let dead = 0;
  let scanned = 0;
  // 保持 1688 自己的相关性顺序：按"销量"重排会把 ¥0.01/个、起订 1000 的配件顶到最前（2026-11-27 实测搜"布艺收纳篮"回来的是标签和袋子）
  for (const c of res.products) {
    if (out.offers.length >= maxOffers || scanned >= scanCap) break;
    scanned += 1;
    try {
      const detail = await query('ali1688_product_request', {product_id: String(c.id)});
      const d = detail?.data ?? detail ?? {};
      if (typeof d === 'string' || !d.product_id) continue;
      const hasTier = Array.isArray(d.wholesale_price_range) && d.wholesale_price_range.length > 0;
      const hasPrice = hasTier || Number(d.price) > 0;
      const hasMoq = Number(d.min_order_quantity) > 0;
      const hasStore = Boolean(d.store_name);
      if (!hasStore && !hasPrice && !hasMoq) {
        // 死链/空壳：连详情里都没有店铺——不是"面议"，是这条 offer 已经不可用
        dead += 1;
        continue;
      }
      const tiers = parseWholesaleTiers(d.wholesale_price_range, {fallbackMoq: d.min_order_quantity});
      const at = (qty) => unitPriceAtQty(tiers, qty)?.unitPriceCny ?? null;
      out.offers.push({
        id: String(d.product_id),
        title: String(d.title ?? c.title ?? '').slice(0, 80),
        storeName: d.store_name ?? null,
        url: d.url ?? null,
        listedPriceCny: num(d.price),
        moq: tiers.minOrderQty,
        tierCount: tiers.tierCount,
        tiers: tiers.tiers,
        priceAtMoqCny: tiers.minOrderQty ? at(tiers.minOrderQty) : null,
        priceAtQtyCny: at(quantity),
        // 采购量低于起订量时这个价拿不到：如实标出来，不拿起订量价冒充
        belowMoq: tiers.minOrderQty !== null && quantity < tiers.minOrderQty,
        quantity,
        sales30d: num(d.sales_of_30d),
        repurchaseRatePct: num(d.repurchase_rate),
        shippingOrigin: d.shipping_origin ?? null,
        stockCount: num(d.stock_count),
        reviewCount: num(d.review_count),
        serviceScore: num(d.service_score),
      });
    } catch (err) {
      out.notes.push(`offer ${c.id} 的报价没取到：${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
  out.dead = dead;
  out.scanned = scanned;
  if (dead) {
    out.notes.push(
      `1688 列表 ${res.products.length} 条里有 ${dead} 条是死链/空壳（无店铺、无起订量、无价格），已剔除，不进比价表。`,
    );
  }
  if (!out.offers.length) {
    out.notes.push('没有一条有效报价（全是死链或"面议"款）——换词或改图搜重试；"没给价"不等于"免费"。');
  }
  out.offers.sort((a, b) => (a.priceAtQtyCny ?? Infinity) - (b.priceAtQtyCny ?? Infinity));
  out.notes.push(
    '1688 报价是各 offer 自己的挂牌阶梯价，不等于与目标款同款；拿样比对前只能当成本数量级。',
    '这里不含头程、关税、平台费：1688 不给重量，到岸成本要在单品深挖里结合实测重量算。',
  );
  return out;
}

/** 比价表 → Markdown */
export function renderSource(r) {
  const L = [`# 货源检索与比价（1688 ${r.source === 'image' ? '以图搜货' : `按词搜货「${r.keyword}」`}）`, ''];
  if (!r.ok) return L.join('\n') + '\n' + r.notes.map((n) => `- ${n}`).join('\n') + '\n';
  const deadNote = r.dead ? `，其中 ${r.dead} 条是死链/空壳已剔除` : '';
  L.push(
    `搜到 ${r.found} 个货源${deadNote}，逐个取了前 ${r.offers.length} 个的阶梯报价；按采购 ${r.quantity} 件的单价从低到高排。`,
    '',
  );
  L.push('| 单价（元/件，按采购量） | 起订量价 | 阶梯数 | 起订量 | 近 30 天销量 | 复购率% | 发货地 | 店铺 | 标题 |');
  L.push('| ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |');
  for (const o of r.offers) {
    const atQty = o.priceAtQtyCny ?? (o.belowMoq ? `买不到（起订 ${o.moq}）` : '缺');
    L.push(
      `| ${atQty} | ${o.priceAtMoqCny ?? '缺'} | ${o.tierCount ?? '缺'} | ${o.moq ?? '缺'} | ${o.sales30d ?? '缺'} | ${o.repurchaseRatePct ?? '缺'} | ${o.shippingOrigin ?? '—'} | ${o.storeName ?? '—'} | ${o.title.slice(0, 36)} |`,
    );
  }
  L.push('');

  // 这组报价本身要问清什么（2026-11-27 接 knowledge/supplier-diligence.mjs）
  // 只提示价格结构异常，绝不判"这家不行"——判断权在人。
  const priced = (r.offers ?? [])
    .filter((o) => !o.belowMoq)
    .map((o) => ({price: o.priceAtQtyCny ?? o.priceAtMoqCny ?? 0, minOrderQty: o.moq}));
  const warns = sourcingWarnings(priced);
  if (warns.length) {
    L.push('## 这组报价要问清什么', '');
    for (const w of warns) L.push(`- ${w.message}`);
    L.push('');
  }

  // 下单前必须过的几关：只贴高证据级的，一行一条，证据强度必须带上
  const key = SUPPLIER_CHECKS.filter((c) => c.level === 'high');
  if (key.length) {
    L.push('## 下单前必须过的几关（来自卖家语料，非统计结论）', '');
    // 证据只留"谁说的 + 多少赞"：报告里贴全文会重复刷屏（同一条 91★ 会被引好几次）
    const evLabel = (e) => {
      const m = String(e).match(/([^\s（(]{2,10})\s*(\d+)★/);
      return m ? `${m[1]} ${m[2]}★` : String(e).slice(0, 32);
    };
    for (const c of key) {
      L.push(
        `- **${c.title}**：${c.what}` +
          `${c.signals?.length ? `\u3000危险信号：${c.signals.slice(0, 2).join(' / ')}` : ''}` +
          `\u3000_（${evLabel(c.evidence)}）_`,
      );
    }
    L.push('');
  }

  for (const n of r.notes) L.push(`- ${n}`);
  return L.join('\n') + '\n';
}
