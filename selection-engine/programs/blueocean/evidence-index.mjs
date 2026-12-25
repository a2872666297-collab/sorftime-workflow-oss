// evidence-index.mjs — 阶段 4：按 ASIN 的候选证据索引 + 跨轮差异对比（纯函数）
//
// 索引不代替原始回包；它把候选这一轮的来源、账、货源、竞争、需求、专利、排序和快照位置
// 串成可检索的一条，方便复查。原始调用仍看 call-ledger 与 demo_raw/。

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 月销来源投影（2026-12-17）：多子体候选的月销来自代表子体，不是父体合计；索引里写清来源和父/子判定依据。 */
const salesChildSummary = (s) => {
  if (!s || typeof s !== 'object') return null;
  return {
    asin: s.asin ?? null,
    property: s.property ?? null,
    monthlySales: num(s.monthlySales),
    caliberLabel: s.caliberLabel ?? null,
    zeroDemand: Boolean(s.zeroDemand),
    parentCheck: s.parentCheck ?? null,
  };
};

export function buildEvidenceIndex({runId = null, generatedAt = null, candidates = []} = {}) {
  const entries = (Array.isArray(candidates) ? candidates : []).map((c, index) => {
    const account = c?.account ?? null;
    const quote = account?.quote ?? null;
    const ad = c?.adBill ?? null;
    return {
      asin: String(c?.asin ?? ''),
      title: c?.title ?? null,
      market: c?.market ?? null,
      decision: {
        status: c?.decisionStatus ?? null,
        flow: c?.flowStatus ?? null,
        reasonCodes: Array.isArray(c?.reasonCodes) ? c.reasonCodes : [],
        legacyQueueStatus: c?.queueStatus ?? null,
        adValidation: c?.adValidation ?? null,
      },
      source: {
        direction: c?.direction ?? null,
        exploration: c?.exploration ?? null,
        originalRank: c?.originalRank ?? null,
      },
      marketData: {
        price: num(c?.price),
        sales: num(c?.sales),
        salesFrom: c?.salesFrom ?? null,
        salesChild: salesChildSummary(c?.salesChild),
        reviews: num(c?.reviews),
        star: num(c?.star),
        ageMonths: num(c?.ageMonths),
        trendYoy: num(c?.trendYoy),
        seasonRatio: num(c?.seasonRatio),
      },
      competition: {
        sameGoods: c?.sameGoods ?? null,
        softWarnings: Array.isArray(c?.softWarnings) ? c.softWarnings : [],
        adBill: ad
          ? {
              level: ad.level ?? null,
              reasons: ad.reasons ?? [],
              blendedCostPerAdOrder: num(ad.blendedCostPerAdOrder),
              adWordSharePct: num(ad.adWordSharePct),
              tacosPct: num(ad.tacosPct),
            }
          : null,
      },
      demand: c?.demand ?? null,
      supply: account
        ? {
            sourceFound: Boolean(account.sourceFound),
            complete: Boolean(account.complete),
            quote: quote
              ? {
                  id: quote.id ?? null,
                  url: quote.url ?? null,
                  title: quote.title ?? null,
                  cny: num(quote.cny),
                  moq: num(quote.moq),
                  stock: num(quote.stock),
                  stockSentinel: Boolean(quote.stockSentinel),
                  priceBasis: quote.priceBasis ?? null,
                  matchReason: quote.matchReason ?? null,
                }
              : null,
            supplyGaps: account.supplyGaps ?? [],
          }
        : null,
      cost: account
        ? {
            grossProfit: num(account.grossProfit),
            grossMarginPct: num(account.grossMarginPct),
            breakEvenAcosPct: num(account.breakEvenAcosPct),
            adCostPerOrder: num(account.adCostPerOrder),
            netAfterAd: num(account.netAfterAd),
            totalCost: num(account.totalCost),
            failureCodes: account.failureCodes ?? [],
            missingCodes: account.missingCodes ?? [],
          }
        : null,
      budget: c?.commercialBudget ?? null,
      patent: {
        status: c?.patentStatus ?? null,
        hits: c?.patentHits ?? null,
        image: c?.patentImage ?? null,
      },
      ranking: {
        referenceRank: c?.referenceRank ?? null,
        reason: c?.rankingReason ?? null,
        weightRank: c?.weightRank ?? null,
      },
      entryPath: c?.entryPath ?? null,
      refs: {
        candidateSnapshot: `blueocean.json#/candidates/${index}`,
        runId,
        generatedAt,
        callLedger: 'out/audit/call-ledger.jsonl',
        rawLogs: 'demo_raw/<日期>/（按 runId 与调用时间查）',
        patentLedger: `out/patent-evidence/${c?.asin ?? 'unknown'}/ledger.jsonl`,
      },
    };
  });
  return {
    schema: 1,
    runId,
    generatedAt,
    sources: {
      callLedger: 'out/audit/call-ledger.jsonl',
      rawLogs: 'demo_raw/<日期>/（按 runId 与调用时间查）',
      candidateSnapshot: 'blueocean.json',
    },
    entries,
  };
}

function change(field, label, before, after) {
  if (Object.is(before, after)) return null;
  let direction = 'changed';
  if (typeof before === 'number' && typeof after === 'number') {
    direction = after > before ? 'up' : after < before ? 'down' : 'flat';
  }
  return {field, label, before, after, direction};
}

/** 对比两轮证据索引的同一 ASIN；只报发生变化的字段，不替人解释成好坏。 */
export function compareEvidenceIndexes(beforeIndex = {}, afterIndex = {}) {
  const afterByAsin = new Map((afterIndex.entries ?? []).map((e) => [String(e.asin), e]));
  const rows = [];
  for (const a of beforeIndex.entries ?? []) {
    const b = afterByAsin.get(String(a.asin));
    if (!b) {
      rows.push({asin: a.asin, changes: [{field: 'missingAfter', label: '下一轮没出现', direction: 'changed'}]});
      continue;
    }
    const changes = [
      change('decisionStatus', '决策结果', a.decision?.status ?? null, b.decision?.status ?? null),
      change('price', '售价', a.marketData?.price ?? null, b.marketData?.price ?? null),
      change('sales', '月销', a.marketData?.sales ?? null, b.marketData?.sales ?? null),
      change('reviews', '评论数', a.marketData?.reviews ?? null, b.marketData?.reviews ?? null),
      change('trendYoy', '类目同比', a.marketData?.trendYoy ?? null, b.marketData?.trendYoy ?? null),
      change(
        'searchLatest',
        '主词月搜',
        a.demand?.searchTrend?.latestValue ?? null,
        b.demand?.searchTrend?.latestValue ?? null,
      ),
      change(
        'topKeywordSharePct',
        '首位词权重',
        a.demand?.topKeywordSharePct ?? null,
        b.demand?.topKeywordSharePct ?? null,
      ),
      change('quoteCny', '1688 报价', a.supply?.quote?.cny ?? null, b.supply?.quote?.cny ?? null),
      change('stock', '1688 库存', a.supply?.quote?.stock ?? null, b.supply?.quote?.stock ?? null),
      change('grossMarginPct', '毛利率', a.cost?.grossMarginPct ?? null, b.cost?.grossMarginPct ?? null),
      change('netAfterAd', '扣广告后', a.cost?.netAfterAd ?? null, b.cost?.netAfterAd ?? null),
      change('adCostPerOrder', '每单广告', a.cost?.adCostPerOrder ?? null, b.cost?.adCostPerOrder ?? null),
      change(
        'adTacosPct',
        '广告 TACOS',
        a.competition?.adBill?.tacosPct ?? null,
        b.competition?.adBill?.tacosPct ?? null,
      ),
      change('patentStatus', '专利状态', a.patent?.status ?? null, b.patent?.status ?? null),
      change('entryPath', '进入路径', a.entryPath?.primary?.route ?? null, b.entryPath?.primary?.route ?? null),
    ].filter(Boolean);
    rows.push({asin: a.asin, title: b.title ?? a.title ?? null, changes});
  }
  return {
    beforeRunId: beforeIndex.runId ?? null,
    afterRunId: afterIndex.runId ?? null,
    rows,
    changed: rows.reduce((n, r) => n + r.changes.length, 0),
  };
}
