// scan-rows-steps.mjs — fetchMarketRows 的月销榜/隐赚榜/来源分支 helper（从 scan-rows.mjs 拆出，行为逐字不变）
import {inCategory, salesPageStartFor} from '../rules.mjs';
import {cheapJudgeable, pullIndexPage, stageBestSellers, stageBoards} from './market-boards.mjs';

export async function fetchSalesInto(
  state,
  {adapter, caps, history, log, m, nodeId, now, pageStartOverride, productNarrow, seed, settings},
  pagesWanted = null,
) {
  const single = adapter.salesPaging === 'single';
  const pages = single ? 1 : (pagesWanted ?? settings.salesPages ?? 2);
  // 服务端已带 comment_count_range_max 低评筛选时，第 1 页就是“低评论里月销最高”的黄金区，直接从第 1 页读，不再跳过第 1 页去翻空气页
  const hasServerReviewFilter = Number.isFinite(Number(productNarrow.reviewMax)) && Number(productNarrow.reviewMax) > 0;
  const pageStart = single
    ? 1
    : (pageStartOverride ??
      (hasServerReviewFilter
        ? 1
        : salesPageStartFor({nodeId, seed, pages, knownPageCount: history[nodeId]?.salesPages ?? null})));
  const sales = await stageBestSellers({
    adapter,
    nodeId,
    pages,
    pageStart,
    priceMin: productNarrow.priceMin,
    priceMax: productNarrow.priceMax,
    salesMin: settings.salesFloor ?? productNarrow.salesMin,
    salesMax: settings.salesCeiling ?? productNarrow.salesMax,
    reviewMax: productNarrow.reviewMax ?? null,
    starMin: productNarrow.starMin ?? null,
    shippingType: caps.fulfillmentShare ? 'FBA' : null,
    now,
    log,
  });
  state.sales = sales;
  m.sales = {
    pages: sales.pages.length,
    rows: sales.rows.length,
    pageStart: sales.pageStart,
    pageCount: sales.pageCount,
    stoppedBy: sales.stoppedBy,
  };
  if (sales.stoppedBy === '调用上限') m.stoppedBy = '调用上限';
}

export async function runIndexOnlyBranch({
  adapter,
  boardFilter,
  caps,
  log,
  m,
  nodeId,
  now,
  productNarrow,
  settings,
  nodeTopupPages,
}) {
  const inNodeHere = (row) => inCategory(row, {id: nodeId, name: m.rec.name}).in;
  m.boards = {boards: [], rows: Array.isArray(m.indexRows) ? [...m.indexRows] : [], stoppedBy: null};
  const fromHistory = m.rec.fromHistory === true;
  const judgeableNow = () => m.boards.rows.filter((r) => inNodeHere(r) && cheapJudgeable(r, productNarrow)).length;
  if (nodeTopupPages === 0) {
    // 哪些词喂过这个类目、各已经翻过几页：发现层记的 indexTerms（按命中数排）；回锅类目没有发现层的行，从它的榜词第 1 页翻起。
    // 方向词都翻完了还不够，最后才试一下类目的榜词（跨类多，但条条按节点实名筛过才算数）。
    // 接着翻的规矩：一个词的第 1 页给本类目带回不足 3 条，后面几页多半也一样，不翻；翻了一页新带回不足 3 条就不再翻这个词
    //（离线回放：「car cleaning brush」第 1 页只给汽车美容工具带回 3 条，第 2、3 页各 20 条一条都不是）。
    // lastGain = 这个词上一页给本类目新带回几条；null = 还没翻过，先翻一页看
    const pagesAtDiscovery = Math.max(1, Math.floor(Number(settings.indexPages) || 1));
    const minGain = Math.max(1, Math.trunc(Number(settings.indexMinGain ?? 3)) || 3);
    const boardWordFeeders = m.names
      .slice(0, fromHistory ? 2 : 1)
      .map((term) => ({term, pages: 0, pageCount: null, lastGain: null, boardName: term}));
    const feeders = [
      ...(Array.isArray(m.indexTerms) && m.indexTerms.length
        ? m.indexTerms
            .filter((t) => Number(t.hits) >= minGain)
            .map((t) => ({
              term: String(t.term),
              pages: pagesAtDiscovery,
              pageCount: null,
              lastGain: Number(t.hits),
              boardName: `隐赚榜「${t.term}」`,
            }))
        : []),
      ...boardWordFeeders,
    ];
    m.indexPaging = {pages: 0, added: 0, terms: []};
    if (fromHistory && !m.boards.rows.length) {
      log?.(
        `细分类目 ${m.rec.name}：往轮出过货的类目回锅${feeders.length ? `，按它的榜词「${feeders[0].term}」翻隐赚榜` : '，但没有可用的榜词'}，不按节点搜品`,
      );
    } else {
      log?.(
        `细分类目 ${m.rec.name}：直接用隐赚榜捞到的 ${m.boards.rows.length} 条判（能判的 ${judgeableNow()} 条），不再按类目词重搜`,
      );
    }
    const topupAt = Math.max(0, Math.floor(Number(settings.indexTopupRows ?? 10)) || 0);
    const maxPages = Math.max(1, Math.trunc(Number(settings.indexMaxPages ?? 10)) || 1);
    const byId = new Map(m.boards.rows.map((r) => [String(r.id), r]));
    while (!m.stoppedBy && caps.opportunityBoard && judgeableNow() < topupAt) {
      const feeder = feeders.find(
        (f) =>
          f.pages < maxPages &&
          (f.pageCount === null || f.pages < f.pageCount) &&
          (f.lastGain === null || f.lastGain >= minGain),
      );
      if (!feeder) break;
      const before = judgeableNow();
      const page = await pullIndexPage({
        adapter,
        term: feeder.term,
        page: feeder.pages + 1,
        boardName: feeder.boardName,
        ...boardFilter,
        now,
      });
      feeder.pages += 1;
      feeder.pageCount = page.pageCount;
      if (page.stoppedBy) {
        m.stoppedBy = page.stoppedBy;
        break;
      }
      let inCat = 0;
      let freshInCat = 0;
      for (const r of page.rows) {
        if (!r?.id) continue;
        const seenRow = byId.get(String(r.id));
        const board = Array.isArray(r.boards) ? r.boards[0] : null;
        if (seenRow) {
          // 同一个品又被这一页捞到：行还是一条，榜和名次都记上（和发现层跨词去重同一个规矩）。
          // 同一张榜只留一条、名次取靠前的：第 2 页又把它吐出来是数据抖动，不算上了两张榜
          if (board) {
            const boards = Array.isArray(seenRow.boards) ? seenRow.boards : [];
            const same = boards.find((x) => x.name === board.name);
            const better = Number.isFinite(board.rank) && !(Number.isFinite(same?.rank) && same.rank <= board.rank);
            if (!same) seenRow.boards = [...boards, board];
            else if (better) seenRow.boards = boards.map((x) => (x === same ? {...x, rank: board.rank} : x));
          }
          const ranks = (seenRow.boards ?? []).map((x) => x.rank).filter((x) => Number.isFinite(x));
          if (ranks.length) seenRow.bestRank = Math.min(...ranks);
          seenRow.boardCount = (seenRow.boards ?? []).length;
          if (inNodeHere(seenRow)) inCat += 1;
          continue;
        }
        byId.set(String(r.id), r);
        m.boards.rows.push(r);
        if (inNodeHere(r)) {
          inCat += 1;
          freshInCat += 1;
        }
      }
      feeder.lastGain = freshInCat;
      m.indexPaging.pages += 1;
      m.indexPaging.added += freshInCat;
      m.indexPaging.terms.push(`${feeder.term}#p${feeder.pages}`);
      log?.(
        `细分类目 ${m.rec.name}：能判的货只有 ${before} 条（不足 ${topupAt}），翻隐赚榜「${feeder.term}」第 ${feeder.pages} 页 ${page.rows.length} 条，本类目新货 +${freshInCat} 条${inCat > freshInCat ? `（另有 ${inCat - freshInCat} 条和已有的重复）` : ''}`,
      );
      if (!page.rows.length) continue; // 这个词翻到底了（后面不会再挑它），别的词照常
    }
  } else if (fromHistory && !m.boards.rows.length) {
    log?.(`细分类目 ${m.rec.name}：往轮出过货的类目回锅，货全靠按节点精准捞（--node-pages 显式开着），不按类目词搜`);
  } else {
    log?.(`细分类目 ${m.rec.name}：直接用隐赚榜捞到的 ${m.boards.rows.length} 条判，不再按类目词重搜`);
  }
}

export async function runSourceBranch({adapter, boardFilter, caps, fetchSales, log, m, nodeId, now, settings, state}) {
  if (settings.source === 'sales') {
    if (typeof adapter.listBestSellers === 'function') await fetchSales();
    // 数据库召回不足 5 条且有隐赚榜时，自动补 1 页隐赚榜（带价格/月销过滤）防止漏品
    if (!m.stoppedBy && state.sales.rows.length < 5 && caps.opportunityBoard && m.names.length) {
      log?.(`细分类目 ${m.rec.name}：精准捞品仅 ${state.sales.rows.length} 条，补 1 页隐赚榜`);
      m.boards = await stageBoards({
        adapter,
        nodeId,
        names: m.names.slice(0, 1),
        pages: 1,
        ...boardFilter,
        now,
        log,
      });
      if (m.boards.stoppedBy === '调用上限') m.stoppedBy = '调用上限';
    }
  } else if (settings.source === 'both') {
    if (caps.opportunityBoard && m.names.length) {
      m.boards = await stageBoards({
        adapter,
        nodeId,
        names: m.names,
        pages: settings.pagesPerName,
        ...boardFilter,
        now,
        log,
      });
      if (m.boards.stoppedBy === '调用上限') m.stoppedBy = '调用上限';
    }
    if (!m.stoppedBy && typeof adapter.listBestSellers === 'function') await fetchSales();
  } else {
    // source === 'index'（如 No.80 隐赚指数专项）
    if (caps.opportunityBoard && m.names.length) {
      m.boards = await stageBoards({
        adapter,
        nodeId,
        names: m.names,
        pages: settings.pagesPerName,
        ...boardFilter,
        now,
        log,
      });
      if (m.boards.stoppedBy === '调用上限') m.stoppedBy = '调用上限';
    }
    if (
      !m.stoppedBy &&
      (m.boards.rows ?? []).length === 0 &&
      !settings.indexOnly &&
      caps.bestSellers &&
      typeof adapter.listBestSellers === 'function'
    ) {
      m.salesFallback = true;
      log?.(`细分类目 ${m.rec.name}：机会榜 0 条，用月销榜兜底`);
      await fetchSales();
    } else if (!m.stoppedBy && (m.boards.rows ?? []).length === 0 && settings.indexOnly) {
      log?.(`细分类目 ${m.rec.name}：隐赚榜 0 条，本轮只认隐赚榜，不拿月销榜兜底`);
    }
  }
}
