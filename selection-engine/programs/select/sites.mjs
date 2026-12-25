// sites.mjs — 平台 × 站点矩阵（2026-12-03）
//
// 口径来源（不是凭记忆）：
//   · MCP：2026-11-25 抓的工具 schema 里各工具的 amz_site / site 枚举；
//   · CLI：1.8.7 的 Domain 表（Amazon 1–14、Shopee 201–208、TikTok 301/303–312、Walmart 21、Temu 701/705）。
// 说明：docs/接口速查.md 写 Amazon 21 站，但工具 schema 只开 14 个；差的那 7 个（SG/NL/SE/PL/BE/IE/TR）工具没开，不列。
//
// 选品程序的硬约束：
//   · 隐赚指数（potential_product）只有 Amazon US/GB/DE 三站；
//   · 没有隐赚的平台/站点，品来源只能是该平台的畅销/热销榜（走 source=sales 路径）；
//   · 1688 是供货平台，没有"上架选品"这回事。

export const PLATFORMS = Object.freeze({
  amazon: Object.freeze({
    label: 'Amazon',
    sites: Object.freeze(['US', 'CA', 'MX', 'GB', 'DE', 'FR', 'IT', 'ES', 'JP', 'IN', 'AU', 'BR', 'AE', 'SA']),
    defaultSite: 'US',
    // 只有这三站有隐赚指数（potential_product 的 amz_site 枚举就这三个）
    indexSites: Object.freeze(['US', 'GB', 'DE']),
    saleable: true,
  }),
  tiktok: Object.freeze({
    label: 'TikTok Shop',
    sites: Object.freeze(['US', 'ID', 'GB', 'JP', 'TH', 'VN', 'MY', 'PH']),
    defaultSite: 'US',
    indexSites: Object.freeze([]),
    saleable: true,
  }),
  temu: Object.freeze({
    label: 'Temu',
    sites: Object.freeze(['US', 'EU']),
    defaultSite: 'US',
    indexSites: Object.freeze([]),
    saleable: true,
  }),
  shopee: Object.freeze({
    label: 'Shopee',
    sites: Object.freeze(['VN', 'ID', 'TH', 'MY', 'PH', 'BR', 'SG', 'TW']),
    defaultSite: 'SG',
    indexSites: Object.freeze([]),
    saleable: true,
  }),
  walmart: Object.freeze({
    label: 'Walmart',
    sites: Object.freeze(['US']),
    defaultSite: 'US',
    indexSites: Object.freeze([]),
    saleable: true,
  }),
  // 供货平台：可以算货源，不能做"上架选品"
  ali1688: Object.freeze({
    label: '1688',
    sites: Object.freeze([]),
    defaultSite: null,
    indexSites: Object.freeze([]),
    saleable: false,
    notSaleableReason: '1688 是供货平台，没有上架与销量榜，选品请换 amazon/tiktok/temu/shopee/walmart',
  }),
});

/** 某平台支持哪些站点；不认识的平台返回 null（调用方当"没这个平台"处理，不许默认成 Amazon） */
export function platformSites(platform) {
  return PLATFORMS[String(platform ?? '').toLowerCase()]?.sites ?? null;
}

export function platformMeta(platform) {
  return PLATFORMS[String(platform ?? '').toLowerCase()] ?? null;
}

export function defaultSiteFor(platform) {
  return PLATFORMS[String(platform ?? '').toLowerCase()]?.defaultSite ?? null;
}

/** 这个平台+站点有没有隐赚指数 */
export function hasHiddenProfitIndex(platform, site) {
  const p = PLATFORMS[String(platform ?? '').toLowerCase()];
  if (!p) return false;
  return p.indexSites.includes(String(site ?? '').toUpperCase());
}

/** 这个平台能不能做上架选品 */
export function isSaleablePlatform(platform) {
  const p = PLATFORMS[String(platform ?? '').toLowerCase()];
  if (!p) return false;
  return p.saleable !== false;
}

/**
 * 品来源决策（唯一一处）：
 *   · 想要隐赚（预设声明 indexOnly / source=index）且这个站点真有隐赚 → index；
 *   · 其余一律走该平台的畅销/热销榜（source=sales）；
 *   · 平台连畅销榜都没有（理论上不会发生）才退回 index。
 */
export function productSourceFor({platform, site, bestSellers = true, wantIndex = false} = {}) {
  if (wantIndex && hasHiddenProfitIndex(platform, site)) return 'index';
  return bestSellers ? 'sales' : 'index';
}

/**
 * 规范化 platform/site：补默认站、校验站点、拒绝供货平台。
 * @returns {{ok:true, platform:string, site:string|null, index:boolean} | {ok:false, error:string}}
 */
export function resolveSite({platform = 'amazon', site = null} = {}) {
  const key = String(platform ?? '').toLowerCase();
  const meta = PLATFORMS[key];
  if (!meta) {
    return {ok: false, error: `不认识的平台：${platform}（可选 ${Object.keys(PLATFORMS).join(' / ')}）`};
  }
  if (meta.saleable === false) {
    return {ok: false, error: meta.notSaleableReason ?? `${key} 不支持选品`};
  }
  const want = site === null || site === undefined || site === '' ? meta.defaultSite : String(site).toUpperCase();
  if (!meta.sites.includes(want)) {
    return {ok: false, error: `${meta.label} 没有 ${site} 这个站点（可选 ${meta.sites.join(' / ')}）`};
  }
  return {ok: true, platform: key, site: want, index: meta.indexSites.includes(want)};
}
