// economics/supply-join/search.mjs — 1688 按词/图搜与报价搜索循环（同 supply-join.mjs 原逻辑抽出）
import {guardedCall} from '../../platforms/core/budget.mjs';
import {createQuoteFrom} from './quote-detail.mjs';
import {createScreenCandidates} from './screen.mjs';

export async function findSupplyQuote(ctx) {
  const {product, useLocal, marketRec, keywordRec, runLocal, screenState, log, logFn, imageCandidates} = ctx;
  const quoteFrom = createQuoteFrom(ctx);
  const screenCandidates = createScreenCandidates(ctx);
  let quote = null;
  let offers;
  // 2026-12-03 升级：开启本地模型时先把英文商品标题提炼成 1–2 个地道 1688 中文搜词（supply-query），
  // 按中文词搜 1688 → 查报价前先过 supply-screen；本地模型给不出中文搜词时跳过按词搜索（英文标题搜 1688 只会搜出无关货）、直接图搜兜底（同样过筛）；关闭本地模型时才沿用原英文标题搜。
  if (product?.title) {
    let keywordsToTry = [];
    let supplyQueryFailed = false;
    if (useLocal) {
      try {
        const qr = await runLocal('supply-query', {
          title: product.title,
          category: marketRec?.name ?? '',
          keyword: keywordRec?.name ?? '',
        });
        if (qr?.ok && qr.value?.queries?.length) {
          keywordsToTry = qr.value.queries;
          screenState.queries = [...qr.value.queries];
          log.push({step: 'ali1688.supply_query', ok: true, queries: qr.value.queries, reason: qr.value.reason});
          logFn?.(`1688 中文搜词：${qr.value.queries.join(' / ')}（${qr.value.reason}）`);
        } else {
          supplyQueryFailed = true;
          const why = qr?.errors?.[0] ?? '本地模型不可用';
          log.push({step: 'ali1688.supply_query', ok: false, error: why});
          logFn?.(`1688 中文搜词没拿到（${why}）`);
        }
      } catch (err) {
        supplyQueryFailed = true;
        const why = String(err?.message ?? err).slice(0, 80);
        log.push({step: 'ali1688.supply_query', ok: false, error: why});
        logFn?.(`1688 中文搜词没拿到（${why}）`);
      }
    }
    if (!keywordsToTry.length) {
      const fallback = String(product.title).split(/\s+/).slice(0, 8).join(' ');
      // 2026-12-18：1688 按词搜只认中文产品词（同 supply-compare 的实测口径）。本地模型没给出中文搜词时，
      // 不再拿英文标题去硬搜（只会搜出无关货并被初筛全踢，白花一次调用，还把失败原因写成"全判不同款"）。
      if (useLocal && supplyQueryFailed && !/[\u4e00-\u9fff]/.test(fallback)) {
        log.push({
          step: 'ali1688.keyword_skipped',
          ok: false,
          skipped: true,
          error: '没有中文搜词，跳过按词搜索（1688 按词搜只认中文产品词）',
        });
        logFn?.('没有中文搜词，跳过 1688 按词搜索，直接走图搜');
      } else {
        keywordsToTry = [fallback];
      }
    }
    for (const kw of keywordsToTry) {
      try {
        const search = await guardedCall('ali1688_similar_product', {search_name: kw, page: 1});
        const cands = await screenCandidates(search, `keyword:${kw}`);
        log.push({step: 'ali1688.keyword_search', ok: true, keyword: kw, candidates: cands.length});
        quote = await quoteFrom(cands, 'keyword');
        if (quote) break;
      } catch (err) {
        log.push({step: 'ali1688.keyword_search', ok: false, keyword: kw, error: String(err.message ?? err)});
        if (err?.name === 'BudgetExceeded') break;
      }
    }
  }
  if (!quote && imageCandidates.length) {
    // 一张图搜不到就换下一张（最多 3 张）：只试主图的话，主图那条撞上死链就整轮报废
    for (const img of imageCandidates) {
      try {
        const search = await guardedCall('ali1688_product_search_from_image', {image_url: img, page: 1});
        offers = await screenCandidates(search, 'image');
        log.push({
          step: 'ali1688.image_search',
          ok: true,
          candidates: offers.length,
          image: imageCandidates.indexOf(img) + 1,
        });
        quote = await quoteFrom(offers, 'image');
        if (quote) break;
      } catch (err) {
        log.push({
          step: 'ali1688.image_search',
          ok: false,
          error: String(err.message ?? err),
          image: imageCandidates.indexOf(img) + 1,
        });
        if (err?.name === 'BudgetExceeded') break;
      }
    }
  } else if (!quote) {
    log.push({step: 'ali1688.image_search', ok: false, error: '没有主图，无法图搜'});
  }
  return quote;
}
