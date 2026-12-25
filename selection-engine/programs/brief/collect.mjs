// collect.mjs — 日报程序里唯一会发请求的模块：按平台按天采集 + 给商品回填历史趋势
//
// 入口只有一个：programs/brief.mjs 的 --collect / --backfill，在进程内调这里的函数。
//
// 两条硬规矩：
//   1) 这个文件里的每一条请求都只走 core/budget.guardedCall（额度守卫 + 记账），没有别的地方能发请求。
//      callTool 自己会把原始返回追加进仓库根的 demo_raw.jsonl，这里不绕开它。
//   2) startRun 一定是两个函数的第一条语句——先开运行、后发请求，没有例外。
//      调用发生在 startRun 之前时，台账里会记成 label=unnamed、不计上限，原始响应也不落盘
//      （见 out/audit/call-ledger.jsonl 里 2026-11-26T01:00:07Z 那笔）。
//      所以参数校验一律排在 startRun 后面：校验不过时一次请求都没发，开着的运行是空的，不可能漏账。
//
// 两件事：
//   collectPlatform        轮转扫类目 / 关键词，把当天数据按平台、按天存进快照（不评分、不筛选）
//   backfillProductTrends  给 TikTok 商品回填 25 个月历史（每个商品一次 tiktok_product_trend，月更）
//
// 为什么先存不筛：接口只给当下，历史买不回来。今天存下来的"谁在涨、谁刚上架"才是后面所有判断的原料；
// 模型可以换，原料不能补。回填同理——面板是商品的历史原料，日报自己不读它（读它的规则清单已随评分线删除）。
//
// 写入纪律在 store.appendSnapshot：同一 (platform,id,date) 只写一次；写入前过体检，任何 -1/NaN 整批拒写。
// 这里不吞这个错——宁可当天没快照，也不要一份带 -1 的快照。

import {
  fromAmazonCategoryReport,
  fromAmazonKeyword,
  fromAmazonProductRow,
  fromShopeeCategoryTrend,
  fromShopeeProductRow,
  fromTemuCategorySearch,
  fromTemuProductRow,
  fromTiktokCategoryRow,
  fromTiktokProductRow,
  fromWalmartCategoryReport,
  fromWalmartProductRow,
  productView,
  tiktokChildNodes,
} from './rows.mjs';
import {join, relative, sep} from 'node:path';
import {
  SNAPSHOT_KINDS,
  appendSnapshot,
  latestSnapshot,
  platformRawDir,
  root,
  seriesRoot,
  snapshotDatesFor,
  writeSnapshotManifest,
  platformSeriesDir,
  readSnapshotDay,
} from './store.mjs';
import {guardedCall, isBudgetStopError, startRun} from '../../platforms/core/budget.mjs';
import {platformSpec} from './platforms.mjs';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {parseProductTrend} from '../../platforms/tiktok/trend.mjs';

/** 商品搜索一页满额是多少条；不满一页就说明翻到底了（五个平台实测都是 20 条/页） */
export const PAGE_SIZE = 20;
/** 回填的默认口径（沿用以前每日运行的值）：周销 ≥ 50 的商品才值得花额度回填，一次最多 80 个 */
export const BACKFILL_MIN_WEEKLY = 50;
export const BACKFILL_LIMIT = 80;
/**
 * 各平台"一条响应 → 若干快照行"。没接的平台在 collectPlatform 开头就报错，不会静默返回空。
 * 2026-12-08 接入 Walmart / Shopee / Temu：归一化一律走各平台适配器（rows.mjs）。
 */
export const marketRows = {
  amazon: (response, call, {names, categoryId}) => [
    fromAmazonCategoryReport(response, call, {name: names.get(String(categoryId))}),
  ],
  tiktok: (response, call) => {
    const data = response?.data;
    if (!Array.isArray(data))
      throw new Error('tiktok_category_search 未返回类目数组（node_id 可能非法，或该站没有这个类目）');
    return data.filter((row) => row?.node_id).map((row) => fromTiktokCategoryRow(row, call));
  },
  walmart: (response, call, {categoryId}) => [fromWalmartCategoryReport(response, call, {categoryId})],
  shopee: (response, call, {categoryId, site, entries}) => [
    fromShopeeCategoryTrend(response, call, {categoryId, site, entries}),
  ],
  temu: (response, call, {categoryId, site}) => [fromTemuCategorySearch(response, call, {categoryId, site})],
};
export const productRow = {
  amazon: fromAmazonProductRow,
  tiktok: fromTiktokProductRow,
  walmart: fromWalmartProductRow,
  shopee: fromShopeeProductRow,
  temu: fromTemuProductRow,
};
/** 商品响应里的原始行在哪：多数平台在 data；Shopee 的畅销榜在 data.products；Walmart / Temu 按名搜是裸数组 */
export const productItems = {
  amazon: (res) => res.response?.data,
  tiktok: (res) => res.response?.data,
  walmart: (res) => {
    const r = res.response;
    return Array.isArray(r) ? r : r?.data;
  },
  shopee: (res) => {
    const r = res.response;
    return r?.data?.products ?? (Array.isArray(r) ? r : r?.data);
  },
  temu: (res) => {
    const r = res.response;
    return r?.data?.products ?? (Array.isArray(r) ? r : r?.data);
  },
};
export const keywordRow = {amazon: fromAmazonKeyword};
export const rowBuilders = {markets: marketRows, products: productRow, keywords: keywordRow};
export const relPath = (abs) => {
  const rel = relative(root, abs);
  return (rel.startsWith('..') ? abs : rel).split(sep).join('/');
};
/**
 * 调用上限只接受 ≥ 0 的整数。给错了就按 0 交给 startRun——守卫里是比较 calls >= maxCalls，
 * 上限是 NaN 时比较永远为假，等于不设上限地烧额度；按 0 交进去则任何请求都会被拦下，然后下面再报错。
 */
export const safeMaxCalls = (maxCalls) => (Number.isInteger(maxCalls) && maxCalls >= 0 ? maxCalls : 0);
/** 一次真实采集调用：额度守卫 → 原始响应另存 data/raw/<date>/ → 交给归一化用的留痕 */
export async function callOnce(platform, date, series, tool, args) {
  // 文件名带上页码：同一类目第 2 页的原始响应不能盖掉第 1 页（以前的命名就会盖）
  const key = [args.node_id ?? args.keyword ?? args.name ?? 'x', args.page ? `p${args.page}` : null]
    .filter(Boolean)
    .join('-')
    .replace(/[^\w.-]+/g, '_')
    .slice(0, 80);
  const savePath = join(platformRawDir(platform, date, {series}), `${tool}-${key}.json`);
  const response = await guardedCall(tool, args, {savePath});
  return {response, args, sourceFile: relPath(savePath), fetchedAt: new Date().toISOString()};
}
/** category_report 不返回类目名：用同一平台最近一次关键词快照里的实测关联表补（补不到就留 null） */
export function categoryNames(platform, date, {series}) {
  const names = new Map();
  for (const kw of latestSnapshot(platform, 'keywords', {date, series}).rows) {
    for (const [id, name] of Object.entries(kw.relatedMarketNames ?? {}))
      if (!names.has(String(id))) names.set(String(id), name);
  }
  return names;
}
/**
 * 按平台采集一天的快照。返回 {platform, date, calls, rowsSeen, rowsAdded, fields, categories, warnings, partial}。
 *   fields     这一轮实际动手采了哪几类
 *   partial    哪几类采到一半（额度用尽）；manifest 里也记着，读取时不会拿半截数据当"最新状态"
 * 额度用尽时抛 BudgetExceeded（之前采到的行已经落盘）；其它错误原样抛出，不静默跳过。
 * @param {object} opts
 * @param {string} opts.platform
 * @param {string} opts.date        哪一天的快照，yyyy-MM-dd；必须显式给
 * @param {string[]} [opts.categories]  要采的类目 id
 * @param {string[]} [opts.keywords]    要采的关键词（进入成本的唯一来源）
 * @param {string|null} [opts.tree]     TikTok 父类目，展开成子类目一起采
 * @param {number} [opts.maxCalls]      这一步最多发多少次请求
 * @param {Function} [opts.call]        只给测试用：换成不发请求的假调用 (tool, args) → {response, sourceFile, fetchedAt}
 */
export async function collectPlatform({
  platform,
  date,
  series = seriesRoot,
  site = 'US',
  categories = [],
  keywords = [],
  tree = null,
  pages = 2,
  fields = null,
  maxCalls = 40,
  call = null,
} = {}) {
  // 第一条语句：开运行（记账标签 + 调用上限）。它之后的每一条请求都记在这本账上，类目树那次也一样。
  startRun({label: `collect:${platform}@${date}`, maxCalls: safeMaxCalls(maxCalls)});

  const {spec, kinds} = validateCollectRequest({platform, date, fields, tree, pages, maxCalls});
  const session = createCollectSession({platform, date, series, call});

  let targets = [...new Set(categories.map(String))];
  let failure = null;
  try {
    // 0) 类目树（只对 TikTok）：父类目一次调用展开成子类目。这一次调用和后面的采集走同一个入口、记同一本账
    if (tree) {
      const res = await session.ask('tiktok_category_tree', {node_id: String(tree), site});
      targets = [...new Set([...targets, ...tiktokChildNodes(res.response)])];
    }
    if (!targets.length && !keywords.length)
      throw new Error('没有可采的目标：--categories / --keywords / --tree 至少给一个');

    // 1) 关键词（进入成本的唯一来源）：先采，类目名可以从它补
    await collectKeywords(session, {kinds, keywords, platform, site, spec});

    // 2) 类目市场
    await collectMarketKinds(session, {kinds, targets, platform, date, series, site, spec});

    // 3) 商品
    await collectProductKinds(session, {kinds, keywords, targets, platform, pages, site, spec});
  } catch (e) {
    failure = e;
    if (isBudgetStopError(e) && session.current) session.partial.push(session.current);
  }

  // 采到东西才写 manifest；manifest 里记清这一轮采了哪几类、哪几类没采完
  if (session.rowsAdded > 0) {
    writeSnapshotManifest(
      platform,
      date,
      {
        mode: 'live',
        site,
        pages,
        categories: targets,
        keywords,
        fields: session.touched,
        partial: session.partial,
        error: failure ? String(failure.message).slice(0, 200) : null,
        calls: session.calls.length,
        rowsSeen: session.rowsSeen,
        rowsAdded: session.rowsAdded,
        prevSnapshot:
          snapshotDatesFor(platform, {series})
            .filter((d) => d < date)
            .at(-1) ?? null,
        // 每次调用的工具、参数、原始响应文件都记上：事后能回答"这批快照花了多少次、原始回包在哪"
        sources: session.calls.map((c) => ({kind: 'mcp', tool: c.tool, args: c.args, file: c.file})),
      },
      {series},
    );
  }
  if (failure) throw failure;
  return {
    platform,
    date,
    calls: session.calls.length,
    rowsSeen: session.rowsSeen,
    rowsAdded: session.rowsAdded,
    fields: session.touched,
    categories: targets,
    warnings: session.warnings,
    partial: session.partial,
  };
}

function validateCollectRequest({platform, date, fields, tree, pages, maxCalls}) {
  // ---- 以下都是校验，不发请求；任何一条不过都直接抛错 ----
  if (!Number.isInteger(maxCalls) || maxCalls < 0) throw new Error(`调用上限要是 ≥ 0 的整数，收到 ${maxCalls}`);
  const spec = platformSpec(platform);
  if (!spec.live) {
    throw new Error(`${platform} 的采集映射未接入（brief/platforms.mjs 里 live=false：${spec.liveNote ?? '无说明'}）`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? ''))
    throw new Error(`采集必须写明是哪一天的快照：date 要是 yyyy-MM-dd，收到 ${date}`);
  const kinds = fields ?? spec.defaultFields;
  const unknown = kinds.filter((k) => !SNAPSHOT_KINDS.includes(k));
  if (unknown.length) throw new Error(`未知的数据种类: ${unknown.join(',')}（合法值：${SNAPSHOT_KINDS.join('/')}）`);
  if (tree && platform !== 'tiktok') throw new Error('类目树只有 tiktok 有（其它平台没有类目树工具）');
  if (!Number.isInteger(pages) || pages < 1) throw new Error(`pages 要是 ≥ 1 的整数，收到 ${pages}`);
  // 归一化没接就别发请求：否则花了一次额度，回来才发现没法落盘
  for (const kind of kinds) {
    if (spec.collect[kind] && !rowBuilders[kind][platform])
      throw new Error(`${platform} 的 ${kind} 归一化未接入（brief/rows.mjs）`);
  }
  return {spec, kinds};
}

function createCollectSession({platform, date, series, call}) {
  const request = call ?? ((tool, args) => callOnce(platform, date, series, tool, args));
  const session = {
    calls: [],
    warnings: [],
    touched: [],
    partial: [],
    rowsSeen: 0,
    rowsAdded: 0,
    current: null,
  };
  /** 本函数唯一发请求的地方 */
  session.ask = async (tool, args) => {
    const res = await request(tool, args);
    session.calls.push({tool, args, file: res.sourceFile ?? null});
    return {...res, args};
  };
  /** 单项调用 + 归一化。失败（额度用尽除外）记警告、返回空，不让一个类目拖垮整批 */
  session.attempt = async (what, run) => {
    try {
      return await run();
    } catch (e) {
      // 额度/护栏停机（含 MCP 返回“积分不足”的 QuotaExceeded）必须整轮停下，不能吞成 warning 继续跑（2026-12-18 审计修 F-015）
      if (isBudgetStopError(e)) throw e;
      session.warnings.push(`${what} 采集失败：${String(e.message).slice(0, 120)}`);
      return [];
    }
  };
  /** 采完一项立刻落盘：一项脏数据只拒它自己这一批，不连累前后已经采干净的 */
  session.save = (kind, rows) => {
    session.rowsSeen += rows.length;
    if (rows.length) session.rowsAdded += appendSnapshot(platform, kind, rows, date, {series, mode: 'live'}).added;
  };
  return session;
}

async function collectKeywords(session, {kinds, keywords, platform, site, spec}) {
  const {warnings, touched, save, attempt, ask} = session;
  if (kinds.includes('keywords') && keywords.length) {
    if (!spec.collect.keywords) warnings.push(`${platform} 没有关键词采集映射，跳过 keywords`);
    else {
      const {tool, args: build} = spec.collect.keywords;
      touched.push('keywords');
      session.current = 'keywords';
      for (const kw of keywords) {
        save(
          'keywords',
          await attempt(`关键词 ${kw}`, async () => {
            const res = await ask(tool, build(kw, site));
            return [keywordRow[platform](res.response, res)];
          }),
        );
      }
    }
  } else if (kinds.includes('keywords')) warnings.push('要采 keywords 得同时给 --keywords');
}

async function collectMarketKinds(session, {kinds, targets, platform, date, series, site, spec}) {
  const {warnings, touched, save, attempt, ask} = session;
  if (!kinds.includes('markets') || !targets.length) return;
  if (!spec.collect.markets) {
    warnings.push(`${platform} 没有类目采集映射，跳过 markets`);
    return;
  }
  // metrics：一个目标要发几次（Shopee 一个维度一次调用）；其余平台一次
  const {tool, args: build, metrics = [null]} = spec.collect.markets;
  const names = categoryNames(platform, date, {series});
  touched.push('markets');
  session.current = 'markets';
  for (const categoryId of targets) {
    save(
      'markets',
      await attempt(`类目 ${categoryId}`, async () => {
        const got = [];
        for (const metric of metrics) got.push(await ask(tool, build(categoryId, site, metric)));
        const first = got[0];
        const rows = marketRows[platform](first.response, first, {
          names,
          categoryId,
          site,
          // 每次调用用的维度名跟着回包一起交给归一化（Shopee 的回包里没有维度名）
          entries: got.map((g, i) => ({index: metrics[i], response: g.response})),
        });
        if (!rows.length) warnings.push(`类目 ${categoryId} 没有返回数据`);
        return rows;
      }),
    );
  }
}

async function collectProductKinds(session, {kinds, keywords, targets, platform, pages, site, spec}) {
  const {warnings, touched, save, attempt} = session;
  if (!kinds.includes('products')) return;
  if (!spec.collect.products) {
    warnings.push(`${platform} 没有商品采集映射，跳过 products`);
    return;
  }
  const conf = spec.collect.products;
  const items = productItems[platform];
  // by: 'keyword'（Walmart）没有按类目节点取商品的接口：按词搜；其余平台按类目 id
  const queries = conf.by === 'keyword' ? [...new Set(keywords.map(String))] : targets;
  if (!queries.length) {
    warnings.push(
      conf.by === 'keyword'
        ? `${platform} 的商品只能按词搜：要采商品得给 --keywords，跳过 products`
        : '要采 products 得同时给 --categories，跳过 products',
    );
    return;
  }
  touched.push('products');
  session.current = 'products';
  for (const target of queries) {
    for (let page = 1; page <= pages; page += 1) {
      const rows = await attempt(`${target} 第 ${page} 页`, async () =>
        fetchProductPage(session, conf, {target, page, site, items, platform}),
      );
      save('products', rows);
      if (rows.length < PAGE_SIZE) break; // 不满一页就到底了；这一页失败也不再往后翻
    }
  }
}

async function fetchProductPage(session, conf, {target, page, site, items, platform}) {
  const fetch = async (c) => {
    const res = await session.ask(c.tool, c.args(target, page, site));
    return {res, data: items(res)};
  };
  let got = null;
  let firstError = null;
  try {
    got = await fetch(conf);
  } catch (e) {
    // 额度用尽原样上抛（记进 partial）；其它错误在有落回接口时才先吞掉
    if (isBudgetStopError(e) || !conf.fallback) throw e;
    firstError = e;
  }
  // 落回接口（Shopee 畅销榜没数据时用多维筛选版，口径相同）：没行、或上一步报错才用。
  // 落回也没行，就把最先那个错报出来（不然这一页悄悄变空，不知道为什么）
  if (conf.fallback && (!got || !Array.isArray(got.data) || !got.data.length)) {
    got = await fetch(conf.fallback);
    if (firstError && (!Array.isArray(got?.data) || !got.data.length)) throw firstError;
  }
  if (!Array.isArray(got?.data)) throw new Error('响应的 data 不是数组');
  // 行数只在 save 里记一次（以前这里先加一遍、save 里又加一遍，商品行数翻倍）
  return got.data.filter(Boolean).map((row) => productRow[platform](row, {...got.res, site}));
}

/** 待回填队列（纯函数）：每个商品取最新一行 → 周销 ≥ minWeekly → 已有面板的跳过 → 按周销降序取前 limit 个 */
export function backfillQueue(productRows, {panelDir, minWeekly = BACKFILL_MIN_WEEKLY, limit = BACKFILL_LIMIT} = {}) {
  const latest = new Map();
  for (const row of productRows) if (row && row.id !== null && row.id !== undefined) latest.set(String(row.id), row);
  return [...latest.values()]
    .map(productView)
    .filter((p) => p.weeklySales !== null && p.weeklySales >= minWeekly && !existsSync(join(panelDir, `${p.id}.json`)))
    .sort((a, b) => b.weeklySales - a.weeklySales)
    .slice(0, limit);
}
/** 面板里的商品元信息：键名沿用已有面板（name / store / liveSince…），290 个旧面板都是这套键 */
export const panelMeta = (p) => ({
  id: p.id,
  name: p.title,
  category: p.categoryName,
  categoryId: p.categoryId,
  price: p.price,
  store: p.seller,
  liveSince: p.onlineDate,
});

/**
 * 给 TikTok 商品回填历史趋势（月更，每个商品一次调用）。产物：data/panels/<商品id>.json = 原始响应 + _product。
 * 支持断点续跑：已经有面板的商品直接跳过，所以每天只为新商品花额度。额度用尽时抛 BudgetExceeded，已回填的都已落盘。
 * @param {Function} [opts.call]  只给测试用：换成不发请求的假调用 (tool, args) → response
 */
export async function backfillProductTrends({
  date,
  series = seriesRoot,
  site = 'US',
  minWeekly = BACKFILL_MIN_WEEKLY,
  limit = BACKFILL_LIMIT,
  maxCalls = BACKFILL_LIMIT,
  call = null,
} = {}) {
  const platform = 'tiktok';
  // 第一条语句：开运行。回填只调 tiktok_product_trend，全部记在 backfill:tiktok@<日期> 这本账上
  startRun({label: `backfill:${platform}@${date}`, maxCalls: safeMaxCalls(maxCalls)});
  if (!Number.isInteger(maxCalls) || maxCalls < 0) throw new Error(`调用上限要是 ≥ 0 的整数，收到 ${maxCalls}`);

  const request = call ?? ((tool, args) => guardedCall(tool, args));
  const panelDir = join(platformSeriesDir(platform, {series}), 'data/panels');
  const days = snapshotDatesFor(platform, {series}).filter((d) => !date || d <= date);
  const queue = backfillQueue(
    days.flatMap((day) => readSnapshotDay(platform, 'products', day, {series})),
    {panelDir, minWeekly, limit},
  );
  if (!queue.length) return {platform, date, queue: 0, done: 0, failed: []};
  mkdirSync(panelDir, {recursive: true});
  const failed = [];
  let done = 0;
  for (const product of queue) {
    try {
      const response = await request('tiktok_product_trend', {product_id: product.id, type: 2, site});
      // 响应不成形（空数据、报错文本）就不落盘：留在队列里下次重试，而不是写一个空面板把它永远挡住
      parseProductTrend(response);
      writeFileSync(join(panelDir, `${product.id}.json`), JSON.stringify({...response, _product: panelMeta(product)}));
      done += 1;
    } catch (e) {
      if (isBudgetStopError(e)) throw e;
      failed.push(product.id);
    }
  }
  return {platform, date, queue: queue.length, done, failed};
}
