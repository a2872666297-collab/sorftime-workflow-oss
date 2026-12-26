// 离线端到端夹具：在临时复制的仓库里跑真实 blueocean 主流程，只把网络换成 fakeMcp。
// 不是 *.test.mjs，node --test 不会把它当测试文件。调用方负责设置 BLUEO_QUALIFICATION_CALLS_OUT。
import {writeFileSync} from 'node:fs';
import {offlineEnv, fakeMcp} from './_offline.mjs';
import {setFxSnapshot, TEST_FX} from './_fx.mjs';

offlineEnv();
const fxRate = Number(process.env.BLUEO_QUALIFICATION_FX_RATE);
if (Number.isFinite(fxRate)) {
  setFxSnapshot({...TEST_FX, rates: {...TEST_FX.rates, CNY: fxRate}});
}
const callsOut = process.env.BLUEO_QUALIFICATION_CALLS_OUT;
const scenario = process.env.BLUEO_QUALIFICATION_SCENARIO ?? 'reject-price';
const nodeId = '990001';
const category = 'Qualification Probe Category';
const mainNodeId = '990002';
const mainCategory = 'Qualification Probe Main';
const month = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const now = new Date();
const trendNormal = [];
const trendDecline = [];
for (let i = 24; i >= 1; i -= 1) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
  trendNormal.push(month(d), i <= 12 ? 1100 : 1000);
  trendDecline.push(month(d), i <= 12 ? 900 : 1000);
}
const trend = scenario === 'market-trend-quota' ? trendDecline : trendNormal;

const report = {
  data: {
    node_id: nodeId,
    category_name: category,
    top100_monthly_sales_volume: 50000,
    top100_monthly_sales_amount: 1000000,
    top3_product_sales_volume_share: 20,
    top3_brand_sales_volume_share: 20,
    top3_seller_sales_volume_share: 30,
    amazon_owned_sales_volume_share: 10,
    category_product_number: 100,
    available_product_count: 90,
    avg_listing_days: 300,
    product_age_avg_days: 300,
    ratings_list: [
      {star_range: '0-50', monthly_sales_share: 30},
      {star_range: '51-100', monthly_sales_share: 10},
      {star_range: '501-1000', monthly_sales_share: 30},
      {star_range: '1001+', monthly_sales_share: 30},
    ],
    stars_list: [],
    category_products_price: [20, 15, 25, 5, 8, 1],
    return_rate: 3,
    conversion_rate: 10,
    order_rate: [],
    sales_volume_change_rate_forecast: [],
    brands_list: [],
    sellers_list: [],
  },
};

// price=0 的坏样本：在入口有效售价硬门就该被拦，不能进入任何单品付费检查。
const badRow = {
  asin: 'B0QUALFAKE1',
  title: 'Qualification Gate Probe Organizer',
  brand: 'QCProbe',
  main_image: 'https://example.invalid/probe.jpg',
  price: 0,
  list_price: 0,
  coupon: 0,
  monthly_sales_volume: 150,
  monthly_sales_amount: 0,
  yearly_sales_volume: 1800,
  ratings: 4.5,
  rating_count: 50,
  a_plus: false,
  has_video: false,
  has_brand_store: false,
  badges: [],
  variation_count: 0,
  seller_count: 1,
  buybox_seller: 'QCProbe Seller',
  online_date: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10),
  category: ['Qualification Probe', 'qualification-probe'],
  sub_category: [[category, nodeId, 1, '202612']],
  subcategory_rank: 10,
  peak_season: null,
};
const goodRow = {
  ...badRow,
  asin: 'B0QUALGOOD1',
  price: 25,
  monthly_sales_amount: 3750,
};
// 2026-12-24 逆势配额预留名额场景：一个正常过闸类目 + 一个仅同比没过的逆势类目。
const mainRow = {
  ...goodRow,
  asin: 'B0QUALMAIN1',
  title: 'Qualification Gate Probe Main Organizer',
  sub_category: [[mainCategory, mainNodeId, 1, '202612']],
};
const quotaRow = {
  ...goodRow,
  asin: 'B0QUALQUOTA1',
  title: 'Qualification Gate Probe Quota Organizer',
};
const productGateFailRow = {
  ...goodRow,
  asin: 'B0QUALGATEF1',
  monthly_sales_volume: 20,
  monthly_sales_amount: 500,
};
// 多子体样本（2026-12-17）：榜单月销 5000 是父体合计（单看会按爆款淘汰）；变体数 2 → 入口延后月销带 →
// product_variations 列两个子体 → 逐个查子体月销趋势（CH001 120 / CH002 400）→ 取最高 400。
const prevMonthRaw = month(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
// variation_sales_trend 的 month 是 YYYY-MM（不是上面的 YYYYMM）
const prevMonth = `${prevMonthRaw.slice(0, 4)}-${prevMonthRaw.slice(4)}`;
const multiChildRow = {
  ...goodRow,
  asin: 'B0QUALMULTI1',
  variation_count: 2,
  monthly_sales_volume: 5000,
  monthly_sales_amount: 125000,
};
const isMultiChildScenario = [
  'multi-child-sales',
  'multi-child-no-trend',
  'multi-child-no-parent-asin',
  'multi-child-child-query',
].includes(scenario);
const isChildQueryScenario = scenario === 'multi-child-child-query';
const isPassEntry =
  scenario === 'pass-entry' ||
  scenario === 'volume-over' ||
  scenario === 'dims-missing' ||
  scenario === 'market-trend-quota' ||
  scenario === 'contrarian-reserve';
// 2026-12-22：新面孔门/死水门的端到端场景；类目信号由 category_search_from_product_name 补进来。
const isFreshScenario = ['fresh-stale', 'fresh-no-age', 'dead-water'].includes(scenario);
const freshRow = {
  ...goodRow,
  // fresh-stale 要专测“新面孔类目闸”：上架 16 个月（≥12 个月非新面孔线、但 ≤24 个月不触发上架 24 个月硬门）
  online_date:
    scenario === 'fresh-stale'
      ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 16, 1)).toISOString().slice(0, 10)
      : scenario === 'fresh-no-age'
        ? null
        : goodRow.online_date,
};
const targetRow = isFreshScenario
  ? freshRow
  : isPassEntry
    ? goodRow
    : scenario === 'product-gate-fail'
      ? productGateFailRow
      : scenario === 'market-gate-fail'
        ? goodRow
        : isChildQueryScenario
          ? {...multiChildRow, asin: 'B0QUALCH001'}
          : isMultiChildScenario
            ? multiChildRow
            : badRow;
const reportResponse =
  scenario === 'market-gate-fail' ? {...report, data: {...report.data, top3_product_sales_volume_share: 60}} : report;

const calls = fakeMcp((tool, args) => {
  switch (tool) {
    case 'common_usage_query': {
      // 2026-12-26：默认 10 万；BLUEO_QUALIFICATION_BALANCE 可覆盖，用来测余额封顶与「换余额仍是同一方案」
      const bal = Number(process.env.BLUEO_QUALIFICATION_BALANCE);
      return {data: {credit_left: Number.isFinite(bal) ? bal : 100000}};
    }
    case 'potential_product':
      return scenario === 'contrarian-reserve' ? {data: [mainRow, quotaRow]} : {data: [targetRow]};
    case 'category_report':
      if (scenario === 'contrarian-reserve' && args?.node_id === mainNodeId)
        return {...report, data: {...report.data, node_id: mainNodeId, category_name: mainCategory}};
      return reportResponse;
    case 'category_search_from_product_name':
      return {
        data: isFreshScenario
          ? [
              {
                node_id: nodeId,
                category_name: category,
                average_review_count: scenario === 'dead-water' ? 3000 : 800,
                new_product_3m_sales_share: scenario === 'dead-water' ? '0%' : '2.7%',
              },
            ]
          : [],
      };
    case 'category_trend':
      if (scenario === 'contrarian-reserve') return {data: args?.node_id === mainNodeId ? trendNormal : trendDecline};
      return {data: trend};
    case 'product_detail': {
      if (!isPassEntry && !isMultiChildScenario) return undefined;
      const multi = isMultiChildScenario;
      return {
        data: {
          asin: multi
            ? isChildQueryScenario
              ? 'B0QUALCH001'
              : 'B0QUALMULTI1'
            : scenario === 'contrarian-reserve'
              ? args?.asin
              : 'B0QUALGOOD1',
          // multi-child-no-parent-asin / multi-child-child-query：模拟详情没给 parent_asin 的回退组合
          ...(multi && scenario !== 'multi-child-no-parent-asin' && !isChildQueryScenario
            ? {parent_asin: 'B0QUALMULTI1'}
            : {}),
          is_fba: true,
          fba_fee: 3,
          weight_g: 300,
          package_size_cm:
            scenario === 'volume-over' ? [40, 30, 20] : scenario === 'dims-missing' ? null : [10, 10, 10],
          variation_count: multi ? 2 : 0,
          main_image: [goodRow.main_image],
          seller_name: 'QCProbe Seller',
          seller_country: 'CN',
        },
      };
    }
    case 'product_variations':
      if (!isMultiChildScenario) return undefined;
      return {
        data: [
          // 回退组合：接口把父体自己也列进变体表（空 Property）；查询 ASIN 是父体（no-parent-asin）或子体（child-query）
          ...(scenario === 'multi-child-no-parent-asin' || isChildQueryScenario
            ? [
                {
                  Asin: 'B0QUALMULTI1',
                  Property: '',
                  sales_volume: -1,
                  sales_amount_date: '-1',
                  ItemIndex: 0,
                  ItemTotal: 2,
                },
              ]
            : []),
          {
            Asin: 'B0QUALCH001',
            Property: 'Color:Red',
            sales_volume: -1,
            sales_amount_date: '-1',
            ItemIndex: 1,
            ItemTotal: 2,
          },
          {
            Asin: 'B0QUALCH002',
            Property: 'Color:Blue',
            sales_volume: -1,
            sales_amount_date: '-1',
            ItemIndex: 2,
            ItemTotal: 2,
          },
        ],
      };
    case 'variation_sales_trend':
      if (scenario === 'multi-child-no-trend') return {data: []};
      if (scenario === 'multi-child-sales' || scenario === 'multi-child-no-parent-asin') {
        return args?.asin === 'B0QUALCH002'
          ? {data: [{month: prevMonth, sales_volume: 400}]}
          : {data: [{month: prevMonth, sales_volume: 120}]};
      }
      if (isChildQueryScenario) {
        // 父体若被误查会拿到 9999 并可能被选成代表子体；回归时 sales 会变成 9999，测试立刻抓到
        if (args?.asin === 'B0QUALMULTI1') return {data: [{month: prevMonth, sales_volume: 9999}]};
        return args?.asin === 'B0QUALCH002'
          ? {data: [{month: prevMonth, sales_volume: 400}]}
          : {data: [{month: prevMonth, sales_volume: 120}]};
      }
      return undefined;
    case 'product_traffic_terms':
      return scenario === 'pass-entry' ||
        scenario === 'multi-child-sales' ||
        scenario === 'multi-child-no-parent-asin' ||
        scenario === 'contrarian-reserve' ||
        isChildQueryScenario
        ? {data: []}
        : undefined;
    case 'product_trend':
      return scenario === 'pass-entry' ||
        scenario === 'multi-child-sales' ||
        scenario === 'multi-child-no-parent-asin' ||
        scenario === 'contrarian-reserve' ||
        isChildQueryScenario
        ? {data: []}
        : undefined;
    default:
      return undefined;
  }
});

process.on('exit', () => {
  if (!callsOut) return;
  try {
    writeFileSync(callsOut, JSON.stringify(calls));
  } catch {
    /* 写失败由测试断言发现 */
  }
});

const {main} = await import('../programs/blueocean.mjs');
await main();
