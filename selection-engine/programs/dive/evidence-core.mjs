// programs/dive/evidence-core.mjs — 深挖扇出组 B：走势/官方序列/同款搜索/对手信号/店铺画像（平台函数由入口注入）
import {BudgetExceeded} from '../../platforms/core/budget.mjs';
import {verifiedChildSalesTrend} from '../../economics/claim-evidence.mjs';

export function buildCoreEvidenceBranches(state, deps) {
  const {
    adapter,
    platform,
    options,
    id,
    nodeId,
    keyword,
    pages,
    product,
    facts,
    variants,
    multipleVariantFamily,
    shouldFetchChildTrend,
    day,
    cli,
    site,
    deep,
    call,
  } = state;
  // getTrend 空值兜底和 monthlyPublished 是同一个 ASIN 的同一个调用，必须共用 in-flight Promise；
  // 否则同一轮会并发发两次 variation_sales_trend（10 积分/次），首次缓存 miss 时白花一次。
  let monthlyTrendPromise = null;
  const prefetchedChildTrend = options.childSalesTrend ?? null;
  const fetchMonthlyTrendOnce = () => {
    if (!monthlyTrendPromise)
      monthlyTrendPromise = Promise.resolve().then(() => {
        // 2026-12-17：蓝海算账时主流程刚用同一个子体 ASIN 查过 variation_sales_trend 并通过校验，
        // 直接复用这份序列，不再重复花 10 积分；ASIN 对不上就照旧调接口，再由 verifiedChildSalesTrend 校验。
        if (
          prefetchedChildTrend &&
          String(prefetchedChildTrend.asin ?? '')
            .trim()
            .toLowerCase() === String(id).trim().toLowerCase()
        ) {
          return prefetchedChildTrend;
        }
        return typeof adapter.getVariationSalesTrend === 'function' ? adapter.getVariationSalesTrend(id) : null;
      });
    return monthlyTrendPromise;
  };
  return {
    getTrend: () =>
      call(
        'getTrend',
        async () => {
          let points = [];
          try {
            points = await adapter.getTrend(id);
          } catch (err) {
            if (err instanceof BudgetExceeded) throw err;
          }
          // 2026-12-15：亚马逊的 product_trend 取不到时，用 variation_sales_trend（结构化月度发布销量）兜底；
          // 只在原接口空/失败时才调，不改变正常路径的成本
          if (
            (!Array.isArray(points) || points.length === 0) &&
            platform === 'amazon' &&
            typeof adapter.getVariationSalesTrend === 'function'
          ) {
            const alt = await fetchMonthlyTrendOnce();
            // 多子体的兜底也必须是“当前具体子体、ASIN 对得上、月点合法”的同一份序列；
            // 不能因为 getTrend 为空就把别家 ASIN 的 variation_sales_trend 当普通走势灌进来。
            if (multipleVariantFamily) {
              const childTrend = verifiedChildSalesTrend({
                asin: id,
                product,
                variants,
                childSalesTrend: alt,
              });
              if (childTrend) return childTrend.points;
              return points;
            }
            if (Array.isArray(alt?.points) && alt.points.length) return alt.points;
          }
          return points;
        },
        [],
      ),
    // MCP 月度发布销量序列（variation_sales_trend，2026-12-15 接入）：--sales-history 时和 CLI 官方序列并列，
    // 口径不同、不互相替代；别的平台没有这个工具。多子体 ASIN 的单个子体月销也看它，必须传这个子体 ASIN；
    // product_variations.sales_volume 只是近 7 天页面快照（-1 是没更新，不是 0），不能当月销。
    ...((options.salesHistory || shouldFetchChildTrend) &&
    platform === 'amazon' &&
    typeof adapter.getVariationSalesTrend === 'function'
      ? {
          monthlyPublished: () => call('monthlyPublished', () => fetchMonthlyTrendOnce(), null),
        }
      : {}),
    ...(options.salesHistory && platform === 'amazon'
      ? {
          salesHistory: () =>
            call(
              'salesHistory',
              async () =>
                deep(day, 'asin-sales-history', id, () =>
                  (cli ?? {fetchAsinSalesHistory: deps.fetchAsinSalesHistory}).fetchAsinSalesHistory({asin: id, site}),
                ),
              null,
            ),
        }
      : {}),
    // 沃尔玛（2026-12-09）：适配器一直有 getSalesHistory（父体日销序列），深挖从没调过；并进同一节，标题照实写"日销"。
    // 回包是扁平日度序列、不是逐变体明细，所以变体族那一节沃尔玛做不了（接口不给变体明细）
    ...(options.salesHistory && platform === 'walmart' && typeof adapter.getSalesHistory === 'function'
      ? {
          salesHistory: () =>
            call(
              'salesHistory',
              async () => {
                const res = await adapter.getSalesHistory(id);
                const daily = (res?.monthly ?? []).filter(
                  (point) => point?.date && Number.isFinite(Number(point?.sales)),
                );
                if (!daily.length) return null;
                const last = daily[daily.length - 1];
                return {
                  platform: 'walmart',
                  points: daily.map((point) => ({date: point.date, sales: Number(point.sales), kind: 'daily'})),
                  daily: daily.map((point) => ({date: point.date, sales: Number(point.sales), kind: 'daily'})),
                  weekly: [],
                  monthly: [],
                  unknownType: [],
                  latestDaily: Number(last.sales),
                  latestDailyDate: last.date,
                  latestMonthly: null,
                  latestMonthlyDate: null,
                  latestWeekly: null,
                  limitation: res?.limitation ?? null,
                  caveat:
                    '平台回的是父体的日销序列（不是每天记一条周销 / 月销的快照），和 Sorftime 估算的月销不同口径，不可混用；子体商品可能没有这条序列',
                };
              },
              null,
            ),
        }
      : {}),
    ...((nodeId || keyword) && pages > 0 && typeof adapter.searchProducts === 'function'
      ? {
          searchProducts: () =>
            call(
              'searchProducts',
              async () => {
                const out = [];
                for (let page = 1; page <= pages; page += 1) {
                  const list = await adapter.searchProducts({nodeId, keyword, page});
                  out.push(...list.map((x) => x?.raw ?? x));
                  if (list.length < adapter.pageSize) break;
                }
                return out;
              },
              [],
            ),
        }
      : {}),
    ...(typeof adapter.signals === 'function'
      ? {
          signals: () =>
            call('signals', () =>
              adapter.signals({id, keyword, sellerName: product.buyboxSeller ?? facts?.sellerName ?? null}),
            ),
        }
      : {}),
    // 店铺画像（2026-12-09）：Shopee / TikTok / Temu 的适配器有 getShopProfile，以前深挖没调，这三个平台的档案里"对手是谁"一直是空的。
    // TikTok 按店名查；Shopee / Temu 有店铺编号先按编号、没有按店名。一次调用，取不到只让这一行空着
    ...(typeof adapter.getShopProfile === 'function' &&
    (product.shopId ?? product.sellerName ?? facts?.shopId ?? facts?.sellerName)
      ? {
          shopProfile: () =>
            call(
              'shopProfile',
              () =>
                adapter.getShopProfile(
                  platform === 'tiktok'
                    ? (product.sellerName ?? facts?.sellerName ?? product.shopId ?? facts?.shopId)
                    : (product.shopId ?? product.sellerName ?? facts?.shopId ?? facts?.sellerName),
                ),
              null,
            ),
        }
      : {}),
  };
}
