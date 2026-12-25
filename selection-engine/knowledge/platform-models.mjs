// platform-models.mjs — 六个平台各自"卖家在里面扮演什么角色"，以及这件事怎么影响数据判断。
//
// 用途：
//   同一个品在 Temu 和亚马逊是两门不同的生意——Temu 全托管你是供货商（平台核价、平台定价、
//   平台发货），亚马逊你是自己开店自己买流量。拿着亚马逊的打法去 Temu 会亏，反过来也一样。
//   更要紧的是：**平台模式决定了哪些数据有意义**。Temu 全托管没有"店铺运营"，
//   所以"店铺漏斗"这种事根本取不到数——不是取数偷懒，是那个位置本来就不存在。
//
// 纪律：
//   ① 每条标置信度：official（平台官方）/ documented（有公开文档或行业共识）/ third-party（二手分析）；
//   ② **第三方给的数字一律标二手并附来源日期**，不许当成平台官方口径复用；
//   ③ 本文件不产生市场数字，只回答"这门生意怎么运转"。

export const PLATFORM_MODELS_AS_OF = '2026-11-27';
export const PLATFORM_MODELS_VERSION = 1;

/** @type {Readonly<Record<string, object>>} */
export const PLATFORM_MODELS = Object.freeze({
  amazon: {
    label: '亚马逊',
    role: '自己开店、自己定价、自己买流量、自己担库存',
    pricing: '自己定价（佣金 + 履约费从售价里扣）',
    traffic: '搜索为主 + 广告加速；自然位靠关键词与转化表现累积',
    fulfillment: '自己选 FBA 或自发货',
    listingOwnership: 'Listing 是自己的资产，可以长期养评分与评价',
    entryBarrier: '品牌备案、类目审核、认证合规（见 certification-matrix.mjs）',
    typicalFailure: '红海标品 + 没评价 + 不让降价 = 广告救不了（见 failure-patterns / ad-strategy）',
    dataImplication: '六平台里唯一有机会榜（隐赚指数）、CPC/转化率、退货率、中国卖家占比、子类目名次',
    confidence: 'documented',
  },
  shopee: {
    label: 'Shopee',
    role: '自己开店，但生意建立在低价 + 包邮上',
    pricing: '自己定价，但活动价与运费分摊实际决定到手价',
    traffic: '活动位与免运标是主要入口；搜索权重低于活动资源',
    fulfillment: '自发货为主（跨境/本地仓）',
    listingOwnership: 'Listing 是自己的，但同款比价激烈、生命周期短',
    entryBarrier: '低（开店门槛低），难在毛利',
    typicalFailure: '把包邮和活动分摊漏算，看着有单其实没利润',
    // 二手：第三方卖家分析提到免运计划要卖家分摊成本，有人估算单笔让出可达两成——这是二手估算，不是平台口径
    dataImplication:
      '有类目畅销榜、上架日期、走势、关键词索引；**没有点击与转化率**；月销是近 30 天滚动；**没有评论数分档**，算不出进入余量',
    caveats: [
      '免运/活动要卖家分摊成本，第三方分析估算单笔让利可达约两成（third-party，2026-11-27 查证）——只当量级，不当平台费率',
    ],
    confidence: 'documented',
  },
  tiktok: {
    label: 'TikTok Shop',
    role: '自己开店，但流量主要靠达人带，不靠搜索',
    pricing: '自己定价 + 给达人佣金',
    traffic:
      '联盟达人（Affiliate）为主：Open Collaboration（商品对所有达人可见、达人申请）与 Targeted Collaboration（卖家定向邀约）',
    fulfillment: '自发货 / 平台仓（按站点）',
    listingOwnership: 'Listing 是基础，真正决定量的是内容与达人',
    entryBarrier:
      '店铺体验分门槛；联盟开放合作要求店铺体验分达标（官方学习中心写明需 3.5 分以上、近 90 天至少 30 单才可见该分数）',
    typicalFailure: '按亚马逊那套铺关键词，结果没有内容也没有达人，等于没流量入口',
    dataImplication:
      '有类目畅销榜、上架日期、走势、达人/视频数据；**没有关键词搜索量与 CPC**；star=0 是无评分哨兵；**没有评论数分档**，算不出进入余量',
    confidence: 'official',
    sources: ['TikTok Shop 学习中心：Affiliate / Open Collaboration 与店铺体验分说明（2026-11-27 查证）'],
  },
  temu: {
    label: 'Temu',
    role: '两种模式，角色完全不同：全托管=供货商，半托管=经营者',
    pricing: '全托管由平台核价、卖家竞价供货（**卖家没有定价权**）；半托管卖家自主定价、平台抽佣',
    traffic: '平台分配（全托管）/ 卖家自运营（半托管）',
    fulfillment: '全托管由平台负责跨境物流与履约；半托管卖家自备海外仓与配送',
    listingOwnership: '全托管下 Listing 与运营都归平台；半托管才归卖家',
    entryBarrier: '全托管看供货价与产能；半托管要海外仓与运营能力',
    typicalFailure: '用全托管的"省心"预期做半托管（费用项多、波动大），或用半托管的利润预期做全托管（利润被核价锁死）',
    dataImplication:
      '只有 Top-100 窗口月销与畅销榜；**没有趋势接口、没有关键词口子**；全托管卖家没有"店铺运营"数据可言；**没有评论数分档**，算不出进入余量',
    caveats: [
      '半托管按类目抽佣约 6%–15%、需保证金、需自建或租海外仓（third-party 行业分析，2026-11-27 查证）——只当量级',
      '两种模式在一定期限内不能互切（third-party），签之前先确认',
    ],
    confidence: 'documented',
  },
  walmart: {
    label: 'Walmart',
    role: '自己开店、自己定价，履约走 WFS 或自发货',
    pricing: '自己定价（佣金 + WFS 费）',
    traffic: '搜索 + 广告；竞争密度低于亚马逊',
    fulfillment: 'WFS / 自发货',
    listingOwnership: 'Listing 是自己的',
    entryBarrier: '需要美国公司/税号等资质（具体以官方招商页为准，本文件未核实）',
    typicalFailure: '把亚马逊的选品结论直接搬过来——两边的类目结构和价格带都不一样',
    dataImplication:
      '只有 Top-100 一个入口、**不给上架日期**、变体接口回日销序列不是逐变体明细；**没有评论数分档**，算不出进入余量',
    confidence: 'documented',
  },
  ali1688: {
    label: '1688',
    role: '采购端，不是销售端——你在这里是买家',
    pricing: '阶梯报价按采购量走',
    traffic: '不适用',
    fulfillment: '不适用',
    listingOwnership: '不适用',
    entryBarrier: '无',
    typicalFailure: '把挂牌价当成交价；把相似品当同款',
    dataImplication: '报价是相似品挂牌，**拿样前只当成本数量级**；不出到岸成本（不给重量）',
    confidence: 'documented',
  },
});

/** 平台列表（顺序固定，报告里照这个排） */
export const MODELED_PLATFORMS = Object.freeze(Object.keys(PLATFORM_MODELS));

/**
 * "在这个平台上做，意味着什么"。给选品/跨平台对比用。
 * 没建模的平台返回 null 并说明——不猜。
 */
export function enteringImplications(platform) {
  const m = PLATFORM_MODELS[String(platform ?? '').toLowerCase()];
  if (!m)
    return {ok: false, platform, note: `这个平台没有建模（已建模：${MODELED_PLATFORMS.join(' / ')}），不猜它怎么运转`};
  return {
    ok: true,
    platform,
    label: m.label,
    role: m.role,
    pricing: m.pricing,
    traffic: m.traffic,
    typicalFailure: m.typicalFailure,
    dataImplication: m.dataImplication,
    confidence: m.confidence,
    caveats: m.caveats ?? [],
  };
}

/**
 * 跨平台对比时，两家模式差在哪（只比模式，不比销量——销量跨平台不可比，见 comparability.mjs）。
 * @returns {{comparable:string[], notComparable:string[], modelDiffs:Array<{topic:string,a:string,b:string}>}}
 */
export function compareModels(a, b) {
  const ma = PLATFORM_MODELS[String(a ?? '').toLowerCase()];
  const mb = PLATFORM_MODELS[String(b ?? '').toLowerCase()];
  if (!ma || !mb) {
    return {
      comparable: [],
      notComparable: [],
      modelDiffs: [],
      note: `没建模的平台：${[!ma ? a : null, !mb ? b : null].filter(Boolean).join(' / ')}`,
    };
  }
  const topics = [
    ['role', '卖家角色'],
    ['pricing', '定价权'],
    ['traffic', '流量来源'],
    ['fulfillment', '履约责任'],
    ['entryBarrier', '入门门槛'],
    ['typicalFailure', '典型翻车方式'],
  ];
  return {
    comparable: ['商家模式', '定价权归属', '流量来源结构', '履约责任划分', '入门门槛', '典型的失败方式'],
    notComparable: ['销量绝对值', '价格绝对值', '评论数', '转化率（多数平台没有这个口子）'],
    modelDiffs: topics.map(([key, topic]) => ({topic, a: ma[key] ?? null, b: mb[key] ?? null})),
    note: '这一节只比"生意怎么运转"；绝对销量与价格跨平台永不归一（见 comparability.mjs）',
  };
}

/** 渲染成报告段落 */
export function renderModelNotes(platform) {
  const m = enteringImplications(platform);
  if (!m.ok) return [`- ${m.note}`];
  const L = [
    `- 角色：${m.role}`,
    `- 定价权：${m.pricing}`,
    `- 流量：${m.traffic}`,
    `- 典型翻车：${m.typicalFailure}`,
    `- 这个模式决定了数据长什么样：${m.dataImplication}`,
  ];
  for (const c of m.caveats) L.push(`- 二手口径（只当量级，不当平台费率）：${c}`);
  return L;
}

/** 自检：每条都写全六个维度、置信度合法、二手数字必须标出来 */
export function platformModelAudit() {
  const problems = [];
  const dims = [
    'role',
    'pricing',
    'traffic',
    'fulfillment',
    'listingOwnership',
    'entryBarrier',
    'typicalFailure',
    'dataImplication',
    'confidence',
  ];
  for (const [name, m] of Object.entries(PLATFORM_MODELS)) {
    for (const d of dims) if (!m[d]) problems.push(`${name} 缺 ${d}`);
    if (!['official', 'documented', 'third-party'].includes(m.confidence))
      problems.push(`${name} 的 confidence 不合法：${m.confidence}`);
    // 二手来源的条目必须自己带 caveats，否则读者会把二手数字当平台口径
    if (m.confidence === 'third-party' && !m.caveats?.length) problems.push(`${name} 标了 third-party 却没写 caveats`);
  }
  return {ok: problems.length === 0, problems, asOf: PLATFORM_MODELS_AS_OF, count: Object.keys(PLATFORM_MODELS).length};
}
