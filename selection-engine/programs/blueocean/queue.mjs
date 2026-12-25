// programs/blueocean/queue.mjs — 候选池与批次递补（2026-12-11 第二阶段）
//
// 为什么单独一个模块：老流程是"want=5 个候选 → 图搜一次查完 → 淘汰不补"，
// 前面几个候选就能把整轮机会吃光（2026-12-11 审计：5 个全被外观专利拦，剩下 13 个过闸类目没扫）。
// 这里把"池子 / 分批 / 每阶段预算预留 / 四态"做成纯函数与可注入的编排，离线就能测。
//
// 五态（专利）与经营态分开：
//   patentStatus:    cleared（查完、无弱相关遗留）｜cleared_with_notes（只有弱相关提示+图搜 low）｜paused（在权）｜manual（待人工）｜unchecked（没轮到）
//   economicsStatus: pending｜passed｜rejected｜not_run
// 只有 patentStatus=cleared 且 economicsStatus=passed 才进最终候选。
//
// 2026-12-17 阶段 1：另存顶层 decisionStatus（证据结论）与 flowStatus（执行到哪），
// queueStatus/patentStatus/economicsStatus 继续作为细分账本；缺证据是 pending，不是 rejected。
import {DECISION, prepareCandidate, applyAttemptOutcome, markNotReached} from './decision-state.mjs';
import {isBudgetStopError} from '../../platforms/core/budget.mjs';
import {QUALIFICATION_EVIDENCE_INCOMPLETE, qualificationOf} from './qualification.mjs';
import {buildStageReviews} from './stage-review.mjs';

/** 每个阶段的"最坏开销"（按工具标价上限推，不按平均；2026-12-11 审计口径） */
export const STAGE_RESERVE = Object.freeze({
  // 关键词：检索 60 + 3 件状态 450
  // 关键词：检索 60 + 兜底检索最多 2 次 120 + 3 件状态 450
  keyword: {credits: 630, calls: 6},
  // 外观图搜 450 + 5 件状态 750
  patent: {credits: 1200, calls: 6},
  // 广告账：2 页反查词 + 12 个词 + 2 个广告结构 + 2 个词下广告位
  ads: {credits: 120, calls: 20},
  // 算账：深挖同一套成本表的轻量子集（1688 报价 / 关税 / 头程 / 佣金）
  account: {credits: 300, calls: 22},
});

// 2026-12-19：不再要求一个候选开跑前预留整条链（2130 积分）——预算按阶段预留：
// 每个阶段进门前各自调 canSpend(stage) 检查本阶段最坏开销（account/ads/keyword/patent），
// 预算不大时也能逐段验证，不会因为整链预留把全部候选标 unchecked。

/**
 * 这一阶段还允不允许花钱。
 * @param {keyof STAGE_RESERVE} stage
 * @param {{credits:number, callsLeft:number|null, budget:number}} state credits=本轮已实际消耗（从 startRun 基线算）
 * @returns {{ok:boolean, reason?:string}}
 */
export function canSpend(stage, state = {}, extra = null) {
  const need = STAGE_RESERVE[stage];
  if (!need) return {ok: true};
  // 2026-12-22：允许调用方加上本阶段可变的最坏开销（如 --ip-depth deep 多出的 4 次检索 × 60 分）。
  const extraCredits = Math.max(0, Number(extra?.credits) || 0);
  const extraCalls = Math.max(0, Number(extra?.calls) || 0);
  const eff =
    extraCredits || extraCalls ? {credits: need.credits + extraCredits, calls: need.calls + extraCalls} : need;
  return checkNeed(stage, eff, state);
}

/** credits / callsLeft 允许传函数（运行时取实时值），也允许传数字（测试方便） */
function checkNeed(label, need, state = {}) {
  const creditsRaw = typeof state.credits === 'function' ? state.credits() : state.credits;
  const credits = Number(creditsRaw ?? 0);
  const budget = Number(state.budget ?? Infinity);
  // budget <= 0 与仓库其它处一致代表“不设积分预算线”（--credit-budget=0 不设限），仍由 callsLeft 调用护栏约束
  if (Number.isFinite(budget) && budget > 0 && credits + need.credits > budget) {
    return {
      ok: false,
      reason: `积分预算不够：已用 ${Math.round(credits)}，${label} 还要预留 ${need.credits}，预算 ${budget}`,
    };
  }
  const leftRaw = typeof state.callsLeft === 'function' ? state.callsLeft() : state.callsLeft;
  const left = leftRaw === null || leftRaw === undefined ? null : Number(leftRaw);
  if (left !== null && Number.isFinite(left) && left < need.calls) {
    return {ok: false, reason: `调用上限不够：剩 ${left} 次，${label} 还要 ${need.calls} 次`};
  }
  return {ok: true};
}

/** 池子：按排序取前 limit 个；扫描时全收，最后截断（不是一满就停） */
export function poolFrom(sortedPicks, limit) {
  const all = Array.isArray(sortedPicks) ? sortedPicks : [];
  const n = Math.max(0, Number(limit) || 0);
  return {pool: all.slice(0, n), overflow: Math.max(0, all.length - n), scanned: all.length};
}

/**
 * 批次递补编排。verify 由调用方注入（真实环境里跑关键词→图搜→广告→算账；
 * 测试里注入假函数），每一步花不花钱由 verify 内部用 canSpend 判，返回四态之一。
 *
 * @param {object} input
 * @param {object[]} input.queue 已排序的候选（会被就地取走）
 * @param {number} input.want 最终合格数量
 * @param {number} input.batchSize 每批最多几个
 * @param {(c:object, state:object) => Promise<{status:string, stage?:string, reason?:string}>} input.verify
 * @param {{credits:Function, callsLeft:Function, budget:number}} input.state
 * @param {{maxAccountFailures?:number}} [input.stopLoss] 停损线：连续 N 个候选都在算账/经济阶段被筛掉就停（默认 3，0=关）
 * @param {boolean} [input.evaluateAll] true=即使合格数已到 want，也把候选池逐条核完（不再用目标数提前截断）
 * @param {Function} [input.log]
 * @returns {Promise<{qualified:object[], paused:object[], manual:object[], rejected:object[], unchecked:object[], batches:object[], stop:string|null}>}
 */
export async function runBatches({
  queue,
  want,
  batchSize,
  verify,
  state,
  stopLoss = {},
  evaluateAll = false,
  log = () => {},
}) {
  const out = {
    qualified: [],
    pending: [],
    paused: [],
    manual: [],
    rejected: [],
    unchecked: [],
    batches: [],
    stop: null,
    stopCode: null,
  };
  const maxAccountFailures = Math.max(0, Number(stopLoss?.maxAccountFailures ?? 3) || 0);
  let accountFailures = 0;
  const size = Math.max(1, Number(batchSize) || 1);
  const target = Math.max(1, Number(want) || 1);
  for (const c of queue) prepareCandidate(c);
  // 每条候选的最终状态，报告要逐条写
  const mark = (c, status, extra = {}) => {
    c.patentStatus = c.patentStatus ?? null;
    c.economicsStatus = c.economicsStatus ?? 'not_run';
    c.queueStatus = status;
    Object.assign(c, extra);
    applyAttemptOutcome(c, {status, ...extra});
  };

  while ((evaluateAll || out.qualified.length < target) && queue.length) {
    const batch = queue.splice(0, size);
    const rec = {index: out.batches.length + 1, candidates: batch.map((c) => c.asin), outcomes: []};
    for (let i = 0; i < batch.length; i += 1) {
      const c = batch[i];
      c.flowStatus = 'checking';
      // 守卫按本轮积分硬预算逐次硬停会抛 BudgetExceeded：在这里优雅转成 unchecked 停机，保证剩余候选照标、报告照出（不崩溃丢轮）
      let r;
      try {
        r = await verify(c, state);
      } catch (err) {
        if (!isBudgetStopError(err)) throw err;
        r = {status: 'unchecked', stage: 'budget', reason: String(err?.message ?? err), reasonCodes: ['BUDGET_LIMIT']};
      }
      let status = String(r?.status ?? 'unchecked');
      let result = r;
      if (status === 'passed') {
        // verify 只能申请“通过”；能不能真的进合格名单，由资格证据唯一出口复核。
        const qualification = qualificationOf(c);
        c.qualification = qualification;
        if (!qualification.qualified) {
          status = 'rejected';
          result = {
            ...r,
            status,
            stage: r?.stage ?? 'qualification',
            reason: `自称通过，但资格证据不完整：${qualification.reasons.join('；')}`,
            reasonCodes: [...new Set([...(r?.reasonCodes ?? []), QUALIFICATION_EVIDENCE_INCOMPLETE])],
          };
          log(
            `  ⚠️ ${c.asin}：verify 自称 passed，但资格证据不完整，不进入候选（${qualification.reasons.join('；')}）`,
          );
        }
      }
      rec.outcomes.push({
        asin: c.asin,
        status,
        stage: result?.stage ?? null,
        reason: result?.reason ?? null,
      });
      mark(c, status, {
        queueStage: result?.stage ?? null,
        queueReason: result?.reason ?? null,
        reasonCodes: result?.reasonCodes,
      });
      c.stageReviews = buildStageReviews(c);
      // 停损线（2026-12-19）：连续几个候选都卡在算账/经济阶段（rejected 或 manual），说明这批货源/账普遍不行，
      // 继续往下查大概率同样结果，停掉并如实标 unchecked（不花后面的钱）。
      const accountFailure = result?.stage === 'account' && (status === 'rejected' || status === 'manual');
      if (accountFailure) accountFailures += 1;
      else if (status !== 'unchecked') accountFailures = 0;
      if (maxAccountFailures > 0 && accountFailures >= maxAccountFailures && out.qualified.length < target) {
        out.stop = `停损：连续 ${accountFailures} 个候选都被算账/经济筛掉，继续查大概率同样结果`;
        out.stopCode = 'STOP_LOSS';
        log(`  ${out.stop}`);
      }
      if (status === 'passed') out.qualified.push(c);
      else if (status === 'paused') out.paused.push(c);
      else if (status === 'manual') out.manual.push(c);
      else if (status === 'rejected') out.rejected.push(c);
      else out.unchecked.push(c);
      if (c.decisionStatus === DECISION.PENDING) out.pending.push(c);

      if (status === 'unchecked') {
        // 预算/调用到线：本批后面没跑的也标 unchecked，不假装查过
        for (const rest of batch.slice(i + 1)) {
          mark(rest, 'unchecked', {queueReason: r?.reason ?? null, reasonCodes: ['BUDGET_LIMIT']});
          out.unchecked.push(rest);
          rec.outcomes.push({asin: rest.asin, status: 'unchecked', stage: null, reason: r?.reason ?? null});
        }
        out.stop = r?.reason ?? '预算/调用到线';
        out.stopCode = 'BUDGET_LIMIT';
        break;
      }
      if (out.stopCode === 'STOP_LOSS') {
        for (const rest of batch.slice(i + 1)) {
          mark(rest, 'unchecked', {queueReason: out.stop, reasonCodes: ['STOP_LOSS']});
          out.unchecked.push(rest);
          rec.outcomes.push({asin: rest.asin, status: 'unchecked', stage: null, reason: out.stop});
        }
        break;
      }
      if (!evaluateAll && out.qualified.length >= target) {
        // 合格数到了：本批剩下没跑的不算"没查到"，是"没轮到"，单独标出来
        for (const rest of batch.slice(i + 1)) {
          markNotReached(rest, 'TARGET_REACHED');
          rest.patentStatus = rest.patentStatus ?? null;
          rest.economicsStatus = rest.economicsStatus ?? 'not_run';
          rest.queueStatus = 'unchecked';
          rest.queueStage = null;
          rest.queueReason = `合格数到 ${target}，没轮到`;
          out.unchecked.push(rest);
          rec.outcomes.push({asin: rest.asin, status: 'unchecked', stage: null, reason: `合格数到 ${target}，没轮到`});
        }
        break;
      }
    }
    out.batches.push(rec);
    log(`  第 ${rec.index} 批：${rec.outcomes.map((x) => `${x.asin}=${x.status}`).join(' / ')}`);
    if (out.stop) {
      // 预算/调用到线：队列里还没取的也标 unchecked，报告里不能漏人
      for (const rest of queue.splice(0)) {
        mark(rest, 'unchecked', {queueReason: out.stop, reasonCodes: [out.stopCode ?? 'BUDGET_LIMIT']});
        out.unchecked.push(rest);
      }
      break;
    }
  }

  if (!out.stop) {
    if (evaluateAll && !queue.length) out.stop = `候选池全部核完（合格 ${out.qualified.length}，want ${target}）`;
    else if (out.qualified.length >= target) out.stop = `合格数到 ${target}`;
    else if (!queue.length) out.stop = '候选池耗尽';
    else out.stop = '停止';
  }
  out.decisions = {
    passed: out.qualified.length,
    pending: out.pending.length,
    rejected: out.rejected.length,
    undecided: out.unchecked.length,
  };
  out.passed = out.qualified;
  out.undecided = out.unchecked;
  return out;
}

/** 五态里的前两档分开统计（2026-12-11 用户定调）：cleared 优先，cleared_with_notes 单列披露 */
export function patentSplitLines(picks, {want = null} = {}) {
  const list = Array.isArray(picks) ? picks : [];
  const cleared = list.filter((p) => p.patentStatus === 'cleared').length;
  const notes = list.filter((p) => p.patentStatus === 'cleared_with_notes').length;
  const counts = {A: 0, B: 0, C: 0, D: 0};
  for (const p of list) {
    const letter = String(p?.grade?.letter ?? '');
    if (letter in counts) counts[letter] += 1;
  }
  return [
    `**最终候选**：A / B / C / D 级 ${counts.A} / ${counts.B} / ${counts.C} / ${counts.D} 个（合计 ${list.length} 个${want ? `，want ${want}` : ''}）｜专利结论通过 ${cleared} / 带风险定语 ${notes}（通过也只代表本次检索/复核范围，不等于零风险）。`,
  ];
}

/** 报告一节：池子、批次、四态、停因 */
export function queueLines(result, {poolSize = 0, overflow = 0, budget = null} = {}) {
  const r = result ?? {};
  const d = r.decisions ?? {
    passed: r.qualified?.length ?? 0,
    pending: r.pending?.length ?? (r.paused?.length ?? 0) + (r.manual?.length ?? 0),
    rejected: r.rejected?.length ?? 0,
    undecided: r.unchecked?.length ?? 0,
  };
  const grades = {A: 0, B: 0, C: 0, D: 0};
  for (const p of r.qualified ?? []) {
    const letter = String(p?.grade?.letter ?? '');
    if (letter in grades) grades[letter] += 1;
  }
  const lines = [
    '| 阶段 | 数量 |',
    '| --- | ---: |',
    `| 进候选池（过了便宜闸的线索） | ${poolSize} |`,
    `| 池外（排序靠后，没进池） | ${overflow} |`,
    `| 跑完的批次 | ${r.batches?.length ?? 0} |`,
    `| 最终候选（A/B/C/D 证据级） | ${r.qualified?.length ?? 0} |`,
    `| 最终候选等级分布 A / B / C / D | ${grades.A} / ${grades.B} / ${grades.C} / ${grades.D} |`,
    `| 已确认强相关在权（paused，自动拦截） | ${r.paused?.length ?? 0} |`,
    `| 待人工（manual，旧流程；本轮正常应为 0） | ${r.manual?.length ?? 0} |`,
    `| 自动淘汰（rejected） | ${r.rejected?.length ?? 0} |`,
    `| 没轮到（unchecked） | ${r.unchecked?.length ?? 0} |`,
    `| 决策结果：已通过 / 待核实 / 已淘汰 / 尚未判定 | ${d.passed} / ${d.pending} / ${d.rejected} / ${d.undecided} |`,
    '',
    `> 停因：${r.stop ?? '未知'}${budget ? `｜积分预算：${budget}` : ''}`,
    '> 池里的品是"过了便宜闸的线索"，不是合格品。最终候选按 A/B/C/D 证据等级放行：已核实亏钱、独立复核确认有对应特征的强相关在权、1688 没报价或报价明显不可信才淘汰；缺证据写成等级缺口继续，不代表已验证或保证盈利。**cleared 只代表本次检索范围内没看到相关在权命中，不是法律结论。**',
  ];
  return lines;
}
