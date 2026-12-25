// _blueocean-stage34-helpers.mjs — blueocean-stage34 测试共用夹具

/** 造一行 category_products 风格商品（纯对象，用于离线构造 analyzeCategoryCompetition 输入） */
export function prodRow(i, over = {}) {
  return {
    asin: `P${String(i).padStart(3, '0')}`,
    brand: `Brand${i % 4}`,
    price: 20,
    monthly_sales_volume: 100,
    rating_count: 50,
    online_date: '2026-10-15',
    buybox_seller: 'SellerX',
    is_chinese_seller: true,
    ...over,
  };
}

export function makeCtx(over = {}) {
  return {
    SITE: 'US',
    CREDIT_BUDGET: 15000,
    actualCredits: () => 100,
    refreshBalanceIfSpent: async () => {},
    stats: () => ({remaining: 1000, calls: 10}),
    isBudgetStopError: (e) => Boolean(e?.budgetStop),
    log() {},
    ...over,
  };
}
