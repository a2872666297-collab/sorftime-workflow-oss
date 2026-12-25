// select-rules 测试共用的行构造夹具（从 select-rules.test.mjs 抽出）。
import {toRow} from '../programs/select/rules.mjs';

export const NOW = new Date('2026-11-25T00:00:00Z');

/** 和亚马逊榜单归一化后同形的商品记录 */
export const rec = (asin, over = {}) => {
  const raw = {
    asin,
    title: `Title ${asin}`,
    price: 19.99,
    monthly_sales_volume: 500,
    ratings: 4.5,
    rating_count: 120,
    online_date: '2026-03-01',
    category: ['Home & Kitchen', 'home'],
    sub_category: [['Storage Bins', '1001', 250, '20261122']],
    ...over,
  };
  return {
    id: asin,
    title: raw.title,
    price: raw.price,
    salesMonthly: raw.monthly_sales_volume,
    star: raw.ratings,
    reviewCount: raw.rating_count,
    onlineDate: raw.online_date,
    raw,
  };
};
export const row = (over = {}) => toRow(rec(over.asin ?? 'A1', over), 1, NOW);
