// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：finishPicklist
import {pickFirst, pickNearMisses} from '../rules.mjs';
import {appendLedger} from '../selected-ledger.mjs';
import {INDEX_PRICE_SIGNAL} from '../physical-prior.mjs';
import * as LIFECYCLE_RULES from '../../../knowledge/lifecycle-rules.mjs';
import {briefProduct} from '../report.mjs';
import {shanghaiDay} from '../../shared.mjs';
import {summarizeOps} from './call-budget.mjs';
import {capitalSummary, numOrNull} from './capital.mjs';

export async function finishPicklist(ctx) {
  const {
    adCvrBlind,
    adCvrStats,
    adapter,
    allMarkets,
    calcTargetCost,
    candidateById,
    candidates,
    cats,
    day,
    limitations,
    nameCount,
    now,
    physKey,
    physPrior,
    picklist,
    priceTierOf,
    priorLearned,
    productNarrow,
    seed,
    settings,
    wantN,
    zeroStreakStopped,
  } = ctx;

  // "积分少就先看这一个"：程序替卖家定一个，写明为什么是它，其余按同一条规矩当备胎
  const hitCeiling = Boolean(cats.stoppedBy === '调用上限' || allMarkets.some((m) => m.stoppedBy === '调用上限'));
  const pick = pickFirst(picklist, {deepRan: candidates.length > 0, partial: hitCeiling});

  // 最接近的候选（2026-12-02）：不踩真红线、只差 1–2 条自定硬线的品，按短板最少 + 倒推拿货天花板端上桌，
  // 防止十道硬线连乘后整轮交白卷，让卖家自己决定哪条自定线可以松。
  const pickedIdSet = new Set(picklist.map((p) => String(p.id ?? '').toUpperCase()));
  const nearTarget = Math.max(10, wantN ?? 10);
  const nearPool = [];
  for (const m of allMarkets) {
    if (String(m.market?.status ?? '').startsWith('排除') || m.market?.status === '禁区待确认') continue;
    const marketLabel = nameCount.get(m.rec.name) > 1 ? `${m.rec.name}（node ${m.rec.id}）` : m.rec.name;
    for (const x of m.flagged ?? []) {
      if (x.verdict !== '不做') continue;
      nearPool.push({...x, _market: m, _marketLabel: marketLabel});
    }
  }
  const nearMisses = pickNearMisses(nearPool, {
    count: nearTarget,
    maxPerType: settings.maxPerType ?? 3,
    // "只差一点"不许是"只差钱多"：售价超过预设上限一半以上的、超 2kg、最长边超 50cm 的都不进
    maxPrice:
      productNarrow.priceMax !== null && productNarrow.priceMax !== undefined ? productNarrow.priceMax * 1.5 : 50,
    excludeIds: pickedIdSet,
  }).map((x) => {
    const m = x._market;
    return {
      ...briefProduct(x),
      market: x._marketLabel,
      nodeId: String(m.market?.nodeId ?? m.rec.id ?? ''),
      mainKeyword: m.verify?.main ?? null,
      cpc: m.verify?.keywordRec?.keywords?.cpc ?? m.adGate?.cpc ?? null,
      targetCost: calcTargetCost(x, m),
    };
  });
  // 本周动作汇总（2026-11-30）：报告"本轮结论"三个数直接取这里，页面不再自己数
  const opsSummary = summarizeOps(picklist);
  if (opsSummary.validUntil) {
    limitations.push(
      `结论有效期：${opsSummary.validUntil}（跑批日 ${day} + 规则保质期 ${LIFECYCLE_RULES.SHELF_LIFE?.days ?? '待核'} 天）；过期必须复核后再引用，不同品取各自最早的那个。`,
    );
  } else {
    limitations.push('结论有效期：待核（规则没给保质期天数）。');
  }
  // 记台账：下一轮这些品排到后面，保证每轮不重样；同一轮重跑也不会算"新"。
  // 运营循环（2026-11-30）：多写 stage / layer / action，外加资金摘要（price / unitCost / qty / capital），
  // 给下一轮 --portfolio 复算首单占用用；不存整份 econ。老字段一个不少。
  if (settings.ledgerFile) {
    appendLedger(
      settings.ledgerFile,
      picklist.map((x) => {
        const cand = candidateById.get(String(x.id ?? '').toUpperCase()) ?? null;
        return {
          day: shanghaiDay(now),
          runId: `${shanghaiDay(now)}-${seed}`,
          seed,
          id: x.id,
          platform: adapter.platform,
          title: String(x.title ?? '').slice(0, 120),
          market: x.market,
          nodeId: x.nodeId,
          verdict: x.verdict,
          stage: x.stage ?? null,
          layer: x.layer ?? null,
          action: x.action ? {kind: x.action.kind ?? null, reason: x.action.reason ?? null} : null,
          // 现状快照（2026-11-30）：组合视图要判清退/加注，不能只有成本没有评分与销量。
          // 这些是"上一轮看到的数"，不是实时值；实时走势由 --portfolio 现取。
          star: numOrNull(x.star),
          salesMonthly: numOrNull(x.salesMonthly),
          ageMonths: numOrNull(x.ageMonths),
          returnRate: numOrNull(x.returnRate),
          adShare: numOrNull(x.adShare),
          // 资金摘要：成本只有深挖算过才有；没深挖就 null，下一轮 --portfolio 写"待核"，不补 0。
          // 单位要在台账里自解释：unitCost 是**整包价**，qty 是散件数，整包数与每包件数分开记，
          // 否则下一轮拿 unitCost × qty 复算会静默放大 itemsPerPackage 倍（2026-11-30 与 capital-cycle 对齐时发现）。
          price: numOrNull(x.price),
          unitCost: numOrNull(cand?.econ?.landedCost),
          qty: Number.isInteger(settings.qty) ? settings.qty : null,
          itemsPerPackage: numOrNull(cand?.itemsPerPackage),
          packages: numOrNull(cand?.packagesWanted),
          capital: capitalSummary(x.capital),
        };
      }),
    );
  }

  if (zeroStreakStopped) {
    limitations.push(
      `本轮止损停扫：连续 ${zeroStreakStopped.streak} 个类目没出货（已扫 ${zeroStreakStopped.scanned} 个，${zeroStreakStopped.yielding} 个出了可做品），后面的类目没扫。` +
        '这是这批词 / 类目不行，不是"没有机会"；换词或隔天再跑，别拿这一轮当定论。',
    );
  }
  if (physPrior) {
    const siteStats = physPrior.sites?.[physKey];
    limitations.push(
      '类目先后、方向词先后、详情候选的先后用到了"实测形态通过率表"（我们自己的排序口径，不是平台规则）：只影响先后，不改任何判定；' +
        (siteStats?.base?.probed
          ? `本站点表里累计 ${siteStats.base.probed} 条详情、过重量运费线的 ${siteStats.base.passed} 条，本轮又学进 ${priorLearned} 条。`
          : '本站点表里还没有数，这一轮各处按老行为排。'),
    );
  }
  if (priceTierOf) {
    limitations.push(
      `类目先后还用到了发现层的售价构成（自定线，只在美国站验证过）：隐赚榜里售价低于 $${INDEX_PRICE_SIGNAL.cheapBelowUsd} 的品占比不到 ${Math.round(
        INDEX_PRICE_SIGNAL.demoteBelow * 100,
      )}% 的类目多半是大件，排到最后再扫；只排先后，不删类目、不改判定。`,
    );
  }
  if (settings.adGate === 'off') {
    limitations.push(
      '本轮用 --ad-gate=off 关掉了"广告费占售价比必须能算"这条线：算不出来的品不再压成待核。这是自定线，可做的品没有核过广告费，下单前要自己补核。',
    );
  } else if (adCvrBlind()) {
    limitations.push(
      `本站关键词接口不返回转化率（本轮查了 ${adCvrStats.total} 个类目主词，转化率全是 0 或缺）：广告费占售价这条线全站判不了，` +
        '所有品最多到"待核"，原因都是"广告费占售价比算不出"——不是这个站点没有机会，是这条线在这里没法判。要绕过用 --ad-gate=off（自定线）。',
    );
  }
  return {nearMisses, opsSummary, pick};
}
