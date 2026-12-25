// flow.mjs — 日报程序的四个流程：出日报（默认）/ 采集 / 回填 / 自检
//
// 入口 brief.mjs 只管解析参数和分发；这里管"一步具体怎么做、做完打印什么"。
// 顺序固定：--collect 采快照 → --backfill 回填历史 → 出日报。前两步花额度，可以单独跑，也可以和出日报连着跑
// （--collect --backfill 连用 = 以前"每日运行"那一套：采集 + 回填 + 出看板）。
//
// 出日报和自检不发请求：先开一个上限为 0 的运行，万一哪条路径漏了请求，守卫会直接拦下（BudgetExceeded），到不了网络。
import {resolve as resolvePath} from 'node:path';
import {isBudgetStopError, stats as budgetStats, startRun} from '../../platforms/core/budget.mjs';
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {intArg} from '../shared.mjs';
import {seriesRoot} from './store.mjs';
import {backfillProductTrends, collectPlatform} from './collect.mjs';
import {buildBrief, nonFiniteNumbers, sanityIssues, writeBrief} from './report.mjs';
import {resolveTopic} from './compare.mjs';
import {platformSpec} from './platforms.mjs';

/** TikTok 每日采集的老目标：Home Supplies 这棵树（600001）。沿用以前每日运行的默认值，不另外多花额度 */
export const DEFAULT_TREE = '600001';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const here = (rel) => resolvePath(repoRoot, rel);

/** 要值的参数：只写了开关（--tree 后面没跟东西）就报错，不拿 true 去当节点号；没给就是 null */
const text = (v, name) => {
  if (v === true || v === '') throw new Error(`--${name} 后面要跟一个值`);
  return v === undefined ? null : String(v);
};

/** "a,b,c" → ['a','b','c']（中英文逗号都认） */
const list = (v, name) => {
  const s = text(v, name);
  return s === null
    ? []
    : s
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean);
};

/** 报告日 / 快照日：--date 给了就用它（yyyy-MM-dd），没给就是上海时区的今天 */
const dayOf = (args, today) => {
  const d = text(args.date, 'date');
  if (d !== null && !DAY_RE.test(d)) throw new Error(`--date 要是 yyyy-MM-dd，收到 ${d}`);
  return d ?? today;
};

/** 快照仓库根目录：默认仓库里的 series/；测试或别的仓库用 --series 指过去 */
const seriesOf = (args) => {
  const s = text(args.series, 'series');
  return s === null ? seriesRoot : here(s);
};

const isBudget = (e) => isBudgetStopError(e);
const callsLine = () => `真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）`;

/**
 * 采集流程：一个平台一次。多平台就多跑几次——每个平台各有自己的调用上限和台账标签，账不会混。
 * 调用上限用完时不中止整条命令：采到的行已经落盘，日报照出，缺的部分日报会写"缺"。
 */
export async function collectFlow(args, {day, log}) {
  const platform = text(args.platform, 'platform') ?? 'tiktok';
  const date = dayOf(args, day);
  const categories = list(args.categories, 'categories');
  // TikTok 没给类目就默认采 Home Supplies 整棵树（以前每日运行的默认行为）；给了类目又不另外要树，就只采给的类目
  const tree = text(args.tree, 'tree') ?? (platform === 'tiktok' && !categories.length ? DEFAULT_TREE : null);
  const fields = list(args.fields, 'fields');
  const opts = {
    platform,
    date,
    series: seriesOf(args),
    // 站点：没给就用这个平台在字段表里的默认站点（Shopee 是 SG，其余是 US）
    site: text(args.site, 'site') ?? platformSpec(platform).site,
    categories,
    keywords: list(args.keywords, 'keywords'),
    tree,
    pages: intArg(args.pages, 2),
    fields: fields.length ? fields : null,
    maxCalls: intArg(args.max, 40),
  };
  log(`采集 ${platform}@${date}：调用上限 ${opts.maxCalls} 次；快照写到 ${opts.series}`);
  let result;
  try {
    result = await collectPlatform(opts);
  } catch (e) {
    // 账号级额度耗尽（QuotaExceeded）保留原始原因往上抛，心跳才会写明“积分不足”
    if (e?.name === 'QuotaExceeded' || e?.quota === true) throw e;
    if (!isBudget(e)) throw e;
    log(`调用上限用完，采集停在一半：${e.message}（采到的都已落盘）`);
  }
  if (result) {
    log(
      `${platform} 快照 ${date}：${result.categories.length} 个类目 / ${result.calls} 次调用 / 看到 ${result.rowsSeen} 行 / 新增 ${result.rowsAdded} 行（采了：${result.fields.join('、') || '无'}）`,
    );
  }
  for (const w of result?.warnings ?? []) log(`  注意：${w}`);
  log(callsLine());
  return result ?? null;
}

/** 回填流程：只针对 TikTok 商品（周销 ≥ 50、一次最多 80 个，已有面板的跳过），所以每天只为新商品花额度 */
export async function backfillFlow(args, {day, log}) {
  const date = dayOf(args, day);
  // --max 没给就不传，让 backfillProductTrends 用自己的默认上限
  const maxCalls = args.max === undefined ? undefined : intArg(args.max, 80);
  log(`回填 TikTok 商品历史趋势@${date}：调用上限 ${maxCalls ?? '默认'} 次`);
  let result;
  try {
    result = await backfillProductTrends({
      date,
      series: seriesOf(args),
      site: text(args.site, 'site') ?? 'US',
      maxCalls,
    });
  } catch (e) {
    if (e?.name === 'QuotaExceeded' || e?.quota === true) throw e;
    if (!isBudget(e)) throw e;
    log(`调用上限用完，回填停在一半：${e.message}（已回填的都已落盘）`);
  }
  if (result)
    log(
      `回填：队列 ${result.queue} 个，完成 ${result.done} 个${result.failed.length ? `，失败 ${result.failed.length} 个（下次重试）` : ''}`,
    );
  log(callsLine());
  return result ?? null;
}

/**
 * 出日报 / 自检。两者走同一条路（读快照 → 组装 → 落盘），区别只在：
 *   自检固定读默认的 series/ 现有数据、产物单独放在 brief-selfcheck/ 目录（不覆盖当天日报）、体检不过就报错退出。
 * @returns {Promise<{markdown:string, json:object, files:{mdPath:string, jsonPath:string}, issues:string[]}>}
 */
export async function buildFlow(args, {day, log, selfcheck = false}) {
  const asOf = dayOf(args, day);
  const sort = text(args.sort, 'sort') ?? 'margin';
  if (!['margin', 'profit'].includes(sort)) throw new Error(`--sort 只能是 margin 或 profit，收到 ${sort}`);
  // 题材文件和其它路径参数一样，按仓库根目录解析（不依赖当前工作目录）
  const topicFile = text(args['topic-file'], 'topic-file');
  const topic = resolveTopic({
    label: text(args.label, 'label'),
    amazonNode: text(args['amazon-node'], 'amazon-node'),
    tiktokNode: text(args['tiktok-node'], 'tiktok-node'),
    walmartQuery: text(args['walmart-query'], 'walmart-query'),
    topicFile: topicFile === null ? null : here(topicFile),
  });
  // 不发请求：上限 0。万一哪条路径漏了请求，守卫会在这里拦下，到不了网络
  startRun({label: selfcheck ? 'brief:selfcheck' : `brief:${asOf}`, maxCalls: 0});

  const result = buildBrief({asOf, series: seriesOf(args), limit: intArg(args.limit, 10), sort, topic, selfcheck});
  const issues = [
    ...sanityIssues(result.markdown),
    ...nonFiniteNumbers(result.json)
      .slice(0, 20)
      .map((p) => `JSON 里有非有限数：${p}`),
  ];
  const outDir = here(args.out ?? (selfcheck ? `out/boards/${day}/brief-selfcheck` : `out/boards/${day}`));
  const files = writeBrief(result, outDir);

  const {platformsWithData, platformsTotal} = result.json.overview;
  log(`${selfcheck ? '自检日报' : '日报'} ${asOf}：${platformsWithData}/${platformsTotal} 个平台有快照`);
  log(result.json.conclusion);
  log(`写入 ${files.mdPath}`);

  if (selfcheck) {
    const checks = [...issues];
    if (!platformsWithData) checks.push('series/ 里没有任何快照：这只证明了"空数据不崩"，没证明真实数据能走通');
    for (const heading of ['## 今日概览', '## 利润看板', '## 算过账的品', '## 跨平台对比', '## 口径与来源']) {
      if (!result.markdown.includes(heading)) checks.push(`日报缺这一节：${heading}`);
    }
    log(
      checks.length
        ? `自检没通过，${checks.length} 个问题`
        : '自检通过：各节都在，正文没有没格式化的值，JSON 没有非有限数',
    );
    if (checks.length)
      throw new Error(`自检没通过（产物已写入 ${files.mdPath}，可以看哪里坏了）：\n- ${checks.join('\n- ')}`);
  } else if (issues.length) {
    log(`注意：${issues.join('；')}`);
  }
  return {...result, files, issues};
}
