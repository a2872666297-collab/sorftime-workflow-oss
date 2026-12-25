// programs/select/select-finalize.mjs — 选品跑后处理：组合视图、完成度、余额、报告落盘与摘要日志
import {writeFileSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {intArg, numArg} from '../shared.mjs';
import {fxFreshness, usdOf} from '../../economics/config.mjs';
import {METHODOLOGY} from '../../knowledge/methodology.mjs';
import {reviewArtifact} from '../../runtime/reviewer.mjs';
import {finishTrace, getActiveTrace, summarizeTrace} from '../../runtime/trace.mjs';
import {writeHtmlReport} from '../html-report.mjs';
import {CAPITAL_CAP_BY_PLATFORM} from './select-constants.mjs';
import {buildBasket, renderBasket} from './basket.mjs';
import {CACHE_STATS} from './adapters/common.mjs';
import {completionOf} from './completion.mjs';
import {renderMd} from './report.mjs';
import {cell, localeLine} from './report-common.mjs';
import {buildOnePage} from './one-page.mjs';

/** runFlow 之后的所有收尾动作；报告对象原地更新并写入磁盘 */
export async function finalizeSelectRun(state) {
  const {args, report, outDir, adapter, settings, budgetTier} = state;
  const {platform, preset, portfolio, seed, day, creditBefore} = state;
  let {creditSkipReason} = state;
  const {reuseCache, maxCalls, repoRoot, log, deps} = state;
  const {budgetStats, CREDIT_APPROVAL_LIMIT, BudgetExceeded} = deps;

  appendBasketPlan({args, report, outDir, adapter, settings, budgetTier, platform, log});
  applyCompletionMeta({report, args, adapter, settings, budgetStats, maxCalls, reuseCache});

  const creditResult = await resolveCreditAfter({
    portfolio,
    adapter,
    budgetStats,
    BudgetExceeded,
    CREDIT_APPROVAL_LIMIT,
    maxCalls,
    creditSkipReason,
  });
  const creditAfter = creditResult.creditAfter;
  creditSkipReason = creditResult.creditSkipReason;
  // 停在额度线上时"调用没用满"不是"活干完了"：记下来，报告和日志都照实说（2026-12-04）
  const creditLineStopped = budgetStats().stopReason === 'credit_line';
  // 合并结论拿它拼"出清单 / 算账"的命令（2026-12-08）：只写仓库内的相对路径
  const outDirRel = outDir.startsWith(repoRoot)
    ? outDir
        .slice(repoRoot.length)
        .replace(/^[\\/]+/, '')
        .replace(/\\/g, '/')
    : outDir;
  Object.assign(report.meta, {
    creditAfter,
    creditSkipReason,
    callsUsed: budgetStats().calls,
    callsFailed: budgetStats().failed,
    creditLineStopped,
    outDir: outDirRel,
  });
  const mdText = renderMd(report);
  const review = reviewArtifact({kind: 'select', report, markdown: mdText, trace: summarizeTrace(getActiveTrace())});
  report.meta.review = review;
  if (review.verdict === 'fail') {
    log(
      `⚠️ 独立审核员拦下 ${review.blockingIssues.length} 项阻断问题：${review.blockingIssues.map((x) => x.message).join('；')}`,
    );
  }
  writeRunReports({report, outDir, mdText, review, day, budgetStats, log});
  logRunSummary({
    report,
    settings,
    portfolio,
    seed,
    creditBefore,
    creditAfter,
    creditSkipReason,
    creditLineStopped,
    budgetStats,
    CREDIT_APPROVAL_LIMIT,
    log,
  });
  log(localeLine(report.local));
  log(`写入 ${resolvePath(outDir, 'select.md')}`);
  // 2026-12-01 收口：TikTok 的带货视频/达人由流程自己采（settings.contentEvidence），
  // 只有其他平台或本轮没采到入选品时，才退回"给一条 dive 命令"。
  if (!portfolio && preset.dive && String(platform) !== 'tiktok')
    log(
      `入选品的带货证据用深挖程序查：node selection-engine/programs/run.mjs dive --platform=${platform} --id=<编号> --${Object.keys(preset.dive)[0]}`,
    );
}

function appendBasketPlan({args, report, outDir, adapter, settings, budgetTier, platform, log}) {
  // 多品小批量组合（2026-12-08）：--basket 把总预算拆成 N 份，每品给一个小批量试款计划。
  // 非美元站点：售价按 economics/config.mjs 的汇率折成美元（flow 已给行挂 priceUsd 的优先用）；
  // 汇率表里没有的币种不折算，缺成本/售价的品进 skipped，不拿 1:1 顶替。
  if (args.basket) {
    const fxRows = [];
    let converted = 0;
    let unconverted = 0;
    for (const row of report.picklist ?? []) {
      if (row?.priceUsd != null) {
        fxRows.push(row);
        continue;
      }
      const conv = usdOf(row?.price, adapter.currency);
      if (conv.ok) {
        fxRows.push({...row, priceUsd: conv.usd});
        converted += 1;
      } else {
        fxRows.push(row);
        unconverted += 1;
      }
    }
    const fxStale = fxFreshness();
    const staleNote = fxStale.stale
      ? `；这个汇率是 ${fxStale.days} 天前的，超过 ${fxStale.limitDays} 天，要准就先更新`
      : '';
    const fxNote =
      adapter.currency !== 'USD'
        ? `站点币种 ${adapter.currency}：售价按${fxStale.live ? '实时汇率' : '当日汇率'}折成美元（1 ${adapter.currency} = $${usdOf(1, adapter.currency).rate}）；是公开参考汇率，不是结汇价${unconverted ? `；${unconverted} 个品没有汇率也没成本，没排进组合` : ''}${staleNote}。`
        : null;
    const basketBudget = numArg(
      args['basket-budget'],
      budgetTier?.capitalCapUsd ?? settings.capitalCapUsd ?? CAPITAL_CAP_BY_PLATFORM[platform] ?? 500,
    );
    const plan = buildBasket(fxRows, {
      budgetUsd: basketBudget,
      size: intArg(args['basket-size'], 5),
      minUnits: intArg(args['basket-min-units'], 20),
      fxNote,
    });
    report.basket = plan;
    writeFileSync(resolvePath(outDir, 'basket.md'), renderBasket(plan, {labels: adapter.labels ?? {}, currency: '$'}));
    const shortfallWhy =
      plan.sourceRows === 0
        ? '这轮 picklist 没有可做/待核的品（不是预算问题）'
        : `还差 ${plan.shortfall} 个（预算不够最小件数）`;
    log(
      `多品小批量：${plan.items.length} 个品，合计 $${plan.totalSpendUsd}，剩 $${plan.leftoverUsd}${plan.shortfall ? `，${shortfallWhy}` : ''}${converted ? `；${converted} 个品售价已折美元` : ''} → ${resolvePath(outDir, 'basket.md')}`,
    );
  }
}

function applyCompletionMeta({report, args, adapter, settings, budgetStats, maxCalls, reuseCache}) {
  // 完成度与"这次的数据是怎么来的"（2026-12-01）：半成品不许被当成成品读。
  // 判据只有两条硬事实：撞到调用上限、精铺模式下分档为空。
  {
    // 完成度与"这次的数据是怎么来的"（2026-12-01）：半成品不许被当成成品读。
    // 判据分两类：撞上限（可重跑解决）vs 仓位限制（币种/重量，重跑也一样）。见 select/completion.mjs。
    report.meta.completion = completionOf({
      settings,
      report,
      adapter,
      calls: budgetStats().calls,
      maxCalls,
    });
    report.meta.spread = Boolean(settings.spread);
    report.meta.cache = {...CACHE_STATS};
    // 判据覆盖（2026-12-01）：这个平台有哪些判据、缺哪些，必须写进报告——
    // 否则读者会把"没数据"读成"没问题"。
    report.meta.caps = {...(adapter.caps ?? {})};
    // 方法论覆盖（2026-12-01 固化）：每个阶段要求的能力，这一轮/这个平台有没有。
    // 报告按阶段说清"这一步做过 / 没采到"，避免把"没做"读成"做完了没问题"。
    report.meta.methodology = METHODOLOGY.map((s) => {
      const missing = s.requiredCaps.filter((c) => adapter.caps?.[c] !== true);
      return {id: s.id, name: s.name, question: s.question, status: missing.length ? '缺数据' : 'ok', missing};
    });
    report.meta.capitalCapUsd = settings.capitalCapUsd ?? null;
    report.meta.budgetTier = settings.budgetTier ? {...settings.budgetTier} : null;
    report.meta.fresh = Boolean(args.fresh);
    report.meta.cacheMode = reuseCache ? 'reuse' : 'fresh';
    report.meta.gapThresholds = {main: settings.mainGapPt ?? 15, trial: settings.trialGapPt ?? 10};
  }
}

async function resolveCreditAfter({
  portfolio,
  adapter,
  budgetStats,
  BudgetExceeded,
  CREDIT_APPROVAL_LIMIT,
  maxCalls,
  creditSkipReason,
}) {
  let creditAfter = null;
  // 打到调用上限时这一次查询会被 BudgetExceeded 拦掉，余额就查不到了。
  // 原先显示"缺"，读起来像"接口没给"，其实是本地没查——分开写清楚。
  if (!portfolio && typeof adapter.credits === 'function') {
    try {
      creditAfter = (await adapter.credits())?.creditLeft ?? null;
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      creditSkipReason =
        budgetStats().stopReason === 'credit_line'
          ? `停在 ${CREDIT_APPROVAL_LIMIT} 积分额度线，余额没再查`
          : `已到调用上限 ${maxCalls} 次，余额没再查`;
    }
  }
  return {creditAfter, creditSkipReason};
}

function writeRunReports({report, outDir, mdText, review, day, budgetStats, log}) {
  finishTrace(review.verdict === 'fail' ? 'escalated' : 'completed', {
    stopReason: report.meta.completion?.status ?? 'completed',
  });
  writeFileSync(resolvePath(outDir, 'select.json'), JSON.stringify(report, null, 1) + '\n');
  writeFileSync(resolvePath(outDir, 'select.md'), mdText + '\n');
  // 一页结论版（2026-12-01）：完整报告 1400+ 行没人读得完，决策只用这一页；数字全部来自同一份 report
  try {
    const brief = buildOnePage({
      report,
      stats: budgetStats(),
      day,
      creditsEstimate: Math.round(budgetStats().creditUsed),
    });
    writeFileSync(resolvePath(outDir, 'select-brief.md'), brief + '\n');
  } catch {
    // 一页版写不出来不许拖垮主流程：完整报告已经落盘了
  }
  // 网页版报告（2026-12-18）：单文件 HTML，普通用户直接双击看；写不出来不拖垮主流程
  try {
    const html = writeHtmlReport(outDir);
    log(`网页版报告：${html.path}`);
  } catch (e) {
    // 写不出来不拖垮主流程，但要留一行警告，不能无声无息
    log(`⚠️ 网页版报告没生成：${String(e?.message ?? e).slice(0, 120)}`);
  }
}

function logRunSummary({
  report,
  settings,
  portfolio,
  seed,
  creditBefore,
  creditAfter,
  creditSkipReason,
  creditLineStopped,
  budgetStats,
  CREDIT_APPROVAL_LIMIT,
  log,
}) {
  if (portfolio) {
    const ops = report.summary?.ops ?? {};
    log(`组合视图：在组合里的品 ${report.portfolio.length} 个（最多 ${settings.portfolioLimit} 个，只读台账、不选品）`);
    log(
      `本周动作：该上新 ${ops.newCount ?? '待核'}、加注 ${ops.scaleCount ?? '待核'}、砍 ${ops.cutCount ?? '待核'}、观察 ${ops.watchCount ?? '待核'}；结论有效期 ${ops.validUntil ?? '待核'}`,
    );
    log(`真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）`);
  } else {
    const n = (s) => report.markets.filter((x) => x.status === s).length;
    log(
      `细分类目 ${report.markets.length} 个：候选 ${n('候选')}，禁区待确认 ${n('禁区待确认')}，未取到 ${n('未取到')}`,
    );
    log(
      `能做的品：可做 ${report.summary.byVerdict.可做}、待核 ${report.summary.byVerdict.待核}、不做 ${report.summary.byVerdict.不做}；往轮没选过 ${report.summary.unseen}（种子 ${seed}）`,
    );
    log(
      `真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）；额度 ${cell(creditBefore)} → ${creditSkipReason ?? cell(creditAfter)}`,
    );
    log(
      `积分累计（按工具真实单价、留了余量）约 ${Math.round(budgetStats().creditUsed)}，不留余量约 ${Math.round(budgetStats().creditUsedMeasured)}；实际以余额差为准`,
    );
    if (creditLineStopped)
      log(
        `⚠️ 本轮停在 ${CREDIT_APPROVAL_LIMIT} 积分额度线上（调用没用满）：这一轮的结果不完整，要跑完得先请示再加 --approve-credits`,
      );
    const ops = report.summary?.ops ?? {};
    log(
      `本周动作：该上新 ${ops.newCount ?? '待核'}、加注 ${ops.scaleCount ?? '待核'}、砍 ${ops.cutCount ?? '待核'}、观察 ${ops.watchCount ?? '待核'}；结论有效期 ${ops.validUntil ?? '待核'}`,
    );
    for (const c of report.finalists) {
      log(
        `深挖 ${c.market} / ${c.id}：${c.econ?.adLabel ?? '没算'}；阶段 ${c.stage ?? '待核'} / 层 ${c.layer ?? '待核'}；停止条件 ${c.decision?.stop.length ?? 0} 条，待核 ${c.decision?.check.length ?? 0} 条`,
      );
    }
    // 专利初筛（2026-11-30）：一行摘要；源不可用时说清"没查不等于没问题"
    if (report.patentScreen && report.patentScreen.attempted > 0) {
      log(
        `专利初筛：覆盖 ${report.patentScreen.screened} 个品（${report.patentScreen.keywords} 个主词），命中 ${report.patentScreen.withHits} 个；` +
          `${report.patentScreen.ok ? '源可用，命中不代表侵权' : `源不可用（${report.patentScreen.note ?? '原因没记录'}）`}`,
      );
    } else if (settings.patentScreenSkipReason) {
      log(settings.patentScreenSkipReason);
    }
    // 官方源交叉核对（2026-12-01）：只在开了 --patent-keyword-lookups 时出现，按实际消耗报数
    if (report.patentScreen?.officialLookups > 0) {
      log(
        `专利官方源核对：查了 ${report.patentScreen.officialLookups} 个词、命中 ${report.patentScreen.officialHits} 个；` +
          `按 60 额度/次计约 ${report.patentScreen.officialCredits} 额度`,
      );
    }
  }
}
