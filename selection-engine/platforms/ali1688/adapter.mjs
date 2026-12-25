// ali1688/adapter.mjs — 1688 供应链适配器（2026-12-14；只引用，不实现）
//
// 为什么只登记三个 supply.*：
//   整个 ali1688 目录**一个取数函数都没有**（全目录没有一处接口调用），
//   只有"接口原始回包 → 记录"的解析器，和阶梯价 / 到岸成本的本地折算。
//   把 fromProductSearch 那类解析器登记成 supply.productSearch 会骗人：它要的是**接口原始回包**，
//   不是查询条件，上层按能力名传个关键词进来只会拿到一段垃圾。所以只登记参数含义对得上的三项：
//     supply.priceTiers   ← parseWholesaleTiers（入参就是 wholesale_price_range 那个数组）
//     supply.landedCost   ← estimateLandedCost（本地折算：货款 + 头程 + 关税 + 汇率）
//     supply.exchangeRate ← resolveExchangeRate（显式给汇率，或读实时汇率快照）
//   这三项都**不发请求**；1688 的取数走核心 CLI，不在这个目录里。
import * as config from './config.mjs';
import * as cost from './cost.mjs';
import * as priceTiers from './price-tiers.mjs';
import * as product from './product.mjs';
import {definePlatformAdapter} from '../core/protocol.mjs';

export const adapter = definePlatformAdapter({
  platform: 'ali1688',
  dir: 'ali1688',
  notes:
    '1688 目录只有解析与折算，没有取数函数：能力只登记 supply.* 里参数含义对得上的三项（都不发请求）。' +
    '销量口径是近 30 天批发件数（不可当零售月销）；相似品挂牌价 ≠ 同款报价；price=0 是"没采到"，不是免费。',
  // 目录下四个 .mjs 全在册：product / config 目前没有对得上的能力名，但仍然登记，
  // 这样上层想直接摸模块时不必知道文件名有没有能力。
  modules: {config, cost, 'price-tiers': priceTiers, product},
  capabilities: {
    'supply.priceTiers': {
      fn: priceTiers.parseWholesaleTiers,
      module: 'price-tiers',
      export: 'parseWholesaleTiers',
      native: 'ali1688_product_request / ali1688_product_search（wholesale_price_range 字段）',
      about: '阶梯价归一化：区间进来区间出去，不给"代表价"、不取中位数',
    },
    'supply.landedCost': {
      fn: cost.estimateLandedCost,
      module: 'cost',
      export: 'estimateLandedCost',
      native: '无（本地折算：freight-rates + duty-us + 汇率）',
      about: '到岸成本估算；缺重量/尺寸/税号就缺输出，不补 0',
    },
    'supply.exchangeRate': {
      fn: cost.resolveExchangeRate,
      module: 'cost',
      export: 'resolveExchangeRate',
      native: '无（显式给汇率，或读实时汇率快照）',
      about: '汇率解析：给 7.2 或 {usdCny}；没有实时汇率就返回"算不出"',
    },
  },
  // 1688 模块没有自报能力清单的函数（没有 capabilities()）
  nativeCapabilities: () => null,
});

export default adapter;
