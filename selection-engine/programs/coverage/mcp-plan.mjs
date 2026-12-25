// coverage/mcp-plan.mjs — 133 个 MCP 工具各一次真实调用用的参数（2026-12-15 现读）。
//
// 参数值全部来自仓库里已有的真实回包 / 夹具 / demo_raw.jsonl（ASIN、类目节点、达人、视频、店铺、
// 专利公开号、Reddit/Quora 帖子 id），不虚构业务数据。示例里没有现成值的（任务号、AI 任务号），
// 故意给一个不存在的号：调用会走到接口并如实返回业务错误，证明"接口通、参数无效"，不冒充成功。
//
// kind:
//   read    只读查询（可随时跑）
//   write   会改账号的收藏夹（run 里走"加 → 查 → 删"闭环，跑完恢复原样）
//   billing 订阅类：会创建持续扣额度的监控任务，默认不跑（需要明确同意）
//   task    异步任务提交（提交后只查一次状态，不等到出结果）
export const MCP_PLAN = [
  // ---------- 通用 / 账号 ----------
  {tool: 'get_time', args: {}, kind: 'read'},
  {tool: 'common_usage_query', args: {}, kind: 'read'},

  // ---------- Amazon 类目 ----------
  {tool: 'category_tree', args: {amz_site: 'US'}, kind: 'read'},
  {tool: 'category_report', args: {node_id: '3744031', amz_site: 'US'}, kind: 'read'},
  {tool: 'category_products', args: {node_id: '3744031', amz_site: 'US'}, kind: 'read'},
  {tool: 'category_products_extended', args: {node_id: '3744031', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'category_products_extended_report', args: {node_id: '3744031', amz_site: 'US'}, kind: 'read'},
  {tool: 'category_trend', args: {node_id: '3744031', amz_site: 'US'}, kind: 'read'},
  {tool: 'category_keywords', args: {node_id: '3744031', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'category_name_search', args: {category_name: 'Kitchen Storage', amz_site: 'US'}, kind: 'read'},
  {
    tool: 'category_search_from_product_name',
    args: {product_name: 'quilted laundry basket', amz_site: 'US'},
    kind: 'read',
  },
  {tool: 'category_search_from_top_node', args: {top_node: '1055398', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'category_low_price_search', args: {amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'category_low_price_products', args: {node_id: '3744031', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'search_categories_broadly', args: {amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'category_voc', args: {amz_site: 'US'}, kind: 'read'},
  {tool: 'category_voc_basedata', args: {node_id: '3744031', amz_site: 'US'}, kind: 'read'}, // 实测一次 200 积分

  // ---------- Amazon 商品 ----------
  {tool: 'product_search', args: {keyword: 'storage organizer', amz_site: 'US', page: 1}, kind: 'read'},
  {
    tool: 'product_search_from_name',
    args: {name: 'quilted laundry basket', query_type: 1, amz_site: 'US', page: 1},
    kind: 'read',
  },
  {
    tool: 'product_search_from_history',
    args: {search_time: '2026-10', node_id: '3744031', amz_site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'product_detail', args: {asin: 'B0BC8VSWC7', amz_site: 'US'}, kind: 'read'},
  {tool: 'product_content', args: {asin: 'B0BC8VSWC7', amz_site: 'US'}, kind: 'read'},
  {tool: 'product_variations', args: {asin: 'B01LYZ7U4I', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'product_trend', args: {asin: 'B0BC8VSWC7', amz_site: 'US'}, kind: 'read'},
  {tool: 'variation_sales_trend', args: {asin: 'B0BC8VSWC7', amz_site: 'US'}, kind: 'read'},
  {
    tool: 'product_reviews',
    args: {asin: 'B0BC8VSWC7', page: 1, review_type: 'Both', amz_site: 'US'},
    kind: 'read',
  },
  {tool: 'product_customers_say', args: {asin: 'B0BC8VSWC7', site: 'US'}, kind: 'read'},
  {tool: 'product_traffic_terms', args: {asin: 'B0BC8VSWC7', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'product_sp_ad_structure', args: {asin: 'B0BC8VSWC7', site: 'US'}, kind: 'read'},
  {tool: 'product_financial_analysis', args: {product_name: 'quilted laundry basket', site: 'US'}, kind: 'read'},
  {
    tool: 'global_consumer_preference_analysis',
    args: {
      product_name: 'storage organizer',
      product_definition: 'home storage and organization products for everyday use',
    },
    kind: 'read',
  },
  {
    tool: 'product_ranking_trend_by_keyword',
    args: {asin: 'B0BC8VSWC7', keyword: 'storage organizer', amz_site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'competitor_product_keywords', args: {asin: 'B0BC8VSWC7', page: 1, keyword_support_site: 'US'}, kind: 'read'},
  {tool: 'potential_product', args: {search_name: 'storage organizer', amz_site: 'US', page: 1}, kind: 'read'},
  {tool: 'similar_product_feature', args: {product_name: 'quilted laundry basket', amz_site: 'US'}, kind: 'read'},

  // ---------- Amazon 关键词 ----------
  {tool: 'keyword_detail', args: {keyword: 'storage organizer', keyword_support_site: 'US'}, kind: 'read'},
  {tool: 'keyword_trend', args: {keyword: 'storage organizer', keyword_support_site: 'US'}, kind: 'read'},
  {tool: 'keyword_extends', args: {keyword: 'storage organizer', keyword_support_site: 'US', page: 1}, kind: 'read'},
  {
    tool: 'keyword_search_results',
    args: {keyword: 'storage organizer', keyword_support_site: 'US', page: 1},
    kind: 'read',
  },
  {
    tool: 'keyword_search_from_name',
    args: {name: 'storage organizer', keyword_support_site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'keyword_list', args: {rank_min: 1, rank_max: 20, keyword_support_site: 'US', page: 1}, kind: 'read'},
  {tool: 'keyword_list_from_history', args: {date: '2026-10-01', keyword_support_site: 'US', page: 1}, kind: 'read'},

  // ---------- Amazon 卖家 ----------
  {
    tool: 'seller_search_from_name',
    args: {name: 'bestbrandsupply', query_type: 1, amz_seller_site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'seller_search', args: {node_id: '3744031', amz_seller_site: 'US', page: 1}, kind: 'read'},
  {tool: 'seller_detail', args: {name: 'bestbrandsupply', query_type: 1, amz_seller_site: 'US'}, kind: 'read'},

  // ---------- Amazon 收藏夹（写操作：加 → 查 → 删，跑完恢复原样） ----------
  {
    tool: 'favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words', keyword_support_site: 'US'},
    kind: 'write',
  },
  {
    tool: 'change_favorite_keyword',
    args: {
      keyword: 'sorftime coverage probe 20261127',
      from_dict: 'core-words',
      to_dict: 'core-words',
      keyword_support_site: 'US',
    },
    kind: 'write',
  },
  {tool: 'get_favorite_keyword', args: {dict: 'core-words', keyword_support_site: 'US', page: 1}, kind: 'read'},
  {tool: 'get_favorite_keyword_dict', args: {keyword_support_site: 'US', page: 1}, kind: 'read'},
  {
    tool: 'del_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words', keyword_support_site: 'US'},
    kind: 'write',
  },

  // ---------- 专利 ----------
  {tool: 'patent_search_from_keyword', args: {keyword: 'laundry basket', country: ['US'], page_index: 1}, kind: 'read'},
  {
    tool: 'patent_search_from_image',
    args: {image: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg', query_mode: 1, country: ['US']},
    kind: 'read',
  },
  {tool: 'patent_request', args: {publication_no: 'USD1050655S', refresh: true}, kind: 'read'}, // 必须 refresh:true，否则服务端回 'An error occurred invoking'（2026-11-27 复检）

  // ---------- TikTok Shop ----------
  {tool: 'tiktok_category_tree', args: {site: 'US'}, kind: 'read'},
  {tool: 'tiktok_category_request', args: {node_id: '601450', site: 'US', page: 1}, kind: 'read'},
  {tool: 'tiktok_category_search', args: {node_id: '601450', site: 'US', page: 1}, kind: 'read'},
  {tool: 'tiktok_category_search_from_name', args: {name: 'nail art', site: 'US'}, kind: 'read'},
  {tool: 'tiktok_category_trend', args: {node_id: '852112', site: 'US'}, kind: 'read'},
  {tool: 'tiktok_category_report', args: {node_id: '601450', tiktok_site: 'US'}, kind: 'read'},
  {tool: 'tiktok_product_search', args: {node_id: '601450', site: 'US', page: 1}, kind: 'read'},
  {
    tool: 'tiktok_product_search_from_name',
    args: {name: 'squat pad', query_type: 1, site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'tiktok_product_request', args: {product_id: '1732432650496873246', site: 'US'}, kind: 'read'},
  {tool: 'tiktok_product_trend', args: {product_id: '1732432650496873246', site: 'US'}, kind: 'read'},
  {tool: 'tiktok_shop_search', args: {node_id: '601450', site: 'US', page: 1}, kind: 'read'},
  {tool: 'tiktok_shop_search_from_name', args: {name: 'Yechi', query_type: 1, site: 'US', page: 1}, kind: 'read'},
  {tool: 'tiktok_shop_request', args: {shop_id: '7494761955955082362', site: 'US'}, kind: 'read'},
  {
    tool: 'tiktok_author_search_from_name',
    args: {name: '1732432650496873246', query_type: 2, site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'tiktok_author_request', args: {author_id: '218334009700085760', site: 'US'}, kind: 'read'},
  {
    tool: 'tiktok_video_search_from_name',
    args: {name: '1732432650496873246', query_type: 2, site: 'US', page: 1},
    kind: 'read',
  },
  {tool: 'tiktok_video_request', args: {video_id: '7691168331063151902', site: 'US'}, kind: 'read'},
  {tool: 'tiktok_video_tag_search', args: {tag_name: 'cleaning', site: 'US', page: 1}, kind: 'read'},
  {
    tool: 'tiktok_brand_search_from_name',
    args: {name: '1732432650496873246', query_type: 1, site: 'US', page: 1},
    kind: 'read',
  },

  // ---------- Shopee ----------
  {tool: 'shopee_category_tree', args: {site: 'SG'}, kind: 'read'},
  {tool: 'shopee_category_request', args: {node_id: '11011338', site: 'SG', page: 1}, kind: 'read'},
  {tool: 'shopee_category_search_from_name', args: {name: 'water bottle', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_category_trend', args: {node_id: '11011338', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_category_report', args: {node_id: '11011338', shopee_site: 'SG'}, kind: 'read'},
  {tool: 'shopee_product_search', args: {node_id: '11011338', site: 'SG', page: 1}, kind: 'read'},
  {tool: 'shopee_product_search_from_name', args: {name: 'tumbler', site: 'SG', page: 1}, kind: 'read'},
  {tool: 'shopee_product_request', args: {product_id: '24279371580', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_product_trend', args: {product_id: '24279371580', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_product_content', args: {product_id: '24279371580', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_shop_request', args: {shop_id: '1238597944', site: 'SG'}, kind: 'read'},
  {tool: 'shopee_keyword_search', args: {keyword: 'tumbler', site: 'SG', page: 1}, kind: 'read'},
  {tool: 'shopee_keyword_relation_results', args: {keyword: 'tumbler', site: 'SG', page: 1}, kind: 'read'},
  {
    tool: 'shopee_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words', site: 'SG'},
    kind: 'write',
  },
  {
    tool: 'shopee_change_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', from_dict: 'core-words', to_dict: 'core-words', site: 'SG'},
    kind: 'write',
  },
  {tool: 'shopee_get_favorite_keyword', args: {dict: 'core-words', site: 'SG', page: 1}, kind: 'read'},
  {tool: 'shopee_get_favorite_keyword_dict', args: {site: 'SG', page: 1}, kind: 'read'},
  {
    tool: 'shopee_del_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words', site: 'SG'},
    kind: 'write',
  },

  // ---------- Walmart ----------
  {tool: 'walmart_category_tree', args: {}, kind: 'read'},
  {tool: 'walmart_category_report_by_node_id', args: {node_id: '1229749_1086045_3421561'}, kind: 'read'},
  {tool: 'walmart_category_report', args: {node_id: '1229749_1086045_3421561'}, kind: 'read'},
  {tool: 'walmart_category_search_from_name', args: {name: 'storage'}, kind: 'read'},
  {tool: 'walmart_product_search_from_name', args: {name: 'desk organizer', page: 1}, kind: 'read'},
  {tool: 'walmart_product_detail_by_product_id', args: {product_id: '5582671626'}, kind: 'read'},
  {tool: 'walmart_product_trend_by_product_id', args: {product_id: '19400063'}, kind: 'read'},
  {tool: 'walmart_product_variation_sales_by_product_id', args: {product_id: '5582671626', page: 1}, kind: 'read'},
  {tool: 'walmart_product_traffic_terms', args: {product_id: '5582671626', page: 1}, kind: 'read'},
  {tool: 'walmart_product_content', args: {product_id: '5582671626'}, kind: 'read'},
  {tool: 'walmart_keyword_list', args: {rank_min: 1, rank_max: 20, page: 1}, kind: 'read'},
  {tool: 'walmart_keyword_detail', args: {keyword: 'yoga mat'}, kind: 'read'},
  {tool: 'walmart_keyword_search_from_name', args: {name: 'yoga mat', page: 1}, kind: 'read'},
  {tool: 'walmart_keyword_search_results', args: {keyword: 'yoga mat', page: 1}, kind: 'read'},
  {tool: 'walmart_keyword_extends', args: {keyword: 'yoga mat', page: 1}, kind: 'read'},
  {
    tool: 'walmart_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words'},
    kind: 'write',
  },
  {
    tool: 'walmart_change_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', from_dict: 'core-words', to_dict: 'core-words'},
    kind: 'write',
  },
  {tool: 'walmart_get_favorite_keyword', args: {dict: 'core-words', page: 1}, kind: 'read'},
  {tool: 'walmart_get_favorite_keyword_dict', args: {page: 1}, kind: 'read'},
  {
    tool: 'walmart_del_favorite_keyword',
    args: {keyword: 'sorftime coverage probe 20261127', dict: 'core-words'},
    kind: 'write',
  },

  // ---------- Temu ----------
  {tool: 'temu_category_tree', args: {site: 'US'}, kind: 'read'},
  {tool: 'temu_category_request', args: {node_id: '1723', site: 'US', page: 1}, kind: 'read'},
  {tool: 'temu_category_search', args: {node_id: '1723', site: 'US', page: 1}, kind: 'read'},
  {tool: 'temu_category_search_from_name', args: {name: 'kitchen storage', site: 'US'}, kind: 'read'},
  {tool: 'temu_category_report', args: {node_id: '1723', temu_site: 'US'}, kind: 'read'},
  {tool: 'temu_product_search', args: {node_id: '1723', site: 'US', page: 1}, kind: 'read'},
  {tool: 'temu_product_search_from_name', args: {name: 'storage box', site: 'US', page: 1}, kind: 'read'},
  {tool: 'temu_product_request', args: {product_id: '606597539559600', site: 'US'}, kind: 'read'},
  {tool: 'temu_product_trend', args: {product_id: '606597539559600', site: 'US'}, kind: 'read'},
  {tool: 'temu_shop_request', args: {shop_id: 'ZHNC', site: 'US'}, kind: 'read'},

  // ---------- 1688 ----------
  {tool: 'ali1688_category_tree', args: {node_id: '18'}, kind: 'read'},
  {tool: 'ali1688_product_search', args: {node_id: '18', page: 1}, kind: 'read'},
  {
    tool: 'ali1688_product_search_from_image',
    args: {image_url: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg', page: 1},
    kind: 'read',
  },
  {tool: 'ali1688_similar_product', args: {search_name: '收纳盒', page: 1}, kind: 'read'},
  {tool: 'ali1688_product_request', args: {product_id: '586139926809'}, kind: 'read'},
  {tool: 'ali1688_product_variations', args: {product_id: '586139926809'}, kind: 'read'},

  // ---------- 社媒 ----------
  {tool: 'reddit_post_search', args: {search_name: 'laundry basket', page: 1}, kind: 'read'},
  {tool: 'reddit_post_request', args: {reddit_id: 't3_1qmbdif'}, kind: 'read'},
  {tool: 'reddit_comment_request', args: {reddit_id: 't3_1qmbdif', page: 1}, kind: 'read'},
  {tool: 'quora_question_search', args: {search_name: 'nail lamp', page: 1}, kind: 'read'},
  {tool: 'quora_question_request', args: {quora_id: '220876952'}, kind: 'read'},
  {tool: 'quora_answer_request', args: {quora_id: '220876952', page: 1}, kind: 'read'},

  // ---------- Mercado Libre ----------
  {tool: 'mercado_product_search_from_keyword', args: {keyword: 'organizador', site: 'BR', page: 1}, kind: 'read'}, // 'organizador de cozinha' 没结果，账号并没有未开通（复检）
];

/** 写接口的探针关键词：唯一、可识别、跑完删掉 */
export const PROBE_KEYWORD = 'sorftime coverage probe 20261127';

/** 按 kind 统计 */
export function planStats(plan = MCP_PLAN) {
  const by = {};
  for (const item of plan) by[item.kind] = (by[item.kind] ?? 0) + 1;
  return by;
}
