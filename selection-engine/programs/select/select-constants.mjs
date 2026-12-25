// programs/select/select-constants.mjs — 选品程序标识与各平台默认首单上限
export const LABEL = 'select';

/**
 * 各平台默认首单上限（美元）：按平台典型售价水平定，只是默认值。
 * Amazon 有大件/FBA 费，$500 是精铺线；Walmart 客单更高；TikTok/Shopee/Temu 单价低，
 * 用同一个 $500 卡等于没卡。--capital-cap 可随时覆盖。
 */
export const CAPITAL_CAP_BY_PLATFORM = Object.freeze({
  amazon: 500,
  walmart: 600,
  tiktok: 400,
  shopee: 300,
  temu: 200,
});
