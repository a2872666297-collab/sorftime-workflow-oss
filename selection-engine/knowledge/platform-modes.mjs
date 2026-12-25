// knowledge/platform-modes.mjs — 各平台的**运营模式轴**
//
// 为什么不能套亚马逊：亚马逊的模式轴是「铺货/精铺/精品」（选品策略）+ FBA/FBM（履约）。
// 其他平台各有自己的模式轴，硬套会得到"看不出区别"的结论：
//   - Temu：模式轴是**托管与发货**（全托管 / 半托管 Y1 / 半托管 Y2 / 本土店）——定价权在谁手上才是关键
//   - TikTok Shop：模式轴是**内容与渠道**（达人带货 / 品牌自播 / 短视频 / 商城货架）——流量从内容来，不从搜索来
//   - Shopee：模式轴是**店铺主体**（本土店 / 跨境店）——两套成本结构与流量权重，不是"运营深浅"的区别
//   - Walmart：模式轴是**履约与供应链**（WFS / 卖家自发货 SFS / DSV 供应商直发）
//
// 纪律：本文件只写"这个平台有哪几种模式、各自代价是什么"，**不写阈值**（阈值在 playbooks.mjs / methodology.mjs）。
// 推荐逻辑在 programs/select/modes.mjs 的 platformModeOf()。

const M = (o) => Object.freeze(o);

export const PLATFORM_MODES = Object.freeze({
  amazon: Object.freeze({
    platform: 'amazon',
    axis: '履约方式',
    // 亚马逊的选品策略轴（铺货/精铺/精品）在 STRATEGIES 里；这里只管履约。
    modes: Object.freeze({
      fba: M({
        id: 'fba',
        name: 'FBA / 平台仓',
        what: '入亚马逊仓，平台拣配发货，吃 Prime 流量',
        when: '轻小件（≤2kg）、单价 ≥$15、要 Prime 标',
        risk: '仓储费 + 长期库龄附加费，滞销压钱',
      }),
      fbm: M({
        id: 'fbm',
        name: 'FBM 自发货',
        what: '国内或海外仓直发，自己承担时效与退货',
        when: '重大件（>2kg）或单价 >$80，平台仓费不划算',
        risk: '时效评分与退货成本自己扛',
      }),
      overseas: M({
        id: 'overseas',
        name: '海外仓',
        what: '先备货到海外仓，本地发货',
        when: '要 3–5 天时效、做复购、重货',
        risk: '压货资金大，滞销要清仓',
      }),
    }),
  }),

  temu: Object.freeze({
    platform: 'temu',
    axis: '托管与发货模式',
    modes: Object.freeze({
      full: M({
        id: 'full',
        name: '全托管',
        what: '卖家只把货发到平台国内指定仓，定价/上架/推广/物流/客服/售后全归平台；交保证金、按供货价结算；2026 年 5–6 月起平台另按扣运费后的售价抽佣（行业报道 5%–11%，视品类、单价而定，没有官方公开的统一费率表，准数看后台结算）',
        when: '无品牌、能批量稳定供货、不想管运营',
        risk: '**定价权完全不在你手上**：平台核价压毛利，你只剩供货差价',
      }),
      semiY1: M({
        id: 'semiY1',
        name: '半托管 Y1',
        what: '海外仓备货、自主定价与履约，平台管流量',
        when: '已有海外仓与跨境履约能力',
        risk: '自主定价但要自己扛履约与退货',
      }),
      semiY2: M({
        id: 'semiY2',
        name: '半托管 Y2（国内跨境直发）',
        what: '国内直发，发货时效放宽到 9 个工作日、整体履约约 14 天；接近 FBM 但定价权仍在平台',
        when: '没有海外仓、货在国内、能接受 14 天履约',
        risk: '时效长导致差评与退款，且核价仍由平台',
      }),
      local: M({
        id: 'local',
        name: '本土店',
        what: '当地主体 + 本地发货',
        when: '有当地公司与本地仓',
        risk: '主体与税务成本高',
      }),
    }),
  }),

  tiktok: Object.freeze({
    platform: 'tiktok',
    axis: '内容与渠道模式',
    modes: Object.freeze({
      affiliate: M({
        id: 'affiliate',
        name: '达人带货',
        what: '寄样/设佣，让达人矩阵拍视频挂车',
        when: '产品能在镜头前演示出效果、佣金空间够（行业口径 10–30%）',
        risk: '达人产能不可控，爆量靠人；佣金吃掉毛利',
      }),
      selfLive: M({
        id: 'selfLive',
        name: '品牌自播',
        what: '自己开直播间卖',
        when: '有直播团队与主播',
        risk: '人力与场景成本高，停播就断量',
      }),
      shortVideo: M({
        id: 'shortVideo',
        name: '短视频带货',
        what: '自己或达人拍短视频挂车',
        when: '有可视化卖点、能批量产出素材',
        risk: '内容产能是瓶颈，单条爆款不可复制',
      }),
      mall: M({
        id: 'mall',
        name: '商城货架',
        what: '靠站内搜索与推荐货架成交',
        when: '有价格力、评价积累与关键词布局',
        risk: '没有内容流量就拼价格',
      }),
    }),
  }),

  shopee: Object.freeze({
    platform: 'shopee',
    axis: '店铺主体',
    modes: Object.freeze({
      local: M({
        id: 'local',
        name: '本土店',
        what: '当地主体 + 当地仓储；平台通常给流量倾斜，商品页显示"现货"，佣金更低（部分地区新店前 120 天或出够 100 单免佣）',
        when: '有当地公司主体与本地仓',
        risk: '主体、税务与合规成本；资金压在本地',
      }),
      crossBorder: M({
        id: 'crossBorder',
        name: '跨境店',
        what: '国内发货，物流 5–15 天，流量权重通常低于本土店，部分类目受限',
        when: '没有当地主体，先跑销量验证',
        risk: '时效长、权重低、类目受限，退货与差评压力大',
      }),
    }),
  }),

  walmart: Object.freeze({
    platform: 'walmart',
    axis: '履约与供应链模式',
    modes: Object.freeze({
      wfs: M({
        id: 'wfs',
        name: 'WFS 沃尔玛履约',
        what: '入沃尔玛仓，平台拣配；通常流量权重更高、前台有 Walmart 履约标识',
        when: '轻小件、在 WFS 尺寸重量上限内、要流量权重',
        risk: '入仓门槛（尺寸/重量/禁售）与仓储费',
      }),
      sfs: M({
        id: 'sfs',
        name: '卖家自发货 SFS',
        what: '库存放国内或美国第三方海外仓，自行发货、客服与售后',
        when: '重大件、超 WFS 限制、或要自己控时效',
        risk: '时效与售后全自己扛，权重通常低于 WFS',
      }),
      dsv: M({
        id: 'dsv',
        name: 'DSV 供应商直发',
        what: '订单由供应商直接从仓库发给消费者，前台可显示 Shipped by Walmart；需 API 对接',
        when: '有稳定供应链与系统对接能力',
        risk: '轻资产但对供应链响应要求高，出问题直接算你的',
      }),
    }),
  }),
});

/** 某平台的模式轴；未知平台返回 null（调用方必须当"没有这个轴"处理，不许套亚马逊） */
export function platformModesOf(platform) {
  return PLATFORM_MODES[String(platform ?? '').toLowerCase()] ?? null;
}

/**
 * 各平台**还不能进选品流程**的接口，以及卡在哪（2026-12-01 盘点）。
 * 写在这里而不是只写在提交信息里：下一轮接手的人要能一眼看到"为什么没接"。
 * status：todo = 能接但还没做；wontDo = 决定不接（原因写在 blocked）；
 *         done = 已接（留着是为了记住"曾经接过什么、怎么验证的"）。
 */
export const PLATFORM_INTERFACE_GAPS = Object.freeze([
  {
    platform: 'shopee',
    tool: 'shopee_shop_request',
    status: 'done',
    blocked: '',
    value: '店铺画像（本土/跨境、评分、商品数）',
    cost: '1 积分/次',
    note: 'shopId 已于 2026-12-01 提到产品行顶层（CACHE_SCHEMA 2→3）',
  },
  {
    platform: 'temu',
    tool: 'temu_shop_request',
    status: 'done',
    blocked: '',
    value: '店铺画像（全托管/半托管、粉丝、月销额）',
    cost: '1 积分/次',
    note: '2026-12-01 冒烟实测：传展示名 "ZHNC" 回 {模式: 全托管, 评分 4.7}。Temu 没有对手信号，店铺是唯一对手证据',
  },
  {
    platform: 'tiktok',
    tool: 'tiktok_shop_search_from_name',
    status: 'done',
    blocked: '',
    value: '卖家店铺（官方店/评分/在售数/粉丝/月销额）',
    cost: '2 积分/次',
    note: '2026-12-01 冒烟实测：真字段是 seller_star / seller_product_count / monthly_sale_amount / fans_count；以前误取 shop_star(不存在) 与 product_count(当前类目数)',
  },
  {
    platform: 'tiktok',
    tool: 'tiktok_brand_search_from_name',
    status: 'todo',
    blocked:
      '**没有锚点**：接口按品牌名查，但 TikTok 商品行不给品牌名。2026-12-01 复核（新一轮实跑）：入选品 2 个，`brand` 字段 2/2 全是 null（商品行里 brand_name 缺失/空串）。行上取到品牌名之前接不上，不是"没排期"',
    value: '品牌矩阵（同品牌有几个店、卖什么）',
    cost: '2 积分/次',
  },
  {
    platform: 'tiktok',
    tool: 'tiktok_author_request / tiktok_video_request',
    status: 'wontDo',
    blocked:
      '单条详情要 author_id / video_id。信号阶段已有"达人清单 + 带货视频"的汇总形态，足够回答"谁在带、带得动吗"；为了单个达人/视频再花 2 次调用，信息增量小于成本',
    value: '单个达人/视频深挖',
    cost: '2 积分/次',
  },
  {
    platform: 'shopee',
    tool: 'shopee_keyword_relation_results',
    status: 'done',
    blocked: '',
    value: '词→卖得好的商品（发现通道，跨类目）',
    cost: '1 积分/次',
    note: '2026-12-01 核对：**已经接上了**，在 market 的 keyword 视角（programs/market/flow.mjs 的 keywordReport 里 `kw-rel-*` 那段）；这里写 todo 是过期的。2026-12-01 直调复核：回结构化商品行（id/title/price/sales），可以作为"词→品"的发现面，只是选品主通道仍是类目榜',
  },
  {
    platform: 'temu',
    tool: 'temu_category_request',
    status: 'done',
    blocked: '',
    note: '2026-12-01 核对：这条**早就接上了**——adapters/temu.mjs 的 listBestSellers 主通道就是它（调用台账里每次 Temu 跑都有 temu_category_request）。之前这里写 todo 是过期的，把它误记成"走 product_search"',
    value: '类目内畅销榜',
    cost: '1 积分/次',
  },
  {
    platform: 'walmart',
    tool: 'walmart_keyword_extends',
    status: 'done',
    blocked: '',
    value: '长尾词面 + 首页均值（均价/平均评论/平均星级）',
    cost: '1 积分/次',
    note: '2026-12-01 核对：**已经接上了**，在 market 的 keyword 视角（programs/market/flow.mjs 的 keywordReport 里 `kw-extends-*` 那段）；这里写 todo 是过期的。2026-12-01 直调复核：回包除了长尾词还带 firstPageAvgPrice / firstPageAvgReviews / firstPageAvgStar，正好是"这个位置好不好进"的判断面',
  },
]);
