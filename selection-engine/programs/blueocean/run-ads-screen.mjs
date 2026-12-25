// run-ads-screen.mjs — 蓝海：广告账闸（缓存复用/查全广告账/SP 结构/扣广告硬门依据；从 blueocean.mjs 拆出，行为不变）

export function createAdsScreen(ctx) {
  const {
    SITE,
    AD_GATE_ON,
    AD_AUDIT_N,
    AD_AUDIT_CLI,
    AD_SHARE_MAX,
    AD_VALIDATION,
    log,
    findEvidence,
    collectAdBill,
    adBillVerdict,
    adBillLabel,
    guardedCall,
    recordEvidence,
    stats,
    trafficByAsin,
    isBudgetStopError: isBudgetStop,
  } = ctx;
  // 广告账（2026-12-11 用户定调，接进管线）：说"蓝海"之前，先把这个品的广告查全——
  // 点击里有几成是买来的、每单广告费多少、哪些词打一单亏一单。
  // 第二阶段起只在批次里、且只对专利 cleared 的品跑（paused/manual 不再花这笔钱）。
  const adAudit = {limit: AD_GATE_ON ? AD_AUDIT_N : 0, audited: 0, dropped: [], stopped: null};

  /** 广告账阶段：查不出或不能查 → pending；账单本身只留提醒，最终按扣广告后的硬门判 */
  async function adsScreen(p, state) {
    if (!AD_GATE_ON || AD_AUDIT_N <= 0) {
      // 广告验证不可用 ≠ 产品不合格：基础核查已经走到这里，整体保持 pending、不进入最终候选。
      p.adValidation = {
        status: 'pending',
        code: AD_VALIDATION.code,
        mode: AD_VALIDATION.mode,
        reason: AD_VALIDATION.reason,
        completed: AD_VALIDATION.completed,
        pending: AD_VALIDATION.pending,
      };
      return {status: 'manual', stage: 'ads', reason: AD_VALIDATION.reason, reasonCodes: [AD_VALIDATION.code]};
    }
    const need = ctx.canSpend('ads', state);
    if (!need.ok) return {status: 'unchecked', stage: 'ads', reason: need.reason};
    // 7 天内的广告账可复用（同品同站点）：接口偶发 0 点击会让同一款在广告闸来回漂。
    // 只复用有结论的（unknown 不复用，宁可重查）；报告里会标"缓存、非本次实测"。
    try {
      const hit = findEvidence({asin: p.asin, tool: 'ad_bill', args: {asin: p.asin, site: SITE}, freshnessDays: 7});
      if (hit.found && hit.fresh && hit.response?.level && hit.response.level !== 'unknown') {
        p.adBill = {...hit.response, cached: true, cachedAt: hit.record.at, cacheAgeDays: hit.ageDays};
        adAudit.audited += 1;
        log(`   广告账 ${p.asin}：复用 ${hit.ageDays} 天前的缓存（${p.adBill.level}，非本次实测）`);
        if (p.adBill.level === 'bad') {
          adAudit.dropped.push({asin: p.asin, title: p.title, reasons: p.adBill.reasons ?? [], numbers: p.adBill});
          p.economicsStatus = 'rejected';
          return {status: 'rejected', stage: 'ads', reason: '广告账过不去（缓存结论）'};
        }
        p.economicsStatus = 'pending';
        return {status: 'pass', stage: 'ads'};
      }
    } catch {
      /* 缓存读失败就当没有 */
    }
    try {
      const bill = await collectAdBill({
        asin: p.asin,
        price: p.price,
        site: SITE,
        pages: 2,
        maxWords: 12,
        serpWords: 2,
        trendWords: 2,
        withCli: AD_AUDIT_CLI,
        trafficRows: trafficByAsin.get(String(p.asin)) ?? null,
      });
      const v = adBillVerdict(bill.model, {price: p.price, adShareMaxPct: AD_SHARE_MAX});
      // 2026-12-11：广告点击 0 且算不出时，先查 SP 广告结构再判死。
      // 结构也没有 → 这个品近一年/30 天确实没投 SP，广告费按 0 计（带人工确认提示）；
      // 结构里有活动（可能是变体在投）→ 仍算不出，保持 unknown，不硬放。
      let verdict = v;
      let spStructure = null;
      if (v.level === 'unknown' && Number(v.numbers?.totalAdClicks) === 0) {
        try {
          const sp = await guardedCall('product_sp_ad_structure', {asin: p.asin, site: SITE});
          const noData = /No SP ad structure data/i.test(JSON.stringify(sp));
          spStructure = {checked: true, noData};
          if (noData) {
            verdict = {
              level: 'ok',
              reasons: ['本品近 1 年/30 天没有 SP 广告结构：广告费按 $0 计（仍需人工确认没漏投）'],
              riskyWords: [],
              numbers: {...v.numbers, blendedCostPerAdOrder: 0, allAdSharePct: 0, tacosPct: 0},
            };
          } else {
            v.reasons.push('SP 结构里能找到广告活动，但本品广告点击 0（可能投的是变体），广告费仍算不出');
          }
        } catch (e) {
          v.reasons.push(`SP 结构没查成：${String(e?.message ?? e).slice(0, 60)}`);
        }
      }
      p.adBill = {
        level: verdict.level,
        reasons: verdict.reasons,
        ...verdict.numbers,
        pricedWordCount: bill.model.pricedWordCount,
        words: bill.model.words
          .filter((w) => Number(w.adClicks) > 0)
          .sort((a, b) => Number(b.adClicks) - Number(a.adClicks))
          .slice(0, 8),
        trends: bill.trends ?? [],
        // 2026-12-23 阶段 1：自然关键词排名轨迹已经取过，存进候选供报告展示（以前只喂广告账丢了）
        ranking: bill.ranking ?? [],
        cliSerp: bill.cliSerp ?? null,
        spStructure,
        calls: bill.callsUsed,
        credits: bill.creditUsed,
      };
      adAudit.audited += 1;
      log(
        `   广告账 ${p.asin}：${adBillLabel(p.adBill)}｜广告点击占比 ${p.adBill.adWordSharePct ?? '缺'}%｜每单广告费 ${p.adBill.blendedCostPerAdOrder ?? '缺'}｜TACOS ${p.adBill.tacosPct ?? '缺'}%`,
      );
      if (verdict.level !== 'unknown') {
        try {
          recordEvidence({
            asin: p.asin,
            tool: 'ad_bill',
            args: {asin: p.asin, site: SITE},
            response: p.adBill,
            cost: bill.creditUsed,
            runId: stats().runId,
            note: '广告账（广告闸结论）',
          });
        } catch {
          /* 留痕失败不拦判定 */
        }
      }
      if (verdict.level === 'bad') {
        adAudit.dropped.push({asin: p.asin, title: p.title, reasons: verdict.reasons, numbers: verdict.numbers});
        p.economicsStatus = 'rejected';
        return {status: 'rejected', stage: 'ads', reason: '广告账过不去'};
      }
      p.economicsStatus = 'pending';
      return {status: 'pass', stage: 'ads'};
    } catch (e) {
      if (isBudgetStop(e)) {
        adAudit.stopped = String(e.message ?? '').split('\n')[0];
        p.adBill = {level: 'unknown', partial: true, reasons: ['查广告账时额度到线，没查完']};
        return {status: 'unchecked', stage: 'ads', reason: adAudit.stopped};
      }
      p.adBill = {level: 'unknown', partial: true, reasons: [`广告账没查成：${String(e?.message ?? e).slice(0, 80)}`]};
      p.economicsStatus = 'pending';
      return {status: 'pass', stage: 'ads'};
    }
  }
  return {adAudit, adsScreen};
}
