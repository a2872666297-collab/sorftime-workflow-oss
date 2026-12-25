// run-report-meta.mjs — 选品运行报告 meta 元数据组装（从 run-report.mjs 拆出，行为不变）
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {usdOf} from '../../../economics/config.mjs';
import * as LIFECYCLE_RULES from '../../../knowledge/lifecycle-rules.mjs';
import {shanghaiDay} from '../../shared.mjs';

export function buildFlowReportMeta(ctx) {
  const {
    adCvrBlind,
    adCvrStats,
    adapter,
    allMarkets,
    caps,
    cats,
    day,
    directions,
    flopDays,
    flopSkipped,
    historySeeded,
    meta,
    nodeTopupOn,
    now,
    pageStartOverride,
    platformName,
    seed,
    settings,
    sourceLabel,
    trendCheckedCount,
    trendMode,
    useLocal,
    usedDirections,
    zeroStreakStopped,
  } = ctx;
  return {
    label: 'select',
    preset: settings.preset ?? null,
    platform: adapter.platform,
    platformName,
    title: `蓝海选品（${platformName}）`,
    // 2026-12-01：一页结论版以前拿不到币种、写死美元，越南/泰国站的 VND/THB 会被印成 $。
    // 币种是报告"这些数字是什么单位"的唯一出处，必须随报告一起落盘。
    currency: adapter.currency ?? null,
    labels: adapter.labels,
    boardNote: adapter.boardNote,
    rankNote: adapter.rankNote,
    sourceLabel,
    // 品来源（2026-12-03）：有隐赚的站点只认隐赚榜；没有的走该平台畅销/热销榜。报告首屏必须说清，不许混。
    productSource: settings.source === 'index' ? 'index' : 'sales',
    // 隐赚路线的品只从隐赚榜来，货不够时接着翻页（每个词最多 --index-max-pages 页）；显式开了按节点精准捞品（非隐赚货源）首屏照实写
    productSourceLabel:
      settings.source === 'index'
        ? `隐赚榜（低评高销，${adapter.site}；货不够时接着翻页，每个词最多 ${Math.max(1, Math.trunc(Number(settings.indexMaxPages ?? 10)) || 1)} 页）${nodeTopupOn ? ' + 类目精准捞品（按节点、价格、销量、评论上限、FBA 在服务端筛）' : ''}`
        : `畅销榜（${adapter.site}）`,
    // 这一轮隐赚榜接着翻了几页、给类目补了多少条货（按类目累计）
    indexPaging: {
      maxPages: Math.max(1, Math.trunc(Number(settings.indexMaxPages ?? 10)) || 1),
      pages: allMarkets.reduce((s, m) => s + (m.indexPaging?.pages ?? 0), 0),
      added: allMarkets.reduce((s, m) => s + (m.indexPaging?.added ?? 0), 0),
      markets: allMarkets.filter((m) => (m.indexPaging?.pages ?? 0) > 0).length,
    },
    // 本地模型给详情候选排先后的用量（按类目累计；没开本地模型时 calls 为 0）
    localRank: {
      used: Boolean(useLocal),
      markets: allMarkets.filter((m) => m.localRank?.ok).length,
      calls: allMarkets.reduce((s, m) => s + (m.localRank?.calls ?? 0), 0),
      failed: allMarkets.reduce((s, m) => s + (m.localRank?.failed ?? 0), 0),
      ranked: allMarkets.reduce((s, m) => s + (m.localRank?.ranked ?? 0), 0),
    },
    // 中国卖家常识闸（2026-12-06）：本地模型按标题判"中国卖家做不做"的用量与结论（按类目累计；没开时 calls 为 0）
    sellerSense: {
      used: Boolean(useLocal) && settings.sellerSense !== false,
      markets: allMarkets.filter((m) => m.sense?.judged).length,
      calls: allMarkets.reduce((s, m) => s + (m.sense?.calls ?? 0), 0),
      failed: allMarkets.reduce((s, m) => s + (m.sense?.failed ?? 0), 0),
      judged: allMarkets.reduce((s, m) => s + (m.sense?.judged ?? 0), 0),
      pass: allMarkets.reduce((s, m) => s + (m.sense?.pass ?? 0), 0),
      veto: allMarkets.reduce((s, m) => s + (m.sense?.veto ?? 0), 0),
      check: allMarkets.reduce((s, m) => s + (m.sense?.check ?? 0), 0),
    },
    trendCheck: {
      mode: trendMode,
      max: Math.max(0, Math.trunc(Number(settings.trendMax ?? 3)) || 0),
      paid: trendCheckedCount.paid,
      cached: trendCheckedCount.cached,
      skipped: trendCheckedCount.skipped,
    },
    // 老出货类目回锅（2026-12-04）：这轮有几个类目是直接从战绩表放进池子的（不是方向词撞回来的），一页结论分开说
    historySeeded: {
      max: Math.max(0, Math.trunc(Number(settings.fromHistory ?? 0)) || 0),
      taken: historySeeded.length,
      names: historySeeded.map((x) => x.rec.name),
    },
    // 刚扫过又没出货、这一轮跳过的类目（--flop-skip）：报告里说清是跳过了
    flopSkipped: {days: flopDays, count: flopSkipped.length, names: flopSkipped},
    sourceNote: caps.opportunityBoard ? (adapter.sourceNote ?? '') : '畅销榜按月销降序；门槛高低靠品级判据筛。',
    flowNote: settings.indexOnly
      ? `方向词捞隐赚品 → 品按子类目归堆 → 类目接口验类目 → ${nodeTopupOn ? '隐赚榜的品（不够接着翻页）+ 按节点精准捞品' : '隐赚榜的品（不够接着翻页）'} → 本地模型排候选先后 → 中国卖家常识闸 → 逐个查详情 → 可做/待核/不做 → 一类只留一个`
      : caps.opportunityBoard
        ? '选细分类目 → 定该市场的词 → 两路拉品（机会榜 + 畅销榜）→ 合并去重 → 可做/待核/不做 → 验证 → 深挖'
        : '选细分类目 → 拉畅销榜 → 合并去重 → 可做/待核/不做 → 深挖',
    day: shanghaiDay(now),
    site: adapter.site,
    // 非美元站：报告与一页结论要能说出"按哪天的哪条汇率折的"（2026-12-11 起只认实时汇率）
    fx:
      adapter.currency && adapter.currency !== 'USD'
        ? {...usdOf(1, adapter.currency), currency: adapter.currency}
        : null,
    selfcheck: Boolean(meta.selfcheck),
    note: meta.note ?? null,
    startedAt: meta.startedAt ?? null,
    finishedAt: new Date().toISOString(),
    settings,
    seed,
    directions: settings.directions,
    directionsUsed: directions,
    directionSample: settings.directionSample ?? null,
    salesPageStartOverride: pageStartOverride,
    salesPageCounts: allMarkets.map((m) => ({
      name: m.rec.name,
      pageStart: m.sales?.pageStart ?? null,
      pageCount: m.sales?.pageCount ?? null,
    })),
    ledgerFile: settings.ledgerFile ?? null,
    historyFile: settings.historyFile ?? null,
    categories: {
      total: cats.total,
      stoppedBy: cats.stoppedBy,
      blacklisted: cats.skipped.length,
      loose: cats.loose.length,
      rescued: cats.rescued.length,
      failed: cats.failed.length,
      topNodesUsed: cats.topNodesUsed ?? [],
      broadPages: cats.broadPages ?? 0,
      directionsUsed: [...usedDirections],
    },
    // 畅销榜是"按页翻"（paged）还是"一次回全部"（single，Walmart Top100）
    salesPaging: adapter.salesPaging ?? 'paged',
    callsUsed: budgetStats().calls,
    callsFailed: budgetStats().failed,
    // 止损停扫（2026-12-03 夜）：连续多个类目没出货、主动停了 → {streak, scanned, yielding, limit}；正常跑完是 null
    scanStop: zeroStreakStopped,
    // 广告费闸在本站判不判得了（2026-12-03 夜）：{total, withCvr, gate, blind}。blind=true 表示本轮所有主词都没拿到转化率
    adCvr: {...adCvrStats, gate: settings.adGate === 'off' ? 'off' : 'required', blind: adCvrBlind()},
    creditBefore: meta.creditBefore ?? null,
    creditAfter: meta.creditAfter ?? null,
    // 深挖开没开（2026-12-02）：数据自检要据此区分"我们没去取"和"接口没给"
    deep: Number(settings.deep) || 0,
    // 运营循环规则版本（2026-11-30）：报告口径要能追到规则是哪一版
    ops: {rulesVersion: LIFECYCLE_RULES.LIFECYCLE_VERSION, rulesAsOf: LIFECYCLE_RULES.LIFECYCLE_AS_OF, today: day},
  };
}
