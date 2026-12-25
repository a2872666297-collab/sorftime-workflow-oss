// platforms.mjs — 平台 × 字段 × 工具 的唯一映射表
//
// 职责：采集要按平台发请求，日报要按平台统一字段（需求/竞争/利润/进入成本/质量）。
// 两件事都必须查同一张表，否则迟早出现"采集说有利润、日报说没有"的错位。
//
// 字段状态的四档，不是文字游戏，而是日报"缺数据怎么说"的唯一依据：
//   native          本期实测拿到了该字段（日报显示数值 + 来源）
//   not_collected   平台有办法拿，但本期没采（日报显示"缺"，并给出补齐动作）
//   platform_gap    平台接口/工具里没有这个字段（日报显示"缺：平台无此字段"，不许用 0 或估算冒充）
//   not_applicable  该平台不承担这个角色（1688 是供应链、social 是社媒），此字段不适用
//
// 纪律：status 只能靠实测响应或工具清单确认。没实测过的平台一律 not_collected，不写 platform_gap。
// 已有实测依据：
//   - tiktok_category_search / tiktok_product_request 真实响应（2026-11-24）里没有利润、费用、CPC、退货率字段
//   - category_report 真实响应（node 3744031，2026-11-24）里有 category_products_price 利润三元组与 return_rate
//   - keyword_detail 真实响应（storage organizer）里有 cpc / page_estimate_ad_budget
//   - walmart_category_report_by_node_id / temu_category_search / shopee_category_trend 的真实回包夹具
//     （platforms/<平台>/fixtures，2026-11 采集；日报采集的行归一化直接走各平台适配器，离线测试拿同一份夹具验）

/** 日报统一使用的 5 个字段。顺序就是日报里的展示顺序，不要随便改。 */
export const FIELD_KEYS = ['demand', 'competition', 'profit', 'entryCost', 'quality'];

export const FIELD_LABELS = {
  demand: '需求',
  competition: '竞争',
  profit: '利润',
  entryCost: '进入成本',
  quality: '质量',
};

/**
 * 各平台的采集映射（collect）与字段状态（fields）。
 *   collect.<类>.args(…)  发请求的参数；site 由入口的 --site 传进来，不在这里写死，免得 manifest 记的站点和实际请求对不上
 *   marketScope           类目数据的统计窗口（Amazon 是 Top100，TikTok 是 Top300），跨平台对照时必须写明
 *   notes                 这个平台的口径提醒，日报原样印出来（不写死行数之类的会过期的数字）
 */
const PLATFORM_SPECS = {
  amazon: {
    label: 'Amazon',
    site: 'US',
    currency: 'USD',
    role: 'demand',
    live: true,
    defaultFields: ['markets', 'products', 'keywords'],
    marketScope: '类目 Top100 窗口',
    collect: {
      markets: {tool: 'category_report', args: (id, site) => ({node_id: String(id), amz_site: site})},
      products: {tool: 'product_search', args: (id, page, site) => ({node_id: String(id), page, amz_site: site})},
      // 2026-11-27 实测：不传 keyword_support_site 会回 "Please specify the site to query."，US 也必须显式传
      keywords: {tool: 'keyword_detail', args: (kw, site) => ({keyword: String(kw), keyword_support_site: site})},
    },
    fields: {
      demand: {status: 'native', via: 'category_report.top100_monthly_sales_volume（Top100 口径）'},
      competition: {status: 'native', via: 'category_report.top3_product/brand/seller_sales_volume_share'},
      profit: {
        status: 'native',
        via: 'category_report.category_products_price[3..5]（平台给的单 listing 利润，不是我们算的 FBA 费）',
      },
      entryCost: {status: 'native', via: 'keyword_detail.cpc / page_estimate_ad_budget / page_estimate_daily_sales'},
      quality: {status: 'native', via: 'category_report.return_rate / conversion_rate（0 一律按未采到处理）'},
    },
    notes:
      '利润锚点是平台实测值；转化率返回 0 时按未采到处理（实测坑，见 UPGRADE-SPEC §4.1）；新品占比 category_report 不返回，要另采 category_search_from_product_name（未采）。',
  },

  tiktok: {
    label: 'TikTok Shop',
    site: 'US',
    currency: 'USD',
    role: 'demand',
    live: true,
    // 老行为保护：不带 --fields 时只采商品（每天不会多花类目接口的钱）。要看类目指标显式 --fields=markets
    defaultFields: ['products'],
    marketScope: '类目 Top300 窗口',
    collect: {
      markets: {tool: 'tiktok_category_search', args: (id, site) => ({node_id: String(id), page: 1, site})},
      products: {
        tool: 'tiktok_product_search',
        args: (id, page, site) => ({node_id: String(id), page, site, brand: '', seller_name: ''}),
      },
    },
    fields: {
      demand: {
        status: 'native',
        via: 'tiktok_category_search.monthly_sale_count / weekly_sale_count（类目 Top300 口径）',
      },
      competition: {
        status: 'native',
        via: 'tiktok_category_search.top10_*_share / shop_count（只有 top10 口径，没有 top3）',
      },
      profit: {status: 'platform_gap', via: '真实响应无利润/费用字段，工具清单也无利润类工具'},
      entryCost: {status: 'platform_gap', via: '工具清单无广告 CPC/预算类工具'},
      quality: {status: 'platform_gap', via: '真实响应无退货率/转化率字段'},
    },
    notes: '只能回答"有没有需求、卷不卷"，回答不了"赚不赚钱"。要看利润就得外接成本模型（economics）。',
  },

  walmart: {
    label: 'Walmart',
    site: 'US',
    currency: 'USD',
    role: 'demand',
    // 2026-12-08 接入实采：类目报表（Top100 窗口）+ 按词搜商品。行归一化走 platforms/walmart 的适配器，拿真实回包夹具验过
    live: true,
    defaultFields: ['markets', 'products'],
    marketScope: '类目 Top100 窗口',
    collect: {
      markets: {tool: 'walmart_category_report_by_node_id', args: (id) => ({node_id: String(id)})},
      // Walmart 没有"按类目节点取商品"的接口：商品只能按词搜（搜的是搜索结果前 20 条，不是类目口径）。
      // by: 'keyword' = 商品这一步按 --keywords 的词各搜一遍，不按类目 id
      products: {tool: 'walmart_product_search_from_name', args: (q, page) => ({name: String(q), page}), by: 'keyword'},
    },
    fields: {
      demand: {status: 'native', via: 'walmart_category_report_by_node_id：Top100 窗口内月销合计（窗口比类目口径窄）'},
      competition: {status: 'native', via: 'Top100 窗口内前三商品 / 品牌 / 卖家份额（窗口口径，不是全类目）'},
      profit: {
        status: 'platform_gap',
        via: '类目报表没有利润字段（只有亚马逊的类目报表给），要算利润得走单品深挖的成本模型',
      },
      entryCost: {status: 'not_collected', via: 'walmart_keyword_detail 可给搜索量（没有点击价），本期未采'},
      quality: {status: 'platform_gap', via: '工具清单里没有退货率 / 转化率 / 订单率来源'},
    },
    notes:
      '类目数是 Top100 窗口口径：集中度偏高、总量偏低，和亚马逊的类目报表不是一个尺子；商品是搜索结果样本，不是类目榜单。',
  },

  shopee: {
    label: 'Shopee',
    // 默认站点跟选品 / 深挖的程序一致（都是 SG）；类目节点 11011338 是在 SG 站实测过的（2026-11-27 真实调用）
    site: 'SG',
    currency: 'SGD',
    role: 'demand',
    // 2026-12-08 接入实采：类目月销走势（一个维度一次调用）+ 类目畅销榜（平台直供，没数据再落回多维筛选）。
    // 老行为保护：不带 --fields 时只采商品，每天不多花类目接口的钱
    live: true,
    defaultFields: ['products'],
    marketScope: '类目走势最新一点（平台滚动口径）',
    collect: {
      // metrics：一个维度一次调用。默认只拉月销（每个类目 1 次）；要竞争 / 均价就在这里加维度，成本按维度线性涨
      markets: {
        tool: 'shopee_category_trend',
        args: (id, site, metric) => ({node_id: String(id), site, trend_index: metric}),
        metrics: ['MonthlySalesVolume'],
      },
      products: {
        tool: 'shopee_category_request',
        args: (id, page, site) => ({site, page, node_id: String(id)}),
        // 畅销榜没数据 / 报错时落回多维筛选版（口径相同）；额度用尽不落回
        fallback: {tool: 'shopee_product_search', args: (id, page, site) => ({site, page, node_id: String(id)})},
      },
    },
    fields: {
      demand: {
        status: 'native',
        via: 'shopee_category_trend 的 MonthlySalesVolume 最新一点（平台滚动口径，不许按月求和）',
      },
      competition: {
        status: 'not_collected',
        via: 'shopee_category_trend 的 Top3ProductSalesVolumeRatio 可给前三份额，本期只拉了月销',
      },
      profit: {status: 'not_collected', via: '工具集未见利润/费用字段，需实测确认'},
      entryCost: {status: 'platform_gap', via: '工具清单无广告 CPC/预算类工具'},
      quality: {status: 'not_collected', via: '工具集未见退货率/转化率字段，需实测确认'},
    },
    notes:
      '币种是当地币，跨平台比价格必须先换算，日报不做隐含汇率换算；类目走势是平台的滚动值，只能看最新一点和方向，不许把各期加总。',
  },
  temu: {
    label: 'Temu',
    site: 'US',
    currency: 'USD',
    role: 'demand',
    // 2026-12-08 接入实采：类目检索（一行 = 一个类目）+ 类目畅销榜
    live: true,
    defaultFields: ['markets', 'products'],
    marketScope: '类目检索行（平台自报口径）',
    collect: {
      markets: {tool: 'temu_category_search', args: (id, site) => ({site, node_id: String(id)})},
      products: {tool: 'temu_category_request', args: (id, page, site) => ({node_id: String(id), site, page})},
    },
    fields: {
      demand: {status: 'native', via: 'temu_category_search.monthly_sale_count（平台自报的类目月销）'},
      competition: {
        status: 'native',
        via: 'temu_category_search.top10_*_share / brand_count / seller_count（只有 top10 口径，没有 top3）',
      },
      profit: {status: 'not_collected', via: '工具集未见利润/费用字段，需实测确认'},
      entryCost: {status: 'platform_gap', via: '工具清单无广告 CPC/预算类工具'},
      quality: {status: 'not_collected', via: '工具集未见退货率字段，需实测确认'},
    },
    notes: '全托管/半托管口径不同，日报不替用户选模式；集中度只有 top10 口径，不能当 top3 用。',
  },

  ali1688: {
    label: '1688',
    site: 'CN',
    currency: 'CNY',
    role: 'supply',
    live: false,
    liveNote: '供应链成本由 1688 适配器（platforms/ali1688）负责；本表只声明它不产出需求侧指标。',
    collect: {},
    fields: {
      demand: {status: 'not_applicable', via: '供应链平台，不产出市场需求指标'},
      competition: {status: 'not_applicable', via: '供应链平台，不产出平台竞争指标'},
      profit: {status: 'not_applicable', via: '利润要在销售端算；1688 只提供采购成本'},
      entryCost: {status: 'not_applicable', via: '没有广告位概念'},
      quality: {status: 'not_applicable', via: '没有退货率/转化率'},
    },
    notes: '它的产出是"采购成本"，进 economics 的 BOM，不直接进需求侧日报。',
  },

  mercado: {
    label: 'Mercado Libre（巴西）',
    site: 'BR',
    currency: 'BRL',
    role: 'demand',
    live: false,
    liveNote:
      '账号能用：mercado_product_search_from_keyword 按词返回商品（2026-11-27 实测 organizador 20 条）；但只有这一个接口，采不了类目级指标。',
    collect: {},
    fields: {
      demand: {status: 'not_collected', via: '只能按关键词搜商品，类目级需求未采'},
      competition: {status: 'not_collected', via: '同上'},
      profit: {status: 'platform_gap', via: '工具清单只有商品搜索，无利润/费用字段'},
      entryCost: {status: 'platform_gap', via: '工具清单无广告 CPC/预算类工具'},
      quality: {status: 'platform_gap', via: '工具清单无退货率/转化率字段'},
    },
    notes: '跨平台日报里它的作用是"有需求线索"，不能给类目结论。',
  },

  social: {
    label: '社媒（Reddit / Quora）',
    site: 'US',
    currency: 'USD',
    role: 'social',
    live: false,
    liveNote: '社媒需求由社媒适配器负责；快照层不采社媒。',
    collect: {},
    fields: {
      demand: {status: 'not_applicable', via: '社媒只提供讨论与抱怨，没有销量口径'},
      competition: {status: 'not_applicable', via: '同上'},
      profit: {status: 'not_applicable', via: '同上'},
      entryCost: {status: 'not_applicable', via: '同上'},
      quality: {status: 'not_applicable', via: '同上'},
    },
    notes: '用来验证"需求是不是真的、痛点在哪"，不能当市场体量。',
  },
};

/** 声明顺序 = 日报里的平台顺序：先需求侧主力，再供应链/社媒 */
export const PLATFORM_ORDER = ['amazon', 'tiktok', 'walmart', 'shopee', 'temu', 'mercado', 'ali1688', 'social'];

export function platformSpec(platform) {
  const spec = PLATFORM_SPECS[platform];
  if (!spec) throw new Error(`未声明的平台: ${platform}`);
  return spec;
}

export function platformLabel(platform) {
  return PLATFORM_SPECS[platform]?.label ?? platform;
}

/** 字段状态；表里没写的字段按"未声明"处理，日报会显式提示，不猜 */
export function fieldStatus(platform, field) {
  const spec = PLATFORM_SPECS[platform];
  if (!spec) return {status: 'not_collected', via: `未知平台 ${platform}`};
  return spec.fields[field] ?? {status: 'not_collected', via: `${platform} 未声明 ${field} 字段来源`};
}

/**
 * 默认的跨平台对照题材：收纳整理。
 * 依据：
 *   - amazon 3744031 = "Kitchen Storage & Organization Accessories"（keyword_detail.associated_with_category_detail 实测行，均价 17.74 与 category_report 的 17.78 互相印证）
 *   - tiktok 852744 = "Storage Bags"（父类目 851848 Home Storage & Organization 下月销最高子类，2026-11-24 实测）
 *   - walmart 1229749_7431192_3406177 = "File Organizers in Desk Organization"（类目报表的真实调用，2026-11-24；以前这里写"只有按名字搜商品"，实际早有按节点的类目报表）
 *   - temu 1723 = "Kitchen Storage & Organization"（类目检索的真实回包）
 *   - shopee 11011300 = "Storage"（Home Organisation 11011297 下的子类；类目名和节点号来自畅销榜回包里的 bsr_category，
 *     2026-12-08 实测这个节点的月销走势有数据）。以前这里写"Shopee 不进默认题材"：当时手里的节点 11011338 其实是
 *     "水瓶保温杯"，不是收纳；上一级 11011297（Home Organisation）走势回包是空的，所以用它的子类
 * 口径各不相同，所以对照表必须把口径写进每一格，不许当成同尺子。
 */
export const DEFAULT_TOPIC = {
  key: 'storage-organizer',
  label: '收纳整理（storage organizer 系列词）',
  selectors: {
    amazon: {marketId: '3744031', scope: '类目 Top100 · Kitchen Storage & Organization Accessories'},
    tiktok: {
      marketId: '852744',
      scope: '类目 Top300 · Storage Bags（父类目 Home Storage & Organization 月销最高子类）',
    },
    walmart: {
      marketId: '1229749_7431192_3406177',
      query: 'storage organizer',
      scope: '类目 Top100 窗口 · File Organizers in Desk Organization',
    },
    shopee: {marketId: '11011300', scope: '类目走势最新一点 · Storage（Home Organisation 下；平台滚动口径，新币）'},
    temu: {marketId: '1723', scope: '类目检索行 · Kitchen Storage & Organization（平台自报口径）'},
  },
};
