// contradictions.mjs — 蓝海报告落盘前的“自相矛盾”巡检（0 积分，只读）。
// 2026-12-22 用户要求把“被用户抓到才修”变成“发布前自己抓”。只盯已发生过的几类：
//   1) 缺广告数据被写成 $0，或 adEstimate 声称有估算但值不是正数；
//   2) 主词也估不出却仍写“按主词广告估算”；
//   3) 落盘的 grade 与当前证据重算不一致，或 qualification.grade 还是旧的；
//   4) 最终候选的 queueReason / 队列 outcome.reason 还写着旧等级。
// 它不是重新判选品，不调接口、不改数据；命中说明落盘结果自相矛盾，gate 应拦。
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gradeCandidate} from './grade.mjs';
import {patentDeepConclusionOf} from './auto-patent-deep.mjs';
import {sellerTabooReasons} from '../select/seller-taboos.mjs';

const isPositive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const codesOf = (g) =>
  (Array.isArray(g?.gaps) ? g.gaps : [])
    .map((x) => String(x?.code ?? ''))
    .filter(Boolean)
    .sort();

export function findBlueoceanContradictions(result = {}) {
  const issues = [];
  const picks = Array.isArray(result.picks) ? result.picks : [];
  const candidates = Array.isArray(result.candidates) ? result.candidates : [];
  const checkRow = (p, inPicks = false) => {
    const asin = String(p?.asin ?? '?');
    // 广告估算：说“有估算”就必须有正数；说“没有”就不能留着算出来的钱。
    if (p?.adEstimate?.estimated === true && !isPositive(p.adEstimate.adCostPerOrderUsd)) {
      issues.push(
        `${asin}：adEstimate.estimated=true，但 adCostPerOrderUsd=${JSON.stringify(p.adEstimate.adCostPerOrderUsd)}，不是有效正数`,
      );
    }
    if (p?.adBill?.level === 'unknown' && p?.adEstimate?.estimated === false) {
      if (p.adEstimate.adCostPerOrderUsd !== null)
        issues.push(`${asin}：adEstimate.estimated=false，但 adCostPerOrderUsd 不是 null`);
      if (p.account?.adCostPerOrder !== null && p.account?.adCostPerOrder !== undefined)
        issues.push(
          `${asin}：adEstimate 说主词也估不出，但 account.adCostPerOrder=${JSON.stringify(p.account.adCostPerOrder)}`,
        );
      if (p.account?.netAfterAd !== null && p.account?.netAfterAd !== undefined)
        issues.push(
          `${asin}：adEstimate 说主词也估不出，但 account.netAfterAd=${JSON.stringify(p.account.netAfterAd)}`,
        );
      if (/按主词广告估算/.test(String(p.adEstimate.note ?? '')))
        issues.push(`${asin}：estimated=false 的 note 仍写“按主词广告估算”`);
      const codes = codesOf(p.grade);
      if (!codes.includes('AD_NOT_ESTIMABLE'))
        issues.push(`${asin}：主词也估不出，但 grade.gaps 没有 AD_NOT_ESTIMABLE`);
      if (codes.includes('AD_ESTIMATED')) issues.push(`${asin}：主词也估不出，grade.gaps 却仍有 AD_ESTIMATED`);
    }
    if (
      p?.adBill?.level === 'unknown' &&
      p?.adBill?.blendedCostPerAdOrder === null &&
      (p.account?.adCostPerOrder === 0 || p.account?.netAfterAd === 0)
    ) {
      issues.push(`${asin}：完整广告账 blendedCostPerAdOrder=null，account 却把广告/净利写成了 0`);
    }

    // 落盘等级与当前证据重算必须一致（同一根因只扣一次也在这里兜住）。
    if (p.grade && typeof p.grade === 'object' && typeof p.grade.letter === 'string') {
      const g = gradeCandidate(p);
      if (p.grade.letter !== g.letter)
        issues.push(`${asin}：落盘等级 ${p.grade.letter} 与当前证据重算 ${g.letter} 不一致`);
      if (Number(p.grade.gapCount) !== g.gapCount || Number(p.grade.warningCount) !== g.warningCount)
        issues.push(
          `${asin}：落盘 gapCount/warningCount=${p.grade.gapCount}/${p.grade.warningCount} 与重算 ${g.gapCount}/${g.warningCount} 不一致`,
        );
      if (codesOf(p.grade).join('|') !== codesOf(g).join('|'))
        issues.push(
          `${asin}：落盘缺口代码 ${codesOf(p.grade).join(',') || '无'} 与重算 ${codesOf(g).join(',') || '无'} 不一致`,
        );
      if (p.qualification?.qualified === true && p.qualification.grade && p.qualification.grade !== p.grade.letter)
        issues.push(`${asin}：qualification.grade=${p.qualification.grade} 还留着旧等级，当前 grade=${p.grade.letter}`);
      if (p.queueReason !== undefined && p.grade.label && p.queueReason !== p.grade.label)
        issues.push(
          `${asin}：queueReason=${JSON.stringify(p.queueReason)} 与当前等级文案 ${JSON.stringify(p.grade.label)} 不一致`,
        );
    }

    // 2026-12-24 自动专利深审四选一自检（旧轮没有 patentDeepReview 字段时不查，向后兼容）：
    // 落盘结论必须等于按当前证据重算的结论；还有未排除的在权弱相关/未闭合权利要求时绝不能写「可推进」。
    if (p.patentDeepReview?.conclusion?.code) {
      const rec = patentDeepConclusionOf(p);
      if (p.patentDeepReview.conclusion.code !== rec.code)
        issues.push(`${asin}：专利四选一结论 ${p.patentDeepReview.conclusion.code} 与当前证据重算 ${rec.code} 不一致`);
      if (p.patentDeepReview.conclusion.code === 'proceed') {
        const openWeak = Number(p.patentWeakHits) > 0;
        const openUtil = p.patentUtilityPending === true;
        const blockedPatent = p.patentConfirmedBlocking === true || p.patentStatus === 'paused';
        if (openWeak || openUtil || blockedPatent)
          issues.push(`${asin}：仍有未排除的在权专利疑点（weak=${p.patentWeakHits ?? 0}），四选一却写「可推进」`);
      }
      // 交叉检查：已过资格入池的候选不得挂「放弃（避开）」；因专利阻断淘汰的候选结论必须是「放弃」。
      const code = p.patentDeepReview.conclusion.code;
      if (code === 'abandon' && (inPicks || p.queueStatus === 'passed'))
        issues.push(`${asin}：候选已通过入池，却挂着专利「放弃（避开）」结论`);
      const blockedByPatent =
        (p.queueStatus === 'rejected' || p.decisionStatus === 'rejected') &&
        (p.patentConfirmedBlocking === true ||
          (Array.isArray(p.reasonCodes) && p.reasonCodes.includes('PATENT_CONFIRMED_BLOCKING')));
      if (blockedByPatent && code !== 'abandon')
        issues.push(`${asin}：因确认专利阻断淘汰（PATENT_CONFIRMED_BLOCKING），四选一却写 ${code}`);
    }
  };
  for (const p of picks) {
    const asin = String(p?.asin ?? '?');
    const taboo = sellerTabooReasons(p?.title);
    if (taboo.length) issues.push(`${asin}：标题命中卖家硬禁词「${taboo.join('、')}」，却还在最终候选里`);
    checkRow(p, true);
  }
  // candidates 里有同 ASIN 的落盘副本，也要查，否则 picks 改对了、candidates.jsonl 仍可能带旧等级。
  for (const c of candidates) checkRow(c);
  for (const c of [...picks, ...candidates]) {
    if (c?.queueStatus !== 'rejected' && c?.decisionStatus !== 'rejected') continue;
    const asin = String(c?.asin ?? '?');
    if (c.grade?.letter) issues.push(`${asin}：已淘汰却还留着 ${c.grade.letter} 级候选等级`);
    if (c.qualification?.qualified === true) issues.push(`${asin}：已淘汰却还留着 qualification.qualified=true`);
  }

  // 队列 outcome 里给最终候选留的“通过”理由也不能写旧等级。
  const byAsin = new Map(picks.map((p) => [String(p.asin), p]));
  for (const b of Array.isArray(result.queue?.batches) ? result.queue.batches : []) {
    for (const o of Array.isArray(b?.outcomes) ? b.outcomes : []) {
      const p = byAsin.get(String(o?.asin));
      if (!p || o.status !== 'passed' || !p.grade?.label) continue;
      if (o.reason !== p.grade.label)
        issues.push(
          `${o.asin}：queue.batches outcome.reason=${JSON.stringify(o.reason)} 与当前等级 ${JSON.stringify(p.grade.label)} 不一致`,
        );
    }
  }
  return [...new Set(issues)];
}

/** 从 `<runDir>/blueocean.json` 读；缺文件抛错，由调用方处理。 */
export function blueoceanContradictionIssues(runDir) {
  const j = JSON.parse(readFileSync(join(String(runDir), 'blueocean.json'), 'utf8'));
  return findBlueoceanContradictions(j);
}
