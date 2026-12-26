// blueocean.mjs — 蓝海选品：隐赚榜发现 → 类目三道硬闸 → 类目内拉品 → 品级判据
//
// 为什么单独一个程序：
//   2026-12-09 那一轮把"品只从隐赚榜来"当全部流程，42 个可做里全是大路货日用品。
//   根因不是隐赚榜，是**从榜进来之后没有验类目**：走势没查、集中度没拦、平均评论几千条也照过。
//   这个程序把"验类目"做成硬闸，三道全过才在里面找品。
//
// 流程（每步都留痕、走 guardedCall）：
//   ① 方向词（--directions 或从验证词库抽 --seeds 个）→ potential_product 扫榜
//   ② 榜上的品按自带子类目归堆 → 类目候选（按命中数排）
//   ③ 每个候选类目过三道闸：
//        走势：最近完整月 vs 去年同月 > 0（同比，避开季节性；新类目无同比时看环比并标注）
//        集中度：前三产品份额 < 50%
//        门槛：Top100 平均评论 < 1000 条（新人进得去）
//   ④ 过闸类目里按 node_id 拉品（product_search，月销 ≥100）
//   ⑤ 品级判据：评论 ≤300、月销 ≥100、评分 ≥4、售价 15–50
//
// 用法：
//   node selection-engine/programs/blueocean.mjs --seeds=12 --markets=20 --want=10 --max=200
//   node selection-engine/programs/blueocean.mjs --directions="cat bed,dog bed" --max=80
//
// 产物：out/blueocean/<日期>-<种子>/{blueocean.md,blueocean.json}
// 2026-12-18 文件规模治理：流程细节拆到 ./blueocean/run-*.mjs（语义子模块），本文件保留顶层 CLI 入口、
// 白名单、verifyCandidate 与最终落盘/报告调用；执行顺序与输出行为不变。
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {arg, numArg, hasArg, HELP_TEXT} from './blueocean/run-cli.mjs';
import {loadConfigCore} from './blueocean/run-config-core.mjs';
import {loadConfigGates} from './blueocean/run-config-gates.mjs';
import {loadRuntimeDeps} from './blueocean/run-deps.mjs';
import {setupRun} from './blueocean/run-setup.mjs';
import {applyPoolClosurePolicy, assertClosureCliArgs} from './blueocean/completion-closure.mjs';
import {runDiscovery} from './blueocean/run-discovery.mjs';
import {runEntryScreen} from './blueocean/run-entry-screen.mjs';
import {runWeightRank} from './blueocean/run-weight-rank.mjs';
import {createPatentImageScreen} from './blueocean/run-patent-image.mjs';
import {createAdsScreen} from './blueocean/run-ads-screen.mjs';
import {createKeywordPatentScreen} from './blueocean/run-keyword-patent.mjs';
import {createAccountStages} from './blueocean/run-account-screen.mjs';
import {finishPipelineStage} from './blueocean/run-pipeline-stage.mjs';
import {runExtras} from './blueocean/run-extras.mjs';
import {
  prepareOutput,
  writePreCandidateFiles,
  writeResultFiles,
  writeMarkdownReport,
} from './blueocean/run-output-stage.mjs';
import {buildResultData, buildReportInput} from './blueocean/run-result.mjs';
import {runDiveStage} from './blueocean/run-finalize.mjs';
import {generateRunFtoTriages} from './blueocean/fto-run.mjs';
import {writePatentDeepReviewFiles} from './blueocean/auto-patent-deep-render.mjs';
import {
  AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN,
  AUTO_PATENT_DEEP_DEFAULT_MAX,
  normalizeAutoPatentDeepMode,
} from './blueocean/auto-patent-deep.mjs';
import {clearDiscoveryCheckpoint} from './blueocean/discovery-checkpoint.mjs';
import {attachQualificationStates} from './blueocean/qualification-states.mjs';
import {attachSalesHistory} from './blueocean/sales-history.mjs';
import {resolveStage34Config, stage34ScoreLines} from './blueocean/stage34-config.mjs';
import {attachCompetitionStructure, syncStage34ToCandidateData} from './blueocean/stage34-competition.mjs';
import {attachFinalistVoicePack} from './blueocean/stage4-finalist-voice.mjs';
import {attachReferenceScores} from '../analyzers/reference-score.mjs';
import {buildRunReportLines} from './blueocean/run-report.mjs';
import {emitHtmlReport, recordCompletedAttempt, appendSeenLedger, logRunSummary} from './blueocean/run-output.mjs';
import {createVerifyCandidate} from './blueocean/verify-candidate.mjs';
import {prepareResumeRun} from './blueocean/resume-run.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';
import {BLUEOCEAN_FLAGS} from './catalog.mjs';

// 2026-12-10 补：以前不认 --help、也不拒生参数——敲错一个开关它会直接开跑、照样花积分
// （当天实测：`--help` 被忽略，程序真的开始翻榜）。现在先认 help、再把不认识的开关挡掉。
export const KNOWN_FLAGS = new Set([...BLUEOCEAN_FLAGS, 'help']);
export const isMain = isMainModule(import.meta.url);

/** 蓝海主流程；直接运行时由 isMain 触发，被 import 时只加载声明不执行。 */
export async function main() {
  if (process.argv.includes('--help')) {
    console.log(HELP_TEXT);
    process.exit(0);
  }
  const badFlags = process.argv
    .slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => a.replace(/^--/, '').split('=')[0])
    .filter((n) => !KNOWN_FLAGS.has(n));
  if (badFlags.length) {
    console.error(`不认识的参数：${badFlags.map((f) => `--${f}`).join('、')}\n什么都不跑。看用法加 --help。`);
    process.exit(2);
  }
  // 深审参数格式校验放在最前面：联网查汇率 / startRun / 任何付费调用之前就拦掉非法值。
  if (normalizeAutoPatentDeepMode(arg('auto-patent-deep', 'auto')) === null) {
    console.error(
      `不认识的 --auto-patent-deep 值：${String(arg('auto-patent-deep', 'auto'))}（可选 auto|off）\n什么都不跑。看用法加 --help。`,
    );
    process.exit(2);
  }
  const deepMaxRaw = Number(arg('auto-patent-deep-max', String(AUTO_PATENT_DEEP_DEFAULT_MAX)));
  if (!Number.isInteger(deepMaxRaw) || deepMaxRaw < 0) {
    console.error(`--auto-patent-deep-max 必须是非负整数（0 = 不自动新查）\n什么都不跑。看用法加 --help。`);
    process.exit(2);
  }
  assertClosureCliArgs(arg);

  const core = await loadConfigCore();
  const CANDIDATE_POOL = Math.max(1, numArg(arg('candidate-pool', core.QTY.pool ?? 20), 20));
  const PATENT_BATCH = Math.max(1, numArg(arg('patent-batch', 5), 5));
  const requestedCreditBudget = Math.max(0, numArg(arg('credit-budget', 15000), 15000));
  // 2026-12-26：余额预检在 setupRun 里、无进展闸与 startRun 之后做（复评 M2：被闸拦下时不发任何接口调用）。
  // requestedCreditBudget 是「意图口径」，用于方案指纹（不随余额封顶变化，复评 B1）。
  const config = {
    ...core,
    CANDIDATE_POOL,
    PATENT_BATCH,
    CREDIT_BUDGET: requestedCreditBudget,
    requestedCreditBudget,
    creditBudgetExplicit: hasArg('credit-budget'),
  };
  const gates = await loadConfigGates(config);
  const stage34Cfg = resolveStage34Config(process.argv);
  stage34Cfg.lines = stage34ScoreLines(gates);
  const deps = await loadRuntimeDeps();
  const sha16 = (s) => (s ? createHash('sha256').update(s).digest('hex').slice(0, 16) : null);
  const PATENT_REVIEW_HASH = sha16(gates.PATENT_REVIEW_RAW);
  const PATENT_REVIEW_CONFIRMED_HASH = sha16(gates.PATENT_REVIEW_CONFIRMED_RAW);
  const UTILITY_REVIEW_HASH = sha16(gates.UTILITY_REVIEW_RAW);
  const ctx = await setupRun({...config, ...gates}, deps);
  ctx.PATENT_REVIEW_HASH = PATENT_REVIEW_HASH;
  ctx.PATENT_REVIEW_CONFIRMED_HASH = PATENT_REVIEW_CONFIRMED_HASH;
  ctx.UTILITY_REVIEW_HASH = UTILITY_REVIEW_HASH;
  ctx.patentReviewState = {review: gates.PATENT_REVIEW, confirmed: gates.PATENT_REVIEW_CONFIRMED};
  const resumeRunDir = ctx.resumeTargetDir ?? arg('resume-run', null);
  const salesMinNow = ctx.P_SALES_MIN ?? ctx.POLICY?.salesMin ?? 100;

  if (resumeRunDir) {
    Object.assign(ctx, prepareResumeRun(ctx, resumeRunDir));
    ctx.directionMix = null; // 续跑采用上一轮方向词，置 null 让报告按最终 ctx.directions 现算源头形态覆盖
    // 接续沿用上一轮的方向词；开工时的方案签名是按刚才自动抽的方向词算的，必须按最终采用的输入重算，
    // 否则报告落盘前的“方案指纹”自检会把一次合法接续误判成破坏不变量（2026-12-21 补查失败暴露）。
    ctx.LEGACY_SIGNATURE = ctx.attemptSignature({
      version: 1,
      directions: ctx.directions,
      gates: ctx.EXPERIMENT_GATES,
      inputs: ctx.EXPERIMENT_INPUTS,
      profile: ctx.PROFILE,
      policy: ctx.POLICY,
    });
    const resumePool = ctx.pickedPool?.length ? ctx.pickedPool : (ctx.picks ?? []);
    ctx.stage34Competition = await attachCompetitionStructure(ctx, resumePool, {cfg: stage34Cfg});
    attachReferenceScores(resumePool, {salesMin: salesMinNow, lines: stage34Cfg.lines});
  } else {
    const discovery = await runDiscovery(ctx);
    Object.assign(ctx, discovery);
    const entry = await runEntryScreen(ctx);
    Object.assign(ctx, entry);
    // 2026-12-23 阶段 3 接入：在重量后本地排序之前给候选挂 Top100 竞争结构参考（>3000 所在类目优先），
    // 并按统一口径挂程序参考分（本地模型失败时走同一口径兜底）。只排序参考，不设硬门。
    ctx.stage34Competition = await attachCompetitionStructure(ctx, ctx.picks ?? [], {cfg: stage34Cfg});
    attachReferenceScores(ctx.picks ?? [], {
      salesMin: ctx.P_SALES_MIN ?? ctx.POLICY?.salesMin ?? 100,
      lines: stage34Cfg.lines,
    });
    const weight = await runWeightRank(ctx);
    Object.assign(ctx, weight);
  }
  // 候选池不足只提醒，不放宽硬门凑数；先执行跨轮继承与预算闭环再算不足
  applyPoolClosurePolicy(ctx, {hasArg, log: ctx.log});
  ctx.poolShortfall = Math.max(0, Number(ctx.WANT) - ctx.pickedPool.length);
  if (ctx.poolShortfall > 0)
    ctx.log(
      `候选池不足：池里 ${ctx.pickedPool.length} 个，目标 ${ctx.WANT} 个（差 ${ctx.poolShortfall}）；照常核查，但可能凑不满，不放宽硬门凑数`,
    );
  const {patentImage, imagePatentScreen} = createPatentImageScreen(ctx);
  Object.assign(ctx, {patentImage, imagePatentScreen});
  const {adAudit, adsScreen} = createAdsScreen(ctx);
  Object.assign(ctx, {adAudit, adsScreen});
  const {account, accountScreen, capitalSnapshotFor, budgetScreen, finalizeAccountAfterAds} = createAccountStages(ctx);
  Object.assign(ctx, {account, accountScreen, capitalSnapshotFor, budgetScreen, finalizeAccountAfterAds});
  const {keywordPatentScreen} = createKeywordPatentScreen(ctx);
  ctx.keywordPatentScreen = keywordPatentScreen;

  // ④ 批次递补：池子里按排序取，每批最多 PATENT_BATCH 个，淘汰自动补位
  const poolSizeTotal = ctx.pickedPool.length;
  ctx.poolSizeTotal = poolSizeTotal;
  const verifyCandidate = createVerifyCandidate(ctx);
  ctx.verifyCandidate = verifyCandidate;
  const pipeline = await ctx.runBatches({
    queue: ctx.pickedPool,
    want: ctx.WANT,
    batchSize: ctx.LEGACY_SINGLE_SHOT ? ctx.poolTarget : ctx.PATENT_BATCH,
    verify: verifyCandidate,
    state: {credits: () => ctx.actualCredits(), callsLeft: () => ctx.stats().remaining, budget: ctx.CREDIT_BUDGET},
    stopLoss: {maxAccountFailures: 0},
    evaluateAll: true,
    log: ctx.log,
  });
  ctx.pipeline = pipeline;
  const tail = await finishPipelineStage(ctx, pipeline, poolSizeTotal);
  Object.assign(ctx, tail);
  const extras = await runExtras(ctx, ctx.candidateData);
  Object.assign(ctx, extras);

  const output = await prepareOutput(ctx);
  Object.assign(ctx, output);
  const {day, outDir, scoreboard} = output;
  const {picks, candidateData, log} = ctx;
  // 2026-12-23 阶段 4 接入：只对最终 picks 前 N 名（默认 3）自动补差评页 + 客户之声（默认不建 QA），
  // 结果作为参考风险标签写进候选与报告（不硬淘汰、不改 referenceRank）。必须在 writePreCandidateFiles 前挂上并同步 candidateData。
  const stage34Voice = await attachFinalistVoicePack(ctx, {picks, candidateData}, {cfg: stage34Cfg});
  syncStage34ToCandidateData(picks, candidateData);
  ctx.stage34 = {competition: ctx.stage34Competition ?? null, voice: stage34Voice};
  // FTO triage 底稿（2026-12-18 固化进流程）：合格候选自动生成，方法来自 skills/amazon-ip-review；
  // 只读已取证据、不额外调用接口/不花积分；不是法律意见，只写缺口与待律师问题，不写"安全/不侵权"。
  // 必须在 outDir 建好之后生成（写 fto-triage/<ASIN>.md），并赶在 candidates.jsonl 落盘之前回填。
  const ftoTriages = generateRunFtoTriages({picks, candidateData, outDir, log});
  // 自动按需专利深审汇总与审查单落盘（2026-12-24）：深审动作已在 verifyCandidate 内完成，这里只落盘汇总与审查单，0 调用。
  const unitDetailCredit = Number(ctx.CREDIT_PER_TOOL?.patent_request) || 150;
  // 补详情调用以共享实时累计为准：即使候选后续在外观/早退分支退出，已发生的 patent_request 也绝不漏记。
  const detailCallsTotal = Number(
    ctx.AUTO_PATENT_DEEP_STATE?.detailCalls ??
      candidateData.reduce((n, c) => n + (Number(c.patentDeepReview?.utility?.detailCalls) || 0), 0),
  );
  ctx.autoPatentDeep = writePatentDeepReviewFiles({
    picks,
    candidateData,
    outDir,
    enabled: ctx.AUTO_PATENT_DEEP !== false,
    maxPerRun: ctx.AUTO_PATENT_DEEP_MAX ?? 8,
    maxTargetsPerAsin: AUTO_PATENT_DEEP_MAX_TARGETS_PER_ASIN,
    detailCalls: detailCallsTotal,
    detailCredits: detailCallsTotal * unitDetailCredit,
    quotaUsed: ctx.AUTO_PATENT_DEEP_STATE?.utilityUsed ?? 0,
  });
  if (ctx.PATENT_REVIEW_RAW) {
    writeFileSync(join(outDir, 'patent-review.snapshot.json'), ctx.PATENT_REVIEW_RAW, 'utf8');
  }
  if (ctx.PATENT_REVIEW_CONFIRMED_RAW) {
    writeFileSync(join(outDir, 'patent-review-confirmed.snapshot.json'), ctx.PATENT_REVIEW_CONFIRMED_RAW, 'utf8');
  }
  if (ctx.UTILITY_REVIEW_RAW) {
    writeFileSync(join(outDir, 'utility-review.snapshot.json'), ctx.UTILITY_REVIEW_RAW, 'utf8');
  }
  // 2026-12-23 阶段 1/2：给每个候选挂三状态与销量窗口（JSON 与报告同源）。
  // 必须在 writePreCandidateFiles 落 candidates.jsonl 之前挂上（否则 candidates.jsonl 缺字段，
  // 与 blueocean.json 的 candidates 逐字比对不一致，下一轮 gate 的 contradictions 会红）；asOf 统一取同一时刻。
  const asOf = new Date().toISOString();
  const qualOpts = {salesMin: ctx.P_SALES_MIN ?? ctx.POLICY?.salesMin ?? 100};
  attachQualificationStates(picks, qualOpts);
  attachQualificationStates(candidateData, qualOpts);
  attachSalesHistory(picks, {asOf});
  attachSalesHistory(candidateData, {asOf});
  writePreCandidateFiles(ctx, {outDir});
  const resultData = await buildResultData(ctx, {scoreboard});
  const result = {
    ...resultData.beforeFto,
    // FTO triage 底稿：每个合格候选一份 fto-triage/<ASIN>.md/.json（不是法律意见）
    ftoTriage: {dir: 'fto-triage', generated: ftoTriages.length, items: ftoTriages},
    autoPatentDeep: ctx.autoPatentDeep ?? null,
    ...resultData.afterFto,
    stage34: ctx.stage34 ?? null,
  };
  writeResultFiles(ctx, {outDir, result, evidenceIndex: resultData.evidenceIndex});
  const spanReport = ctx.beginSpan('report', {candidates: candidateData.length, picks: picks.length});
  const reportInput = {
    ...buildReportInput(ctx, {day, ftoTriages, state: resultData}),
    stage34: ctx.stage34 ?? null,
  };
  const L = buildRunReportLines(reportInput);
  writeMarkdownReport(outDir, L);
  // 网页版报告（2026-12-18）：把这一轮结果做成单文件 HTML，普通用户直接双击看；写不出来不拖垮主流程
  emitHtmlReport({outDir, log});
  ctx.endSpan(spanReport, {data: {lines: L.length}});
  // 报告和 JSON 都落盘后才写“完成”回执；写失败就让本轮失败，下一轮会因为还留着 started 而拦下。
  recordCompletedAttempt(ctx.ATTEMPT_LEDGER, {
    experimentKey: ctx.EXPERIMENT_KEY,
    generatedAt: resultData.generatedAt,
    runId: resultData.s.runId ?? null,
    site: ctx.SITE,
    directions: ctx.directions.length,
    qualified: picks.length,
    newEvidence: ctx.NEW_EVIDENCE,
  });

  // 完整跑完并写出完成回执后清掉发现阶段断点：同方案后续新一轮不再复用旧回包
  if (!clearDiscoveryCheckpoint(ctx.REPO, ctx.EXPERIMENT_KEY))
    log(`⚠️ 发现阶段断点没删掉（下次同方案可能复用旧回包）：${ctx.EXPERIMENT_KEY.slice(0, 12)}`);

  // 记账：本轮出过的品追加进台账（下轮标"往轮看过"；写失败不影响结果）
  appendSeenLedger({ledgerPath: ctx.LEDGER, picks, day, mode: ctx.MODE});

  logRunSummary({
    outDir,
    calls: resultData.s.calls,
    creditUsed: resultData.s.creditUsed,
    credits: ctx.actualCredits(),
    log,
  });

  await runDiveStage(ctx, outDir);
}

if (isMain) {
  await main();
}
