// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：market-boards.mjs
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {isMissing, mergeBoards, toRow, withBoard} from '../rules.mjs';

/** 机会榜（有口径含义的榜）：逐词逐页取；每张榜内部就是榜内名次 */
export async function stageBoards({
  adapter,
  nodeId,
  names,
  pages,
  priceMin = null,
  priceMax = null,
  salesMin = null,
  salesMax = null,
  now,
  log,
}) {
  const boards = [];
  let stoppedBy = null;
  for (const name of names) {
    const products = [];
    let pageCount = null;
    let complete = false;
    for (let page = 1; page <= pages; page += 1) {
      let res;
      try {
        res = await adapter.listBoard({nodeId, term: name, page, priceMin, priceMax, salesMin, salesMax});
      } catch (err) {
        if (!(err instanceof BudgetExceeded)) throw err;
        stoppedBy = '调用上限';
        break;
      }
      if (!res) {
        stoppedBy = `「${name}」第 ${page} 页没取到`;
        break;
      }
      pageCount = res.pageCount ?? pageCount;
      products.push(...res.products);
      log?.(`词榜「${name}」第 ${page} 页 ${res.products.length} 条`);
      if (res.products.length < adapter.pageSize || (pageCount !== null && page >= pageCount)) {
        complete = true;
        break;
      }
    }
    boards.push({name, products, pageCount, complete});
    if (stoppedBy) break;
  }
  return {boards, stoppedBy, rows: mergeBoards(boards, now)};
}

/**
 * 隐赚榜翻一页（2026-12-04，品只从隐赚榜来）：发现层按词捞过第 1 页之后，类目过了门槛、能判的货不够时，接着翻同一个词的后面几页。
 * 不带 nodeId 调——和发现层走同一条缓存路径，同一页今天捞过就不再花钱；行的形状和发现层的行一样（带"哪个词的榜、第几位"）。
 * 榜内名次跨页连续：第 2 页第 1 条就是第 21 位（名次只在这个词的榜内有意义，跨词不比）。
 * 返回 {rows, pageCount, stoppedBy}；调用上限到了不抛，按 stoppedBy 记，由调用方停。
 */
export async function pullIndexPage({
  adapter,
  term,
  page,
  boardName = null,
  priceMin = null,
  priceMax = null,
  salesMin = null,
  salesMax = null,
  now = new Date(),
}) {
  if (!term || typeof adapter?.listBoard !== 'function') return {rows: [], pageCount: null, stoppedBy: null};
  let res;
  try {
    res = await adapter.listBoard({term, page, priceMin, priceMax, salesMin, salesMax});
  } catch (err) {
    if (!(err instanceof BudgetExceeded)) throw err;
    return {rows: [], pageCount: null, stoppedBy: '调用上限'};
  }
  if (!res || !Array.isArray(res.products))
    return {rows: [], pageCount: null, stoppedBy: `「${term}」第 ${page} 页没取到`};
  const size = adapter.pageSize ?? 20;
  const rows = res.products.map((row, i) =>
    withBoard(toRow(row, (page - 1) * size + i + 1, now), boardName, (page - 1) * size + i + 1),
  );
  return {rows, pageCount: res.pageCount ?? null, stoppedBy: null};
}

/** 这一行光凭榜上已有的数字能不能判（售价带 / 评论上限 / 评分下限 / 月销下限）：重量、履约费这类要查详情的不算在内 */
export function cheapJudgeable(row, narrow = {}) {
  if (!row || isMissing(row.salesMonthly)) return false;
  const price = Number(row.price);
  if (!Number.isFinite(price) || price <= 0) return false;
  if (!isMissing(narrow.priceMin) && price < Number(narrow.priceMin)) return false;
  if (!isMissing(narrow.priceMax) && price > Number(narrow.priceMax)) return false;
  if (!isMissing(row.reviewCount) && !isMissing(narrow.reviewMax) && Number(row.reviewCount) > Number(narrow.reviewMax))
    return false;
  // star = 0 是"没采到"的哨兵，不当低分
  if (
    !isMissing(row.star) &&
    Number(row.star) > 0 &&
    !isMissing(narrow.starMin) &&
    Number(row.star) < Number(narrow.starMin)
  )
    return false;
  if (!isMissing(narrow.salesMin) && Number(row.salesMonthly) < Number(narrow.salesMin)) return false;
  return true;
}

/** 类目数据库精准捞品 / 畅销榜（按月销降序）：支持服务端过滤价格/月销/评论上限/评分下限/FBA */
export async function stageBestSellers({
  adapter,
  nodeId,
  pages,
  pageStart,
  priceMin,
  priceMax,
  salesMin,
  salesMax,
  reviewMax = null,
  starMin = null,
  shippingType = 'FBA',
  now,
  log,
}) {
  const out = [];
  let stoppedBy = null;
  let pageCount = null;
  for (let i = 0; i < pages; i += 1) {
    const page = pageStart + i;
    let res;
    try {
      res = await adapter.listBestSellers({
        nodeId,
        page,
        priceMin,
        priceMax,
        salesMin,
        salesMax,
        reviewMax,
        starMin,
        shippingType,
      });
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      stoppedBy = '调用上限';
      break;
    }
    if (!res) {
      stoppedBy = `畅销榜第 ${page} 页没取到`;
      break;
    }
    pageCount = res.pageCount ?? pageCount;
    out.push({page, products: res.products});
    log?.(`精准捞品第 ${page} 页 ${res.products.length} 条`);
    if (res.products.length < adapter.pageSize) break;
  }
  // 按节点捞来的每一行都记下是按哪个节点筛回来的：服务端已经按 node_id 筛过，品自己的子类目列表里没有这个节点时
  // （多半是它在这个节点里没排进名次，列表只列有名次的）流程照样算它在本类目（见下面 nodeMatchOf）
  const rows = out.flatMap(({page, products}) =>
    products.map((p, i) => ({
      ...toRow(p, (page - 1) * adapter.pageSize + i + 1, now),
      source: 'sales',
      listedByNode: String(nodeId),
    })),
  );
  return {pages: out, stoppedBy, pageStart, pageCount, rows};
}

/** 单品事实（履约费/重量/尺寸/卖家国）：只查候选里的前 N 个；查不到的记 missing，交给品级记"没采到" */
export async function stageDetails({adapter, ids, log}) {
  const targets = [...new Set((ids ?? []).map(String))];
  const found = new Map();
  let calls = 0;
  for (const id of targets) {
    let one = null;
    try {
      one = await adapter.getDetail(id);
      calls += 1;
    } catch (err) {
      // 额度用完就停在已经拿到的部分；别把整轮报告弄丢
      if (err instanceof BudgetExceeded) break;
    }
    found.set(id, one ?? {id, fulfillmentFee: null, missing: true});
    log?.(
      `单品事实 ${id}：${one?.fulfillmentFee !== null && one?.fulfillmentFee !== undefined ? `履约费 ${adapter.labels.currency}${one.fulfillmentFee}` : '没取到'}${one?.weightKg ? ` / ${one.weightKg}kg` : ''}`,
    );
  }
  return {found, calls, targets: targets.length};
}
