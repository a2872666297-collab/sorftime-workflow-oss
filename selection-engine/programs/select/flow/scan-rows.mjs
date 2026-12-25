// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：fetchMarketRows
import {fetchSalesInto, runIndexOnlyBranch, runSourceBranch} from './scan-rows-steps.mjs';

export async function fetchMarketRows(ctx) {
  const {
    adapter,
    caps,
    history,
    log,
    m,
    nodeId,
    nodeTopupOn,
    nodeTopupPagesWanted,
    now,
    pageStartOverride,
    productNarrow,
    seed,
    settings,
  } = ctx;

  // 3 精准捞品（2026-12-03 定稿）：Amazon US/GB/DE 用隐赚榜直接判（indexOnly：discovery 阶段已捞到的品行直接用，
  //   不再按类目词重搜）；其余站点/平台走 product_search 数据库直筛（node_id + 价格带 + 月销带 + 评论上限 + 评分下限 + FBA）。
  const boardFilter = {
    priceMin: productNarrow.priceMin,
    priceMax: productNarrow.priceMax,
    salesMin: settings.salesFloor ?? productNarrow.salesMin,
    salesMax: settings.salesCeiling ?? productNarrow.salesMax,
  };
  const state = {sales: {pages: [], rows: [], stoppedBy: null, pageStart: null, pageCount: null}};
  const salesCtx = {adapter, caps, history, log, m, nodeId, now, pageStartOverride, productNarrow, seed, settings};
  const fetchSales = (pagesWanted = null) => fetchSalesInto(state, salesCtx, pagesWanted);

  // 品只从隐赚榜来（2026-12-04 用户定调）：类目手里能判的货不够时，接着翻喂它那个词的后面几页（每个词最多 --index-max-pages 页），
  // 不拿按节点搜品 / 类目名词榜这些别的通道补。以前补的 1 页"类目名词榜"拉回来的大半是别的类目的货
  //（离线回放：「car detailing kit」20 条里 19 条跨类、「mail organizer」21 条里 18 条跨类），而同一个方向词的第 2 页
  // 几乎不重复、入选率和第 1 页一样（留痕里 466 组同词两页只有 7 组有重复）。
  // 类目精准捞品（--node-pages，非隐赚货源，默认 0 = 关）：显式开了的，货按老办法由它补，这里不再翻页；报告首屏照实写品来源
  const nodeTopupPages = nodeTopupOn ? nodeTopupPagesWanted : 0;
  if (settings.indexOnly) {
    await runIndexOnlyBranch({
      adapter,
      boardFilter,
      caps,
      log,
      m,
      nodeId,
      productNarrow,
      now,
      settings,
      nodeTopupPages,
    });
  } else {
    await runSourceBranch({adapter, boardFilter, caps, fetchSales, log, m, nodeId, now, settings, state});
  }
  // 类目精准捞品（隐赚路线，见上面 nodeTopupPages）：和发现层的行合并着判
  if (nodeTopupPages > 0 && !m.stoppedBy) {
    await fetchSales(nodeTopupPages);
    if (!m.stoppedBy) {
      log?.(
        `细分类目 ${m.rec.name}：按节点精准捞品 ${state.sales.rows.length} 条（评论≤${productNarrow.reviewMax ?? '不限'}${caps.fulfillmentShare ? '、FBA' : ''}，和隐赚榜的 ${(m.boards?.rows ?? []).length} 条合并判）`,
      );
    }
  }
  return {sales: state.sales};
}
