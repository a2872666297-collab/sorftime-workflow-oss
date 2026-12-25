// audit/parse-verify.mjs — "接口读得出来吗"对账：拿原始留痕里的回包，跑现行解析器，看读到几条。
//
// 为什么要有它：接口调过 ≠ 数据读到。2026-12-07 发现 product_sp_ad_structure 的嵌套回包被老解析读成 0 个关键词，
// 297 次调用里 177 次白读。这种事不会报错，只会让报告里那一栏一直是空的。
//
// 三种状态，只有第三种是 bug：
//   读到       原始回包有数据，解析出来也有记录
//   原始没数据  接口回的就是空（"No relevant data." / data 为空）——这是业务事实，不是解析问题
//   解析读空   原始回包明明有数据，解析出来 0 条
//
// 用法（仓库根）：
//   node selection-engine/audit/parse-verify.mjs              用 demo_raw.jsonl 里每个工具最近的几次回包对账
//   node selection-engine/audit/parse-verify.mjs --samples=5  每个工具看最近 5 次
//   node selection-engine/audit/parse-verify.mjs --tool=xxx   只看一个工具，打印解析结果
//   node selection-engine/audit/parse-verify.mjs --write      重写 docs/接口核对.md（默认只打印）
// 0 积分、纯离线：只读留痕，不发请求。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readRawLinesSync} from './raw-log-store.mjs';
import {
  countOf,
  site,
  asin,
  isSyntheticArgs,
  rawHasData,
  firstRecord,
  pickPath,
  fieldCountOf,
} from './parse-verify-core.mjs';
import {fromCompetitorKeywords, fromTrafficTerms, fromProductContent} from '../platforms/amazon/product.mjs';
import {
  fromCategoryNameSearch,
  fromLowPriceCategories,
  fromExtendedProducts,
  fromCategoryTree,
  fromCategoryProducts,
  fromProductSearchFromName,
} from '../platforms/amazon/catalog.mjs';
import {fromKeywordList} from '../platforms/amazon/keyword.mjs';
import {fromSellerSearch} from '../platforms/amazon/seller.mjs';
import {fromServerTime} from '../platforms/amazon/index.mjs';
import {
  parseSerpRows,
  parseSalesHistory,
  parseImageSimilar,
  parseBuyerQuestions,
  parseBrandProfile,
  parseAiReport,
  parseSubmitResult,
} from '../platforms/amazon/cli.mjs';
import {
  fromProductContent as fromWalmartContent,
  fromProductSearch as fromWalmartSearch,
} from '../platforms/walmart/product.mjs';
import {
  fromKeywordDetail as fromWalmartKeywordDetail,
  fromKeywordList as fromWalmartKeywordList,
  fromProductTrafficTerms,
} from '../platforms/walmart/keyword.mjs';
import {parseFlatSeries} from '../platforms/walmart/trend.mjs';
import {parseCategorySearch as parseWalmartCategorySearch} from '../platforms/walmart/market.mjs';
import {parseCategoryTree as parseShopeeCategoryTree} from '../platforms/shopee/catalog.mjs';
import {
  fromKeywordSearch as fromShopeeKeywordSearch,
  fromProductContent as fromShopeeContent,
} from '../platforms/shopee/product.mjs';
import {fromShopRequest as fromShopeeShop} from '../platforms/shopee/shop.mjs';
import {
  parseCategoryTree as parseTemuCategoryTree,
  fromProductRequest as fromTemuProductRequest,
  fromShopRequest as fromTemuShopRequest,
} from '../platforms/temu/catalog.mjs';
import {parseCategorySeeds} from '../platforms/temu/market.mjs';
import {parseTemuTrend} from '../platforms/temu/trend.mjs';
import {fromVideoSearch, fromVideoDetail, fromVideoTagSearch, fromAuthorItem} from '../platforms/tiktok/content.mjs';
import {
  fromProductSearch as fromTiktokSearch,
  fromProductDetail as fromTiktokProductDetail,
} from '../platforms/tiktok/product.mjs';
import {
  parseCategorySearchFromName,
  parseCategoryTree as parseTiktokCategoryTree,
} from '../platforms/tiktok/market.mjs';
import {parseCategoryTrendSeries, parseProductTrend} from '../platforms/tiktok/trend.mjs';
import {
  fromProductRequest as fromAliProductRequest,
  fromVariations as fromAliVariations,
} from '../platforms/ali1688/product.mjs';
import {legalStatusFromDetailResponse} from '../compliance/ip-check.mjs';
import {verifyToolWith} from './parse-verify-runtime.mjs';
import {AMAZON_CONTRACTS} from './parse-verify-contracts-amazon.mjs';
import {OTHER_CONTRACTS} from './parse-verify-contracts-other.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';
export {rawHasData, countOf, isSyntheticArgs, firstRecord, pickPath, fieldCountOf};

const here = fileURLToPath(new URL('../../', import.meta.url));
const RAW = path.join(here, 'demo_raw.jsonl');
const OUT_MD = path.join(here, 'docs', '接口核对.md');

const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const samples = Number(flag('samples') ?? 3) || 3;
const onlyTool = flag('tool');

/**
 * 每个工具的解析器：parser(raw, args) → 解析结果；count(parsed) → 记录数（不给就用 countOf）。
 * 只登记"有解析器"的工具；收藏夹管理、get_time 这类原样回包的走 passthrough。
 */
const CONTRACTS_ENTRY = {
  product_search_from_name: {parser: (raw, a) => fromProductSearchFromName(raw, {site: site(a)})},
  product_trend: {parser: (raw) => raw?.data ?? raw},
  // 2026-12-08 换成真正的解析器：以前登记的是"原样解包"，对账一直显示"读到"——可深挖档案按统一字段
  // （photoCount / attributes）去读、一个读不到，每份亚马逊档案的"Listing 内容"都写"接口没给可读内容"。
  // 契约就得是档案真正用的那一个，不然对账对的是个没人用的解析器
  product_content: {parser: (raw, a) => fromProductContent(raw, {site: site(a)}), must: ['attributes']},
  product_traffic_terms: {parser: (raw, a) => fromTrafficTerms(raw, {asin: asin(a), site: site(a)}), must: ['keyword']},
  competitor_product_keywords: {parser: (raw, a) => fromCompetitorKeywords(raw, {asin: asin(a), site: site(a)})},
  category_name_search: {parser: (raw, a) => fromCategoryNameSearch(raw, {platform: 'amazon', site: site(a)})},
  category_low_price_search: {parser: (raw, a) => fromLowPriceCategories(raw, {platform: 'amazon', site: site(a)})},
  category_products: {parser: (raw, a) => fromCategoryProducts(raw, {site: site(a)}), must: ['id', 'title']},
  category_products_extended: {parser: (raw, a) => fromExtendedProducts(raw, {platform: 'amazon', site: site(a)})},
  category_tree: {parser: (raw, a) => fromCategoryTree(raw, {site: site(a), platform: 'amazon'})},
  keyword_list: {parser: (raw, a) => fromKeywordList(raw, {platform: 'amazon', site: site(a)}), must: ['keyword']},
  // ---- Amazon 卖家 / 工具 ----
  seller_search: {parser: (raw, a) => fromSellerSearch(raw, {platform: 'amazon', site: site(a)}), must: ['name']},
  get_time: {parser: (raw) => fromServerTime(raw), count: (p) => (p?.currentTime ? 1 : 0), must: ['currentTime']},
  // ---- Walmart ----
  walmart_product_content: {parser: (raw) => fromWalmartContent(raw), count: (p) => countOf(p)},
  walmart_product_search_from_name: {parser: (raw) => fromWalmartSearch(raw)},
  walmart_product_traffic_terms: {parser: (raw) => fromProductTrafficTerms(raw), count: (p) => countOf(p)},
  walmart_product_trend_by_product_id: {parser: (raw) => parseFlatSeries(raw), count: (p) => countOf(p)},
  walmart_category_search_from_name: {parser: (raw) => parseWalmartCategorySearch(raw), count: (p) => countOf(p)},
  walmart_category_tree: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  walmart_keyword_detail: {parser: (raw) => fromWalmartKeywordDetail(raw), count: (p) => countOf(p)},
  walmart_keyword_extends: {parser: (raw) => fromWalmartKeywordList(raw), count: (p) => countOf(p)},
  walmart_keyword_list: {parser: (raw) => fromWalmartKeywordList(raw), count: (p) => countOf(p)},
  walmart_keyword_search_from_name: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  shopee_category_search_from_name: {parser: (raw) => parseShopeeCategoryTree(raw), count: (p) => countOf(p)},
  shopee_category_tree: {parser: (raw) => parseShopeeCategoryTree(raw), count: (p) => countOf(p)},
  shopee_keyword_search: {parser: (raw, a) => fromShopeeKeywordSearch(raw, {site: site(a)}), count: (p) => countOf(p)},
  shopee_product_content: {parser: (raw, a) => fromShopeeContent(raw, {site: site(a)}), count: (p) => countOf(p)},
  shopee_shop_request: {parser: (raw, a) => fromShopeeShop(raw, {site: site(a)}), count: (p) => countOf(p)},
  temu_category_search_from_name: {parser: (raw) => parseCategorySeeds(raw), count: (p) => countOf(p)},
  temu_category_tree: {parser: (raw) => parseTemuCategoryTree(raw), count: (p) => countOf(p)},
  temu_product_request: {parser: (raw, a) => fromTemuProductRequest(raw, {site: site(a)}), count: (p) => countOf(p)},
  temu_product_trend: {parser: (raw) => parseTemuTrend(raw), count: (p) => countOf(p)},
  temu_shop_request: {parser: (raw, a) => fromTemuShopRequest(raw, {site: site(a)}), count: (p) => countOf(p)},
  // ---- TikTok ----
  tiktok_video_search_from_name: {parser: (raw) => fromVideoSearch(raw), count: (p) => countOf(p)},
  tiktok_video_request: {parser: (raw) => fromVideoDetail(raw), count: (p) => countOf(p)},
  tiktok_video_tag_search: {parser: (raw, a) => fromVideoTagSearch(raw, {args: a ?? {}}), count: (p) => countOf(p)},
  tiktok_author_request: {parser: (raw) => fromAuthorItem(raw), count: (p) => countOf(p)},
  tiktok_brand_search_from_name: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  tiktok_shop_search: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  tiktok_shop_search_from_name: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  tiktok_shop_request: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  tiktok_category_search_from_name: {parser: (raw) => parseCategorySearchFromName(raw), count: (p) => countOf(p)},
  tiktok_category_tree: {parser: (raw) => parseTiktokCategoryTree(raw), count: (p) => countOf(p)},
  tiktok_category_trend: {parser: (raw) => parseCategoryTrendSeries(raw), count: (p) => countOf(p)},
  tiktok_product_request: {parser: (raw) => fromTiktokProductDetail(raw), count: (p) => countOf(p)},
  tiktok_product_search: {parser: (raw) => fromTiktokSearch(raw), count: (p) => countOf(p)},
  tiktok_product_trend: {parser: (raw) => parseProductTrend(raw), count: (p) => countOf(p)},
  ali1688_product_request: {parser: (raw) => fromAliProductRequest(raw), count: (p) => countOf(p)},
  ali1688_product_variations: {parser: (raw) => fromAliVariations(raw), count: (p) => countOf(p)},
  ali1688_category_tree: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  mercado_product_search_from_keyword: {parser: (raw) => raw?.data ?? raw, count: (p) => countOf(p)},
  patent_request: {parser: (raw) => legalStatusFromDetailResponse(raw), count: (p) => (p ? 1 : 0), minFields: 1},
};

const CONTRACTS = {...CONTRACTS_ENTRY, ...AMAZON_CONTRACTS, ...OTHER_CONTRACTS};

/**
 * CLI 端点的消费者解析契约（2026-12-09 补）。
 *
 * 只登记"程序真拿去读数"的端点，parser 必须是消费方实际在用的那一个：
 * 登记成"原样解包"等于没登记——回包形状一变，对账照样显示"读到"（口径见 AGENTS.md 铁律 ⑨）。
 * 没登记的端点在下面的 verifyTool 里只核 {Code, Data} 有没有数据，不算验证过。
 * raw 是整条回包（{Code, Message, Data}），和 MCP 契约拿到的 data 不是一回事，所以各端点自己取 Data。
 */
const cliData = (raw) => raw?.Data ?? raw?.data ?? null;
export const CLI_CONTRACTS = {
  'cli:KeywordSearchRealtimeRequest': {
    parser: (raw) => parseSubmitResult(cliData(raw)),
    count: (p) => p.length,
    must: ['taskId'],
  },
  'cli:KeywordSearchRealtimeRequestCollection': {
    parser: (raw) => parseSerpRows(cliData(raw)),
    count: (p) => p.length,
    must: ['asin'],
  },
  'cli:AsinSalesVolume': {
    parser: (raw) => parseSalesHistory(cliData(raw)),
    count: (p) => p.length,
    must: ['date', 'sales'],
  },
  'cli:SimilarProductRealtimeRequestCollection': {
    parser: (raw) => parseImageSimilar(cliData(raw)),
    count: (p) => p.length,
    must: ['asin'],
  },
  'cli:AlexaQuestionsCollectionResultQuery': {
    parser: (raw) => parseBuyerQuestions(cliData(raw)),
    count: (p) => p.length,
    must: ['question'],
  },
  'cli:BrandRequest': {
    parser: (raw) => parseBrandProfile(cliData(raw)),
    count: (p) => p?.products?.length ?? 0,
    must: ['asin'],
  },
  // 生成中的回包是 suc=2、正文空串：那是"还没好"，不是解析读空
  'cli:AIResult': {
    parser: (raw) => parseAiReport(cliData(raw)),
    count: (p) => (p?.done ? 1 : 0),
    must: ['text'],
    emptyOk: true,
  },
};

/** 原样回包、不需要映射的工具（账号管理 / 收藏夹）：只核"有没有数据"，不核解析 */
const PASSTHROUGH = new Set([
  'favorite_keyword',
  'del_favorite_keyword',
  'change_favorite_keyword',
  'get_favorite_keyword',
  'get_favorite_keyword_dict',
  'shopee_favorite_keyword',
  'shopee_del_favorite_keyword',
  'shopee_change_favorite_keyword',
  'shopee_get_favorite_keyword',
  'shopee_get_favorite_keyword_dict',
  'walmart_favorite_keyword',
  'walmart_del_favorite_keyword',
  'walmart_change_favorite_keyword',
  'walmart_get_favorite_keyword',
  'walmart_get_favorite_keyword_dict',
]);

/** 读留痕：tool → 最近 samples 条（按文件顺序） */
function loadSamples() {
  const map = new Map();
  // 留痕已按日 / 按 run 切成多份：main 是同步函数，这里用同步入口，口径与统一入口一致（顺序、跳过空行）
  for (const line of readRawLinesSync({rawPath: RAW})) {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o?.tool) continue;
    if (isSyntheticArgs(o.args)) continue;
    const list = map.get(o.tool) ?? [];
    list.push(o);
    map.set(o.tool, list);
  }
  return map;
}

/** 单工具对账：MCP 走 CONTRACTS，CLI 走 CLI_CONTRACTS */
export function verifyTool(tool, entries) {
  return verifyToolWith(tool, entries, {contracts: CONTRACTS, cliContracts: CLI_CONTRACTS, samples});
}

export function main() {
  const map = loadSamples();
  const snapshot = JSON.parse(fs.readFileSync(path.join(here, 'docs', 'mcp-tools-snapshot.json'), 'utf8'));
  const mcpNames = new Set(snapshot.tools.map((t) => (typeof t === 'string' ? t : t.name)));
  const tools = onlyTool ? [onlyTool] : [...map.keys()].sort();
  const results = tools.map((t) => verifyTool(t, map.get(t) ?? []));
  const bad = results.filter((r) => r.status === 'parse-empty' || r.status === 'error');
  // MCP 工具和 CLI 端点分开算：CLI 只认登记了消费者解析契约的才算"验证过"
  const mcpResults = results.filter((r) => mcpNames.has(r.tool));
  const cliResults = results.filter((r) => r.tool.startsWith('cli:'));
  const fallbackResults = results.filter((r) => r.tool.startsWith('cli-fallback:'));
  const mcpNoContract = mcpResults.filter((r) => !CONTRACTS[r.tool] && !PASSTHROUGH.has(r.tool));
  const cliNoContract = cliResults.filter((r) => !CLI_CONTRACTS[r.tool]);
  const out = {
    generatedAt: new Date().toISOString(),
    samples,
    mcp: {contracts: mcpResults.filter((r) => CONTRACTS[r.tool]).length, noContract: mcpNoContract.length},
    cli: cliResults.length,
    cliContracts: cliResults.length - cliNoContract.length,
    cliNoContract: cliNoContract.length,
    tools: results,
  };
  fs.mkdirSync(path.join(here, 'out', 'audit'), {recursive: true});
  fs.writeFileSync(path.join(here, 'out', 'audit', 'parse-verify.json'), `${JSON.stringify(out, null, 1)}\n`);
  if (argv.includes('--write') || flag('write') === 'true')
    fs.writeFileSync(
      OUT_MD,
      renderMd(results, {samples, mcpNames, mcpNoContract, cliResults, cliNoContract: cliNoContract.length}),
    );
  if (onlyTool) {
    const r = results[0];
    console.log(JSON.stringify(r, null, 2));
    return r;
  }
  console.log(
    `对账 ${results.length} 个接口（每个看最近 ${samples} 次回包）：MCP ${mcpResults.length} 个、CLI ${cliResults.length} 个（另有 MCP→CLI 兜底记录 ${fallbackResults.length} 个）`,
  );
  console.log(`  读到 ${results.filter((r) => r.status === 'read').length}`);
  console.log(`  原始没数据 ${results.filter((r) => r.status === 'raw-empty').length}`);
  console.log(`  解析读空（bug）${bad.filter((r) => r.status === 'parse-empty').length}`);
  console.log(`  解析报错 ${results.filter((r) => r.status === 'error').length}`);
  console.log(
    `  MCP 还没登记解析契约 ${mcpNoContract.length} 个；CLI ${cliResults.length} 个里 ${cliResults.length - cliNoContract.length} 个有消费者解析契约、${cliNoContract.length} 个只核回包有没有数据`,
  );
  for (const r of bad)
    console.log(
      `  ✗ ${r.tool}：${r.parseEmpty ? `${r.parseEmpty}/${r.samples} 次原始有数据但解析 0 条` : `${r.errored} 次报错`}`,
    );
  return out;
}

export function renderMd(results, {samples: n, mcpNames, mcpNoContract, cliResults, cliNoContract}) {
  const L = [
    '# 接口核对（每个接口读得出来吗）',
    '',
    `MCP 工具取最近 ${n} 次原始回包跑现行解析器；CLI 端点在出口上核对 {Code, Data}，登记了消费者解析契约的再用程序真正读数的那一个解析器跑一遍。三种状态：读到 / 原始没数据（接口就是空的）/ 解析读空（有数据但解析 0 条，这才是 bug）。生成：\`node selection-engine/audit/parse-verify.mjs --write\`。`,
    '',
    '## MCP 工具',
    '',
    '| 工具 | 状态 | 最近样本 | 读到 | 原始空 | 解析读空 | 解析报错 | 字段缺口 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const r of results.filter((x) => mcpNames.has(x.tool)))
    L.push(
      `| \`${r.tool}\` | ${r.status} | ${r.samples} | ${r.read} | ${r.rawEmpty} | ${r.parseEmpty} | ${r.errored} | ${(r.fieldGap ?? []).join('、') || '—'} |`,
    );
  if (mcpNoContract.length)
    L.push(
      '',
      `**还没登记解析契约的 ${mcpNoContract.length} 个**（现在只核"原始回包有没有数据"，不算验证过）：`,
      '',
      mcpNoContract.map((r) => `\`${r.tool}\``).join('、'),
    );
  const cli = cliResults ?? results.filter((x) => !mcpNames.has(x.tool));
  if (cli.length) {
    const by = (s) => cli.filter((r) => r.status === s).length;
    const verified = cli.filter((r) => CLI_CONTRACTS[r.tool]);
    const noContract = Array.isArray(cliNoContract)
      ? cliNoContract.length
      : (cliNoContract ?? cli.filter((r) => !CLI_CONTRACTS[r.tool]).length);
    const badCli = cli.filter((r) => ['parse-empty', 'error', 'field-gap'].includes(r.status));
    L.push(
      '',
      '## CLI 端点',
      '',
      `留痕里出现过的 CLI 端点 ${cli.length} 个：有消费者解析契约的 ${verified.length} 个（读到 ${by('read')}、解析读空 ${by('parse-empty')}），没登记的 ${noContract} 个只核回包有没有数据、不算验证过；整体空 ${by('raw-empty')}、解析报错 ${by('error')}。`,
      '',
      '**已登记消费者解析器的端点**（parser 就是程序读数用的那一个，不是原样解包）：',
      '',
      verified.length ? verified.map((r) => `\`${r.tool}\``).join('、') : '（还没有）',
      '',
      '没登记的那些，回包形状变了不会报：要查它就 `node selection-engine/audit/parse-verify.mjs --tool=<端点>` 跑现行解析器。',
      '',
      '空的分两种：接口本来就对这批参数没有数据（没订阅、没任务、这个品没有官方披露销量），和参数不对。前者是事实，后者要改参数再验——用 `node selection-engine/audit/cli-verify.mjs` 单独跑，结果在 `out/audit/cli-verify.json`。',
      '',
      badCli.length ? `### 有问题的端点（${badCli.length} 个）` : '',
      badCli.length ? badCli.map((r) => `\`${r.tool}\`（${r.status}）`).join('、') : '',
      '',
      by('raw-empty') ? `### 回空的端点（${by('raw-empty')} 个）` : '',
      by('raw-empty')
        ? cli
            .filter((r) => r.status === 'raw-empty')
            .map((r) => `\`${r.tool}\``)
            .join('、')
        : '',
    );
  }
  return `${L.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

const isMain = isMainModule(import.meta.url);
if (isMain) main();
