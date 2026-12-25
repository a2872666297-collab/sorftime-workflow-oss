// stage.mjs — 环节剧本入口（2026-12-02）
//
// 与选品同一套逻辑、换一个对象：给一个 ASIN（或平台商品号），跑某个环节的判据线，
// 出"三档结论 + 该改什么 + 节奏 + 什么时候撤"。
//
// 用法（仓库根目录）：
//   node selection-engine/programs/stage.mjs --stage=listing --id=B0XXXXXXXX
//   node selection-engine/programs/run.mjs 94 --id=B0XXXXXXXX            （等价：工作流 94 号）
//   node selection-engine/programs/stage.mjs --stage=listing --id=xxx --platform=walmart
// 参数：--stage（环节 key 或编号，默认 listing）--id（必填）--platform --site --max --out --cache
//       --no-content（跳过 listing 内容）--no-variations（跳过变体族）--as-of
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';

import {defaultMaxCalls, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {createSelectAdapter} from './select/adapters/index.mjs';
import {evaluateStage, collectStageData, renderStage} from './stage/flow.mjs';
import {findStage, STAGES, STAGE_KEYS} from '../knowledge/stages.mjs';
import {intArg, parseArgs, shanghaiDay} from './shared.mjs';
import {guardBackgroundErrors} from './shared.mjs';
import {reviewArtifact} from '../runtime/reviewer.mjs';
import {finishTrace, getActiveTrace, summarizeTrace} from '../runtime/trace.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

export const LABEL = 'stage';
const here = (rel) => resolvePath(repoRoot, rel);

const HELP = `环节剧本：给一个商品，跑某个环节的判据线，出三档结论 + 该改什么 + 什么时候撤。
  node selection-engine/programs/stage.mjs --stage=<环节> --id=<商品编号> [--platform=amazon] [--site=US]
  环节（--stage）：${STAGE_KEYS.map((k) => `${k}（No.${STAGES[k].num} ${STAGES[k].name}）`).join(' / ')}
  其它：--max=<调用上限，默认 20> --out=<输出目录> --cache=<缓存目录> --as-of=<yyyy-MM-dd>
        --no-content 跳过 listing 内容 / --no-variations 跳过变体族`;

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) return console.log(HELP);
  const stage = findStage(args.stage ?? args.num ?? 'listing');
  if (!stage) throw new Error(`没有这个环节：${args.stage}（有 ${STAGE_KEYS.join(' / ')}）`);
  const id = String(args.id ?? args.asin ?? '').trim();
  if (!id) throw new Error('缺少 --id：环节诊断按单个商品做，先给编号（ASIN / 商品 id）');
  const platform = String(args.platform ?? 'amazon').toLowerCase();
  const site = String(args.site ?? (platform === 'shopee' ? 'SG' : 'US'));
  // --as-of（2026-12-08 接上）：以前帮助里写了、参数表里也登记了，程序却从来没读——给了等于没给。
  // 它只改"跑批日期"和上架月数的起算点；数据仍然实时取，不回放历史。
  const asOf = args['as-of'] ? new Date(`${String(args['as-of'])}T00:00:00Z`) : null;
  if (asOf && Number.isNaN(asOf.getTime())) throw new Error(`--as-of 要是 yyyy-MM-dd，收到 ${args['as-of']}`);
  const now = asOf ?? new Date();
  const day = shanghaiDay(now);
  // 平台适用性（2026-12-02）：环节的判断线是按平台写的，不是所有平台都成立（Temu 没有卖家 listing、没有广告竞价）。
  // 不适用就直说，不跑一遍然后给一堆 unknown 冒充"判不了"。
  if (Array.isArray(stage.platforms) && stage.platforms.length && !stage.platforms.includes(platform)) {
    const why = stage.platformNotes?.[platform] ?? '本平台没有这个环节对应的数据';
    throw new Error(
      `环节 ${stage.num}「${stage.name}」不适用 ${platform}：${why}（平台差异见 docs/平台学习路径-*.md）`,
    );
  }
  const maxCalls = intArg(args.max, defaultMaxCalls('stage'));
  const outDir = here(args.out ?? `out/stage/${day}`);

  const log = (msg) => console.log(`[${LABEL}] ${msg}`);
  log(`环节 ${stage.num}「${stage.name}」平台 ${platform} 站点 ${site} 对象 ${id}；调用上限 ${maxCalls} 次`);

  // 工厂签名是 createSelectAdapter(platform, opts)：平台名是第一个位置参数。
  // 写成对象参数会拿到一个没方法的空适配器，报"adapter.getProduct is not a function"。
  const adapter = await createSelectAdapter(platform, {site, cacheRoot: here(args.cache ?? 'out/cache'), day});
  startRun({label: `${LABEL}:${stage.key}:${platform}:${id}`, maxCalls, platform});

  const options = {
    // 上架月数从这里起算（不给 --as-of 就是现在）
    now: now.getTime(),
    content: !args['no-content'],
    variations: !args['no-variations'],
    // 95/96 两个环节要用：关键词默认拿曝光量最大的那个词；毛利率不给就不编，
    // 报告里按兜底线判并写明"没用上你的毛利"（thresholdFromArg 会标出来）。
    keyword: args.keyword ? String(args.keyword) : null,
    platform,
    marginPct: args['margin-pct'] === undefined ? null : Number(args['margin-pct']),
    // 专利检索 60 额度/次：默认不查，显式 --patent 才跑（12 号环节）
    patent: Boolean(args.patent),
    // TikTok 达人佣金（%）：接口拿不到，自己填；默认 15%（行业常见区间 10–30% 的中位），报告里写明是默认值
    commissionPct: args['commission-pct'] === undefined ? 15 : Number(args['commission-pct']),
  };
  const ctx = await collectStageData({stage, adapter, id, options, log});
  const result = evaluateStage(stage, ctx);
  const product = ctx.product ?? {};
  const report = {
    stage: stage.key,
    stageNum: stage.num,
    stageName: stage.name,
    question: stage.question,
    platform,
    site,
    id,
    title: product.title ?? null,
    price: product.price ?? null,
    star: product.star ?? null,
    reviewCount: product.reviewCount ?? null,
    salesMonthly: product.salesMonthly ?? null,
    verdict: result.verdict,
    label: result.label,
    counts: result.counts,
    lines: result.lines,
    fixes: result.fixes,
    verify: result.verify,
    cadence: stage.cadence,
    exits: stage.exits,
    unreachable: stage.unreachable ?? [],
    sources: stage.sources ?? [],
    errors: ctx.errors,
    calls: budgetStats().calls,
    day,
  };
  mkdirSync(outDir, {recursive: true});
  const base = `${stage.key}-${platform}-${id.replace(/[^\w-]+/g, '-')}`;
  const md = renderStage(stage, result, {id, platform, day, errors: ctx.errors});
  const review = reviewArtifact({kind: 'stage', report, markdown: md, trace: summarizeTrace(getActiveTrace())});
  report.review = review;
  if (review.verdict === 'fail') {
    log(
      `⚠️ 独立审核员拦下 ${review.blockingIssues.length} 项阻断问题：${review.blockingIssues.map((x) => x.message).join('；')}`,
    );
  }
  finishTrace(review.verdict === 'fail' ? 'escalated' : 'completed', {stopReason: result.verdict});
  writeFileSync(resolvePath(outDir, `${base}.json`), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(resolvePath(outDir, `${base}.md`), `${md}\n`);
  log(
    `结论：${result.label}（过 ${result.counts.pass} / 不过 ${result.counts.fail} / 没采到 ${result.counts.unknown}）；真实调用 ${budgetStats().calls} 次`,
  );
  log(`写入 ${resolvePath(outDir, `${base}.md`)}`);
  return report;
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  guardBackgroundErrors(LABEL);
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}
