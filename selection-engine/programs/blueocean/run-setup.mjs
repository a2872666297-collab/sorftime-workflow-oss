// run-setup.mjs — 蓝海主程序开跑前准备：方向词、实验指纹闸、startRun 与余额闭包
// （2026-12-18 从 blueocean.mjs 拆出；2026-12-25 方向词/扫描视觉配置拆到 run-setup-directions.mjs，行为不变）
import {arg, hasArg} from './run-cli.mjs';
import {REPO} from './run-paths.mjs';
import {buildExperimentPlan} from './run-experiment.mjs';
import {discoveryResumeInfo} from './discovery-checkpoint.mjs';
import {setRunCreditBudget} from '../../platforms/core/budget.mjs';
import {fetchCreditLeft} from '../../platforms/core/usage.mjs';
import {decideAutoResume, hasGateOverrideFlags} from './completion-closure.mjs';
import {createCreditKeeper} from './credit-keeper.mjs';
import {resolveDirectionSetup, resolveScanPagesFromArgs, resolveScanVisionSetup} from './run-setup-directions.mjs';
import {resolveScanCounts} from './scan-counts.mjs';
import {capBudgetByBalance} from './preflight-budget.mjs';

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
  const {SITE, MAX} = config;
  const {appendAttemptLedger, ensureAttemptLedgerWritable, startRun, guardedCall, stats} = deps;

  // 2026-12-26 积分口径审计（复评后修订）：
  //   · 方案指纹只认「意图口径」预算与词数（不随实时余额封顶变化）——同一命令换余额仍是同一方案（复评 B1）。
  //   · 余额预检放在无进展闸与 startRun 之后：被闸拦下的轮次一次接口都不调、不落 boot 留痕（复评 M2）；
  //     封顶后的预算在起跑时立刻 setRunCreditBudget，发现 + 入口筛查前段同样逐次硬停（复评 M1）。
  const requestedCreditBudget = Number.isFinite(Number(config.requestedCreditBudget))
    ? Number(config.requestedCreditBudget)
    : Number(config.CREDIT_BUDGET);

  // 指纹口径词数：未显式 --seeds 时按请求预算现算（与封顶前同一口径）。
  const scanPagesIntent = resolveScanPagesFromArgs(config);
  const seedsIntent = resolveScanCounts({
    creditBudget: requestedCreditBudget,
    indexMaxPages: scanPagesIntent,
    perPageCredits: deps?.CREDIT_PER_TOOL?.potential_product ?? 2,
    seedsArg: hasArg('seeds') ? arg('seeds') : null,
    marketsArg: null,
  }).seeds;

  const scanSetup = await resolveScanVisionSetup({config, deps, log, scanPages: scanPagesIntent});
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
      SEEDS: seedsIntent,
      CREDIT_BUDGET: requestedCreditBudget,
      INDEX_MAX_PAGES,
      INDEX_PRICE_MIN,
      INDEX_PRICE_MAX,
      INDEX_SALES_MIN,
      INDEX_SALES_MAX,
      VISION_REVIEW_MODE,
    },
    deps,
    {directions: config.DIRS ?? []},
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

  // 开跑前余额预检（2026-12-26）：免费查一次余额（0 积分，记在本轮名下），预算封顶到「余额 − 留 500」。
  // 查不到余额 / 不设限（--credit-budget=0）→ 保持原口径；余额不高于保留线 → 直接不跑。
  let balanceDecision = null;
  let effectiveBudget = requestedCreditBudget;
  let cappedByBalance = false;
  if (requestedCreditBudget > 0) {
    try {
      const left = await fetchCreditLeft();
      const decision = capBudgetByBalance({
        requested: requestedCreditBudget,
        explicit: Boolean(config.creditBudgetExplicit),
        balance: left?.creditLeft,
      });
      balanceDecision = decision;
      if (decision.cappedByBalance) {
        if (decision.insufficient) {
          console.error(
            `账户余额不足：剩 ${decision.balance} 积分，扣掉保留线 ${decision.reserve} 积分后可跑预算为 0，本轮不跑（先充值再跑）。`,
          );
          process.exit(2);
        }
        effectiveBudget = decision.budget;
        cappedByBalance = true;
        log(
          `余额预检：账户剩 ${decision.balance} 积分 → 本轮预算封顶 ${decision.budget} 积分（留 ${decision.reserve} 余量；${config.creditBudgetExplicit ? '你指定的预算更高，按余额封顶' : '按余额封顶，不再按默认 15000 硬跑'}）。`,
        );
      } else if (decision.balance !== null) {
        log(`余额预检：账户剩 ${decision.balance} 积分，够本轮预算 ${decision.budget} 积分。`);
      }
    } catch (e) {
      log(`余额预检没取到（${String(e?.message ?? e).slice(0, 60)}）：预算按原口径继续。`);
    }
  }
  // 显式 --credit-budget 或余额封顶 → 从第一笔调用起就由守卫逐次硬停；未锁定（默认预算）时前段按原比例规则、批次前配足。
  const budgetLocked = Boolean(config.creditBudgetExplicit) || cappedByBalance;
  if (budgetLocked && effectiveBudget > 0) setRunCreditBudget(effectiveBudget);

  // 2026-12-18：花钱前把预算上限和“可能选不出来”用大白话说清楚，不承诺结果（打印生效预算）。
  log(
    `本轮积分硬预算上限：约 ${effectiveBudget} 积分（--credit-budget 可改；用完自动停、不自动追加）。实际按调用单价扣，以 Sorftime 后台余额差为准。`,
  );
  log(
    '结果说明：不保证选出合格候选，也可能一个都没有；不管选没选出来，取数花掉的积分照样扣。先看计划不花积分可用 run.mjs ask "帮我选品"。',
  );

  // 方向词：抽词只读本地词库（不发接口）；抽几个按生效预算（封顶后）现算。
  const dirSetup = resolveDirectionSetup({config: {...config, CREDIT_BUDGET: effectiveBudget}, deps, log});
  const {directions, seedsCount, borrowedWords, staticExtra, directionMixInfo} = dirSetup;
  // 旧版 v1 方案签名（只作历史兼容）含实际方向词表：封顶后方向词定下来再按最终 directions 重算，
  // 供落盘前「方案指纹终检」核对；无进展闸用的 EXPERIMENT_KEY / v2 键不含方向词表，不受影响。
  const legacySignature = deps.attemptSignature({
    version: 1,
    directions,
    gates: plan.EXPERIMENT_GATES,
    inputs: plan.EXPERIMENT_INPUTS,
    profile: config.PROFILE,
    policy: config.POLICY,
  });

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
    CREDIT_BUDGET: effectiveBudget,
    creditBudgetExplicit: budgetLocked,
    creditBudgetCappedByBalance: cappedByBalance,
    balancePreflight: balanceDecision,
    directions,
    directionMix: directionMixInfo,
    resumeTargetDir: autoResume.dir ?? null,
    autoResumeInfo: autoResume.auto ? autoResume : null,
    SEEDS: seedsCount, // 实际生效的词数（封顶后抽词）；指纹用 seedsIntent（不随余额变）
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
    LEGACY_SIGNATURE: legacySignature,
  };
}
