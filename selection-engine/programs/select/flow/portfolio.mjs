// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：portfolio.mjs
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {BudgetExceeded, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {localStats} from '../../../platforms/core/local.mjs';
import {
  activeProducts,
  appendLedger,
  ledgerIndex,
  normalizeStage,
  readLedger,
  stageCounts,
} from '../selected-ledger.mjs';
import {planAction} from '../lifecycle.mjs';
import {ledgerSignals} from '../signals.mjs';
import * as LIFECYCLE_RULES from '../../../knowledge/lifecycle-rules.mjs';
import {renderMd} from '../report.mjs';
import {shanghaiDay, writeJson} from '../../shared.mjs';
import {trendSummary} from './stage-economics.mjs';
import {numOrNull} from './capital.mjs';
import {summarizeOps} from './call-budget.mjs';

/**
 * 组合视图（--portfolio，2026-11-30）：**只读台账 + 当前走势，不重新选品**。
 *
 * 职责：选品回答"这轮进什么"，组合视图回答"手上这批现在该怎么办"。
 * 台账里每个品按最新一行的 stage 取，已清退的不进组合；走势现取（adapter.getTrend），
 * 取不到的标"缺数据，未判"——不拿上一轮的判定反推这一轮的动作。
 *
 * 额度行为：单次 getTrend 失败只记 note 继续下一个；BudgetExceeded 之后不再取走势（立即停调用），
 * 但剩下的品照样进清单（每行记"调用上限"），不许静默丢品。
 *
 * @param {string} outDir
 * @param {{now: Date, log?: Function, settings: object, adapter: object, platformName?: string, meta?: object}} p
 */
export async function runPortfolio(outDir, {now, settings, adapter, platformName = adapter.platform, meta = {}}) {
  const day = shanghaiDay(now);
  if (!settings.ledgerFile) {
    throw new Error(
      '组合视图（--portfolio）需要台账文件：没有台账就没有组合可看。用 --ledger=<路径> 指定，或先跑一次选品生成台账。',
    );
  }
  const {entries, bad} = readLedger(settings.ledgerFile);
  if (!entries.length) {
    throw new Error(
      `组合视图：台账 ${settings.ledgerFile} 里没有任何品${bad ? `（另有 ${bad} 行解析不了）` : ''}——先跑一次选品，再开组合视图。`,
    );
  }
  const limit = Number.isInteger(settings.portfolioLimit) && settings.portfolioLimit > 0 ? settings.portfolioLimit : 50;
  const active = activeProducts(entries).slice(0, limit);
  const index = ledgerIndex(entries);
  const rules = LIFECYCLE_RULES;

  const portfolio = [];
  let trendCalls = 0;
  let stoppedBy = null;
  for (const entry of active) {
    const id = String(entry.id);
    const first = index.get(id.toUpperCase()) ?? null;
    let trend = null;
    let note = null;
    if (typeof adapter.getTrend !== 'function') {
      note = '这个平台没有走势接口：走势缺，按缺数据算';
    } else if (stoppedBy) {
      note = '调用上限：走势没取到，按缺数据算';
    } else {
      try {
        trend = trendSummary(await adapter.getTrend(id), now);
        trendCalls += 1;
      } catch (err) {
        if (err instanceof BudgetExceeded) {
          stoppedBy = '调用上限';
          note = '调用上限：走势没取到，按缺数据算';
        } else {
          note = `走势取数失败：${String(err?.message ?? err).slice(0, 120)}`;
        }
      }
    }

    const signals = ledgerSignals(entry, {today: day, firstDay: first?.firstDay ?? null, trend});
    // 组合视图直接按台账最新状态算：它看到的就是"上一轮判过的状态"，不再做候选折算
    // （选品轮不会再把 trial/scale 写进台账，写进来的只可能是组合视图自己的决定）。
    const plan = planAction({entry, signals: signals.values, rules, today: day});
    // 组合视图里"上新"只给今天第一次出现的品：台账里躺了几周的候选不叫新，叫还没试销。
    const firstDay = String(entry.firstDay ?? entry.day ?? '');
    const action =
      plan.action.kind === 'new' && firstDay !== day
        ? {kind: 'hold', reason: `候选还没试销（首次入选 ${firstDay || '待核'}）`}
        : plan.action;
    const fields = {
      stage: plan.stage,
      layer: plan.layer,
      action,
      exitRules: plan.exitRules,
      validUntil: plan.validUntil,
      nextReview: plan.nextReview,
    };
    // 资金占用用台账里存的摘要（上一轮选品算的），没有成本记录就是 null，写"待核"不补 0
    const capital = entry.capital && typeof entry.capital === 'object' ? entry.capital : null;
    portfolio.push({
      id,
      title: entry.title ?? null,
      stage: fields.stage,
      layer: fields.layer ?? entry.layer ?? null,
      action: fields.action,
      exitRules: fields.exitRules ?? null,
      nextReview: fields.nextReview ?? null,
      validUntil: fields.validUntil ?? null,
      cashRequiredUsd: numOrNull(capital?.cashRequiredUsd),
      note,
    });
  }

  // 状态变化靠新行表达（契约 docs/ops-loop-contract.md）：只回写"已定的事"——清退与加注。
  // 观察/持有只是这一轮的判断，不是状态变化；每轮都写会把台账变成流水账，下一轮也读不出重点。
  const byId = new Map(active.map((e) => [String(e.id).toUpperCase(), e]));
  const updates = [];
  for (const p of portfolio) {
    const kind = p.action?.kind;
    if (kind !== 'cut' && kind !== 'scale') continue;
    const entry = byId.get(String(p.id).toUpperCase());
    if (!entry) continue;
    if (normalizeStage(entry.stage) === p.stage && (entry.action?.kind ?? null) === kind) continue;
    updates.push({
      ...entry,
      day,
      runId: `${day}-portfolio`,
      source: 'portfolio',
      stage: p.stage,
      layer: p.layer ?? entry.layer ?? null,
      action: p.action,
      nextReview: p.nextReview ?? null,
      validUntil: p.validUntil ?? null,
      note: p.note ?? entry.note ?? null,
    });
  }
  const ledgerWritten = updates.length ? appendLedger(settings.ledgerFile, updates) : 0;

  const limitations = [
    `组合视图：本轮只读台账（${settings.ledgerFile}），不重新选品、不拉榜、不做入围复检。在组合里的品 ${active.length} 个（最多取 ${limit} 个；已写"清退"的不算）。`,
    ledgerWritten
      ? `本轮有 ${ledgerWritten} 个品被判清退/加注，已按"追加写"回写台账（下一轮按新状态算）。`
      : '本轮没有品被判清退或加注，台账不追加（观察/持有不当作状态变化）。',
    `走势用${typeof adapter.getTrend === 'function' ? '当前接口' : '（这个平台没有接口）'}现取 ${trendCalls} 次${stoppedBy ? `，${stoppedBy}之后不再取` : ''}；取不到的品标"缺数据，未判"——不拿上一轮判定反推这一轮动作。`,
    '首单资金占用来自台账里存的上轮测算（cashRequiredUsd）；台账里没有成本记录的品写 null（待核），不是 0。要补成本，重跑一次带深挖的选品。',
    '分层 / 清退 / 加注规则来自 knowledge/lifecycle-rules.mjs（每条带来源与置信度）；退出线缺数据的品降级为观察，不砍——宁可漏砍，不可误砍。',
    '组合视图不跑本地模型、不重新判品；要重新选品请去掉 --portfolio。',
  ];

  const report = {
    meta: {
      label: 'select',
      preset: settings.preset ?? null,
      platform: adapter.platform,
      platformName,
      title: `运营组合（${platformName}）`,
      currency: adapter.currency ?? null,
      labels: adapter.labels,
      boardNote: adapter.boardNote ?? '组合视图：不拉榜，名次口径不适用。',
      rankNote: adapter.rankNote ?? '',
      sourceLabel: '台账（只读）',
      sourceNote: '组合视图只读台账，不重新选品；走势用 adapter.getTrend 现取。',
      flowNote: '组合视图：读台账 → 取走势 → 算动作 → 按层复检（不重新选品）',
      day,
      site: adapter.site,
      selfcheck: false,
      note: '本轮只读台账，不选品',
      startedAt: meta.startedAt ?? null,
      finishedAt: new Date().toISOString(),
      settings,
      seed: settings.seed ?? null,
      directions: [],
      directionsUsed: [],
      salesPageStartOverride: null,
      salesPageCounts: [],
      ledgerFile: settings.ledgerFile,
      historyFile: settings.historyFile ?? null,
      categories: {total: 0, stoppedBy: null, blacklisted: 0, loose: 0, rescued: 0, failed: 0},
      salesPaging: adapter.salesPaging ?? 'paged',
      callsUsed: budgetStats().calls,
      callsFailed: budgetStats().failed,
      creditBefore: meta.creditBefore ?? null,
      creditAfter: meta.creditAfter ?? null,
      portfolio: true,
      ledgerWritten,
      stageCounts: stageCounts([...entries, ...updates]),
      ops: {rulesVersion: LIFECYCLE_RULES.LIFECYCLE_VERSION, rulesAsOf: LIFECYCLE_RULES.LIFECYCLE_AS_OF, today: day},
    },
    summary: {
      markets: 0,
      candidateMarkets: 0,
      rows: 0,
      byVerdict: {可做: 0, 待核: 0, 不做: 0},
      unseen: 0,
      fromBestSellers: 0,
      fromOpportunityBoard: 0,
      afterDeep: {},
      ops: summarizeOps(portfolio),
    },
    picklist: [],
    markets: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    candidates: [],
    finalists: [],
    portfolio,
    local: {used: false, reason: '组合视图不跑本地模型', stats: localStats()},
    limitations,
  };
  writeJson(join(outDir, 'select.json'), report);
  writeFileSync(join(outDir, 'select.md'), renderMd(report) + '\n');
  return report;
}
