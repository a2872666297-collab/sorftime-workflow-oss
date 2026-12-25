// run-setup.mjs — 蓝海主程序开跑前准备：方向词、实验指纹闸、startRun 与余额闭包
// （2026-12-18 从 blueocean.mjs 拆出；2026-12-25 方向词/扫描视觉配置拆到 run-setup-directions.mjs，行为不变）
import {arg, hasArg} from './run-cli.mjs';
import {REPO} from './run-paths.mjs';
import {buildExperimentPlan} from './run-experiment.mjs';
import {discoveryResumeInfo} from './discovery-checkpoint.mjs';
import {setRunCreditBudget} from '../../platforms/core/budget.mjs';
import {decideAutoResume, hasGateOverrideFlags} from './completion-closure.mjs';
import {createCreditKeeper} from './credit-keeper.mjs';
import {resolveDirectionSetup, resolveScanVisionSetup} from './run-setup-directions.mjs';

const rows = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.data)) return raw.data;
  if (raw && raw.data && Array.isArray(raw.data.data)) return raw.data.data;
  return [];
};
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const log = (...a) => console.log(...a);

export async function setupRun(config, deps) {
  const {SITE, CREDIT_BUDGET, MAX} = config;
  const {appendAttemptLedger, ensureAttemptLedgerWritable, startRun, guardedCall, stats} = deps;

  // 2026-12-18：花钱前把预算上限和“可能选不出来”用大白话说清楚，不承诺结果
  log(
    `本轮积分硬预算上限：约 ${CREDIT_BUDGET} 积分（--credit-budget 可改；用完自动停、不自动追加）。实际按调用单价扣，以 Sorftime 后台余额差为准。`,
  );
  log(
    '结果说明：不保证选出合格候选，也可能一个都没有；不管选没选出来，取数花掉的积分照样扣。先看计划不花积分可用 run.mjs ask "帮我选品"。',
  );

  const dirSetup = resolveDirectionSetup({config, deps, log});
  const {directions, seedsCount, scanPages, borrowedWords, staticExtra, directionMixInfo} = dirSetup;
  const scanSetup = await resolveScanVisionSetup({config, deps, log, scanPages});
  const {
    INDEX_MAX_PAGES,
    INDEX_PRICE_MIN,
    INDEX_PRICE_MAX,
    INDEX_SALES_MIN,
    INDEX_SALES_MAX,
    INDEX_SCAN_ARGS,
    VISION_REVIEW_MODE,
    VISION_CFG,
    VISION_BRIDGE,
    VISION_STATS,
    AUTO_PATENT_DEEP,
    AUTO_PATENT_DEEP_MAX,
    AUTO_PATENT_DEEP_STATE,
  } = scanSetup;

  const plan = buildExperimentPlan(
    {
      ...config,
      SEEDS: seedsCount,
      INDEX_MAX_PAGES,
      INDEX_PRICE_MIN,
      INDEX_PRICE_MAX,
      INDEX_SALES_MIN,
      INDEX_SALES_MAX,
      VISION_REVIEW_MODE,
    },
    deps,
    {directions},
  );
  const {EXPERIMENT_KEY, ATTEMPT_LEDGER, NEW_EVIDENCE, noProgressBlocker, priorStartedStreak} = plan;
  // 断点接续（显式 --resume-run 或上轮预算中断自动接续）不属于"同方案无进展重跑"：豁免无进展重复闸，让它把未核完的核完
  const autoResume = decideAutoResume({
    repo: REPO,
    site: SITE,
    explicitDir: hasArg('resume-run') ? arg('resume-run', null) : null,
    freshRun: hasArg('fresh-run'),
    hasExplicitDirs: hasArg('directions') || hasArg('directions-from-profile'),
    gateOverrides: hasGateOverrideFlags(hasArg),
    hasExplicitCreditBudget: hasArg('credit-budget'),
    hasExplicitMax: hasArg('max'),
  });
  const discoveryResume = discoveryResumeInfo({
    blocker: noProgressBlocker,
    newEvidence: NEW_EVIDENCE,
    REPO,
    experimentKey: EXPERIMENT_KEY,
    priorStartedStreak,
  });
  if (noProgressBlocker && !NEW_EVIDENCE && !discoveryResume.count && !autoResume.dir) {
    const stateText =
      noProgressBlocker.state === 'started'
        ? '上一轮已经开始但没完整收尾（崩溃、超时或中断）'
        : '上一轮已经完整跑过，0 个合格候选';
    console.error(`⛔ 无进展重复试验被拦截：同一个方案${stateText}。`);
    console.error(
      `   上轮：${noProgressBlocker.at ?? '时间未知'}｜run ${noProgressBlocker.runId ?? '未知'}｜合格 ${noProgressBlocker.qualified ?? '未记'} 个｜方案 ${EXPERIMENT_KEY.slice(0, 12)}`,
    );
    console.error(
      '   不改东西再跑一次大概率还是同一分布，只会再花一遍积分。请改一个变量（方向词、阈值、画像等）；如果确实有新证据或代码修复，用 --new-evidence="<说明新证据>" 再试。',
    );
    process.exit(1);
  }
  if (discoveryResume.count) {
    log(
      `   发现阶段断点续跑：上轮 ${noProgressBlocker?.runId ?? '未知'} 未收尾，已落盘 ${discoveryResume.count} 条发现阶段取数结果，本轮复用不重复扣积分：${discoveryResume.file}`,
    );
  } else if (noProgressBlocker) {
    log(
      `   无进展重复闸：同方案上轮 ${noProgressBlocker.runId ?? '未知'} 未成功；接受 --new-evidence 放行：${NEW_EVIDENCE}`,
    );
  }
  if (autoResume.auto)
    log(
      `   自动断点接续：${autoResume.reason}，本轮沿用上一轮候选池补核缺关（不重新从零扫）；要全新找一批请加 --fresh-run`,
    );
  ensureAttemptLedgerWritable(ATTEMPT_LEDGER);
  startRun({label: 'blueocean', maxCalls: MAX, platform: 'amazon', noCreditCap: true});
  // 显式 --credit-budget 从第一笔调用起就由守卫逐次硬停；未显式时前段按现有比例规则走，批次前按新候选核完需求配足（见 applyPoolClosurePolicy）
  if (hasArg('credit-budget') && CREDIT_BUDGET > 0) setRunCreditBudget(CREDIT_BUDGET);
  appendAttemptLedger(ATTEMPT_LEDGER, {
    schema: 2,
    state: 'started',
    keys: [EXPERIMENT_KEY],
    at: new Date().toISOString(),
    runId: stats().runId ?? null,
    site: SITE,
    directions: directions.length,
    newEvidence: NEW_EVIDENCE || null,
  });

  // 预算按"实际扣费"算（2026-12-11 用户定调）：跑前记一次余额，每个候选前再查一次（common_usage_query 0 积分），
  // 用余额差做增量；查不到才退回内部估算。内部估算带 1.5 倍余量，会把预算提前用光
  // （2026-12-11 第一轮真实跑：内部估算 13,016，实际只扣 7,884，4 个候选被误标 unchecked）。
  const {refreshBalance, refreshBalanceIfSpent, actualCredits, actualCreditsFresh} = createCreditKeeper({
    guardedCall,
    stats,
  });

  return {
    ...config,
    ...deps,
    REPO,
    log,
    rows,
    num,
    refreshBalance,
    refreshBalanceIfSpent,
    actualCredits,
    actualCreditsFresh,
    directions,
    directionMix: directionMixInfo,
    resumeTargetDir: autoResume.dir ?? null,
    autoResumeInfo: autoResume.auto ? autoResume : null,
    SEEDS: seedsCount, // 实际生效的词数：指纹、span、断点续跑都按它记，别再按 config 里的默认
    borrowedWords,
    staticExtra,
    INDEX_MAX_PAGES,
    INDEX_PRICE_MIN,
    INDEX_PRICE_MAX,
    INDEX_SALES_MIN,
    INDEX_SALES_MAX,
    INDEX_SCAN_ARGS,
    VISION_REVIEW_MODE,
    VISION_CFG,
    VISION_BRIDGE,
    VISION_STATS,
    AUTO_PATENT_DEEP,
    AUTO_PATENT_DEEP_MAX,
    AUTO_PATENT_DEEP_STATE,
    ...plan,
  };
}
