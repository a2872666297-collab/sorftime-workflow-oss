// closure-report.mjs — 报告首页「质量与完整度卡 + 源头方向形态覆盖」渲染（纯函数，只读 result/ctx 派生字段）
import {directionClusterSummary} from './direction-diversity.mjs';

function completionOf(j = {}) {
  if (j.completion) return j.completion;
  // 兼容旧轮 blueocean.json：没有 completion 字段时按 queue 记录派生（不写回旧文件）
  const poolTotal = Number(j.queue?.poolSize ?? 0);
  const poolUnchecked = Number(j.queue?.counts?.unchecked ?? 0);
  const complete = poolUnchecked === 0;
  return {
    status: complete ? 'complete' : 'incomplete',
    poolTotal,
    poolChecked: Math.max(0, poolTotal - poolUnchecked),
    poolUnchecked,
    inheritedInPicks: 0,
    newInPicks: Array.isArray(j.picks) ? j.picks.length : 0,
    qualifiedTotal: Array.isArray(j.picks) ? j.picks.length : 0,
    budget: j.queue?.creditBudget ?? null,
    budgetSource: null,
    reasons: j.queue?.stop ? [j.queue.stop] : [],
    suggestedResumeBudget: null,
    resumeCommand: null,
    note: complete ? '上一轮候选池无未核项' : `上一轮候选池还有 ${poolUnchecked} 个未核项`,
  };
}

function cardLines(c, dm, closureBudget, inheritance) {
  const statusText = c.status === 'complete' ? '已完成（候选池全部核完）' : '未完成（候选池未核完）';
  const L = [
    `- **本轮状态**：${statusText}｜最终候选 ${c.qualifiedTotal ?? 0} 个（本轮新核出 ${c.newInPicks ?? 0} 个${c.inheritedInPicks ? ` + 上轮继承 ${c.inheritedInPicks} 个` : ''}）`,
    `- **候选池核查进度**：${c.poolChecked}/${c.poolTotal} 个已核完，未核完 **${c.poolUnchecked}** 个${c.reasons?.length ? `（停因：${c.reasons.join('；')}）` : ''}`,
    dm
      ? `- **源头方向形态覆盖**：${dm.total} 个方向词覆盖 **${dm.clusterCount}** 个形态簇；其中垫/盘托类 **${dm.padTrayCount} 个（${dm.padTraySharePct}%）**`
      : null,
    closureBudget
      ? `- **本轮积分预算口径**：${closureBudget.budget === 0 ? '不设积分上限' : `${closureBudget.budget} 积分`}（${
          closureBudget.source === 'auto_pool_complete'
            ? `按核完新候选池配足：前段已用约 ${closureBudget.frontSpent} + 新候选 ${closureBudget.newPoolCount} 个 × 单候选全链预算 ${closureBudget.perCandidateVerifyCredits}`
            : closureBudget.source === 'balance_cap'
              ? `按账户余额封顶（余额 ${closureBudget.balance ?? '?'} − 保留 ${closureBudget.reserve ?? '?'}）：用完自动停、不追加`
              : closureBudget.source === 'user_explicit'
                ? '你显式指定的预算上限，守卫逐次硬停不超支'
                : '你指定不设积分硬顶'
        }）`
      : null,
    inheritance?.enabled && inheritance.inheritedCount
      ? `- **跨轮继承**：承接上一轮已核完通过且过现行硬门的 ${inheritance.inheritedCount} 个品${inheritance.skipped?.length ? `；另 ${inheritance.skipped.length} 个上轮品未过继承复核未带入` : ''}`
      : inheritance?.skipReason
        ? `- **跨轮继承**：本轮未带入继承品（${inheritance.skipReason}）`
        : null,
    c.status !== 'complete' && c.resumeCommand
      ? `- **把剩余未核候选接着核完（照抄即可，不重新从零扫词/类目/入口深查）**：\`${c.resumeCommand}\`（续跑预算上限 ${c.suggestedResumeBudget} 积分；上轮已核完通过的候选直接复用不重查，上轮未核完候选按安全规矩清掉半成品重走其候选核查链）`
      : c.status !== 'complete'
        ? `- **未核完怎么办**：不要直接重跑全新一轮（会重花前段扫描积分并换样本）；加上 \`--resume-run=<本轮目录>\` 与合适 \`--credit-budget\` 接续补核`
        : null,
  ].filter(Boolean);
  return L;
}

/** 写回报告（markdown.mjs）与首报（run-report.mjs）共用的 Markdown 片段 */
export function closureCardMdLines(j = {}) {
  const dm = j.directionMix?.total !== undefined ? j.directionMix : directionClusterSummary(j.directions ?? []);
  const L = [
    '',
    '## 本轮质量与完整度（核完才报完成、源头形态如实展示）',
    '',
    ...cardLines(completionOf(j), dm, j.closureBudget ?? null, j.inheritance ?? null),
    '',
  ];
  return L;
}

export const closureAndLines = (j, next) => [...closureCardMdLines(j), ...next];

/** HTML 报告 plain 摘要段补充文案 */
export function closurePlainLines(j = {}) {
  const dm = j.directionMix?.total !== undefined ? j.directionMix : directionClusterSummary(j.directions ?? []);
  return cardLines(completionOf(j), dm, j.closureBudget ?? null, j.inheritance ?? null).map((s) =>
    s.replace(/\*\*/g, '').replace(/^- /, '').replace(/`/g, ''),
  );
}
