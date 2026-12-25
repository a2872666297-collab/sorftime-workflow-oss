// dive.mjs — 单品深挖程序入口：一条命令出统一档案（成本 / 需求 / 同款 / 对手 / 专利 / 带货 / 备货）。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/dive.mjs --id=B0GX1HKZRN --node=3744031 --keyword="quilted basket" --style=quilt --hts=6307.90.98
//   node selection-engine/programs/dive.mjs --platform=tiktok --id=1729… --keyword="quilted basket" --videos --creators
//   node selection-engine/programs/dive.mjs --platform=shopee --site=SG --id=24279371580 --cogs-usd=1.5 --freight-usd=0.4
//   node selection-engine/programs/dive.mjs --source-keyword="缝纫收纳篮"          货源检索与比价（1688 按词搜货）
//   node selection-engine/programs/dive.mjs --image=<商品主图链接>                 货源检索与比价（1688 以图搜货）
//
// 原则：
//   - 每个数字带 source / basis；平台费没核实就标 config；缺的就写"待核"，不补 0；
//   - 所有请求走选品适配器（同一份按天缓存：选品当天查过的品，深挖不再花调用）→ guardedCall，原始返回自动追加 demo_raw.jsonl；
//   - 非美元站点的售价、成本都按站点币种算，报告里的金额符号跟币种走；到岸成本只算到美元，所以非美元站点不出毛利 unless 手工给全成本行。
// 统一入口是 programs/run.mjs（dive …）。

import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {
  creditMeasuredForTool,
  defaultMaxCalls,
  startRun,
  stats as budgetStats,
  CREDIT_PER_TOOL_MANIFEST,
} from '../platforms/core/budget.mjs';
import {createSelectAdapter} from './select/adapters/index.mjs';
import {validateAdapter} from './select/adapter.mjs';
import {runDeepDive} from './dive/flow.mjs';
import {renderDossierMarkdown} from '../economics/cost-stack.mjs';
import {intArg, numArg, parseArgs, shanghaiDay, guardBackgroundErrors} from './shared.mjs';
import {reviewArtifact} from '../runtime/reviewer.mjs';
import {finishTrace, getActiveTrace, summarizeTrace} from '../runtime/trace.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {renderSource, sourceSearch} from './dive/source.mjs';
import {COST_LABELS} from '../economics/cost-labels.mjs';

export const LABEL = 'dive';
export const COST_NAMES = {...COST_LABELS};
export const here = (rel) => resolvePath(repoRoot, rel);
/** "33.5,30,5" → [33.5, 30, 5]；不足三个数回 null */
export function dimsOf(v) {
  const nums = String(v ?? '')
    .split(/[^0-9.]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  return nums.length === 3 ? nums : null;
}
export const HELP = `单品深挖：
  node selection-engine/programs/dive.mjs --id=<编号> [--node=<类目节点>] [--keyword="<词>"] [--style=<同款关键词>]
  平台与站点：--platform=amazon|tiktok|shopee|walmart|temu（默认 amazon）  --site=US|SG|…（Shopee 默认 SG，其余默认 US）
  算账：--hts=<税号> --origin=CN --packages=150（采购组数，整票头程按它分摊） --qty=150（1688 散件数，只决定阶梯价） --max-offers=2 --no-supply
        手工成本（单位跟站点币种）：--cogs-usd --duty-usd --freight-usd --fulfillment-usd --returns-usd --referral-pct --affiliate-pct
        Temu 全托管供货价账：--temu-supply-price=15 --temu-commission-pct=8 --temu-domestic-freight=2（另给 --weight-kg；--temu-shipping-fee 可不给）——收入是供货价，不是零售价
        实物参数：--dims=33.5,30,5 --weight-kg=1.016 --items=2
  盘同款：--pages=<翻几页>（亚马逊默认 8，别的平台默认 2）  --no-variants 跳过变体族（默认查）
        --no-content 跳过 Listing 内容（Shopee / Walmart 的图片/属性/变体；默认查）
  证据：--social-keyword="<搜帖词>"（默认用 --keyword）  --no-social  --videos --creators（TikTok 带货视频 / 达人）
        --no-patent 不查专利（默认带了 --keyword 就按词查一次官方专利库——深挖里最贵的一次调用，启动日志会报价；不查的话档案里写"这次没查"）
        --patent-legal-lookups=N 专利法律状态再核前 N 件（默认 3；每件按次计费，最坏多花 N×150；0 = 只初筛不核状态，即老行为）
        --no-local 关掉本地模型（默认用它判 Reddit 帖子是不是真在说这个品；关掉退回宽/严词口径）
        --sales-history（亚马逊：CLI 官方披露的周销/月销逐日序列 + MCP 月度发布销量 variation_sales_trend；两者口径不同、分开写。单子体月销看 variation_sales_trend，要传具体子体 ASIN；product_variations.sales_volume 只是近 7 天页面快照，-1 是没更新、0 是销量 0）
        --financial-instructions（亚马逊：平台给的产品财务测算指令框架，只回指令、不是算好的账；全文另存，实测 1 积分）
        --image-similar（亚马逊：拿本品主图在平台上搜相似品，约 5 分钟出结果、提交一步约 5 积分——按图找同款，比按词准）
        --buyer-questions（亚马逊：买家在平台助手上问这个品什么，要等几分钟；采到的提问进档案）
        --reviews / --no-reviews（亚马逊：默认查一次 Both 的评论原文，约25积分，用来核件数/材质等买家实证；--no-reviews 关）
        --brand-profile（亚马逊：本品品牌名下铺了多少品、谁在卖、铺在哪些类目）
        --refresh（亚马逊：本品详情太久没更新就让平台现在重采，要等十几分钟甚至更久、触发了才计费；等不到照旧往下跑）
        --ai-report（亚马逊：平台给这个品写的 AI 解读，要等十几分钟甚至更久、提交一步按实测单价记 ${creditMeasuredForTool('cli:ProductAssistant', {platform: 'amazon'})} 积分；
                    全文另存，档案里只列目录——平台只给月销过线的品做）
  备货：--budget=<库存资金预算> --target-daily=<目标日均> --target-profit=<月赚目标美元，如 1000> --on-hand=<可售> --in-transit=<在途> --production-days=<生产周期> --logistics=海运普船
  下一步怎么办（知识层框架，不花积分）：
        让利：--discount-pct=<打算让利几个点，如 15>（按券后成交价重算单件毛利和备货三情景）  --price-locked（标价不能动，只走券 / 专享折扣 / 活动）
        头程：--launch-in=<离计划上架还有几天>（按离上架天数倒推运输方式；补货给了 --on-hand 就按可售能撑的天数算）
        清货：--stock-age-days=<这批货在仓里放了多少天> --sell-through=<售罄率 %>（给了才出清货归因和处置顺序）
  其它：--max=<调用上限，默认 40> --out=<输出目录> --cache=<缓存目录> --as-of=<yyyy-MM-dd>`;
/** 货源检索与比价：--image=<图片链接> 或 --source-keyword=<产品词> */
export async function sourceMain(args) {
  const now = new Date();
  const outDir = here(args.out ?? `out/dive/${shanghaiDay(now)}`);
  mkdirSync(outDir, {recursive: true});
  const maxCalls = intArg(args.max, 10);
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);
  startRun({label: `${LABEL}:source`, maxCalls});
  const r = await sourceSearch({
    imageUrl: args.image ? String(args.image) : null,
    keyword: args['source-keyword'] ? String(args['source-keyword']) : null,
    page: intArg(args.page, 1),
    maxOffers: intArg(args['max-offers'], 6),
    quantity: intArg(args.qty, 150),
  });
  const slug = String(args['source-keyword'] ?? 'image')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .slice(0, 40);
  const base = resolvePath(outDir, `source-1688-${r.source}-${slug}`);
  writeFileSync(
    `${base}.json`,
    JSON.stringify({generatedAt: now.toISOString(), calls: budgetStats().calls, ...r}, null, 1) + '\n',
  );
  writeFileSync(`${base}.md`, renderSource(r) + '\n');
  log(`写入 ${base}.md`);
  log(
    r.ok
      ? `搜到 ${r.found} 个货源，比价 ${r.offers.length} 个；按采购 ${r.quantity} 件拿得到的最低单价 ¥${r.offers.find((o) => o.priceAtQtyCny !== null)?.priceAtQtyCny ?? '没有（都低于起订量）'}`
      : r.notes[0],
  );
  log(`真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）；原始返回已追加 demo_raw.jsonl`);
  return r;
}
export const gateName = (g) => ({pass: '通过', fail: '不通过', review: '待核'})[g] ?? g;

const isMain = isMainModule(import.meta.url);

// 导出给统一入口 run.mjs 调；直接运行时 argv 就是 process.argv.slice(2)
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) return console.log(HELP);
  await assertLiveFx();
  // 货源检索（原 71 以图搜货源 / 94 1688 比价）：不针对某个平台的商品，只看 1688 这一边
  if (args.image || args['source-keyword']) return sourceMain(args);
  const platform = String(args.platform ?? 'amazon');
  const id = String(args.id ?? args.asin ?? '').trim();
  if (!id) throw new Error('需要 --id（亚马逊也可以写 --asin）');
  const site = String(args.site ?? (platform === 'shopee' ? 'SG' : 'US'));
  const now = new Date();
  const day = shanghaiDay(now);
  const asOf = args['as-of'] ? new Date(`${String(args['as-of'])}T00:00:00Z`) : now;
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);

  const adapter = await createSelectAdapter(platform, {
    site,
    cacheRoot: here(args.cache ?? 'out/cache'),
    day,
    hts: args.hts ? String(args.hts) : null,
    origin: String(args.origin ?? 'CN'),
  });
  const check = validateAdapter(adapter);
  if (!check.ok) throw new Error(`适配器不合格：${check.errors.join('；')}`);

  const manualCost = buildManualCost(args);
  const temuSupply = buildTemuSupply(args);
  const manual = {
    dimsCm: args.dims ? dimsOf(args.dims) : null,
    weightKg: numArg(args['weight-kg'], null),
    itemsPerPackage: numArg(args.items, null),
  };
  const hasManual = manual.dimsCm || manual.weightKg !== null || manual.itemsPerPackage !== null;

  const maxCalls = intArg(args.max, defaultMaxCalls('dive'));
  const outDir = here(args.out ?? `out/dive/${day}`);
  mkdirSync(outDir, {recursive: true});
  startRun({label: `${LABEL}:${platform}:${id}`, maxCalls});
  log(`单品深挖 ${platform} ${site} / ${id}：调用上限 ${maxCalls} 次；输出 ${outDir}`);
  const keyword = args.keyword ? String(args.keyword) : null;
  // 法律状态核实（2026-12-10 接，用户要求）：只按关键词初筛只能拿到"命中 N 条"，
  // 法律状态（有效 / 过期 / 审查中）要逐件调详情才有——patent_request 必须带 refresh:true 才通。
  // 默认核前 3 件（与选品侧 --patent-legal-lookups 的默认一致），0 = 不核。
  const patentLegalLookups = Math.max(0, intArg(args['patent-legal-lookups'], 3));
  logPreRunNotices({args, keyword, patentLegalLookups, adapter, platform, log});

  const result = await runDeepDive({
    platform,
    id,
    adapter,
    nodeId: args.node ? String(args.node) : null,
    keyword,
    style: args.style ?? null,
    hts: args.hts ? String(args.hts) : null,
    origin: String(args.origin ?? 'CN'),
    quantity: intArg(args.qty, 150),
    // 采购组数（零售单位）：整票最低运费按它分摊。多件装商品必须用它，否则 150 散件 ÷ 每包件数
    // 只折出几组，¥470 最低运费把单件头程抬到十几美元，好品被误判成亏本（2026-12-03）。
    packages: intArg(args.packages, 150),
    maxOffers: intArg(args['max-offers'], 2),
    // 同款常排在类目销量榜后面（洗衣篮前 3 页 0 个、第 4–8 页才出现 10 个），亚马逊默认扫 8 页；别的平台每页 20 条、榜短，默认 2 页
    pages: intArg(args.pages, platform === 'amazon' ? 8 : 2),
    asOf,
    manual: hasManual ? manual : null,
    options: buildDiveOptions(args, {patentLegalLookups, manualCost, temuSupply}),
    log,
  });

  const base = resolvePath(outDir, `${platform}-${site}-${id}`);
  const d = result.dossier;
  const sym = adapter.labels.currency;
  persistAuxReports({d, base, platform, site, id});
  const mdText = renderDossierMarkdown(d);
  const review = reviewArtifact({
    kind: 'dive',
    report: {...result, calls: budgetStats().calls},
    markdown: mdText,
    trace: summarizeTrace(getActiveTrace()),
  });
  if (review.verdict === 'fail') {
    log(
      `⚠️ 独立审核员拦下 ${review.blockingIssues.length} 项阻断问题：${review.blockingIssues.map((x) => x.message).join('；')}`,
    );
  }
  finishTrace(review.verdict === 'fail' ? 'escalated' : 'completed', {stopReason: d.gate});
  writeFileSync(
    `${base}.json`,
    JSON.stringify({generatedAt: new Date().toISOString(), calls: budgetStats().calls, review, ...result}, null, 1) +
      '\n',
  );
  writeFileSync(`${base}.md`, mdText + '\n');

  logDiveSummary({base, result, d, sym, log});
  logDiveDetails({result, d, log});
  log(`真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）；原始返回已追加 demo_raw.jsonl`);
  return result;
}

async function assertLiveFx() {
  // 实时汇率（2026-12-11 用户定调"必须联网"）：到岸成本 / 毛利要折汇，
  // 取不到就停下来要求给网络——不拿固定假设偷偷算出一个看着像真的毛利。
  const {ensureFx, currentFx} = await import('../economics/fx-live.mjs');
  await ensureFx().catch(() => null);
  if (!currentFx()?.ok) {
    throw new Error(
      '没取到实时汇率：算账必须联网。请给这台机器网络后重跑；只想看市场数据用 market / brief，那两个不算账。',
    );
  }
}

function buildManualCost(args) {
  // 手工成本：只挑命令行真给了的
  const manualCost = {};
  for (const [flag, key] of [
    ['cogs-usd', 'cogsUsd'],
    ['duty-usd', 'dutyUsd'],
    ['freight-usd', 'freightUsd'],
    ['fulfillment-usd', 'fulfillmentUsd'],
    ['returns-usd', 'returnsUsd'],
    ['referral-pct', 'referralPct'],
    ['affiliate-pct', 'affiliatePct'],
  ]) {
    if (args[flag] !== undefined) manualCost[key] = numArg(args[flag], null);
  }
  for (const [flag, key] of [
    ['category', 'category'],
    ['mode', 'mode'],
  ]) {
    if (args[flag] !== undefined) manualCost[key] = String(args[flag]);
  }
  manualCost.promoXtra = args['promo-xtra'];
  manualCost.mall = args.mall;
  manualCost.date = args['as-of'] ?? null;
  return manualCost;
}

function buildTemuSupply(args) {
  // Temu 全托管供货价账（2026-12-09）：四个数全由卖家给，一个都不写死（平台没有公开的统一费率表）
  const temuSupply = {};
  for (const [flag, key] of [
    ['temu-supply-price', 'supplyPriceCny'],
    ['temu-commission-pct', 'commissionPct'],
    ['temu-shipping-fee', 'shippingFeeUsd'],
    ['temu-domestic-freight', 'domesticFreightPerKgCny'],
  ]) {
    if (args[flag] !== undefined) temuSupply[key] = numArg(args[flag], null);
  }
  return temuSupply;
}

function logPreRunNotices({args, keyword, patentLegalLookups, adapter, platform, log}) {
  // 专利检索是深挖里最贵的一次调用（清单标价，见额度守卫里的 CREDIT_PER_TOOL_MANIFEST）：花之前先亮出来。
  // 默认照旧查（带了关键词就查）；不想查加 --no-patent，档案里如实写"这次没查"。
  if (keyword && !args['no-patent'] && adapter.caps?.patent) {
    log(
      `专利检索：会按关键词查一次官方专利库，清单标价 ${CREDIT_PER_TOOL_MANIFEST.patent_search_from_keyword} 积分/次（不想查加 --no-patent）`,
    );
    if (patentLegalLookups > 0) {
      log(
        `专利法律状态：再核前 ${patentLegalLookups} 件，清单标价 ${CREDIT_PER_TOOL_MANIFEST.patent_request ?? 150} 积分/件（最坏多花 ${patentLegalLookups * (CREDIT_PER_TOOL_MANIFEST.patent_request ?? 150)}；不核加 --patent-legal-lookups=0）`,
      );
    }
  }
  // AI 解读提交一步比较贵：同样花之前先亮出来（单价在额度守卫的实测表里；不在表里就按平台的保守单价）
  if (args['ai-report']) {
    log(
      'AI 解读：提交一步按实测单价记 ' +
        creditMeasuredForTool('cli:ProductAssistant', {platform: 'amazon'}) +
        ' 积分（以跑前跑后的余额差为准）',
    );
  }
  if (args['financial-instructions']) {
    log(
      platform === 'amazon'
        ? '财务测算指令：平台只回测算框架、不是算好的账；实测 1 积分（2026-12-15 余额差）'
        : '产品财务测算指令只有亚马逊有，这个平台不查',
    );
  }
  if (platform === 'amazon' && args.reviews !== false && !args['no-reviews']) {
    log(
      `买家评论原文交叉核验：默认查一次 Both（清单标价 ${CREDIT_PER_TOOL_MANIFEST.product_reviews ?? 25} 积分，--no-reviews 关闭）`,
    );
  }
}

function buildDiveOptions(args, {patentLegalLookups, manualCost, temuSupply}) {
  return {
    noSupply: Boolean(args['no-supply']),
    noSocial: Boolean(args['no-social']),
    noPatent: Boolean(args['no-patent']),
    patentLegalLookups,
    // 本地模型：默认开（Reddit 帖子相关性走它），--no-local 关掉后全部退回宽/严词口径
    useLocal: !args['no-local'],
    variants: !args['no-variants'],
    reviews: args.reviews !== false && !args['no-reviews'],
    content: !args['no-content'],
    socialKeyword: args['social-keyword'] ? String(args['social-keyword']) : null,
    manualCost,
    temuSupply,
    videos: Boolean(args.videos),
    creators: Boolean(args.creators),
    salesHistory: Boolean(args['sales-history']),
    financialInstructions: Boolean(args['financial-instructions']),
    // 图找同款 / 买家会问什么（2026-12-09，命令行通道的实时任务，各要等几分钟；默认不跑）
    imageSimilar: Boolean(args['image-similar']),
    buyerQuestions: Boolean(args['buyer-questions']),
    // 品牌画像 / 实时刷新 / 平台 AI 解读（2026-12-09，命令行通道的端点；默认不跑）
    brandProfile: Boolean(args['brand-profile']),
    refresh: Boolean(args.refresh),
    aiReport: Boolean(args['ai-report']),
    budget: numArg(args.budget, null),
    targetDailySales: numArg(args['target-daily'], null),
    targetMonthlyProfitUsd: numArg(args['target-profit'], null),
    onHand: numArg(args['on-hand'], null),
    inTransit: numArg(args['in-transit'], null),
    productionDays: numArg(args['production-days'], null),
    logistics: args.logistics ? String(args.logistics) : null,
    upfrontCost: numArg(args['upfront-cost'], null),
    // "下一步怎么办"四块要的卖家约束（不发请求）：让利几个点 / 标价锁没锁 / 离上架几天 / 库龄 / 售罄率
    discountPct: numArg(args['discount-pct'], null),
    priceLocked: args['price-locked'] === true || args['price-locked'] === 'true',
    launchIn: numArg(args['launch-in'], null),
    stockAgeDays: numArg(args['stock-age-days'], null),
    sellThroughPct: numArg(args['sell-through'], null),
  };
}

function persistAuxReports({d, base, platform, site, id}) {
  // 平台 AI 解读的全文另存一份（正文很长，不往一页档案里塞）：档案里只列它分几块
  if (d.aiReport?.ok && d.aiReport.report) {
    const aiFile = `${platform}-${site}-${id}.ai-report.md`;
    writeFileSync(
      `${base}.${aiFile}`,
      `<!-- 平台 AI 解读（任务 ${d.aiReport.taskId}）：平台用 AI 写的，不是本工作流的判断；里面的数字没经过接口核对 -->\n${d.aiReport.report}\n`,
    );
    d.aiReport.file = aiFile;
  }
  if (d.financialInstructions?.text) {
    const fiFile = `${platform}-${site}-${id}.financial-instructions.md`;
    writeFileSync(
      `${base}.${fiFile}`,
      `<!-- 平台给的产品财务测算指令（${d.financialInstructions.tool ?? 'product_financial_analysis'}）：只给框架，不是算好的账；本档案的账仍由程序算 -->\n${d.financialInstructions.text}\n`,
    );
    d.financialInstructions.file = fiFile;
    delete d.financialInstructions.text;
  }
}

function logDiveSummary({base, result, d, sym, log}) {
  log(`档案：${base}.md`);
  log(
    `判定 ${gateName(d.gate)}｜售价 ${d.totals.price === null ? '缺' : `${sym}${d.totals.price}`}｜` +
      (d.totals.complete
        ? `毛利 ${sym}${d.totals.grossProfit}（${d.totals.grossMarginPct}%）${d.totals.fbaSharePct !== null ? `｜履约占 ${d.totals.fbaSharePct}%` : ''}`
        : `毛利没算全（缺${d.missing.map((k) => COST_NAMES[k] ?? k).join('、')}；售价 − 已知成本 = ${sym}${d.totals.grossProfit} 不是毛利）`),
  );
  if (d.salesAttribution?.blocked) {
    log(`销量口径：${result.demand?.caliberLabel ?? '有序列'}（父体/变体聚合，不能当单 SKU 销量；月利润与备货已停用）`);
  } else if (result.demand?.caliberLabel) {
    log(`销量口径：${result.demand.caliberLabel}`);
  }
  for (const warning of d.listingClaimEvidence?.warnings ?? []) log(`⚠️ ${warning}`);
  if (result.competition?.ok)
    log(`同款 ${result.competition.sameStyleCount} 个（扫了 ${result.competition.totalScanned} 个商品）`);
  if (result.patent)
    log(`专利：${result.patent.riskLevel ?? '未知'}${result.patent.reason ? `（${result.patent.reason}）` : ''}`);
  if (result.variants?.count)
    log(
      `变体 ${result.variants.count} 个：${
        (result.variants.variants ?? [])
          .map((x) => x.property)
          .filter(Boolean)
          .slice(0, 5)
          .join('、') || '规格未标'
      }`,
    );
  if (result.listingContent)
    log(
      `Listing 内容：图片 ${result.listingContent.photoCount ?? '?'} 张${result.listingContent.coupon ? `，有优惠券` : ''}`,
    );
  if (result.content?.videos) log(`带货视频 ${result.content.videos.count ?? result.content.videos.videos} 条`);
  if (result.content?.creators)
    log(
      result.content.creators.count === null
        ? `带货达人：${result.content.creators.note}`
        : `带货达人 ${result.content.creators.count} 个`,
    );
}

function logDiveDetails({result, d, log}) {
  if (result.officialSales)
    log(
      `官方披露销量：最新月销 ${result.officialSales.latestMonthly ?? '缺'}（${result.officialSales.latestMonthlyDate ?? '缺'}），周销 ${result.officialSales.latestWeekly ?? '缺'}`,
    );
  if (result.imageSimilar?.ok)
    log(`图找同款：相似品 ${result.imageSimilar.structure.n} 个，局面「${result.imageSimilar.kind.label}」`);
  if (result.buyerQuestions?.ok) log(`买家会问什么：${result.buyerQuestions.questions.length} 条提问`);
  if (d.aiReport?.ok)
    log(`平台 AI 解读：${d.aiReport.chars} 字，分 ${d.aiReport.parts.length} 块，全文 ${d.aiReport.file}`);
  if (d.financialInstructions?.chars)
    log(`财务测算指令：${d.financialInstructions.chars} 字，全文 ${d.financialInstructions.file}`);
  if (result.brandProfile?.ok)
    log(`品牌画像：「${result.brandProfile.brand}」名下 ${result.brandProfile.productCount} 个品`);
  if (d.realtimeRefresh?.ok) {
    log(
      d.realtimeRefresh.triggered
        ? `实时刷新：平台已重采（${d.realtimeRefresh.finishedAt ?? '时间没回'} 采完，北京时间）`
        : `实时刷新：${d.realtimeRefresh.reason}`,
    );
  }
  const r = d.restock;
  if (r?.qty !== null && r?.qty !== undefined)
    log(`备货：建议首批 ${r.qty} 件（日均 ${r.dailySales}，备货周期 ${r.cycle.low}–${r.cycle.high} 天）`);
  if (d.unknowns.length) log(`待核：${d.unknowns.join('、')}`);
  if (result.errors.length) log(`没取到：${result.errors.map((e) => `${e.step}（${e.error}）`).join('；')}`);
  if (result.skipped.length) log(`额度用完，跳过：${result.skipped.join('、')}`);
}

if (isMain) {
  guardBackgroundErrors(LABEL);
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
