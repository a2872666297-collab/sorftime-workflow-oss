// brief.mjs — 日报看板程序入口：读各平台最新快照与本地选品输出，出一份日报（今日概览 + 利润看板 + 算过账的品 + 跨平台对比 + 两张榜单）。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/brief.mjs                                  出日报（不发请求）→ out/boards/<上海日期>/brief.md + brief.json
//   node selection-engine/programs/brief.mjs --collect                         采快照（花额度），采完顺手出日报；默认采 TikTok Home Supplies 整棵树
//   node selection-engine/programs/brief.mjs --collect --platform=amazon --categories=3744031 --keywords="storage organizer"
//   node selection-engine/programs/brief.mjs --collect --platform=walmart --categories=<类目节点> --keywords="storage organizer"（Shopee / Temu 同理）
//   node selection-engine/programs/brief.mjs --backfill                        给 TikTok 商品回填历史趋势（花额度），做完出日报
//   node selection-engine/programs/brief.mjs --selfcheck                       只用 series/ 已有数据走一遍流程并落盘，不发请求
//
// 日报只排序、不下"能不能做"的结论，也不评分；能不能做看选品 / 深挖程序。
// 规则与流程在 brief/ 目录：platforms（平台 × 字段 × 工具表）/ store（快照仓库）/ rows（快照行进出）/
// collect（唯一发请求的模块）/ load（读哪份快照）/ overview · profit · accounted（算过账的品，本地读选品输出）· compare · rankings（各节内容）/ report（组装）/ flow（四个流程）。
// 统一入口是 programs/run.mjs（brief …）。

import {parseArgs, shanghaiDay} from './shared.mjs';
import {guardBackgroundErrors} from './shared.mjs';
import {backfillFlow, buildFlow, collectFlow} from './brief/flow.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

export const LABEL = 'brief';

const HELP = `日报看板：读各平台最新快照出一份日报（今日概览 + 利润看板 + 算过账的品 + 跨平台对比 + 类目增幅榜 + 周销爆款榜）
  node selection-engine/programs/brief.mjs                                   出日报（不发请求）
  node selection-engine/programs/brief.mjs --collect [采集参数]              采快照（花额度），采完出日报
  node selection-engine/programs/brief.mjs --backfill                        给 TikTok 商品回填历史趋势（花额度），做完出日报
  node selection-engine/programs/brief.mjs --selfcheck                       只用 series/ 已有数据走一遍流程并落盘，不发请求
「算过账的品」一节（模型估的，不是平台实测）自动读最近几天的选品输出 out/boards/<日期>/select-*/select.json，
本地读、不发请求；天数口径在 brief/accounted.mjs 的 ACCOUNTED_WINDOW_DAYS 常量里。
子命令（可以 --collect --backfill 连用；--selfcheck 不能和它们一起用）：
  --collect   --backfill   --selfcheck   --help
采集参数（只对 --collect / --backfill 有效）：
  --platform=amazon|tiktok|walmart|shopee|temu   采哪个平台，默认 tiktok（一次一个平台，多平台就多跑几次）
                                 Walmart 的商品只能按词搜（拿 --keywords 当搜索词，搜的是搜索结果样本，不是类目榜单）
  --tree=<类目节点>              TikTok 父类目，展开成子类目一起采；tiktok 没给 --categories 时默认 600001（Home Supplies）
  --categories=<id,id>          要采的类目节点
  --keywords=<词,词>            要采的关键词（进入成本的唯一来源；只有 amazon 有；Walmart 拿它当商品搜索词）
  --fields=markets,products,keywords   采哪几类；默认各平台自己的默认（amazon / walmart / temu 采类目和商品，tiktok / shopee 只采商品）
  --pages=<n>                   每个类目商品翻几页，默认 2
  --site=US                     站点：没给就用各平台的默认（Shopee 是 SG，其余是 US）
出日报参数：
  --date=<yyyy-MM-dd>           截至哪一天（只用这天及以前的快照）；也是采集 / 回填记到哪一天的快照。默认上海时区的今天
  --limit=<n>                   每张榜表最多列几行，默认 10
  --sort=margin|profit          利润看板按利润率还是单件利润排序，默认 margin
  --topic-file=<x.json>         跨平台对照的题材文件（{"label","selectors":{平台:{marketId,scope}}}）；不给用默认的收纳整理
  --label=<名>  --amazon-node=<id>  --tiktok-node=<id>  --walmart-query=<词>   在题材之上覆盖对照的类目 / 关键词
通用：
  --max=<n>                     调用上限：采集默认 40，回填默认 80；两步连用则各算各的
  --out=<目录>                  输出目录；默认 out/boards/<上海日期>（自检是它下面的 brief-selfcheck/）
  --series=<目录>               快照仓库根目录；默认仓库里的 series/`;

/** 程序主体。参数一律从传入的 argv 解析（统一入口 run.mjs 会直接调它），不在里面读 process.argv。 */
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) return console.log(HELP);
  const day = shanghaiDay(new Date());
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);
  if (args.selfcheck) {
    if (args.collect || args.backfill) throw new Error('--selfcheck 不发请求，不能和 --collect / --backfill 一起用');
    return buildFlow(args, {day, log, selfcheck: true});
  }
  if (args.collect) await collectFlow(args, {day, log});
  if (args.backfill) await backfillFlow(args, {day, log});
  return buildFlow(args, {day, log});
}

runMainOrExit(import.meta.url, main, {before: () => guardBackgroundErrors(LABEL)});
