// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：consolidateMarketRows
import {combineRows, inCategory, isMissing, narrowMarket} from '../rules.mjs';
import {markSeen} from '../selected-ledger.mjs';
import {tagProducts} from './local-model.mjs';

export async function consolidateMarketRows(ctx) {
  const {
    allowReg,
    ledger,
    log,
    m,
    marketNarrow,
    nodeId,
    productNarrow,
    sales,
    salesRefillOn,
    sentinelNoSalesOf,
    settings,
    useLocal,
  } = ctx;

  // 只留"落在这个细类节点下、且有月销"的品；跨类和没销量的分路计数，不悄悄丢
  // 按节点精准捞来的行（listedByNode）：服务端已经按 node_id 筛过。2026-12-04 真跑：粘钩类目按节点捞 40 条，
  // 19 条因为品自己的子类目列表里只列了"五金"（它在粘钩节点里没排进名次）被当成跨类扔掉，标题全是粘钩 / 挂衣架。
  // 这种照样算在本类目（how = 'server'）；不是按节点捞来的行（词榜）不享受这一条，照旧先认节点再认名字
  const nodeMatchOf = (row) => {
    const match = inCategory(row, {id: nodeId, name: m.rec.name});
    if (!match.in && row.listedByNode && String(row.listedByNode) === String(nodeId)) return {in: true, how: 'server'};
    return match;
  };
  const inNode = (row) => nodeMatchOf(row).in;
  const indexAll = m.boards.rows ?? [];
  const salesAll = sales.rows ?? [];
  const indexIn = indexAll.filter((r) => inNode(r));
  const salesIn = salesAll.filter((r) => inNode(r));
  for (const r of [...indexIn, ...salesIn]) {
    const how = nodeMatchOf(r).how;
    r.categoryMatch = how;
    if (how === 'name') r.categoryGuess = `类目归属靠名字猜的（${how ?? '无'}），没在节点 ${nodeId} 里实名对上`;
    else if (how === 'server') r.categoryNote = '服务端按节点筛回来的，品的子类目列表里没有本节点名次';
  }
  m.dropped = {
    indexTotal: indexAll.length,
    indexCrossCategory: indexAll.length - indexIn.length,
    indexNoSales: indexIn.filter((r) => isMissing(r.salesMonthly)).length,
    indexNoSalesSentinel: sentinelNoSalesOf(indexIn),
    salesTotal: salesAll.length,
    salesCrossCategory: salesAll.length - salesIn.length,
    salesNoSales: salesIn.filter((r) => isMissing(r.salesMonthly)).length,
    salesNoSalesSentinel: sentinelNoSalesOf(salesIn),
    belowFloor: [...indexIn, ...salesIn].filter(
      (r) => !isMissing(r.salesMonthly) && r.salesMonthly < (settings.salesFloor ?? productNarrow.salesMin),
    ).length,
  };
  // 缺月销的行：以前一律在这里摘掉，月销线判不了 = 进不了品级判定。2026-12-08 起 Temu 畅销榜整榜月销回哨兵 0
  // （累计销量有数），照老规矩摘 + 下游按 0 判会把整榜判成"月销低于下限、不做"——那是"没采到"被当成了真 0。
  // 详情能带回月销的平台（caps.detailSalesMonthly）：保留这些行，月销线在 viabilityOf 里记"月销没采到"（待核），
  // 查详情带回月销后重判；详情也回不了的平台照旧摘（留下来也出不了可做，白占名额）
  let rows = markSeen(
    combineRows(
      indexIn.filter((r) => salesRefillOn || !isMissing(r.salesMonthly)),
      salesIn.filter((r) => salesRefillOn || !isMissing(r.salesMonthly)),
    ),
    ledger,
  );
  // 3.5 本地打标：品型 / 配件 / 多件装（分块跑，一批太大本地模型会 500）
  if (useLocal && rows.length) {
    const tagged = await tagProducts(rows);
    rows = tagged.rows;
    m.tag = tagged.stats;
  } else if (!useLocal) {
    m.tag = {ok: false, reason: '加了 --no-local'};
  }
  m.rows = rows;

  // 用真实商品行补算代理新品占比（仅在大盘缺 newProduct3mShare 时生效），同时保持退潮降级与已算好的走势/警告
  if (rows.length) {
    const refreshed = narrowMarket(m.recFull, rows, marketNarrow, {allowRegulated: allowReg});
    m.market = {
      ...refreshed,
      status: m.market.status,
      reason: m.market.reason ?? refreshed.reason,
      warnings: m.market.warnings,
      categoryTrend: m.market.categoryTrend,
      trendPenalty: m.market.trendPenalty,
    };
  } else if (m.market.status === '候选') {
    m.market.status = '未取到';
    m.market.reason =
      '畅销榜这一段回 0 条（起页轮到类目总页数之外，或这个类目确实没有符合筛选条件的在售）：这一轮没取到数，不是"类目里没品"';
    log?.(`细分类目 ${m.rec.name}：这一段 0 条，判未取到（不是类目空）`);
  }
  if (m.stoppedBy) return {flow: 'break'};
  return {flow: 'next', rows};
}
