// economics/supply-join/screen.mjs — 查详情前的本地同款初筛（同 supply-join.mjs 原逻辑抽出）
import {num} from '../../platforms/core/schema.mjs';
import {partitionSupplyOffers, supplyScreenInput} from '../../local/tasks.mjs';
import {pickCandidateOffers} from './attrs.mjs';

export function createScreenCandidates(ctx) {
  const {detailCap, useLocal, product, marketRec, runLocal, detailRejected, screenState, log, logFn} = ctx;
  const creditListed = (cands) => {
    for (const c of cands ?? []) {
      const p = num(c?.listedPrice);
      if (p !== null && p > 0) screenState.listedPrices.push(p);
    }
  };
  return async (searchRaw, sourceLabel) => {
    const rawCands = pickCandidateOffers(searchRaw, {limit: useLocal ? 20 : detailCap});
    creditListed(rawCands);
    if (!rawCands.length || !useLocal || !product?.title) return rawCands.slice(0, detailCap);
    const input = supplyScreenInput(product.title, rawCands, {category: marketRec?.name ?? ''});
    if (!input.offers.length) return [];
    try {
      const sr = await runLocal('supply-screen', input);
      if (sr?.ok) {
        screenState.screened = true;
        const {matched, rejected} = partitionSupplyOffers(sr, rawCands, input);
        const sourceKind = String(sourceLabel).startsWith('image') ? 'image' : 'keyword';
        for (const m of matched) {
          const pid = m?.productId ? String(m.productId) : null;
          if (pid && !screenState.matchedOffers.has(pid) && !detailRejected.has(pid)) {
            screenState.matchedOffers.set(pid, {...m, sourceKind});
          }
        }
        screenState.rejectedCount += rejected.length;
        for (const r of rejected) {
          if (screenState.rejectedSamples.length < 3) {
            screenState.rejectedSamples.push({title: r.title, reason: r.matchReason});
          }
        }
        log.push({
          step: 'ali1688.supply_screen',
          ok: true,
          source: sourceLabel,
          total: rawCands.length,
          matched: matched.length,
          rejected: rejected.length,
        });
        logFn?.(
          `1688 同款初筛（${sourceLabel}）：${rawCands.length} 条里留 ${matched.length} 条同类，踢掉 ${rejected.length} 条不符货源`,
        );
        // 优先试有挂牌价且销量高的真同类（避开 0 价死链浪费 product_request 额度）
        const shortlist = [...matched]
          .sort(
            (a, b) =>
              (b.listedPrice > 0 ? 1 : 0) - (a.listedPrice > 0 ? 1 : 0) ||
              (b.monthlySales ?? 0) - (a.monthlySales ?? 0),
          )
          .slice(0, detailCap);
        // matchedIds 只记真正送进查详情的这批同类（去重），文案里的“留了 N 条”就与实际查的对得上
        for (const m of shortlist) {
          if (m?.productId) screenState.matchedIds.add(String(m.productId));
        }
        return shortlist;
      }
      log.push({
        step: 'ali1688.supply_screen',
        ok: false,
        source: sourceLabel,
        error: sr?.errors?.[0] ?? '本地模型不可用',
      });
    } catch (err) {
      log.push({
        step: 'ali1688.supply_screen',
        ok: false,
        source: sourceLabel,
        error: String(err?.message ?? err).slice(0, 80),
      });
    }
    return rawCands.slice(0, detailCap);
  };
}
