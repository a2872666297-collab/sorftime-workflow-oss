// market/flow.mjs — 市场体检流程（平台无关的骨架 + 各平台取数）：十二个视角，回答"这个市场值不值得进、怎么进"。
//
//   category    类目体检：供需与集中度、价格带、旺季、头部商品表、评论门槛、"低评高销"的真空有没有
//   trend       走势：类目头部商品逐个拉销量走势，看谁在涨、谁在跌、拐点在哪
//   keyword     关键词：搜索量、出价、转化率、近一年走势、长尾词、搜索结果首页（亚马逊/沃尔玛）；关键词下的畅销品（Shopee）
//   seller      卖家 / 店铺画像
//   social      社媒需求旁证：Reddit（+ Quora，有数据才出）
//   compliance  合规：专利检索 + 类目共识黑名单
//   history     今昔对比（亚马逊）：某个历史月的类目商品快照 vs 现在
//
// 取数一律走选品适配器（programs/select/adapter.mjs，同一份按天缓存）或各平台适配器（guardedCall）；
// 平台没有的数据直接写"这个平台没有"，不许拿别的数硬凑。每个视角只取数和整理，不下"能不能做"的结论——结论在选品/深挖里。

// 2026-12-25 按视角拆成 5 个模块，稳定出口留在本文件（也保留原平台接缝清单语义）。
export * from './flow-core.mjs';
export * from './flow-preference.mjs';
export * from './flow-discovery.mjs';
export * from './flow-keyword.mjs';
export * from './flow-history.mjs';
