// Walmart 选品知识：与亚马逊的差异（从 knowledge/platforms/walmart.mjs 拆出）

export const WALMART_VS_AMAZON = [
  {
    point: '竞争密度',
    walmart:
      '盘子小、对手少：约 20 万活跃卖家，marketplace GMV 约 $150 亿（行业估算），不到亚马逊的一小部分；但类目浅，Top100 的月销门槛可能只有亚马逊的零头。',
    amazon:
      '盘子大、对手多：美国站约 50 万活跃卖家，第三方 GMV 近 $3,000 亿；1.6% 的头部卖家拿走约一半 GMV，新卖家面对的是成熟存量的挤压。',
  },
  {
    point: '价格敏感度与定价规则',
    walmart:
      '价格被平台直接管：标价明显高于 Walmart 或竞对同款会被自动下架或摘 Add to Cart；价格竞争力还是 Listing Quality 维度和 Pro Seller 门槛（≥75%）。定价不是"我的策略"，是"能不能过规则"。',
    amazon:
      '价格是卖家的运营杠杆：平台不因"你比别家贵"自动下架（除非违反公平定价等政策），调价、促销、Coupon 都是主动动作；价格竞争力靠 Buy Box 竞争间接体现，没有同名的公开评分门槛。',
  },
  {
    point: '履约结构',
    walmart:
      'WFS 标准件上限 150 lb / 108 in / 长+围 165 in，带 Fulfilled by Walmart + 2 日达标；超限走大件或 SFS；DSV 是邀请制 1P。WFS 只收履约费 + 仓储费，无月费，但长期库存仓储费最高 $7.50/立方英尺/月。',
    amazon:
      'FBA 尺寸分档更细、仓网更成熟，FBM 是常规备选；没有"WFS/SFS/DSV"这种平台自营供应商混在同一 listing 抢 Buy Box 的结构。',
  },
  {
    point: '广告',
    walmart:
      'Sponsored Products 是 CPC 第二价格拍卖，按相关性和出价选；投放资格要求"已发布 + 在库 + 赢 Buy Box"。行业抽样 CPC 约 $0.48、CTR 0.37%、ROAS 4.57x；官方不公布 CPC 基准，也没有购买转化率可算 ACOS。',
    amazon:
      'Ads 生态更成熟：CPC 约 $0.90、CTR 0.70%、ROAS 4.61x（同口径抽样）；广告不要求"赢 Buy Box"才能投，但库存和购物车同样影响转化；卖家侧归因 7 天，比 Walmart 常见的 14 天短。',
  },
  {
    point: '费用结构',
    walmart:
      '0 入驻费、0 月租；佣金按类目 6%–20%（主流 15%），基数含运费；WFS 履约费 + 仓储费另算。低价品（<$10）WFS 加 $1，低价带利润更薄。',
    amazon:
      'Professional 计划 $39.99/月；多数类目佣金 8%–15%，另有 FBA 履约费、仓储费、广告费等。固定月费是 Walmart 没有的，但亚马逊的流量和类目深度是另一回事。',
  },
  {
    point: '评论与评分',
    walmart:
      'Walmart 不设评论数门槛，0 评论也能上架出单；评论只是 Listing Quality 的一个维度，不是上架前提；真正的账号指标是负评率 ≤2%，Pro Seller 另要求卖家评分 ≥4.0。激励评论必须按 FTC 披露，有官方 Review Accelerator 通道。',
    amazon:
      '评论数是显性竞争壁垒：Top 链接动辄数千评论，Review 数量直接影响转化和广告效率；新品期"评论冷启动"是选品和运营的核心难题，Vine 等官方通道也有明确规则。',
  },
  {
    point: '数据透明度',
    walmart:
      '类目只有 Top100 商品数组（窗口派生），没有类目总商品数、上架时间、退货率、转化率；关键词有搜索量/首页统计但没有 CPC；广告数据要看 Walmart Connect 后台。选品报告里缺的口径必须留空。',
    amazon:
      '类目报告、ABA 关键词、广告后台、品牌分析等字段更全；选品时能拿到搜索量、点击集中度、转化分享、广告 CPC 等更多维度（具体以你手上的工具为准）。',
  },
  {
    point: '选品起点',
    walmart:
      '先看"这个价格带能不能过 Pricing Rule、能不能赢 Buy Box、WFS 能不能入仓"；需求侧看 Top100 和关键词搜索量，供应侧看同款卖家和价格差。顺序是"先活下来，再谈增长"。',
    amazon:
      '先看"有没有需求"：搜索量、竞争度、评论门槛、广告成本，需求成立再谈供应和差异化。顺序是"先证明有需求，再谈能不能打"。',
  },
];
