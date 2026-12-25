// economics/supply-join/manual-leads.mjs — 「1688 人工核价线索」收集与 B 级参考价未生成原因补全
// 2026-12-23 用户确认（ai-audit 方案第一步）：
//   只把机器找货/核规格过程中见过、但没成为正式报价的 1688 链接留下来给用户人工看；
//   不改 QUOTE_MISSING 硬拒、不改 A/B/C/D 规则、不把线索当成本报价，也不进正式候选。
import {num} from '../../platforms/core/schema.mjs';

/** 1688 offer 链接：严格校验 hostname 是 1688.com 或其子域、协议 http(s)，去掉 spm 追踪尾巴；不符则按 productId 补标准链接 */
export function cleanOfferUrl(rawUrl, productId) {
  const u = String(rawUrl ?? '').trim();
  if (/^https?:\/\//i.test(u)) {
    try {
      const parsed = new URL(u);
      const h = parsed.hostname.toLowerCase();
      if (h === '1688.com' || h.endsWith('.1688.com')) {
        return `${parsed.origin}${parsed.pathname}`;
      }
    } catch {
      // 解析失败一律走标准链接兜底，不原样回传不可信 URL
    }
  }
  const pid = String(productId ?? '').trim();
  return pid ? `https://detail.1688.com/offer/${encodeURIComponent(pid)}.html` : null;
}

/** 可用于采购报价的正式报价：非全零占位、且等级不是 C/D（C/D 会被下游按规则硬拒，不算可用报价） */
export function isUsableQuote(quote) {
  return Boolean(quote && quote.placeholder !== true && quote.grade !== 'C' && quote.grade !== 'D');
}

/** 记录一条“见了但没采用”的 1688 候选（兼容测试里手搓的 screenState） */
export function recordManualLeadCandidate(screenState, offer) {
  if (!screenState) return;
  const map = screenState.manualLeadCandidates ?? (screenState.manualLeadCandidates = new Map());
  const pid = String(offer?.productId ?? '').trim();
  if (!pid || map.has(pid)) return; // 同 offer 多张图重复带出：保留最先记到的具体原因
  map.set(pid, {
    productId: pid,
    title: String(offer?.title ?? '').slice(0, 120),
    url: cleanOfferUrl(offer?.url, pid),
    listedPriceCny: num(offer?.listedPriceCny),
    detailPriceCny: num(offer?.detailPriceCny),
    moq: num(offer?.moq),
    reason: String(offer?.reason ?? '未采用').slice(0, 200),
    priority: Number(offer?.priority) || 2,
  });
}

/**
 * 汇总该亚马逊品的人工核价线索（最多 5 条）。
 * 只在“没拿到可用正式报价（quote 为空、全零占位或被判 C/D 级不可用）”时给：已有可用报价的品不塞其它链接误导人。
 */
export function collectSupplyLeads(ctx, quote) {
  if (isUsableQuote(quote)) return [];
  const {screenState = {}, detailTried} = ctx;
  const out = [];
  const seenPids = new Set();
  const pushOne = (item, {excludeFinalQuote = true} = {}) => {
    const pid = String(item?.productId ?? '').trim();
    if (!pid || seenPids.has(pid) || (excludeFinalQuote && quote?.productId && pid === String(quote.productId))) return;
    seenPids.add(pid);
    out.push({
      productId: pid,
      title: String(item?.title ?? '').slice(0, 120),
      url: cleanOfferUrl(item?.url, pid),
      listedPriceCny: num(item?.listedPriceCny),
      detailPriceCny: num(item?.detailPriceCny),
      moq: num(item?.moq),
      reason: String(item?.reason ?? '').slice(0, 200),
    });
  };

  // 第一优先：详情核规格/材质明确判不符剔除的（最贴近“货找到了但规格对不上被扔”）；
  // 第二优先：查过详情但起订量/阶梯价没拿到可用单价的。
  const recorded = [...(screenState.manualLeadCandidates?.values?.() ?? [])]
    .map((x, i) => ({x, i}))
    .sort((a, b) => a.x.priority - b.x.priority || a.i - b.i)
    .map(({x}) => x);
  for (const item of recorded) {
    if (out.length >= 5) break;
    pushOne(item);
  }

  // 报价拿到了却被判 C/D 级（下游硬拒）：这条报价本身也是重要的核查线索，一并列出
  if (out.length < 5 && quote && quote.placeholder !== true && (quote.grade === 'C' || quote.grade === 'D')) {
    const gradeReasons = Array.isArray(quote.gradeReasons) ? quote.gradeReasons.filter(Boolean).join('；') : '';
    pushOne(
      {
        productId: quote.productId,
        title: quote.title,
        url: quote.url,
        listedPriceCny: quote.listedPriceCny,
        moq: quote.moq ?? quote.minOrderQty,
        reason: `报价被判 ${quote.grade} 级未采用：${gradeReasons || quote.note || '价格/口径被判不可信'}`,
      },
      {excludeFinalQuote: false},
    );
  }

  // 补足：过了同款初筛、但没进详情被剔除名单的剩余同类（没轮到查详情的，如实写“没轮到查”，不编原因）
  if (out.length < 5 && screenState.matchedOffers?.values) {
    for (const o of screenState.matchedOffers.values()) {
      if (out.length >= 5) break;
      const pid = String(o?.productId ?? '').trim();
      if (!pid || seenPids.has(pid) || ctx.detailRejected?.has?.(pid)) continue;
      const tried = detailTried?.has?.(pid) ?? false;
      pushOne({
        productId: pid,
        title: o.title,
        url: o.url,
        listedPriceCny: o.listedPrice,
        moq: o.moq,
        reason: tried
          ? '过了同款初筛的相似款，详情查过但未形成可用报价'
          : '过了同款初筛的相似款，本轮没轮到查它的详情价（可先人工点开看）',
      });
    }
  }
  return out.slice(0, 5);
}

/**
 * 补全「没拿到 B 级参考价的原因」：消除以前规格核对删光 / 同类无挂牌价 / 未过筛等静默 null 分支。
 * rawReason 是 b-grade.mjs 自己产出的原因（保持原口径），quote 有效时返回 null（不需要 B 级价）。
 */
export function resolveBGradeSkipReason(ctx, rawReason, quote) {
  if (isUsableQuote(quote)) return null;
  if (rawReason) return String(rawReason);
  if (quote?.placeholder === true) {
    return '详情报价为全零占位（价格/库存/起订都没返回，不能当真报价），且过筛同类未能生成 B 级参考价';
  }
  if (quote && (quote.grade === 'C' || quote.grade === 'D')) {
    const reasons = Array.isArray(quote.gradeReasons) ? quote.gradeReasons.filter(Boolean).join('；') : '';
    return `该品有报价但被判 ${quote.grade} 级（不可作采购报价）${reasons ? `：${reasons}` : ''}，且未生成 B 级参考价`;
  }
  const {screenState = {}, detailRejected} = ctx;
  const rejN = detailRejected?.size ?? 0;
  const matchedN = screenState.matchedIds?.size ?? 0;
  const offerList = screenState.matchedOffers?.values ? [...screenState.matchedOffers.values()] : [];

  if (offerList.length > 0) {
    const priced = offerList.filter((o) => (num(o?.listedPrice) ?? 0) > 0);
    if (!priced.length) {
      return `同款初筛留下的 ${offerList.length} 条剩余同类都没有有效挂牌价，算不出 B 级参考价`;
    }
    return `剩余 ${priced.length} 条同类虽有挂牌价，但未生成 B 级参考价（可人工核对挂牌价与规格）`;
  }
  if (rejN > 0 && (matchedN > 0 || screenState.screened)) {
    return `同款初筛留过同类，但查详情后 ${rejN} 条被判件数/规格或材质不符剔除，剩余可算 B 级参考价的同类为 0`;
  }
  if (screenState.screened && matchedN > 0) {
    return `同款初筛留了 ${matchedN} 条同类，但详情报价与剩余挂牌样本都没用上（如接口空、低于起订量），未生成 B 级参考价`;
  }
  if (screenState.screened && (screenState.rejectedCount ?? 0) > 0) {
    return `本地同款初筛把搜到的 ${screenState.rejectedCount} 条候选全判为不符同款并剔除，没有留下同类可算 B 级参考价`;
  }
  if (!screenState.screened) {
    return '未启用或未跑成本地同款初筛（B 级参考价只用过筛同类计算），因此不生成 B 级参考价';
  }
  return '本轮 1688 搜索没有留下过筛同类，未生成 B 级参考价';
}
