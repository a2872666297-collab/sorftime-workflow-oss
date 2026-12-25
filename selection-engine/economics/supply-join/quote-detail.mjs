// economics/supply-join/quote-detail.mjs — 逐条查 1688 详情报价（同 supply-join.mjs 原逻辑抽出）
import {guardedCall} from '../../platforms/core/budget.mjs';
import {num} from '../../platforms/core/schema.mjs';
import {parseWholesaleTiers, unitPriceAtQty} from '../../platforms/ali1688/price-tiers.mjs';
import {quoteFit, packMultiplier, materialFit} from '../quote-fit.mjs';
import {recordManualLeadCandidate} from './manual-leads.mjs';

export function createQuoteFrom(ctx) {
  const {seen, detailTried, detailRejected, screenState, log, logFn, purchase, product, marketRec, opts} = ctx;
  return async (cands, source) => {
    // 2026-12-11：库存 0 的报价不能直接终结搜索——先留着当兜底，继续看下一条；
    // 整个候选池都没有有货的，才退回库存 0 的那条（并让下游按 watch 处理）。
    let fallbackStock0 = null;
    for (const cand of cands) {
      if (detailTried.has(String(cand.productId))) {
        seen.detailDuplicate += 1;
        log.push({
          step: `ali1688.product_request:${cand.productId}`,
          ok: false,
          duplicate: true,
          error: '同一次找货已查过这个 offer，跳过重复查询',
        });
        continue;
      }
      seen.detailAttempted += 1;
      try {
        const detail = await guardedCall('ali1688_product_request', {product_id: cand.productId});
        // 只有拿到回包才记为“查过”；调用抛错时不拉黑这个 offer，后面搜索里遇到还可以再试
        detailTried.add(String(cand.productId));
        const d = detail?.data ?? detail ?? {};
        if (typeof d === 'string') {
          // 1688 详情接口会直接回字符串（常见“暂无相关数据”）：按实际回包分开计数，
          // 不能把所有字符串都写成“暂无相关数据”，也不能混成“本地模型判不同款”或“库存 0”。
          if (/^暂无相关数据$/.test(d.trim())) seen.detailNoData += 1;
          else seen.detailBadReply += 1;
          log.push({step: `ali1688.product_request:${cand.productId}`, ok: false, error: d.slice(0, 80)});
          continue;
        }
        // 2026-12-12：件数对不上的报价先判多件装——商品 42 件、报价 7 件一套，就按 6 倍换算；
        // 换算不了（除不尽/倍数离谱）才跳过，宁可不报毛利，也不用小包装的价冒充整套。
        const offerTitle = String(d.title ?? cand.title ?? '');
        const productTitle = product?.title ?? marketRec?.title ?? '';
        const qf = quoteFit(offerTitle, productTitle);
        let packMult = 1;
        if (qf.fit === 'mismatch') {
          // 详情已判件数对不上（不同规格/多件装）：这个 offer 的挂牌价不能混进 B 级中位数
          detailRejected.add(String(cand.productId));
          screenState.matchedOffers.delete(String(cand.productId));
          const mult = packMultiplier(offerTitle, productTitle);
          if (!mult) {
            recordManualLeadCandidate(screenState, {
              productId: cand.productId,
              title: offerTitle,
              url: d.url ?? cand.url,
              listedPriceCny: num(cand.listedPrice) ?? num(d.price),
              detailPriceCny: num(d.price),
              moq: num(d.min_order_quantity) ?? num(cand.moq),
              reason: `件数/规格不符：${qf.reasons.join('；') || '与目标套装件数对不上'}`,
              priority: 1,
            });
            log.push({
              step: `ali1688.product_request:${cand.productId}`,
              ok: false,
              error: `件数不一致：${qf.reasons.join('；')}`,
            });
            logFn?.(`1688 报价 ${cand.productId} 件数不一致（${qf.reasons.join('；')}），跳过`);
            continue;
          }
          packMult = mult;
          logFn?.(`1688 报价 ${cand.productId} 是多件装：按 ${mult} 倍换算（${qf.reasons.join('；')}）`);
        }
        // 2026-12-12：材质也要对得上——商品是玻璃熔瓶托盘、报价是竹木托架，就不是同一种货。
        const mf = materialFit(offerTitle, productTitle);
        if (mf.fit === 'mismatch') {
          // 详情已判材质对不上（不是同一种货）：这个 offer 的挂牌价不能混进 B 级中位数
          detailRejected.add(String(cand.productId));
          screenState.matchedOffers.delete(String(cand.productId));
          recordManualLeadCandidate(screenState, {
            productId: cand.productId,
            title: offerTitle,
            url: d.url ?? cand.url,
            listedPriceCny: num(cand.listedPrice) ?? num(d.price),
            detailPriceCny: num(d.price),
            moq: num(d.min_order_quantity) ?? num(cand.moq),
            reason: `材质不符：${mf.reasons.join('；') || '材质与目标商品不一致'}`,
            priority: 1,
          });
          log.push({
            step: `ali1688.product_request:${cand.productId}`,
            ok: false,
            error: `材质不一致：${mf.reasons.join('；')}`,
          });
          logFn?.(`1688 报价 ${cand.productId} 材质不一致（${mf.reasons.join('；')}），跳过`);
          continue;
        }
        const tiers = parseWholesaleTiers(d.wholesale_price_range, {fallbackMoq: d.min_order_quantity ?? cand.moq});
        // 2026-12-12：详情里价格、库存、销量全是空/0，是"链接失效或接口没返回"，不是"没货"。
        // 单列计数，报告里分开写，避免把接口无数据当成库存 0 去砍候选。
        if (tiers.tierCount === 0 && num(d.stock_count) === 0 && num(d.sales_of_30d) === 0) {
          seen.detailEmpty += 1;
          log.push({
            step: `ali1688.product_request:${cand.productId}`,
            ok: false,
            error: '详情无数据（无价格/库存/销量）',
          });
          logFn?.(`1688 报价 ${cand.productId} 详情无数据（链接失效或接口没返回），跳过`);
          if (!ctx.placeholderSeen)
            ctx.placeholderSeen = {
              productId: cand.productId,
              title: String(d.title ?? cand.title ?? '').slice(0, 80),
              url: d.url ?? cand.url ?? null,
              photo: d.photo ?? cand.photo ?? null,
              storeName: d.store_name ?? cand.storeName ?? null,
              unitPriceCny: null,
              moq: null,
              quantity: null,
              stockCount: 0,
              sales30d: null,
              listedPriceCny: num(cand.listedPrice),
              detailPriceCny: 0,
              tierCount: 0,
              quantityBasis: 'none',
              tiers: [],
              packMultiplier: null,
              note: '1688 详情全零占位（价格/阶梯/库存/销量都没返回）：按 unknown 处理，不是 0 元/没货',
              source,
              matchReason: null,
              verifiedBy: null,
              priceBasis: 'own-offer',
              placeholder: true,
              placeholderReason:
                '1688 详情全零占位：价格/阶梯/起订/库存/规格/近30天销量都没返回（没采到数据，不是 0 元/没货）',
            };
          continue;
        } // 起订量只有两个来源：1688 原始字段 min_order_quantity（= 第一层 purchase_quantity），
        // 或列表候选里带的 min_order_quantity（price-tiers 已解析成 tiers.minOrderQty）。
        // 两处都没有就是 null——**不默认 1 件**：1 件是"能买 1 件"，和"没给起订量"是两回事。
        const moq = tiers.minOrderQty ?? num(d.min_order_quantity) ?? cand.moq;
        // 记下"见过的最小起订量"：报价拿不到时也要能告诉下游"这家至少多少件起"
        if (Number.isFinite(moq) && moq > 0) seen.moq = seen.moq === null ? moq : Math.min(seen.moq, moq);
        // 阶梯价按散件数查：给了采购组数就换算成散件（组数 × 每包件数），否则沿用 --qty
        const qty = purchase.quoteQty ?? num(opts.quantity) ?? moq;
        const unit = unitPriceAtQty(tiers, qty);
        log.push({
          step: `ali1688.product_request:${cand.productId}`,
          ok: Boolean(unit?.unitPriceCny),
          tierCount: tiers.tierCount,
          source,
        });
        if (unit?.unitPriceCny) {
          const rec = {
            productId: cand.productId,
            title: String(d.title ?? cand.title ?? '').slice(0, 80),
            // 1688 列表价/主图/规格证据（2026-12-15 补）：列表价来自搜索行，详情价来自 product_request；
            // 规格接口不给属性明细时只记 sku_count，并在 gaps 里写明，不编"已匹配规格"。
            listedPriceCny: num(cand.listedPrice),
            detailPriceCny: num(d.price),
            photo: d.photo ?? cand.photo ?? null,
            skuCount: num(d.sku_count),
            shippingOrigin: d.shipping_origin ?? null,
            onlineDate: d.online_date ?? null,
            score: num(d.score),
            reviewCount: num(d.review_count),
            repurchaseRate: num(d.repurchase_rate),
            storeName: d.store_name ?? null,
            url: d.url ?? null,
            minOrderQty: moq,
            // moq：起订量在"链路下游"的名字（原始字段叫 min_order_quantity，price-tiers 解析成 minOrderQty）。
            // 下游 rowFromSupply / assessSupplyFit 只认这个字段；没有就 null，绝不用 1 冒充"一件起订"。
            // 注意：只有拿到报价时才有 moq。采购量低于起订量时 unitPriceAtQty 判 below-moq、quote 为 null，
            // 那个场景这里拿不到 moq（要覆盖得改算账逻辑，本次只做透传，不动算账）。
            moq,
            quantity: qty,
            unitPriceCny: unit.unitPriceCny * packMult,
            packMultiplier: packMult > 1 ? packMult : null,
            note: packMult > 1 ? `多件装：报价按 ${packMult} 倍换算成整套成本（${unit.note ?? '阶梯价'}）` : unit.note,
            tierCount: tiers.tierCount,
            quantityBasis: tiers.quantityBasis,
            tiers: tiers.tiers,
            // 2026-12-11 补：选品闭环要看货源库存/销量，报价对象把详情里的这两列带出去
            stockCount: num(d.stock_count),
            sales30d: num(d.sales_of_30d),
            serviceScore: num(d.service_score),
            source,
            matchReason: cand.matchReason ?? null,
            verifiedBy: cand.matchReason ? 'local:supply-screen' : null,
            // 报价口径必须说清楚：这是该 offer 自己的报价，不是"与目标 ASIN 同款"的证明
            priceBasis: 'own-offer',
            placeholder: false,
          };
          if (Number(rec.stockCount) > 0) return rec;
          if (!fallbackStock0) fallbackStock0 = rec;
          logFn?.(`1688 报价 ${cand.productId} 库存 0，继续找有货的同款…`);
        } else {
          recordManualLeadCandidate(screenState, {
            productId: cand.productId,
            title: offerTitle,
            url: d.url ?? cand.url,
            listedPriceCny: num(cand.listedPrice) ?? num(d.price),
            detailPriceCny: num(d.price),
            moq,
            reason: `详情报价未采用：${unit?.note ?? '阶梯价无法确定单价'}${packMult > 1 ? `（多件装按 ${packMult} 倍换算核对）` : ''}`,
            priority: 2,
          });
        }
      } catch (err) {
        seen.detailCallError += 1;
        log.push({step: `ali1688.product_request:${cand.productId}`, ok: false, error: String(err.message ?? err)});
      }
    }
    return fallbackStock0;
  };
}
