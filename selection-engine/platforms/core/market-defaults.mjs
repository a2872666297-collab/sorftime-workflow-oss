// market-defaults.mjs — 平台没有提供的市场字段显式写 null（不补 0、不猜）
// Temu / TikTok 只给 Top-10 集中度与窗口口径，以下字段平台没有，统一从同一份缺省定义展开。
export const MARKET_DEMAND_OMITTED = Object.freeze({
  productCount: null,
  availableProductCount: null,
  avgListingDays: null,
  productAgeAvgDays: null,
});

export const MARKET_TOP3_OMITTED = Object.freeze({
  top3ProductShare: null,
  top3BrandShare: null,
  top3SellerShare: null,
});

export const MARKET_COMPETITION_OMITTED = Object.freeze({
  top3ProductShare: null,
  top3BrandShare: null,
  top3SellerShare: null,
  amazonOwnedShare: null,
  chinaSellerShare: null,
});
