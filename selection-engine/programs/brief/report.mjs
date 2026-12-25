// report.mjs — 把各节拼成一份日报（Markdown + JSON），落盘前做一遍体检
//
// 一份日报的顺序：一句话结论 → 今日概览 → 利润看板 → 跨平台对比 → 两张榜单 → 口径与来源。
// 结论和"哪些不能信"放最前，明细在后——读者讨厌堆数据，先说清能不能下结论，再给数。
//
// 各节都是纯函数（吃 loadPlatforms 的结果），所以同一份快照随时能重出一模一样的日报；
// 日报本身不发请求，也不做任何"能不能做"的判断。
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {writeJson} from '../shared.mjs';
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {SNAPSHOT_KINDS} from './store.mjs';
import {loadPlatforms, sourceSummary} from './load.mjs';
import {buildOverview} from './overview.mjs';
import {buildProfitBoard} from './profit.mjs';
import {collectAccounted, buildAccountedSection, ACCOUNTED_WINDOW_DAYS} from './accounted.mjs';
import {buildCrossPlatform} from './compare.mjs';
import {buildCategoryGrowth, buildHotProducts} from './rankings.mjs';
import {ASSUMPTION_NOTES} from './metrics.mjs';
import {mdTable, shanghaiMinute, sourceLine} from './format.mjs';

const KIND_LABELS = {markets: '类目', products: '商品', keywords: '关键词'};

/** 日报末尾固定印的口径说明：读数的人不看代码，所以口径写在报告里 */
const CALIBRE_LINES = [
  '每个平台、每类数据各取"截至报告日最新且采完整的一天"的快照；某天采到一半就往前找，并在概览里注明。',
  '需求/竞争/利润/质量：直接用平台给的类目级字段，不做估算；利润是"平均单 listing 利润"，不是你的实际毛利。',
  '进入成本：CPC 与首页广告预算来自关键词接口；单件广告成本用"第1页预算÷第1页日销"与"CPC÷购买转化率"两条独立口径互证。',
  '同一 ACOS 换价格基数（类目均价 / 关键词 SERP 均价）可能翻转结论，日报会同时给出两个基数，不合并成一个数。',
  '「算过账的品」一节来自各轮选品落盘的模型估算：成本、退货率、广告与汇率都带假设，不是平台实测；只收账算成的行，没算成的单列计数，不进利润看板。',
  '标"真实调用回放"的数据 = 仓库里已有的真实调用响应重新归一化，不是今日实时；每条记录都带 provenance（工具、参数、时间、原始文件）。',
  '实采数据每一次调用的原始返回，都逐条追加在仓库根的 demo_raw.jsonl；series/<平台>/data/raw/<日期>/ 下是另存的一份。两处对不上时以 demo_raw.jsonl 为准。',
  '日报只排序，不下"能不能做"的结论；能不能做看选品 / 深挖程序。',
];

/** 各平台 × 各类数据的来源汇总（JSON 与"口径与来源"表共用一份） */
function sourcesOf(all) {
  const rows = [];
  for (const day of all) {
    for (const kind of SNAPSHOT_KINDS) {
      const {rows: data, date} = day.kinds[kind];
      if (!data.length) continue;
      rows.push({platform: day.platform, label: day.label, kind, date, ...sourceSummary(data)});
    }
  }
  return rows;
}

/**
 * 组装一份日报（纯函数：只读快照与本地选品输出，不写文件、不发请求）。
 * @param {{asOf:string, series?:string, boardsRoot?:string, accountedDays?:number, limit?:number,
 *          sort?:'margin'|'profit', topic?:object|null, platforms?:string[], selfcheck?:boolean,
 *          generatedAt?:Date}} opts
 *   boardsRoot：选品轮次输出目录（「算过账的品」一节从这里读 select-<名字>/select.json，本地读、0 积分）
 * @returns {{markdown:string, json:object, days:object[]}}
 */
export function buildBrief({
  asOf,
  series,
  boardsRoot = join(repoRoot, 'out', 'boards'),
  accountedDays = ACCOUNTED_WINDOW_DAYS,
  limit = 10,
  sort = 'margin',
  topic = null,
  platforms,
  selfcheck = false,
  generatedAt = new Date(),
} = {}) {
  const all = loadPlatforms({asOf, series, platforms});
  const overview = buildOverview(all, {asOf, limit: Math.min(Math.max(limit, 3), 10)});
  const profit = buildProfitBoard(all, {sort, limit});
  const accounted = buildAccountedSection(collectAccounted({boardsRoot, asOf, days: accountedDays}), {all, limit});
  const compare = buildCrossPlatform(all, {topic, asOf});
  const growth = buildCategoryGrowth(all, {limit});
  const hot = buildHotProducts(all, {limit});
  const sources = sourcesOf(all);

  const lines = [];
  const push = (s = '') => lines.push(s);
  push(`# 日报 · ${asOf}`);
  push();
  push(`> ${overview.conclusion}`);
  push();
  push(
    `生成于 ${shanghaiMinute(generatedAt.toISOString())}（北京时间）。各类数据取各平台截至 ${asOf} 的最新快照，日期逐项写在概览表里。` +
      (selfcheck ? '这是自检产物：只用仓库里已有的快照数据走了一遍流程，没有发任何请求。' : ''),
  );
  push();
  for (const section of [overview, profit, accounted, compare, growth, hot]) {
    push(section.markdown.trimEnd());
    push();
  }

  push('## 口径与来源');
  push();
  for (const line of CALIBRE_LINES) push(`- ${line}`);
  push();
  if (sources.length) {
    push(
      mdTable(
        ['平台', '数据', '来源'],
        sources.map((s) => [s.label, `${KIND_LABELS[s.kind]}（${s.rows} 行，${s.date}）`, sourceLine(s)]),
      ),
    );
    push();
  }
  push('派生指标的算法：');
  push();
  for (const note of ASSUMPTION_NOTES) push(`- \`${note.id}\`（${note.source}）：${note.formula}。${note.note}`);
  push();

  const overviewJson = {...overview};
  delete overviewJson.markdown;
  const json = {
    board: 'brief',
    asOf,
    generatedAt: generatedAt.toISOString(),
    selfcheck: Boolean(selfcheck),
    conclusion: overview.conclusion,
    overview: overviewJson,
    profit: {
      sort: profit.sort,
      conclusion: profit.conclusion,
      main: profit.main,
      pending: profit.pending,
      pendingDetailCount: profit.pendingDetailCount,
      sufficiency: profit.sufficiency,
    },
    accounted: accounted.json,
    compare: {
      topic: compare.topic,
      conclusion: compare.conclusion,
      sufficiency: compare.sufficiency,
      rows: compare.rows,
    },
    rankings: {categoryGrowth: growth.platforms, hotProducts: hot.platforms},
    sources,
    assumptions: ASSUMPTION_NOTES,
  };
  return {markdown: lines.join('\n'), json, days: all};
}

/**
 * 体检：Markdown 里出现 NaN / undefined / null / [object Object] / Infinity，多半是哪个格式化函数漏了判空。
 * 这种字一旦印出去就是假数据，所以自检时见到就判失败。返回问题列表，空数组 = 通过。
 */
export function sanityIssues(markdown) {
  const bad = markdown.match(/\bNaN\b|\bundefined\b|\bnull\b|\[object Object\]|\bInfinity\b/g) ?? [];
  return bad.length ? [`日报正文里出现了 ${bad.length} 处没格式化的值：${[...new Set(bad)].join('、')}`] : [];
}

/** 对象树里的非有限数（NaN / Infinity）：JSON.stringify 会把它们悄悄变成 null，所以落盘前单独扫一遍 */
export function nonFiniteNumbers(value, path = '$', out = []) {
  if (typeof value === 'number' && !Number.isFinite(value)) out.push(path);
  else if (Array.isArray(value)) value.forEach((v, i) => nonFiniteNumbers(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) nonFiniteNumbers(v, `${path}.${k}`, out);
  return out;
}

/** 写盘：brief.md + brief.json 双份，落在 outDir（目录不存在就建） */
export function writeBrief(result, outDir) {
  mkdirSync(outDir, {recursive: true});
  const mdPath = join(outDir, 'brief.md');
  const jsonPath = join(outDir, 'brief.json');
  writeFileSync(mdPath, result.markdown.endsWith('\n') ? result.markdown : result.markdown + '\n');
  writeJson(jsonPath, result.json);
  return {mdPath, jsonPath};
}
