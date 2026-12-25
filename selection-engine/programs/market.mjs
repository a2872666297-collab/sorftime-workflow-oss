// market.mjs — 市场体检程序入口：十七个视角，回答"这个市场值不值得进、怎么进"（不下"能不能做"的结论，结论在选品/深挖里）。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/market.mjs category  --term="storage organizer" [--voice]
//   node selection-engine/programs/market.mjs trend     --term="desk organizer" --platform=tiktok [--top=5]
//   node selection-engine/programs/market.mjs keyword   --keyword="yoga mat" [--asin=B0…] [--platform=walmart|shopee] [--realtime]
//   node selection-engine/programs/market.mjs seller    --seller="<卖家名>" [--platform=amazon|temu|shopee|tiktok] [--shop-id=]
//   node selection-engine/programs/market.mjs social    --term="laundry basket"
//   node selection-engine/programs/market.mjs compliance --term="<产品词>" | --image=<图片链接>
//   node selection-engine/programs/market.mjs history   --term="storage organizer" --month=2026-10
//   node selection-engine/programs/market.mjs tree      [--platform=amazon|shopee|ali1688] [--node=18]
//   node selection-engine/programs/market.mjs mercado   --keyword="organizador"
//   node selection-engine/programs/market.mjs monitoring --family=keyword|seller|bestseller [--task-id=] [--node=] [--list-type=5] [--query-date="yyyy-MM-dd HH"]
// （monitoring 是只读视角：订阅/删除任务会改账号状态、按次扣积分，用 audit/monitor-probe.mjs）
//   node selection-engine/programs/market.mjs --list
// 平台与站点：--platform=amazon|tiktok|shopee|walmart|temu|ali1688|mercado（默认 amazon）  --site=US|SG|…（Shopee 默认 SG、1688 默认 CN、Mercado 默认 BR，其余默认 US）
// 其它：--max=<调用上限，默认 30> --out=<输出目录，默认 out/market/<日期>> --cache=<缓存目录>
// 统一入口是 programs/run.mjs（market <视角> …）。
import {mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';

import {creditMeasuredForTool, defaultMaxCalls, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {createSelectAdapter} from './select/adapters/index.mjs';
import {validateAdapter} from './select/adapter.mjs';
import {intArg, parseArgs, shanghaiDay} from './shared.mjs';
import {guardBackgroundErrors} from './shared.mjs';
import {
  categoryReport,
  complianceReport,
  context,
  creatorReport,
  discoverReport,
  favoritesReport,
  historyReport,
  keywordPoolReport,
  keywordReport,
  mercadoReport,
  monitoringReport,
  preferenceReport,
  parsePreferenceSites,
  sellerReport,
  socialReport,
  treeReport,
  trendReport,
} from './market/flow.mjs';
import {competitionStructureReport} from './market/stage34-flow.mjs';
import {candidateVoiceReport} from './market/stage4-voice-flow.mjs';
import {viewDefaultMaxCalls} from './market/stage34-probe.mjs';
import {renderMarket} from './market/report.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

export const LABEL = 'market';
const here = (rel) => resolvePath(repoRoot, rel);

/**
 * 类目体检里体积大的东西另存文件，报告 JSON 只留摘要（2026-12-15）。
 * 现在的两类：--voc 的 VOC 指令 + Top200 底数；--global-preference 的跨站分析指令（约 58KB）。
 * 指令只是平台给的框架，不是结论；文件原样保存，摘要里写清从哪里读。
 */
export function persistCategoryExtras(out, {outDir, name}) {
  if (out.voc) {
    const vo = out.voc;
    const summary = {
      instructionTool: vo.instruction?.tool ?? null,
      instructionChars: vo.instruction?.chars ?? null,
      instructionFile: null,
      basedataTool: vo.basedata?.provenance?.tool ?? null,
      basedataCount: vo.basedata?.products?.length ?? 0,
      basedataFile: null,
      topProducts: [],
    };
    if (vo.instruction?.text) {
      const file = `${name}.voc-instructions.md`;
      writeFileSync(resolvePath(outDir, file), vo.instruction.text + (vo.instruction.text.endsWith('\n') ? '' : '\n'));
      summary.instructionFile = file;
    }
    if (vo.basedata?.products) {
      const file = `${name}.voc-basedata.json`;
      const products = vo.basedata.products.map((p) => p.raw).filter(Boolean);
      writeFileSync(
        resolvePath(outDir, file),
        JSON.stringify({nodeId: vo.basedata.nodeId, site: vo.basedata.site, products}, null, 1) + '\n',
      );
      summary.basedataFile = file;
      summary.topProducts = [...vo.basedata.products]
        .sort((a, b) => (b.monthlySalesVolume ?? 0) - (a.monthlySalesVolume ?? 0))
        .slice(0, 5)
        .map((p) => ({
          asin: p.asin,
          title: p.title,
          brand: p.brand,
          price: p.price,
          monthlySalesVolume: p.monthlySalesVolume,
        }));
    }
    out.voc = summary;
  }
  if (out.globalPreference) {
    const gp = out.globalPreference;
    const file = `${name}.global-preference.md`;
    if (gp.text) {
      writeFileSync(resolvePath(outDir, file), gp.text + (gp.text.endsWith('\n') ? '' : '\n'));
    }
    out.globalPreference = {
      tool: gp.tool,
      chars: gp.chars,
      substitutions: gp.substitutions ?? [],
      file: gp.text ? file : null,
    };
  }
  return out;
}

/** 视角 → 需要什么参数 → 跑哪个流程 */
export const VIEWS = {
  preference: {
    needs: ['term', 'definition'],
    run: (ctx, a) =>
      preferenceReport(ctx, {
        term: String(a.term),
        definition: String(a.definition),
        sites: a.sites ? String(a.sites) : null,
      }),
    about:
      '全球消费者偏好：官方跨站指令 + 按站取类目/头部商品/买家原声/关键词；先出证据包，完整文化/审美/使用/合规结论按指令由 AI 续写；--sites=US,GB 或 shopee:MY 控制站点',
  },
  category: {
    needs: ['term'],
    run: (ctx, a) =>
      categoryReport(ctx, {
        term: String(a.term),
        voice: Boolean(a.voice),
        voc: Boolean(a.voc),
        globalPreference: Boolean(a['global-preference']),
        definition: a.definition ? String(a.definition) : null,
      }),
    about:
      '类目体检：供需与集中度、头部商品、评论门槛、低评高销的真空、关键词、相似品特征；--voice 加头部商品差评痛点；--voc 加类目 VOC 指令与 Top200 底数（亚马逊，贵，跑前报价）；--global-preference --definition= 加跨站消费偏好指令',
  },
  structure: {
    needs: [],
    run: (ctx, a) => competitionStructureReport(ctx, a),
    about:
      '阶段3类目竞争结构（仅 Amazon，花积分）：--node=<nodeId,逗号分隔> 或 --from-run=<blueocean目录或json> [--limit=5]；category_products Top100 算商品/具名品牌集中度、新进入者 3/6/12 月窗口、低评论余量、中国卖家/自营占比、价格四分位与候选定位及 >3000 回应（自定参考线不改硬门）',
  },
  voice: {
    needs: [],
    run: (ctx, a) => candidateVoiceReport(ctx, a),
    about:
      '阶段4候选评论/痛点/卖点/QA（仅 Amazon，花积分）：--asins=<ASIN,逗号分隔> 或 --from-run=<blueocean目录或json> [--limit=10] [--reviews=1] [--customers-say=1] [--features=1] [--feature-terms=词] [--qa --qa-polls=20 --qa-poll-ms=30000]',
  },
  discover: {
    needs: [],
    run: (ctx, a) =>
      discoverReport(ctx, {
        term: a.term ? String(a.term) : null,
        topNode: a['top-node'] ? String(a['top-node']) : null,
      }),
    about: '类目发现（只有亚马逊）：--term 名字反查节点、--top-node 顶级节点下扫描、不给则跑宽类目扫描',
  },
  keywords: {
    needs: [],
    run: (ctx, a) =>
      keywordPoolReport(ctx, {
        seed: a.seed ? String(a.seed) : null,
        date: a.date ? String(a.date) : null,
        category: a.category ? String(a.category) : null,
      }),
    about: '词库（只有亚马逊）：当前热词榜 + --date 历史榜 + --seed 自然语言搜词；--category 核心词/品牌词等',
  },
  favorites: {
    needs: [],
    run: (ctx, a) =>
      favoritesReport(ctx, {
        action: String(a.action ?? 'list'),
        keywords: a.keywords
          ? String(a.keywords)
              .split(/[,，]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        dict: a.dict ? String(a.dict) : null,
        fromDict: a['from-dict'] ? String(a['from-dict']) : null,
        toDict: a['to-dict'] ? String(a['to-dict']) : null,
      }),
    about:
      '关键词收藏夹（会改账号，只有 Amazon/Shopee/Walmart）：--action=list|add|move|del --keywords="词1,词2" --dict= --from-dict= --to-dict=',
  },
  trend: {
    needs: ['term'],
    run: (ctx, a) => trendReport(ctx, {term: String(a.term), top: intArg(a.top, 5)}),
    about: '走势：类目头部商品逐个拉销量走势（近 3 月 vs 前 3 月、拐点、波动）',
  },
  keyword: {
    needs: ['keyword'],
    run: (ctx, a) =>
      keywordReport(ctx, {
        keyword: String(a.keyword),
        asin: a.asin ? String(a.asin) : null,
        realtime: Boolean(a.realtime),
        polls: intArg(a.polls, 3),
        pollMs: intArg(a['poll-ms'], 20000),
      }),
    about:
      '关键词：搜索量、出价、转化率、走势、长尾词、搜索结果商品；--asin 加排名轨迹与曝光词；--realtime 加 CLI 实时搜索结果页（任务在跑时要再跑一次）',
  },
  creator: {
    needs: ['seller'],
    run: (ctx, a) => creatorReport(ctx, {name: String(a.seller)}),
    about: '达人（只有 TikTok 有）：--seller=<达人名> → 搜达人、看排最前那个的推广视频',
  },
  seller: {
    needs: [],
    run: (ctx, a) =>
      sellerReport(ctx, {
        seller: a.seller ? String(a.seller) : null,
        node: a.node ? String(a.node) : null,
        shopId: a['shop-id'] ? String(a['shop-id']) : null,
      }),
    about: '卖家 / 店铺：--seller 按名字查画像，--node 扫类目下的卖家（亚马逊），Shopee 需 --shop-id',
  },
  social: {
    needs: ['term'],
    run: (ctx, a) => socialReport(ctx, {term: String(a.term), quora: !a['no-quora'], deep: Boolean(a.deep)}),
    about: '社媒需求旁证：Reddit（+ Quora，有数据才出）；--deep 拉最热 3 条帖子的正文/评论和 3 个问题的回答',
  },
  compliance: {
    needs: [],
    run: (ctx, a) =>
      complianceReport(ctx, {
        term: a.term ? String(a.term) : null,
        imageUrl: a.image ? String(a.image) : null,
        maxStatusLookups: intArg(a['status-lookups'], 0),
      }),
    about: '合规：专利检索（按词或图）+ 类目共识黑名单；--term 或 --image 至少给一个',
  },
  history: {
    needs: ['term', 'month'],
    run: (ctx, a) => historyReport(ctx, {term: String(a.term), month: String(a.month), pages: intArg(a.pages, 2)}),
    about: '今昔对比（只有亚马逊有历史商品快照）：--month=YYYY-MM',
  },
  tree: {
    needs: [],
    run: (ctx, a) => treeReport(ctx, {node: a.node ? String(a.node) : null}),
    about:
      '类目树（亚马逊 category_tree / 1688 ali1688_category_tree / Shopee shopee_category_tree）：摊开平台分类，找还没看过的方向；1688 要 --node',
  },
  mercado: {
    needs: ['keyword'],
    run: (ctx, a) => mercadoReport(ctx, {keyword: String(a.keyword), page: intArg(a.page, 1)}),
    about: 'Mercado Libre（巴西）商品搜索：只有这一个接口，累计销量不是月销',
  },
  monitoring: {
    needs: [],
    run: (ctx, a) =>
      monitoringReport(ctx, {
        family: String(a.family ?? 'keyword'),
        taskId: a['task-id'] ?? null,
        nodeId: a.node ? String(a.node) : null,
        listType: intArg(a['list-type'], 5),
        queryDate: a['query-date'] ? String(a['query-date']) : null,
      }),
    about:
      'Amazon 监控（只读，0 请求数）：--family=keyword|seller|bestseller 看任务；--task-id / --node 看批次和明细。订阅/删除会改账号状态、按次扣积分，用 audit/monitor-probe.mjs',
  },
};

// 导出给统一入口 run.mjs 调；直接运行时 argv 就是 process.argv.slice(2)
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help || args.list) {
    for (const [name, v] of Object.entries(VIEWS))
      console.log(`${name.padEnd(12)} --${v.needs.map((k) => `${k}=`).join(' --') || '…'}\n             ${v.about}`);
    return null;
  }
  // 视角是第一个不以 -- 开头的参数（只看传进来的 argv：统一入口 run.mjs 调进来时 process.argv 是别的）
  const view = String(args.view ?? argv.find((a) => typeof a === 'string' && !a.startsWith('--')) ?? '');
  const spec = VIEWS[view];
  if (!spec) throw new Error(`第一个参数要是视角之一：${Object.keys(VIEWS).join(' / ')}（--list 看说明）`);
  for (const k of spec.needs) if (args[k] === undefined) throw new Error(`视角 ${view} 需要 --${k}`);
  if (view === 'compliance' && !args.term && !args.image)
    throw new Error('视角 compliance 需要 --term 或 --image 至少一个');
  if (view === 'category' && args['global-preference'] && !args.definition)
    throw new Error('视角 category 的 --global-preference 需要 --definition（产品/场景定义）');
  if (view === 'seller' && !args.seller && !args.node && !args['shop-id'])
    throw new Error('视角 seller 需要 --seller、--node 或 --shop-id 至少一个');
  if (view === 'structure' && !args.node && !args['from-run'])
    throw new Error('视角 structure 需要 --node=<nodeId,逗号分隔> 或 --from-run=<blueocean目录或json>');
  if (view === 'voice' && !args.asins && !args['from-run'])
    throw new Error('视角 voice 需要 --asins=<ASIN,逗号分隔> 或 --from-run=<blueocean目录或json>');
  const platform = String(args.platform ?? (view === 'mercado' ? 'mercado' : 'amazon'));
  if ((view === 'structure' || view === 'voice') && platform !== 'amazon')
    throw new Error(`视角 ${view} 只支持 Amazon（--platform=amazon）`);
  const site = String(
    args.site ?? (platform === 'shopee' ? 'SG' : platform === 'mercado' ? 'BR' : platform === 'ali1688' ? 'CN' : 'US'),
  );
  const day = shanghaiDay(new Date());
  const asOf = args['as-of'] ? new Date(`${String(args['as-of'])}T00:00:00Z`) : new Date();
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);

  // tree / mercado 是直连视角：1688、Mercado 没有选品适配器，不需要（也不该）走 adapter
  const direct = view === 'tree' || view === 'mercado' || view === 'monitoring';
  let adapter = {platform, site};
  if (!direct) {
    adapter = await createSelectAdapter(platform, {site, cacheRoot: here(args.cache ?? 'out/cache'), day});
    const check = validateAdapter(adapter);
    if (!check.ok) throw new Error(`适配器不合格：${check.errors.join('；')}`);
  }

  const prefSpecs = view === 'preference' ? parsePreferenceSites(args.sites, platform) : null;
  const outDir = here(args.out ?? `out/market/${day}`);
  mkdirSync(outDir, {recursive: true});
  const baseMaxCalls = intArg(args.max, defaultMaxCalls('market'));
  // 偏好视角要按站点数放大调用上限；用户显式给了 --max 就完全听用户的
  const maxCalls = viewDefaultMaxCalls(view, args, baseMaxCalls, prefSpecs?.length ?? 0);
  startRun({label: `${LABEL}:${view}:${platform}`, maxCalls});
  log(`市场体检 · ${view}（${platform} ${site}）：调用上限 ${maxCalls} 次`);
  if (view === 'preference') {
    log(
      `全球消费者偏好：${prefSpecs.map((s) => `${s.platform} ${s.site}`).join('、')}；逐站类目体检 + 头部商品买家原声，调用上限 ${maxCalls} 次（可用 --sites 缩小、--max 调整）`,
    );
  }
  if (view === 'category' && args.voc) {
    const vocCost =
      creditMeasuredForTool('category_voc', {platform: 'amazon'}) +
      creditMeasuredForTool('category_voc_basedata', {platform: 'amazon'});
    log(
      `VOC：会调 category_voc + category_voc_basedata，2026-12-15 余额差实测合计约 ${vocCost} 积分（basedata 一次 200 分）；失败照实记，不重试`,
    );
  }

  const ctx = context({adapter, cacheRoot: here(args.cache ?? 'out/cache'), day, asOf, log});
  const out = await spec.run(ctx, args);
  Object.assign(out, {
    errors: ctx.errors,
    callsUsed: budgetStats().calls,
    callsFailed: budgetStats().failed,
    asOf: asOf.toISOString().slice(0, 10),
  });
  const name = `${view}-${platform}-${site}-${String(
    args.term ??
      (view === 'structure' || view === 'voice' ? out.term : null) ??
      args.keyword ??
      args.seller ??
      args['top-node'] ??
      args.seed ??
      args.date ??
      args.node ??
      args.asins ??
      args.family ??
      args['task-id'] ??
      'image',
  )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)}`;
  // 新视角不覆盖同目录旧文件：同名自动顺延 -2/-3（显式重跑历史结果也都留着）
  let fileBase = name;
  if (view === 'structure' || view === 'voice') {
    let seq = 2;
    while (existsSync(resolvePath(outDir, `${fileBase}.json`)) || existsSync(resolvePath(outDir, `${fileBase}.md`))) {
      fileBase = `${name}-${seq}`;
      seq += 1;
    }
  }
  persistCategoryExtras(out, {outDir, name: fileBase});
  const md = renderMarket(out);
  writeFileSync(resolvePath(outDir, `${fileBase}.json`), JSON.stringify(out, null, 1) + '\n');
  writeFileSync(resolvePath(outDir, `${fileBase}.md`), md + '\n');
  log(`写入 ${resolvePath(outDir, `${fileBase}.md`)}`);
  if (out.notes?.length) log(out.notes.join('；'));
  if (ctx.errors.length) log(`没取到：${ctx.errors.map((e) => `${e.step}（${e.error}）`).join('；')}`);
  log(`真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）；原始返回已追加 demo_raw.jsonl`);
  return out;
}

runMainOrExit(import.meta.url, main, {before: () => guardBackgroundErrors(LABEL)});
