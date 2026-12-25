// programs/dive/collect.mjs — 深挖第 1 步：商品入口 + 扇出组 A + 税号/税率（从 dive/flow.mjs 拆出）
import {join} from 'node:path';
import {fanOutJoin} from '../../runtime/graph.mjs';
import {isVariantFamily} from '../../economics/claim-evidence.mjs';
import {liveDutyFor, resolveHtsForProduct} from '../../economics/duty-live.mjs';

export async function collectCoreData(state, deps) {
  const {
    platform,
    id,
    adapter,
    nodeId,
    keyword,
    options,
    log,
    useLocal,
    site,
    day,
    deep,
    call,
    manual,
    hts,
    origin,
    dutyWeb,
    errors,
  } = state;
  // 1 商品入口（必先拿到，拿不到整份档案无锚点）
  let product = await call('getProduct', () => adapter.getProduct(id));
  if (!product) throw new Error(`取不到商品 ${id}（${errors.at(-1)?.error ?? '适配器没返回'}）`);
  // 1a 实时刷新（2026-12-09 接，命令行通道的端点；--refresh 才做）：平台的数据是隔一阵才更新的，这个品要是超过窗口没更新过，
  // 让平台现在就采一遍（约 5 分钟、触发了才计费），采完作废当天缓存的详情再往下取——所以排在取详情之前
  const realtimeRefresh =
    platform === 'amazon' && options.refresh && typeof adapter.refreshDetail === 'function'
      ? await call('refreshDetail', () => adapter.refreshDetail(id), null)
      : null;
  // 刷新采完了：第一步读的是刷新前的详情，商品记录按新的重取一遍（适配器已经把当天那份旧缓存作废）
  if (realtimeRefresh?.ok && realtimeRefresh.triggered)
    product = await call('getProduct', () => adapter.getProduct(id), product);

  // 1b–2 扇出/扇入组 A：五个相互独立的只读接口并发取数（单品事实 / 变体族 / Listing 内容 / 类目大盘 / 关键词详情）
  const coreBranches = {
    getDetail: () => call('getDetail', () => adapter.getDetail(id)),
    ...(platform === 'amazon' && options.variants !== false
      ? {
          variants: () =>
            call(
              'variants',
              () =>
                deep(day, 'variants', id, () =>
                  typeof adapter.getProductVariations === 'function'
                    ? adapter.getProductVariations(id)
                    : deps.fetchProductVariations(id, {site}),
                ),
              null,
            ),
        }
      : {}),
    ...(typeof adapter.getListingContent === 'function' && options.content !== false
      ? {listingContent: () => call('listingContent', () => adapter.getListingContent(id), null)}
      : {}),
    ...(nodeId ? {getMarket: () => call('getMarket', () => adapter.getMarket({id: nodeId, name: null}))} : {}),
    // 平台直报的类目统计（*_category_report，2026-12-15 接入）：非亚马逊平台有、且调用方给了类目节点时才查；
    // 与 getMarket 的大盘是两套口径，深挖里单独成节
    ...(nodeId && typeof adapter.getCategoryReport === 'function'
      ? {categoryReport: () => call('categoryReport', () => adapter.getCategoryReport(nodeId), null)}
      : {}),
    ...(keyword && typeof adapter.keywordDetail === 'function'
      ? {keywordDetail: () => call('keywordDetail', () => adapter.keywordDetail(keyword))}
      : {}),
  };
  const coreJoined = await fanOutJoin(coreBranches, {concurrency: 4});
  const facts = coreJoined.values.getDetail ?? null;
  const variants = coreJoined.values.variants ?? null;
  const multipleVariantFamily = platform === 'amazon' && isVariantFamily({asin: id, product, variants});
  const listedVariant = Boolean(
    Array.isArray(variants?.variants) &&
    variants.variants.some(
      (v) =>
        String(v?.asin ?? '')
          .trim()
          .toLowerCase() === String(id).trim().toLowerCase(),
    ),
  );
  const shouldFetchChildTrend = multipleVariantFamily && listedVariant;
  const listingContent = coreJoined.values.listingContent ?? null;
  const marketRec = coreJoined.values.getMarket ?? null;
  const categoryReport = coreJoined.values.categoryReport ?? null;
  const keywordRec = coreJoined.values.keywordDetail ?? null;
  const dimsCm = manual?.dimsCm ?? facts?.dimsCm ?? null;
  const weightKg = manual?.weightKg ?? facts?.weightKg ?? null;
  const itemsPerPackage = manual?.itemsPerPackage ?? null;

  // 税号（2026-12-02）：没给 --hts 就自动联网查美国海关官网完整税表（本地模型定 4 位品目 → 拉 USITC 官表 → 挑最贴合的 8 位）；
  // 离线 / 没开本地模型时退回本地快捷表。归类是判断题，查到的都是候选，报告里写清依据与"以报关行为准"。
  const dutyCacheDir = join(adapter.cacheRoot, 'duty');
  const htsRes = await resolveHtsForProduct({
    hts,
    title: product?.title ?? '',
    category: marketRec?.name ?? '',
    keyword: keyword ?? '',
    cacheDir: dutyCacheDir,
    useLocal,
    ...(dutyWeb ?? {}),
    log,
  });
  const htsUsed = htsRes.hts;
  const htsBasis = htsRes.basis;

  // 税号定了就联网核实当前税率（2026-12-02 用户指出：关税一直在变，不能只靠写死的表）：
  // 官方税表是公开接口、不花积分；查到就用最新的并记日期，查不到 dutyLayersUS 自己会退回本地快照并说明
  const liveDuty = htsUsed
    ? await liveDutyFor({hts: htsUsed, origin, cacheDir: dutyCacheDir, ...(dutyWeb ?? {}), log})
    : null;
  if (liveDuty?.ok === false)
    log?.(`关税联网核实没完成（${liveDuty.baseError ?? liveDuty.section301Error ?? liveDuty.note}）：用本地快照`);
  return {
    product,
    facts,
    variants,
    multipleVariantFamily,
    listedVariant,
    shouldFetchChildTrend,
    listingContent,
    marketRec,
    categoryReport,
    keywordRec,
    dimsCm,
    weightKg,
    itemsPerPackage,
    realtimeRefresh,
    htsRes,
    htsUsed,
    htsBasis,
    liveDuty,
  };
}
