// presets.mjs — 选品预设：原来 96 条工作流里"选品类"的那 38 条，每条是一组真实生效的参数。
//
// 原来这 36 条只是 workflows.json 里的文字配方（"低门槛选品筛查：能不能做 + 为什么"），没有任何一条有代码。
// 现在每条 = 平台 + 方向词 + 两档收窄线（品级 product / 市场级 market）+ 货源，跑出来的报告会写明用的是哪一档。
//
// 纪律：
//   - 每条预设必须改掉至少一个会真正生效的参数，并写清"这个角度实际靠什么数据线实现"（basis）；
//   - 方向词按《选品方法论》与共识白名单挑（标 curated），可用 --directions 覆盖；
//   - 没有数据支撑的角度（"情感驱动"之类）只靠方向词圈定，basis 里照实写，不假装有专门指标。
//
// AS_OF（判据核实）2026-12-04：低门槛预设的履约费占售价线 25% → 30%（用户同意）。核实结论见该预设的注释和 docs/选品方法论-固化.md。
// 预设里的线全是自定线（BASIS_CITED 为空就是实情）：basis 不许含糊说"业内"，tests/presets-honesty.test.mjs 盯着。

import {NARROW} from './rules.mjs';

export const subset = (words) => words.filter((w) => w === w.trim());
// 仅做整理，顺序照给

export const STANDARD = subset([
  'coaster',
  'placemat',
  'desk pad',
  'shoe rack',
  'wall hooks',
  'wall shelves',
  'shelf bracket',
  'drawer organizer',
  'storage organizer',
  'spice rack',
  'pot lid organizer',
  'pan organizer',
]);
export const STYLE = subset([
  'wall decor',
  'wind chime',
  'shadow box',
  'picture ledge',
  'doormat',
  'table runner',
  'curtain accessories',
  'book storage',
  'magazine holder',
  'jewelry organizer',
  'craft storage',
  'aquarium decor',
]);
export const FUNCTIONAL = subset([
  'kitchen gadget',
  'garden tools',
  'car cleaning tools',
  'shower caddy',
  'over the door organizer',
  'under bed storage',
  'hanging organizer',
  'cabinet organizer',
  'desk organizer',
  'file organizer',
  'closet organizer',
  'laundry organization',
]);
export const GIFT = subset([
  'shadow box',
  'wind chime',
  'picture ledge',
  'jewelry organizer',
  'wall decor',
  'doormat',
  'book storage',
  'magazine holder',
  'aquarium decor',
]);
export const AUDIENCE = subset([
  'sewing supplies',
  'craft storage',
  'fishing accessories',
  'bike accessories',
  'camping accessories',
  'yoga accessories',
  'aquarium decor',
  'pet grooming',
  'pet travel accessories',
  'jewelry organizer',
  'magazine holder',
]);
export const DURABLE = subset([
  'shoe rack',
  'wall shelves',
  'shelf bracket',
  'pot lid organizer',
  'spice rack',
  'cabinet organizer',
  'desk pad',
  'closet organizer',
  'wall hooks',
  'pan organizer',
]);
// 消耗品不在默认白名单里（默认表全是收纳/配件/装饰）：这里单列，都是非食品、非危化的复购品
export const CONSUMABLE = subset([
  'kitchen sponge',
  'dish cloths',
  'shoe covers',
  'coffee filters',
  'lint roller',
  'trash bags',
]);

/**
 * 选品预设。键 = workflows.json 里的 key。
 * product / market 里没写的项沿用 rules.mjs 的 NARROW 默认值。
 */
export const SELECT_PRESETS = Object.freeze({
  'selection-low-barrier': {
    num: 1,
    name: '低门槛选品筛查',
    platform: 'amazon',
    // AS_OF 2026-12-04（履约费占售价这条线放宽时联网核实）：没有权威的"配送费占比"线；亚马逊总费用（佣金 + 配送 + 仓储）
    // 通常占售价约三到四成，$20–40 的货按三成估，加上广告到三五成；配送费是分档的固定金额，售价越低占比越高，$15 以下的货能吃到三到五成。
    // 2026-12-04 晚（用户定调）：履约费占售价这条线从硬线改成只提醒——验证轮里又轻、在价格带内、评论少的品有一批死在 30.2%–34.4%，
    // 而小件的配送费有地板价、占比天生到三成；它该进"算账"（扣完成本还剩多少），不在初筛一票否决。30% 现在是提醒线。
    basis:
      '门槛线（都是自定线）：同款评论 ≤150、售价 $18–$55、重量上限 1kg（轻小件运费低）、类目平均评论 ≤300；履约费占售价超 30% 只贴提醒、不拦路（小件配送费有地板价，该在算账时看）',
    product: {priceMin: 18, priceMax: 55, reviewMax: 150, reviewComfort: 80, fulfillmentShareMax: 0.3, weightKgMax: 1},
    market: {priceMin: 18, priceMax: 55, avgReviewMax: 300},
    // 2026-12-04 用户同意放宽：履约费占售价 25% → 30%，重量和价格带不动。由来：留痕里 438 条重量和履约费都有的隐赚榜候选，
    // 原三条线只放行 27%；$18–25 的货八成在 1kg 以内，却栽在 25% 这条线上（1kg 以内的配送费中位数约 $6.1，在这一段占 27%）。
    // 放到 30% 整体放行 37%，$18–25 那段 26% → 54%。代价：佣金加配送最高到四成五，在常见区间的上沿——这条线只是查详情前的粗筛，
    // 利润以深挖的整账为准，25%–30% 这段货的利润没单独算过。
    // 2026-12-03（用户定调）：品**只从隐赚榜来**。月销榜头部是红海现成卖家，白牌挤不进去；
    // 隐赚榜按"低评高销"捞，才是能挤的位。类目怎么选不管，品只认隐赚榜。
    // indexOnly 关掉"隐赚榜 0 条就拿月销榜兜底"，否则老路会从后门回来。
    // 2026-12-04 补（按"一轮稳定选出多个品"的目标改，已向用户报备；不同意可一步关回原样）：
    // 类目仍由隐赚榜反推；货在隐赚行之外，过了大盘的类目再按节点精准捞品（product_search：node_id + 价带 +
    // 月销带 + 评论上限 + 评分下限 + FBA，--node-pages 默认 2）——发现层每个类目只有十几条可判，真跑里能出货的类目
    // 漏掉一半。按节点捞同样带评论上限，不是"拿月销榜头部兜底"：卖得多但评论超线的照样进不来。
    // 另外战绩里出过可做的类目会回锅再扫（--from-history），报告里标"往轮已选过"，不和"本轮新选出"混着数。
    // 回到 12-03 的原样：--node-pages=0 --from-history=0
    source: 'index',
    indexOnly: true,
    // 2026-12-03 实测：类目硬线收紧到 25%/55%/2500 时，50 个类目扫完只出 2 个可做（亚马逊类目普遍超线）。
    // 所以硬线保持原档（自营 35% / 前三 65% / 平均评论 4500），收紧档不进硬线；数据哨兵照旧生效。
    strictMarketGates: false,
    // 2026-12-03：一类只留一个可做（其余转待核备胎），列出来不重复类目
    maxPicksPerCategory: 1,
  },
  'selection-high-barrier': {
    num: 2,
    name: '高门槛选品筛查',
    platform: 'amazon',
    basis: '门槛来自重量与价格：单件 ≥1.5kg 或售价 ≥$40，小卖家嫌重嫌贵不愿碰；要求上架 ≥6 个月（需求已被验证）',
    product: {priceMin: 40, priceMax: 150, weightKgMin: 1.5, fulfillmentShareMax: 0.4, ageMonthsMin: 6, reviewMax: 500},
    market: {priceMin: 30, priceMax: 150},
  },
  'selection-fast-turnover': {
    num: 3,
    name: '快周转选品',
    platform: 'amazon',
    basis: '周转 = 月销 ≥300 且月销售额 ≥$6,000；只要 3–12 个月上架的在卖品（老品不算快）',
    product: {salesMin: 300, revenueMin: 6000, ageMonthsMin: 3, ageMonthsMax: 12},
  },
  'selection-long-profit': {
    num: 4,
    name: '长期利润选品',
    platform: 'amazon',
    basis: '利润线：售价 ≥$20、月销售额 ≥$5,000、履约费占售价 ≤25%；类目新品占比 ≥10%（还有人能进来，不是死市场）',
    product: {priceMin: 20, revenueMin: 5000, fulfillmentShareMax: 0.25},
    market: {priceMin: 20, newShareMin: 10},
  },
  'selection-scale': {
    num: 5,
    name: '大体量市场选品',
    platform: 'amazon',
    basis: '体量：类目月销 ≥50,000（默认 3,000）；品级月销 ≥300、月销售额 ≥$8,000',
    product: {salesMin: 300, revenueMin: 8000},
    market: {monthlySalesMin: 50000},
  },
  'selection-blue-ocean': {
    num: 6,
    name: '小而美长尾选品',
    platform: 'amazon',
    basis:
      '长尾：类目 Top3 产品份额 ≤20%、同款评论 ≤200、月销 100–1,500（不追大盘）；进入余量 ≥10%（评论不多的品要能分到一成以上月销，否则这类目新人没位置）',
    product: {reviewMax: 200, salesMax: 1500},
    // headroomMin：2026-11-27 接。10% 来自 22 个类目实测——正好切掉"被焊死"那批，
    // 且与 entry-headroom 的档位线（<10% = 被焊死）同一条线，不引入新数字
    market: {top3ProductMax: 20, headroomMin: 10},
  },
  'selection-standard': {
    num: 7,
    name: '标品差异化选品',
    platform: 'amazon',
    basis:
      '方向词圈定标品类目（杯垫/地垫/鞋架/置物架等 12 个，curated）；类目新品占比 ≥15%（新品还排得上去，差异化才有位）',
    directions: STANDARD,
    product: {reviewMax: 300},
    market: {newShareMin: 15},
  },
  'selection-trend': {
    num: 8,
    name: '非标品趋势选品',
    platform: 'amazon',
    basis: '方向词圈定风格类目（墙饰/风铃/展示盒等 12 个，curated）；只要 3–9 个月上架的新品；类目新品占比 ≥20%',
    directions: STYLE,
    product: {ageMonthsMin: 3, ageMonthsMax: 9, salesMin: 150},
    market: {newShareMin: 20},
  },
  'selection-seasonal': {
    num: 9,
    name: '季节性选品',
    platform: 'amazon',
    basis: '只留类目大盘带旺季月份的类目（seasonal=only）；备货要卡旺季前 2–3 个月',
    market: {seasonal: 'only'},
  },
  'selection-steady': {
    num: 10,
    name: '全年款选品',
    platform: 'amazon',
    basis: '剔除带旺季月份的类目（seasonal=none），只要全年动销的',
    market: {seasonal: 'none'},
  },
  'selection-mass': {
    num: 11,
    name: '大众款选品',
    platform: 'amazon',
    basis: '大众价（≤$25）+ 走量：月销 ≥300、月销售额 ≥$5,000',
    product: {priceMax: 25, salesMin: 300, revenueMin: 5000},
  },
  'selection-niche-audience': {
    num: 12,
    name: '细分人群选品',
    platform: 'amazon',
    basis:
      '方向词圈定细分人群（手工/垂钓/骑行/露营/瑜伽/水族/宠物等 11 个，curated）；数据线照默认，没有专门的"人群"指标',
    directions: AUDIENCE,
  },
  'selection-function': {
    num: 13,
    name: '功能驱动选品',
    platform: 'amazon',
    basis: '方向词圈定功能类目（厨具/园艺/清洁/收纳等 12 个，curated）；数据线照默认',
    directions: FUNCTIONAL,
  },
  'selection-emotion': {
    num: 14,
    name: '情感驱动选品',
    platform: 'amazon',
    basis: '方向词圈定礼赠/情绪价值类目（展示盒/风铃/相框搁板/首饰收纳等 9 个，curated）；平台没有"情感"指标，靠方向词',
    directions: GIFT,
  },
  'selection-light': {
    num: 15,
    name: '轻小件选品',
    platform: 'amazon',
    basis: '单件 ≤0.5kg、履约费占售价 ≤20%；售价下限放到 $12',
    product: {priceMin: 12, weightKgMax: 0.5, fulfillmentShareMax: 0.2},
    market: {priceMin: 12},
  },
  'selection-heavy': {
    num: 16,
    name: '重大件选品',
    platform: 'amazon',
    basis: '单件 ≥2kg、售价 ≥$30、上架 ≥6 个月；履约费上限放到 40%（大件本来就高）',
    product: {priceMin: 30, weightKgMin: 2, fulfillmentShareMax: 0.4, ageMonthsMin: 6},
    market: {priceMin: 30},
  },
  'selection-consumable': {
    num: 17,
    name: '消耗品选品',
    platform: 'amazon',
    basis:
      '方向词圈定非食品非危化的复购品（海绵/抹布/鞋套/咖啡滤纸/粘毛器/垃圾袋，curated）；消耗品单价低，售价下限放到 $8、评论上限放到 1,000',
    directions: CONSUMABLE,
    product: {priceMin: 8, reviewMax: 1000},
    market: {priceMin: 8},
  },
  'selection-durable': {
    num: 18,
    name: '耐用品选品',
    platform: 'amazon',
    basis:
      '方向词圈定耐用品（鞋架/置物架/调味架/锅盖架等 10 个，curated）；只要上架 ≥6 个月的（耐用 = 需求经得住时间）',
    directions: DURABLE,
    product: {ageMonthsMin: 6},
  },
  'selection-white-label': {
    num: 19,
    name: '白牌铺货测款选品',
    platform: 'amazon',
    basis: '白牌好进：售价 ≤$20、同款评论 ≤150、类目 Top3 品牌份额 ≤30%、进入余量 ≥10%；不开深挖（测款先看能不能进）',
    // priceMin 必须显式写 null：基线 NARROW.product 带 priceMin:15，只覆写 priceMax 会变成 15–20 的 5 块钱窗，
    // 和上面自述的"≤$20"不一致（2026-12-02 发现并修）。有 tests/presets-honesty.test.mjs 盯着。
    // excludeBranded（2026-12-02）：白牌只做通款，品牌名写进标题的链接（Command / Chef'n 这类）直接排除，
    // 不靠准入四问兜底——实跑四条候选全是牌子货，一条能上架的都没有。
    product: {priceMin: null, priceMax: 20, reviewMax: 150, excludeBranded: true},
    // 测款的前提是"进得去"：进入余量 <10% 的类目，低评论品分不到一成月销，测了也白测
    market: {top3BrandMax: 30, headroomMin: 10},
    deep: 0,
  },
  'selection-brand': {
    num: 20,
    name: '品牌精品选品',
    platform: 'amazon',
    basis: '精品线：售价 ≥$30、评分 ≥4.3、月销售额 ≥$6,000、履约费占售价 ≤25%；评论上限放到 500（精品不怕多评论）',
    product: {priceMin: 30, starMin: 4.3, revenueMin: 6000, fulfillmentShareMax: 0.25},
    market: {priceMin: 30},
    // 精品线（2026-12-01）：mode=premium 会启用「精品单品评审」报告段
    mode: 'premium',
    deep: 6,
    // 精品可能要做私模/备 30–45 天货，$500 首单线对精品不现实
    capitalCapUsd: 1500,
    // 精品看的是"能不能长期站住"，余量线比精铺松一点，但资金线更硬
    mainGapPt: 12,
    trialGapPt: 8,
  },
  'selection-follow': {
    num: 21,
    name: '跟卖爆款选品',
    platform: 'amazon',
    basis:
      '只看月销榜：月销 ≥500、月销售额 ≥$15,000、上架 ≥6 个月的已验证爆款；不要求"未进 Top100"（爆款本来就在榜上）',
    source: 'sales',
    product: {salesMin: 500, revenueMin: 15000, ageMonthsMin: 6, reviewMax: 5000, requireRank: false},
  },
  'selection-original': {
    num: 22,
    name: '原创开发选品',
    platform: 'amazon',
    basis:
      '留给原创的缝：售价 ≥$25、同款评论 ≤200、类目 Top3 品牌份额 ≤40%、进入余量 ≥10%（没被大牌焊死）；两路货源都看',
    source: 'both',
    product: {priceMin: 25, reviewMax: 200},
    market: {priceMin: 25, top3BrandMax: 40, headroomMin: 10},
  },
  'selection-tiktok-trend': {
    num: 49,
    name: 'TikTok 趋势选品',
    platform: 'tiktok',
    basis: 'TikTok Shop 美国站畅销榜里首次曝光 1–9 个月、月销 ≥200 的新起量品；TikTok 没有 CPC/转化率，广告可投性未知',
    product: {ageMonthsMin: 1, ageMonthsMax: 9, salesMin: 200, fulfillmentShareMax: null},
  },
  'temu-trend-selection': {
    num: 55,
    name: 'Temu 趋势选品',
    platform: 'temu',
    basis: 'Temu 畅销榜里上架 1–9 个月、月销 ≥300 的新品；Temu 没有趋势接口，只看当前月销',
    product: {ageMonthsMin: 1, ageMonthsMax: 9, salesMin: 300, fulfillmentShareMax: null},
  },
  'shopee-trend-selection': {
    num: 59,
    name: 'Shopee 趋势选品',
    platform: 'shopee',
    site: 'SG',
    basis:
      'Shopee 新加坡站畅销榜里上架 1–9 个月、月销 ≥100 的新品；价格带换成新币口径前，售价线不设（传 --price-min/max 自己给）',
    product: {
      ageMonthsMin: 1,
      ageMonthsMax: 9,
      salesMin: 100,
      priceMin: null,
      priceMax: null,
      fulfillmentShareMax: null,
    },
  },
  'tiktok-video-selection': {
    num: 62,
    name: 'TikTok 视频带货选品',
    platform: 'tiktok',
    basis:
      'TikTok 畅销榜默认线选品（只选品）；带货视频（播放/点赞/达人数）不随选品一起采——省积分，入选名单定了再按报告末尾给的 dive 命令单独查',
    dive: {videos: true},
  },
  'tiktok-similar-product': {
    num: 64,
    name: 'TikTok 相似品机会挖掘',
    platform: 'tiktok',
    needsTerm: true,
    basis: '拿你给的产品名/品类词当唯一方向词，盘该词下同款有多少、头部多强、还有没有差异化空间',
    directionsFromTerm: true,
  },
  'walmart-trend-selection': {
    num: 67,
    name: 'Walmart 趋势选品',
    platform: 'walmart',
    basis: 'Walmart 类目 Top100 里月销 ≥300、评论 ≤500 的品（Walmart 不给上架日期，趋势只能看当前销量）',
    product: {salesMin: 300, fulfillmentShareMax: null},
  },
  'temu-filter-scan': {
    num: 74,
    name: 'Temu 筛选蓝海扫描',
    platform: 'temu',
    basis:
      'Temu 畅销榜按品级硬线筛：月销 ≥300、评论 ≤200 的低评高销品（原"40+ 维穷举扫描"的说法作废：平台没给那么多可筛维度）',
    product: {salesMin: 300, reviewMax: 200, fulfillmentShareMax: null},
  },
  'walmart-hot-keyword-scan': {
    num: 75,
    name: 'Walmart 热词榜选品',
    platform: 'walmart',
    basis:
      '先取 Walmart 关键词周榜第一页（接口按周搜索量排名）当方向词，再逐词找细分类目、拉 Top100 判品；榜上混着影视/成人/品牌词，靠共识黑名单剔掉对应的类目',
    directionsFrom: 'hotKeywords',
  },
  'reddit-demand-mining': {
    num: 76,
    name: 'Reddit 需求挖掘选品',
    platform: 'amazon',
    needsTerm: true,
    basis:
      '先在 Reddit 搜你给的痛点词，从帖子的 product 字段里数出被反复提到的产品词当方向词，再走亚马逊选品做搜索量实证',
    directionsFrom: 'reddit',
  },
  'selection-hidden-profit-index': {
    num: 80,
    name: '隐赚指数蓝海选品',
    platform: 'amazon',
    source: 'index',
    basis:
      '默认档：方向词 → 细分类目 → 隐赚榜 + 可选月销榜 → 品级硬线（月销 ≥100、月销售额 ≥$3,000、评论 ≤500、评分 ≥4.0、广告费占比 ≤50%、履约费占比 ≤30%）；售价线取消——15–40 会误杀 $40–80 里付得起广告的品，价格改为报告事实，不再当否决线（2026-11-30）',
    // 2026-11-30：只取消售价线。月销/评论/评分/广告/履约这些"能不能做"的线保留；
    // 取消价格线的代价是贵品会进来，所以报道里必须带价格与趋势，由深挖算账再判。
    product: {priceMin: null, priceMax: null},
    market: {priceMin: null, priceMax: null},
  },
  'selection-ali1688-sourcing': {
    num: 50,
    name: '1688 供应链选品',
    platform: 'amazon',
    needsTerm: true,
    directionsFromTerm: true,
    deep: 3,
    basis:
      '从货源倒推：拿你给的产品词当唯一方向词选品，入选的品当场走 1688 以图搜货 → 阶梯报价 → 到岸成本 → 毛利与广告可投性（深挖算账开 3 个）；1688 报价是相似品挂牌，拿样前只当成本数量级',
  },
  'shopee-blue-ocean': {
    num: 81,
    name: 'Shopee 蓝海选品',
    platform: 'shopee',
    site: 'SG',
    basis: 'Shopee 新加坡站畅销榜默认线：评论 ≤500、评分 ≥4.0；售价线不设（新币口径，自己传 --price-min/max）',
    product: {priceMin: null, priceMax: null, fulfillmentShareMax: null},
  },
  'walmart-blue-ocean': {
    num: 82,
    name: 'Walmart 蓝海选品',
    platform: 'walmart',
    basis: 'Walmart 类目 Top100 默认线：月销 ≥100、售价 15–40、评论 ≤500、评分 ≥4.0',
    product: {fulfillmentShareMax: null},
  },
  'temu-blue-ocean': {
    num: 83,
    name: 'Temu 蓝海选品',
    platform: 'temu',
    basis: 'Temu 畅销榜默认线：评论 ≤500、评分 ≥4.0；售价线不设（自己传 --price-min/max）',
    product: {priceMin: null, priceMax: null, fulfillmentShareMax: null},
  },
  'temu-low-price-check': {
    num: 58,
    name: 'Temu 低价带机会体检',
    platform: 'temu',
    basis:
      'Temu 畅销榜里售价 ≤$5 的品按品级硬线筛（评论 ≤500、评分 ≥4.0）；$5 这条低价线是我定的（Temu 整体价低），自己用 --price-ceiling 改',
    product: {priceMin: null, priceMax: 5, fulfillmentShareMax: null},
  },
  'tiktok-blue-ocean-creator': {
    num: 84,
    name: 'TikTok Shop 蓝海选品与达人寻源',
    platform: 'tiktok',
    basis:
      'TikTok 畅销榜默认线选品（只选品）；带货达人清单（谁在带、粉丝多少）不随选品一起采——省积分，入选名单定了再按报告末尾给的 dive 命令单独查',
    dive: {creators: true},
  },
});

export const SELECT_PRESET_KEYS = Object.freeze(Object.keys(SELECT_PRESETS));
/**
 * 非自定线预设登记表（铁律 4：阈值分清平台规则 / 行业口径 / 自定线，不留外部出处链接）。
 *
 * 现状（2026-12-02 盘）：**38 条预设全部是自定线。**
 * 这不是"忘了写"，是实情——所以这里空着，别在 basis 里含糊地说"业内"。
 * tests/presets-honesty.test.mjs 会拦住"basis 提到外部依据却没登记"的情况。
 */
export const BASIS_CITED = Object.freeze({});
/** 按编号或键取预设 */
export function findSelectPreset(keyOrNum) {
  if (keyOrNum === undefined || keyOrNum === null || keyOrNum === '')
    return SELECT_PRESETS['selection-hidden-profit-index'];
  const s = String(keyOrNum);
  return SELECT_PRESETS[s] ?? Object.values(SELECT_PRESETS).find((p) => String(p.num) === s) ?? null;
}
/**
 * 这条打法不给词能不能跑：绝大多数预设没词也能跑（按默认方向词盲扫），只有"从词来"的几条必须给词。
 * 入口据此决定"跳过并说明"，而不是让程序跑到一半报错，更不是把整类选品当成"必须先有商品"。
 * 口径与 select.mjs 自己的检查一致（needsTerm 可用 --directions 顶替；Reddit / 社媒只要 --term）。
 * @param {string|object} presetKey 预设键、编号或预设对象
 * @param {object} [args] 命令行参数
 * @returns {'term'|'directions'|null} 缺的参数名；不缺返回 null
 */
export function missingDirectionArg(presetKey, args = {}) {
  const preset = presetKey && typeof presetKey === 'object' ? presetKey : findSelectPreset(presetKey);
  if (!preset) return null;
  const has = (k) => args?.[k] !== undefined && args?.[k] !== null && args?.[k] !== '';
  const from = has('directions-from') ? String(args['directions-from']) : preset.directionsFrom;
  if (from === 'reddit' || from === 'social') return has('term') ? null : 'term';
  if (preset.needsTerm) return has('term') || has('directions') ? null : 'term';
  return null;
}
/** 预设 → 默认收窄线（没写的项沿用 NARROW）。priceMin/priceMax 为 null = 不设价格线 */
export function narrowOf(preset) {
  const p = preset ?? {};
  return {
    product: {...NARROW.product, ...(p.product ?? {})},
    market: {...NARROW.market, ...(p.market ?? {})},
  };
}
