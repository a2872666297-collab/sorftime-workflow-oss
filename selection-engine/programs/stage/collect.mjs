// programs/stage/collect.mjs — 环节上下文取数（平台检索函数由入口注入，避免新模块直连平台模块）
import {summarizeSerp} from '../select/recon.mjs';
import {
  fetchListingSections,
  fetchTrafficAndKeyword,
  fetchKeywordDetail,
  fetchAdStructureAndReviews,
  resolveMarketAndLowPrice,
  resolveSellerProfile,
  fetchCrossPlatform,
  fetchSocial,
} from './collect-steps.mjs';

/**
 * 环节上下文：只放"接口真拿到的东西"，拿不到的保持 undefined/null。
 * @returns {Promise<{product:object, content:object|null, variations:object|null, traffic:Array|null,
 *   keyword:string|null, keywordDetail:object|null, adStructure:object|null, serp:object|null, errors:Array}>}
 */
export async function collectStageDataWith(
  {stage, adapter, id, options = {}, log = () => {}},
  {redditSearch, quoraSearch},
) {
  const errors = [];
  const call = async (name, fn, fallback = null) => {
    try {
      return await fn();
    } catch (err) {
      errors.push({step: name, error: String(err?.message ?? err).slice(0, 160)});
      log(`${name} 没取到：${errors.at(-1).error}`);
      return fallback;
    }
  };
  const needs = new Set(stage.needs ?? []);
  const product = needs.has('product') ? await call('getProduct', () => adapter.getProduct(id)) : null;
  if (needs.has('product') && !product) throw new Error(`取不到商品 ${id}：${errors.at(-1)?.error ?? '适配器没返回'}`);
  const {content, variations} = await fetchListingSections({adapter, call, id, needs, options});
  const {trafficList, keyword} = await fetchTrafficAndKeyword({adapter, call, id, needs, options});
  const keywordDetail = await fetchKeywordDetail({adapter, call, keyword, needs});
  const {adStructure, reviews} = await fetchAdStructureAndReviews({adapter, call, id, needs});
  const {market, lowPrice} = await resolveMarketAndLowPrice({adapter, call, needs, options, product});
  // 走势（100/101）：日/周点先按月聚起来，再比近 3 月 vs 前 3 月
  const trendPoints =
    needs.has('trend') && typeof adapter.getTrend === 'function'
      ? await call('getTrend', () => adapter.getTrend(id))
      : null;
  const sellerProfile = await resolveSellerProfile({adapter, call, needs, product, market});
  const crossPlatform = await fetchCrossPlatform({adapter, errors, needs, options});
  // 热词榜（95 关键词环节用）：Shopee/Walmart 有 listHotKeywords；Amazon 没有，返回 null
  const hotKeywords =
    needs.has('hotKeywords') &&
    String(options.platform ?? '').toLowerCase() === 'shopee' &&
    typeof adapter.listHotKeywords === 'function'
      ? await call('listHotKeywords', () => adapter.listHotKeywords())
      : null;
  // 专利（12）：60 额度/次，默认不查；--patent 才跑
  const patent =
    needs.has('patent') && options.patent === true && options.keyword && typeof adapter.checkPatent === 'function'
      ? await call('checkPatent', () => adapter.checkPatent(String(options.keyword)))
      : null;
  const social = await fetchSocial({call, needs, options, redditSearch, quoraSearch});
  const serpRaw =
    needs.has('serp') && keyword && typeof adapter.getSerpSlots === 'function'
      ? await call('getSerpSlots', () => adapter.getSerpSlots(keyword))
      : null;
  // SERP 回包是商品行数组，先算成「前 20 位里评论<100 的占比」（跟侦察阶段同一套口径，别在这里另写一份）
  const serp = serpRaw ? summarizeSerp(serpRaw, {id}) : null;
  return {
    product,
    content,
    variations,
    traffic: trafficList,
    hotKeywords: Array.isArray(hotKeywords) ? hotKeywords : null,
    keyword,
    keywordDetail,
    adStructure,
    serp,
    reviews,
    market,
    lowPrice,
    trendPoints,
    sellerProfile,
    crossPlatform,
    patent,
    social,
    options,
    errors,
    now: options.now ?? Date.now(),
  };
}
