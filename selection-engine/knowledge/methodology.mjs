// knowledge/methodology.mjs — **选品方法论：唯一权威**
//
// 判据反复变更的根因往往不是判据写错，是**没有先把方法论定下来**——
// 改的是代码，不是方法，所以每次都能"通过测试却不成立"。
//
// 规则：**先改这个文件，再改代码；代码只能实现这里写下的步骤与判据。**
// tests/methodology.test.mjs 会强制：
//   ① 预设里出现的每一条阈值，必须挂在这个文件的某个阶段上（不许有编外阈值）；
//   ② 每个阶段要求的证据，必须能对应到一个适配器 caps（不许要求拿不到的数据）；
//   ③ 阶段顺序 = 报告里的执行顺序。
//
// 核心步骤框架：
//   ① 先类目、再细分市场、再单品——先看赛道，避免跳过类目直接看单品；
//   ② 类目筛三个硬指标：市场容量、头部垄断度、增长趋势。
//   ③ 细分市场看：中国卖家占比、新品占比、评论余量（长尾能不能挤进去）。
//   ④ 单品看：月销、月销售额、评论数、评分、价格带、上架时间。
//   ⑤ 供应链：1688 有没有同款、给不给包装重量（算不出账就不做，标待核）。
//   ⑥ 风险：专利、变体、差评、合规认证。
//   ⑦ 资金：首单占用、回本、广告余量。
//
// 数据拿不到时的统一纪律（每一步都同一套）：
//   - 该阶段的**否决性**判据缺数据 → 这个品/类目记「待核」，不进"可做"；
//   - 只是**参考性**判据缺数据 → 记「没采到」，继续走，但报告必须列出来；
//   - 不许用默认值、0、行业惯例顶替。

/** 判据性质：否决 = 缺了就不能说"可做"；参考 = 缺了只记录 */
export const GATE_KIND = Object.freeze({VETO: '否决', REF: '参考'});

/**
 * 平台差异的**执行顺序**（2026-12-10 修正：Amazon 保留隐赚榜入口，但"验类目"必须是硬闸）：
 *
 * - Amazon：3→1→2→4→5→6。
 *   3 是**发现**：隐赚榜只能按词查，先扫榜、品自带子类目，按类目归堆。
 *   1 是**验类目**：走势 / 集中度 / 进入余量三道硬闸，过不了整类不要——这一步不许跳过。
 *   2 是**类目内取品**：过闸类目按 node_id 拉品，再按品级线判。
 *   2026-12-09 那一轮翻车不是因为用了隐赚榜，是**18 个类目一个没验**：走势没查、
 *   集中度没拦、平均评论几千条也照过，结果 42 个可做全是大路货日用品。
 *   2026-12-10 一度改成 1→2→3（类目树优先），但全量扫类目树成本高、也不是用户要的入口，改回本顺序。
 *   落地见 programs/blueocean.mjs + programs/blueocean/rules.mjs。
 * - 其他平台：没有机会榜，只能 1→2→3→4→5→6（先类目、再细分市场、再单品）。
 */
export const STAGE_ORDER_BY_PLATFORM = Object.freeze({
  amazon: [3, 1, 2, 4, 5, 6],
  default: [1, 2, 3, 4, 5, 6],
});

/** 某平台的执行顺序（未知平台用通用顺序） */
export function stageOrder(platform) {
  return STAGE_ORDER_BY_PLATFORM[String(platform ?? '').toLowerCase()] ?? STAGE_ORDER_BY_PLATFORM.default;
}

/**
 * 各平台的**入口信号与本地判据**（2026-12-01 固化）。
 * 为什么必须分开：每个平台"能看什么"完全不同——TikTok 看达人和内容，Temu 看价格带与上架时间，
 * Shopee 看飙升榜与站点节庆，Walmart 看类目 Top100 与 WFS 费用。用一套亚马逊的思路套过去，
 * 得到的只能是"看不出来"或"看错了"。
 *
 * impossible：这个平台**拿不到**的判据。必须与适配器 caps 一致（测试会核对），
 * 报告要在对应阶段标 ⚠ 而不是假装做完了。
 */
export const PLATFORM_PROFILE = Object.freeze({
  amazon: {
    entry:
      '隐赚榜（potential_product）按词扫 → 品自带子类目归堆 → 类目三道硬闸（走势 / 集中度 / 进入余量）→ 过闸类目按 node_id 拉品',
    order: [3, 1, 2, 4, 5, 6],
    must: ['低评论+高月销', '隐赚指数（同品类内相对值，不跨类比）', '关键词 CPC/转化率（算广告余量）', '类目退货率'],
    impossible: [],
  },
  tiktok: {
    entry: '类目畅销榜 + 达人/视频侧信号（谁在带、带多少条）',
    order: [3, 1, 2, 4, 5, 6],
    must: [
      '达人层级与粉丝画像',
      '佣金比例区间',
      '能不能在镜头前演三分钟',
      '内容热点（常滞后于货架电商，可拿亚马逊/Temu 已验证的品重做）',
    ],
    impossible: ['keywords', 'keywordCpc', 'productFacts'],
  },
  temu: {
    entry: '类目热销榜 + 价格带（$10 家居收纳、$15–25 宠物、$20 内个护小电器）',
    order: [1, 3, 2, 4, 5, 6],
    must: [
      '销量趋势（短期流量款 vs 长期动销）',
      '在架商品上架时间（赛道刚起还是已卷两年）',
      '同款价格区间（自己做进去还剩多少空间）',
      '托管模式（半托管自主定价并承担履约 / 全托管平台核价）',
    ],
    impossible: ['keywords', 'keywordCpc', 'productFacts'],
  },
  shopee: {
    entry: '类目飙升榜 + 热搜词（过去 7 天一级类目搜索前 30）+ 站点差异',
    order: [1, 2, 3, 4, 5, 6],
    must: [
      '站点（气候/节庆/消费力差异极大，不能混看）',
      '飙升榜（高增长类目）',
      '本地标杆店铺逆向拆解',
      '应季提前布局',
    ],
    impossible: ['keywordCpc', 'productFacts'],
  },
  walmart: {
    entry: '类目 Top100（按月销降序）+ WFS 费用占比',
    order: [1, 3, 2, 4, 5, 6],
    must: ['WFS 履约费占售价', '上架时间（接口不给，只能看评论时间近似）', 'WFS 禁售与尺寸重量上限'],
    // 注意：退货率不是 caps 键（它属于类目记录的字段），所以不列在这里，只在报告口径里说明拿不到
    impossible: ['keywordCpc', 'adData', 'launchDate'],
  },
});

/** 某平台的画像（未知平台返回 null，调用方必须当"没有方法论"处理，不许套亚马逊） */
export function platformProfile(platform) {
  return PLATFORM_PROFILE[String(platform ?? '').toLowerCase()] ?? null;
}

/**
 * 六个阶段。顺序就是执行顺序，也是报告里的顺序。
 * requiredCaps：这个阶段至少要有的适配器能力（caps 键）；缺了整段标「没采到」而不是跳过不说。
 */
export const METHODOLOGY = Object.freeze([
  {
    id: 1,
    name: '类目筛选',
    // 这一步**不许**依赖机会榜（铁律 8）：potential_product 没有类目参数，只能按词查，
    // 它决定不了"哪个类目值得进"。类目去留只认类目接口（容量/集中度/自营/走势）。
    discoveryOnly: false,
    question: '哪些类目值得进去做（市场够大、不被头部焊死、没在退潮）',
    requiredCaps: ['ownedShare', 'categoryTrend'],
    gates: [
      {key: 'market.monthlySalesMin', label: '类目月销规模', kind: GATE_KIND.VETO},
      {key: 'market.top3BrandMax', label: '前三品牌销量占比', kind: GATE_KIND.VETO},
      {key: 'market.top3ProductMax', label: '前三产品销量占比', kind: GATE_KIND.VETO},
      {key: 'market.amazonOwnedMax', label: '自营占比', kind: GATE_KIND.VETO},
      {key: 'market.returnRateMax', label: '类目退货率', kind: GATE_KIND.VETO},
      {key: 'cap.categoryTrend', label: '类目 3 个月走势', kind: GATE_KIND.VETO},
      {key: 'market.priceMin', label: '类目均价下限', kind: GATE_KIND.REF},
      {key: 'market.priceMax', label: '类目均价上限', kind: GATE_KIND.REF},
    ],
  },
  {
    id: 2,
    name: '细分市场分析',
    question: '这个细类里，新品/散户还挤得进去吗',
    requiredCaps: ['chinaSeller', 'subCategoryRank'],
    gates: [
      {key: 'market.chinaSellerMax', label: '中国卖家占比', kind: GATE_KIND.VETO},
      {key: 'market.newShareMin', label: '三个月新品销量占比', kind: GATE_KIND.VETO},
      {key: 'market.avgReviewMax', label: '类目平均评论数', kind: GATE_KIND.VETO},
      {key: 'market.headroomMin', label: '评论余量下限', kind: GATE_KIND.REF},
      {key: 'recon.serpNewFaceShare', label: '首页新面孔位（前 20 位里评论<100 的占比）', kind: GATE_KIND.REF},
      {key: 'recon.serpLowReviewRevenue', label: '首页存在「评论<100 且月销额>$5,000」的品', kind: GATE_KIND.REF},
    ],
  },
  {
    id: 3,
    name: '单品筛选',
    // 两个通道：主通道 product_search（按节点 + 月销/价格/评论带精准筛选）；
    // 发现通道 potential_product（按词、跨类，标 source=index）——后者只补充候选，不参与类目裁决。
    discoveryChannels: ['nodeSearch', 'index'],
    question: '这个品本身的量、价、评论、评分、上架时间够不够格',
    requiredCaps: ['bestSellers'],
    gates: [
      {key: 'product.salesMin', label: '月销下限', kind: GATE_KIND.VETO},
      {key: 'product.salesMax', label: '月销上限（太热=打不进）', kind: GATE_KIND.REF},
      {key: 'product.revenueMin', label: '月销售额下限', kind: GATE_KIND.VETO},
      {key: 'product.priceMin', label: '售价下限', kind: GATE_KIND.VETO},
      {key: 'product.priceMax', label: '售价上限', kind: GATE_KIND.VETO},
      {key: 'product.reviewMax', label: '评论数上限', kind: GATE_KIND.VETO},
      {key: 'product.reviewComfort', label: '评论数舒适线（低于此更有余量）', kind: GATE_KIND.REF},
      {key: 'product.starMin', label: '评分下限', kind: GATE_KIND.VETO},
      {key: 'product.ageMonthsMin', label: '上架月数下限', kind: GATE_KIND.VETO},
      {key: 'product.ageMonthsMax', label: '上架月数上限', kind: GATE_KIND.VETO},
      {key: 'cap.productVeto', label: '标题形态白名单/否决', kind: GATE_KIND.VETO},
    ],
  },
  {
    id: 4,
    name: '供应链与成本',
    question: '1688 有没有同款、给不给重量，到岸成本与毛利算不算得出',
    requiredCaps: ['supplyQuote', 'productFacts'],
    gates: [
      {key: 'product.weightKgMax', label: '单件重量上限', kind: GATE_KIND.VETO},
      {key: 'product.weightKgMin', label: '单件重量下限', kind: GATE_KIND.REF},
      {key: 'cap.supplyQuote', label: '1688 同款报价', kind: GATE_KIND.VETO},
      {key: 'cap.productFacts', label: '单品重量/尺寸', kind: GATE_KIND.VETO},
    ],
  },
  {
    id: 5,
    name: '差异化与风险',
    question: '这个品会不会撞专利、有没有真实差评可改、变体多不多',
    requiredCaps: ['patent'],
    gates: [
      {key: 'cap.patent', label: '专利初筛（关键词级）', kind: GATE_KIND.VETO},
      {key: 'cap.patentImage', label: '外观专利图搜', kind: GATE_KIND.REF},
      {key: 'cap.reviews', label: '差评主题', kind: GATE_KIND.REF},
      {key: 'market.seasonal', label: '季节性开关（只看季节品/只看全年款）', kind: GATE_KIND.REF},
      {key: 'product.requireRank', label: '必须有细分类目名次', kind: GATE_KIND.VETO},
      {key: 'product.excludeBranded', label: '白牌排除已知大牌（商标风险）', kind: GATE_KIND.VETO},
      {key: 'cap.variations', label: '变体族', kind: GATE_KIND.REF},
    ],
  },
  {
    id: 6,
    name: '资金与节奏',
    question: '首单压多少钱、几个月回来、广告还留不留得下空间',
    requiredCaps: ['keywordCpc'],
    gates: [
      {key: 'product.fulfillmentShareMax', label: '履约费占售价', kind: GATE_KIND.VETO},
      {key: 'product.marginMin', label: '毛利率下限（按打法/档位取线）', kind: GATE_KIND.VETO},
      {key: 'capital.gapPt', label: '广告余量（可承受 ACOS − 每单广告费占比）', kind: GATE_KIND.VETO},
      {key: 'cap.adData', label: '广告费占比', kind: GATE_KIND.REF},
      {key: 'cap.keywordCpc', label: '关键词 CPC / 购买转化率', kind: GATE_KIND.VETO},
      {key: 'capital.cashRequiredUsd', label: '首单占用', kind: GATE_KIND.VETO},
      {key: 'capital.paybackMonths', label: '回本月数', kind: GATE_KIND.REF},
    ],
  },
]);

/** 平台能力差异：本平台做不到的阶段，报告里必须写明"这一阶段没做，不是做完了" */
export const PLATFORM_STAGE_NOTES = Object.freeze({
  walmart: {4: 'Walmart 的重量在 listing 内容属性里，能取；但 WFS 费率是二手转述'},
  temu: {4: 'Temu 回包没有重量/尺寸，到岸成本算不出 → 第 4 阶段只能标待核'},
  tiktok: {1: 'TikTok 没有类目大盘快照，第 1 阶段的容量/垄断只能看 Top100 聚合'},
  shopee: {1: 'Shopee 类目指标来自 category_trend 逐维度最新点，不是整类目统计', 4: 'Shopee 回包没有重量/尺寸'},
});

/** 所有阶段里出现过的阈值键（测试用它查"编外阈值"） */
export function allGateKeys() {
  return METHODOLOGY.flatMap((s) => s.gates.map((g) => g.key));
}

/** 某个 cap 被哪个阶段用到 */
export function stagesRequiringCap(cap) {
  return METHODOLOGY.filter((s) => s.requiredCaps.includes(cap)).map((s) => s.id);
}
