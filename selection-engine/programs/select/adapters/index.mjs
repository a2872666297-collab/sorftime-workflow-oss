// adapters/index.mjs — 按平台造选品适配器。流程只认 adapter.mjs 的契约，这里负责"平台名 → 适配器"。
// 五个适配器都静态列出：动态 import 会让"谁在用谁"看不出来（死代码审计也会把它们当孤儿）。
import {createAmazonAdapter} from './amazon.mjs';
import {createAdapter as createShopeeAdapter} from './shopee.mjs';
import {createAdapter as createTemuAdapter} from './temu.mjs';
import {createAdapter as createTiktokAdapter} from './tiktok.mjs';
import {createAdapter as createWalmartAdapter} from './walmart.mjs';

const FACTORIES = {
  amazon: createAmazonAdapter,
  tiktok: createTiktokAdapter,
  shopee: createShopeeAdapter,
  walmart: createWalmartAdapter,
  temu: createTemuAdapter,
};

/**
 * @param {string} platform amazon|tiktok|shopee|walmart|temu
 * @param {{site:string, cacheRoot:string, day:string, salesFloor:number, salesCeiling:number, priceMin:number, priceMax:number, hts?:string|null, origin?:string}} opts
 */
export async function createSelectAdapter(platform, opts) {
  const factory = FACTORIES[platform];
  if (!factory) throw new Error(`平台 ${platform} 还没有选品适配器（可用：${Object.keys(FACTORIES).join(' / ')}）`);
  return factory(opts);
}

export const SELECT_PLATFORMS = Object.freeze(Object.keys(FACTORIES));
