// economics/supply-join/prep.mjs — joinSupply 的参数解构、内容/重量/主图准备与初始状态
import {guardedCall} from '../../platforms/core/budget.mjs';
import {num} from '../../platforms/core/schema.mjs';
import {runTask} from '../../local/tasks.mjs';
import {extractWeightKg, purchasePackages} from './attrs.mjs';

export async function prepareSupplyJoin(opts = {}) {
  const {
    id = null,
    asin = null,
    platform = 'amazon',
    site = null,
    imageUrl: optsImageUrl = null,
    marketRec = null,
    keywordRec = null,
    product = null,
    channel = '海运普船',
    quoteCnyPerKg = null,
    textile = false,
    maxOffers = 3,
    dimsCm = null,
    itemsPerPackage: explicitItemsPerPackage = null,
    quoteBasis = 'piece',
    duty = null,
    origin = 'CN',
    // 2026-12-01：退货率可以人工给（沃尔玛/Temu/TikTok/Shopee 都不给），但必须带来源说明
    returnRate = null,
    returnRateSource = null,
    // 2026-12-03：开启本地模型时，先用 supply-query 把英文标题转成 1–2 个地道 1688 中文搜词，
    // 再用 supply-screen 在调 ali1688_product_request 查报价之前整批踢掉不同品类/材质的假低价（全不符则宁缺毋假）。
    useLocal = false,
    runLocal = runTask,
    log: logFn = null,
  } = opts;
  // id 是跨平台的商品编号（亚马逊是 ASIN）；老调用方传 asin 照认
  const productId = String(id ?? asin ?? '');
  if (!productId) throw new Error('joinSupply 需要 id（亚马逊是 asin）');
  const isAmazon = platform === 'amazon';
  const log = [];
  // 非美元站点：1688 是人民币报价、售价是站点币种，到岸成本只算到美元。
  // 2026-12-01：两条修——① 以前 `|| !marketRec?.currency` 会把"没带币种"当美元（fail-open）；
  // ② 现在不靠类目记录带币种，而是调用方把售价折成美元后显式传 priceUsd（见 config.usdOf）。
  const econPriceUsd = product?.priceUsd ?? null;
  const currencyOk = isAmazon || econPriceUsd !== null || marketRec?.currency === 'USD';
  const productForEcon = econPriceUsd !== null ? {...product, price: econPriceUsd} : product;
  if (!currencyOk) log.push({step: 'economics', ok: false, error: '非美元站点：售价与到岸成本币种不同，毛利未计算'});

  // ---- 1) Amazon 内容：主图 + 重量 + 件数 ----
  // 调用方这一轮已经取过 Listing 内容（深挖的扇出组 A 里取过一次）就直接用：2026-12-08 真跑发现
  // 同一份 product_content 一次深挖里取了两遍（档案里一遍、这里一遍），每次多花 1 次调用。
  // 取过的可能是原始回包（带 data）或映射后的记录（统一字段 + 原始字段），两种都认。
  let content = opts.content ?? null;
  let weight = {
    weightKgPerUnit: num(opts.weightKg),
    basis: '调用方显式传入',
    // product_detail 的 weight_g 是该 listing 的发货重量（整包口径），先当整包用；内容属性有重量再覆盖
    packageWeightKg: num(opts.weightKg),
    itemCount: num(explicitItemsPerPackage),
    itemCountSource: explicitItemsPerPackage ? 'explicit' : null,
    itemCountBasis: explicitItemsPerPackage ? '调用方指定' : null,
    itemCountWarnings: [],
    rawText: null,
  };
  // 非亚马逊平台：主图由适配器从商品行里取（各平台 photo 字段形态不同），重量接口不给（拿不到就缺着）
  let imageUrl = isAmazon ? null : optsImageUrl;
  let imageCandidates = imageUrl ? [imageUrl] : [];
  if (isAmazon && content === null)
    try {
      // 走 guardedCall（以前是裸调，不计进调用上限、不进调用台账）；站点没给按美国站
      content = await guardedCall('product_content', {asin: productId, amz_site: site ?? 'US'});
      log.push({step: 'amazon.product_content', ok: true});
    } catch (err) {
      log.push({step: 'amazon.product_content', ok: false, error: String(err.message ?? err)});
    }
  if (isAmazon && content !== null) {
    const cd = content.data ?? content;
    imageUrl = Array.isArray(cd?.main_image) ? (cd.main_image[0] ?? null) : (cd?.main_image ?? null);
    // 2026-12-10 补：图搜不能只拿主图。实测刺绣收纳包主图只搜回 1 条、还是个"暂无相关数据"的死链，
    // 结果账卡在"缺拿货价"。product_content 的 main_image 常是数组（整组图），把后面的也留着轮着搜。
    const more = Array.isArray(cd?.main_image) ? cd.main_image : [];
    imageCandidates = [...new Set([imageUrl, ...more].filter((u) => typeof u === 'string' && u))].slice(0, 3);
    const w = extractWeightKg(content);
    if (weight.weightKgPerUnit === null) {
      weight = {...w, basis: `${w.basis}（source: mcp）`};
    } else {
      // 重量调用方给了，件数仍要从属性里取——"一组几件"不能默认 1
      weight = {
        ...weight,
        itemCount: weight.itemCount ?? w.itemCount,
        itemCountSource: weight.itemCountSource ?? w.itemCountSource,
        itemCountBasis: weight.itemCountBasis ?? w.itemCountBasis,
        itemCountWarnings: weight.itemCountWarnings,
      };
    }
  }

  // 采购口径（2026-12-03）：--qty 是 1688 **散件数**，只决定阶梯价；整票最低运费要按**采购组数**分摊。
  // 老写法拿 floor(qty ÷ 每包件数) 当组数：一组 31 件的钩针套装，150 散件折成 4 组，
  // ¥470 最低运费全压在 4 组上，单件头程被判 $16（实际买 50 组是 $1.3），直接把品误判成亏本。
  const itemsPerPackageEarly = weight.itemCount && weight.itemCount > 1 ? weight.itemCount : 1;
  const purchase = purchasePackages({
    quantity: num(opts.quantity),
    packages: opts.packages,
    itemsPerPackage: itemsPerPackageEarly,
  });

  // ---- 2) 1688 找货：先图搜；图搜全是死链/空壳就换产品标题按词再搜一次 ----
  // 2026-11-30：1688 列表里混着大量"只有标题和图、店铺/起订量/价格全空"的死链，
  // 只取前 3 条很容易全撞上空壳（实测竹制餐具盒 20 条里 13 条是空壳）。
  // 所以候选池放大到 detailCap 条，逐条查详情直到拿到第一条有效阶梯价为止。
  const detailCap = Math.max(maxOffers, 10);
  // 2026-11-30 补：采购量低于起订量时拿不到报价（unitPriceAtQty 判 below-moq），
  // 但"这家起订 500 件"这件事本身必须能带出去——否则精铺会以为"没报价=没货"，
  // 供应商能不能接小单就成了永远判不了的盲区。这里单独记一份见过的最小起订量。
  const seen = {
    moq: null,
    detailAttempted: 0,
    detailEmpty: 0,
    detailNoData: 0,
    detailBadReply: 0,
    detailCallError: 0,
    detailDuplicate: 0,
  };
  // 同一次找货里按词搜 + 多张图搜常带回同一批 offer：同一个 productId 只查一次详情，不重复花调用
  const detailTried = new Set();
  // 详情已判件数/材质不符的 offer：后续多张图搜/重搜再次带出同一 productId 也不能重新进入 B 级中位数
  const detailRejected = new Set();
  // 2026-12-18 复核修 F-014：详情全零占位单独记，最后没有任何可用报价/参考价时作为 unknown 报价对象带下去（D 级）
  const placeholderSeen = null;
  // 2026-12-03：查 1688 详情前先让本地模型批量筛同款（supply-screen）。
  // 2026-12-03 深挖 B0F8NQP59J 时，英文标题搜 1688 把"实木猫咪毛线碗"搜成了 0.5 元塑料猫食盆并直接算进毛利；
  // 现在查报价前整页审一遍：不同品类/材质一律不查价、不进成本表；如果整批全被判不同款，宁缺毋假。
  const screenState = {
    queries: [],
    screened: false,
    matchedIds: new Set(),
    matchedOffers: new Map(),
    rejectedCount: 0,
    rejectedSamples: [],
    listedPrices: [],
    // 2026-12-23：详情/规格核对中被卡掉但可供用户人工核价的 offer 线索（不进报价、不改硬拒）
    manualLeadCandidates: new Map(),
  };

  return {
    opts,
    id,
    asin,
    platform,
    site,
    optsImageUrl,
    marketRec,
    keywordRec,
    product,
    channel,
    quoteCnyPerKg,
    textile,
    maxOffers,
    dimsCm,
    explicitItemsPerPackage,
    quoteBasis,
    duty,
    origin,
    returnRate,
    returnRateSource,
    useLocal,
    runLocal,
    logFn,
    productId,
    isAmazon,
    log,
    econPriceUsd,
    currencyOk,
    productForEcon,
    content,
    weight,
    imageUrl,
    imageCandidates,
    itemsPerPackageEarly,
    purchase,
    detailCap,
    seen,
    detailTried,
    detailRejected,
    placeholderSeen,
    screenState,
  };
}
