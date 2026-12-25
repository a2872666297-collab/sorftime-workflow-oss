// programs/heartbeat/run.mjs — 心跳主体编排（从 heartbeat.mjs 拆出，步骤顺序、日志与汇总不变）
import {appendFileSync, mkdirSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {CREDIT_APPROVAL_LIMIT, estimateCredits} from '../../platforms/core/budget.mjs';
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {checkKnowledgeFreshness, pickReviewTargets, renderFreshnessWarning} from '../../knowledge/freshness.mjs';
import {notifyAlert} from '../../audit/notify.mjs';
import {intArg, parseArgs, shanghaiDay} from '../shared.mjs';
import {DEFAULT_COLLECT_MAX, HEARTBEAT_PLATFORMS, LABEL, WATCH_FILE, SNAP_FILE} from './constants.mjs';
import {
  collectEstimate,
  list,
  readWatchStatus,
  scoreboardLines,
  snapshotFreshness,
  summarizeStepError,
} from './status.mjs';
import {writeSummary} from './summary.mjs';
import {runCollectAndSelectPhases, runLeadsPhase, runRecheckPhase} from './phases.mjs';
import {runBackupPhase, runReportPhase, runRetentionPhase, runSeriesCommitPhase} from './local-phases.mjs';

/** 心跳主体：参数从传入的 argv 解析，汇总与落盘语义见 heartbeat.mjs 的公开包装。 */
function resolveAutoCommitSeriesRoot(args, series, seriesCommit) {
  // 默认只在用仓库自己的 series/ 时自动提交；测试/自定义 --series 必须显式给 seriesCommit.root。
  // 页面里的 --no-series-commit 或调用方传 seriesCommit:false 都可以关掉。
  return args['no-series-commit']
    ? null
    : seriesCommit === false
      ? null
      : typeof seriesCommit === 'object' && seriesCommit
        ? (seriesCommit.root ?? repoRoot)
        : seriesCommit === true
          ? repoRoot
          : series === undefined
            ? repoRoot
            : null;
}

function collectKnowledgeStep(day, log) {
  const today = new Date();
  const fresh = checkKnowledgeFreshness({today});
  const review = pickReviewTargets({today});
  for (const line of renderFreshnessWarning(fresh)) console.log(line);
  log(review.message);
  if (/-01$/.test(day)) {
    console.log(
      '【月度】今天是 1 号：知识库月度复核。把上面"到点 / 轮到"的文件逐个联网核实——没变化就写"无变化"，不为凑产出改数字；',
    );
    console.log(
      '         新数字当场核实，落盘只留资料本体和核实日期；查不到就写"未获取到更新"。改完把该文件的 AS_OF 改成当天，跑 node --test selection-engine/tests/*.test.mjs 全绿。',
    );
  }
  return {
    message: fresh.message,
    total: review.total,
    mustReview: review.mustReview.map((x) => x.label),
    rotate: review.rotate.map((x) => x.label),
  };
}

function logSnapshotFreshness(series, day, log) {
  for (const f of snapshotFreshness({series, today: day})) {
    log(
      `${f.label}：${f.last ? `最新快照 ${f.last}（${f.daysAgo === 0 ? '今天' : `${f.daysAgo} 天前`}，共 ${f.snapshots} 天）` : '还没采过'}${f.stale ? ' ⚠️ 没在更新' : ''}`,
    );
  }
}

function resolveHeartbeatPlatforms(args) {
  const want = list(args.platforms);
  const platforms = want.length ? want : [...HEARTBEAT_PLATFORMS];
  const unknown = platforms.filter((p) => !HEARTBEAT_PLATFORMS.includes(p));
  if (unknown.length)
    throw new Error(`--platforms 里有不认识的平台：${unknown.join('、')}（只认 ${HEARTBEAT_PLATFORMS.join(' / ')}）`);
  return platforms;
}

function resolveHeartbeatCredits({args, platforms, maxCalls, backfillMax, scoreboard, log}) {
  // 复查（--recheck，2026-12-08）的预估：条数 + 2 次余量按跑前粗估单价，和 track-picks 里 startRun 同一算法——
  // 这里管跑前拦截，口径必须和它一致，不然这边放行了、那边 startRun 才拦。提醒文案里按单价表报每条 1 积分，两边各说各的口径
  const recheckCount = args.recheck && scoreboard?.registered ? scoreboard.readyCount : 0;
  const recheckEstimate = recheckCount > 0 ? estimateCredits(recheckCount + 2, {platform: 'amazon', floor: true}) : 0;
  const estimate = collectEstimate({
    platforms: args.collect ? platforms : [],
    maxCalls,
    backfillMax: args.backfill ? (backfillMax ?? 80) : null,
  });
  estimate.recheck = recheckEstimate;
  estimate.total += recheckEstimate;
  const approved = process.env.SORFTIME_APPROVE_CREDITS === '1';
  const refused = [];
  if (estimate.total > 0) {
    const parts = [
      estimate.collect ? `采集约 ${estimate.collect}` : null,
      estimate.backfill ? `回填约 ${estimate.backfill}` : null,
      estimate.recheck ? `复查约 ${estimate.recheck}` : null,
    ].filter(Boolean);
    log(
      `花积分的步骤预估上限：${parts.join(' + ') || '无'} = 约 ${estimate.total} 积分（按调用上限 × 跑前粗估单价，不是账单）`,
    );
  }
  const over = estimate.total > CREDIT_APPROVAL_LIMIT && !approved;
  if (over) {
    refused.push(
      `花积分的步骤合计预估约 ${estimate.total} 积分，超过请示线 ${CREDIT_APPROVAL_LIMIT}：没有明确授权就不跑（要跑得由人手动加 --approve-credits）`,
    );
    log(`⛔ ${refused[0]}`);
  }
  return {estimate, refused, over};
}

async function sendHeartbeatFailureAlert({alert, summary, day, steps, refused, now, log}) {
  try {
    const alertOptions = typeof alert === 'object' && alert ? alert : {};
    const failedSteps = steps.filter((x) => x.status === 'failed');
    const alertText = [
      `Sorftime 心跳失败 ${day}`,
      ...failedSteps.map((x) => `- ${x.name}：${x.error ?? '失败'}`),
      ...refused.map((x) => `- ${x}`),
    ].join('\n');
    summary.alert = await notifyAlert({
      ...alertOptions,
      kind: 'heartbeat',
      day,
      text: alertText,
      now: alertOptions.now ?? now ?? new Date(),
    });
    log(
      summary.alert.delivered
        ? `失败告警已发送（${summary.alert.format}）`
        : `失败告警未送达（${summary.alert.reason}）；已记本地台账 ${summary.alert.ledgerFile ?? 'out/audit/alerts.jsonl'}${summary.alert.manualAction ? `；${summary.alert.manualAction}` : '；请人工巡检心跳汇总与告警台账'}`,
    );
  } catch (e) {
    summary.alert = {recorded: false, delivered: false, reason: String(e?.message ?? e).slice(0, 200)};
    log(`失败告警没发出去：${summary.alert.reason}`);
  }
}

export async function runHeartbeat(
  argv,
  {
    summaryDir,
    watchFile,
    snapFile,
    cacheRoot,
    boardsDir,
    now,
    leads = undefined,
    backup = true,
    alert = true,
    retention = true,
    seriesCommit = undefined,
  } = {},
  {HELP} = {},
) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(HELP);
    return null;
  }
  const day = shanghaiDay(now ?? new Date());
  const log = (msg) => console.log(`[${LABEL}] ${msg}`);
  const dry = Boolean(args.dry);
  const steps = [];
  const summaryDirResolved = resolvePath(summaryDir ?? resolvePath(repoRoot, 'out/heartbeat'));
  const errorLogFile = resolvePath(summaryDirResolved, `${day}.error.log`);
  const series = args.series ? resolvePath(repoRoot, String(args.series)) : undefined;
  // 默认只在用仓库自己的 series/ 时自动提交；测试/自定义 --series 必须显式给 seriesCommit.root。
  // 页面里的 --no-series-commit 或调用方传 seriesCommit:false 都可以关掉。
  const autoCommitSeriesRoot = resolveAutoCommitSeriesRoot(args, series, seriesCommit);

  /** 跑一步：失败只记下来，不往外抛（后面的步骤照跑）；花积分的步骤在 --dry 下只登记不跑 */
  const step = async (name, {credit = false, run = null} = {}) => {
    if (credit && dry) {
      steps.push({name, status: 'dry'});
      return undefined;
    }
    const before = Date.now();
    try {
      const out = run ? await run() : undefined;
      steps.push({name, status: 'ok', ms: Date.now() - before});
      return out;
    } catch (e) {
      const fullError = String(e?.stack ?? e?.message ?? e);
      try {
        mkdirSync(summaryDirResolved, {recursive: true});
        appendFileSync(errorLogFile, `===== ${day} 步骤「${name}」失败 =====\n${fullError}\n\n`);
      } catch {
        // 日志写不进去也不能盖过步骤失败本身
      }
      const error = summarizeStepError(String(e?.message ?? e), {logPath: errorLogFile});
      steps.push({name, status: 'failed', error, logPath: errorLogFile, ms: Date.now() - before});
      log(`✗ ${name}失败：${error}`);
      return undefined;
    }
  };

  log(`心跳 ${day}${dry ? '（--dry：不发请求）' : ''}`);

  // ① 知识库自检（0 积分）：过期的报出来；每月 1 号把"该复核什么"整段打出来，方便照着做
  const knowledge = await step('知识库自检', {
    run: () => collectKnowledgeStep(day, log),
  });

  // ② 快照新鲜度（0 积分）：采集之前先看一眼，哪个平台断了，一眼看得见
  logSnapshotFreshness(series, day, log);
  steps.push({name: '快照新鲜度', status: 'ok'});

  // ②.5 记分牌提醒（0 积分，2026-12-08）：观察名单建了之后没人提醒什么时候复查，这里补上。
  // 只读本地文件，一次请求都不发；提醒本身不算失败，名单读不懂才算这一步没成
  const watchPaths = {watchFile: watchFile ?? WATCH_FILE, snapFile: snapFile ?? SNAP_FILE};
  const scoreboard = await step('记分牌', {
    run: () => {
      const st = readWatchStatus({...watchPaths, today: day});
      const lines = scoreboardLines(st);
      for (const l of lines) log(l);
      return {...st, lines};
    },
  });

  // ③④⑤ 花积分的步骤：先算预估上限，超请示线又没授权就整段不跑
  const platforms = resolveHeartbeatPlatforms(args);
  const maxCalls = intArg(args.max, DEFAULT_COLLECT_MAX);
  if (!Number.isInteger(maxCalls) || maxCalls < 0) throw new Error(`--max 要是 ≥ 0 的整数，收到 ${args.max}`);
  const backfillMax = args['backfill-max'] === undefined ? null : intArg(args['backfill-max'], 80);
  const {estimate, refused, over} = resolveHeartbeatCredits({
    args,
    platforms,
    maxCalls,
    backfillMax,
    scoreboard,
    log,
  });

  const ctx = {
    args,
    day,
    log,
    dry,
    steps,
    step,
    watchPaths,
    series,
    autoCommitSeriesRoot,
    now,
    leads,
    backup,
    alert,
    retention,
    seriesCommit,
    cacheRoot,
    boardsDir,
  };

  await runCollectAndSelectPhases(ctx, {platforms, maxCalls, backfillMax, over});
  const leadsOut = await runLeadsPhase(ctx);
  await runRecheckPhase(ctx, {scoreboard, over});
  const seriesCommitResult = await runSeriesCommitPhase(ctx);
  const board = await runReportPhase(ctx);
  const backupOut = await runBackupPhase(ctx);
  const traceRetention = await runRetentionPhase(ctx);

  // 汇总里的新鲜度按"跑完之后"的状态算（采集之前那一次只用来打日志）
  const freshness = snapshotFreshness({series, today: day});
  const summary = {
    day,
    dry,
    steps,
    freshness,
    knowledge,
    scoreboard,
    board: board?.files ?? null,
    backup: backupOut ?? null,
    seriesCommit: seriesCommitResult,
    traceRetention: traceRetention ?? null,
    // 出清单的结果（没出就是 null，原因看步骤清单）
    leads: leadsOut?.summary ?? null,
    estimate,
    refused,
  };
  summary.failed = steps.some((s) => s.status === 'failed') || refused.length > 0;
  if (summary.failed) summary.errorLog = errorLogFile;
  if (summary.failed && alert !== false) {
    await sendHeartbeatFailureAlert({alert, summary, day, steps, refused, now, log});
  }
  writeSummary(summary, summaryDir ? {dir: summaryDir} : {});
  const icons = {ok: '✅', failed: '❌', dry: '⏭', skip: '➖'};
  log(steps.map((s) => `${icons[s.status]} ${s.name}`).join('  '));
  log(
    summary.failed
      ? '今天有一步没成：看上面的 ✗ 和 out/heartbeat/ 里的汇总'
      : `心跳正常：汇总在 out/heartbeat/${day}.md`,
  );
  return summary;
}
