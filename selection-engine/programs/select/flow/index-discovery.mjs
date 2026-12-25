// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：index-discovery.mjs
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {isMissing, NARROW, toRow, withBoard} from '../rules.mjs';
import {discoveryPreFilter} from './market-rules.mjs';

/**
 * 要不要接着补扫（2026-12-02）。纯函数，好测。
 * 给了目标就凑够才停；没给目标沿用老规矩（出到一个品就停）。
 * 调用上限与类目池上限两个刹车都要有，否则会跑飞。
 */
/**
 * 隐赚榜反推类目（2026-12-03 用户定调）：品只从隐赚榜来，类目跟着品走。
 *
 * 顺序：种子词各查 1 页隐赚榜 → 每条品自带子类目节点，按节点归堆 →
 * 堆得多的类目排前面 → 过发现层门禁 → 交给下游 getMarket 验类目。
 * 榜上没品的类目不会出现（没品的类目=进不去或没需求，不该占名单）。
 * 老做法是"先行业直筛出类目、再拿类目词搜隐赚"，搜出来的品 43% 不在这个类目里，
 * 被白扔；这里反过来，类目从品来，不扔。
 */
export async function stageIndexMarketsCore(
  {
    adapter,
    keywords = [],
    marketNarrow = NARROW.market,
    needMarkets = 12,
    maxKeywords = 8,
    pagesPerSeed = 1,
    seed = null,
    wordPrior = null,
    priorKey = null,
    priceMin = null,
    priceMax = null,
    salesMin = null,
    salesMax = null,
    excludeWords = [],
    skipWords = [],
    keepOrder = false,
    allowRegulated = false,
    strictChinaSeller = false,
    today = new Date(),
    log = null,
  } = {},
  pickWords,
) {
  // skipWords：这一轮已经捞过的词。"换一批词"时传进来，换的必须是真的新词
  //（2026-12-04 真跑：换词那一批 8 个里 3 个是上一批捞过的，白占名额、带不来新类目）
  const skip = new Set(
    (Array.isArray(skipWords) ? skipWords : []).map((w) => String(w).trim().toLowerCase()).filter(Boolean),
  );
  const pool = (Array.isArray(keywords) ? keywords : []).filter(
    (x) => typeof x === 'string' && x.trim() && !skip.has(x.trim().toLowerCase()),
  );
  if (!pool.length || typeof adapter?.listBoard !== 'function') {
    return {
      total: 0,
      skipped: [],
      loose: [],
      rescued: [],
      toppedUp: 0,
      failed: [],
      stoppedBy: null,
      topNodesUsed: [],
      list: [],
      keywordsUsed: [],
    };
  }
  const start = Number.isFinite(Number(seed)) ? Math.abs(Math.trunc(Number(seed))) : 0;
  const takeN = Math.min(Math.max(0, Math.trunc(Number(maxKeywords) || 0)), pool.length);
  const picked = pickWords({pool, keepOrder, takeN, start, wordPrior, priorKey});
  const byNode = new Map();
  const failed = [];
  let stoppedBy = null;
  let calls = 0;
  for (const term of picked) {
    let res;
    try {
      // 每个种子词可翻多页：一页 20 条，翻得越多池子越大（2026-12-03：只要 1 页时 10 个词只够 3 个可做）
      const pages = Math.max(1, Math.floor(Number(pagesPerSeed) || 1));
      const products = [];
      for (let page = 1; page <= pages; page += 1) {
        const one = await adapter.listBoard({term, page, priceMin, priceMax, salesMin, salesMax});
        calls += 1;
        if (!one || !Array.isArray(one.products)) break;
        products.push(...one.products);
        if (one.products.length < (adapter.pageSize ?? 20)) break;
      }
      res = {products};
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      stoppedBy = '调用上限';
      break;
    }
    if (!res || !Array.isArray(res.products)) {
      failed.push({keyword: term, why: '没取到'});
      continue;
    }
    for (const [i, row] of res.products.entries()) {
      // 适配器把类目归一化在 row.taxonomy 里（不是 row.subCategory）；下游判定认的是 toRow 之后的 subCategories
      const node = row?.taxonomy?.subCategory ?? null;
      const id = String(node?.nodeId ?? '').trim();
      if (!id || !node?.name) continue;
      if (isMissing(row?.salesMonthly)) continue;
      const cur = byNode.get(id) ?? {
        id,
        name: String(node.name),
        direction: String(row?.taxonomy?.category?.name ?? '').trim() || '隐赚',
        hits: 0,
        sales: 0,
        rows: [],
        keywords: new Set(),
        termHits: new Map(),
      };
      cur.hits += 1;
      cur.sales += Number(row.salesMonthly) || 0;
      cur.keywords.add(term);
      // 哪些词喂过这个类目、各喂了几条（2026-12-04）：类目过了门槛、能判的货不够时，按这个接着翻这些词的后面几页
      cur.termHits.set(term, (cur.termHits.get(term) ?? 0) + 1);
      // 同一个 ASIN 在多个词下重复出现时只留一条：这是"这个类目里低评高销成片"的计数，不是单款爆款
      if (row?.id) {
        const boardName = `隐赚榜「${term}」`;
        const seen = cur.rows.find((r) => r.id === String(row.id));
        if (seen) {
          // 换了个词又捞到同一个品：行还是一条，把这个词的名次也记上（名次只在这个词的榜内有意义）
          if (!seen.boards.some((x) => x.name === boardName)) seen.boards.push({name: boardName, rank: i + 1});
          seen.bestRank = Math.min(...seen.boards.map((x) => x.rank));
          seen.boardCount = seen.boards.length;
        } else {
          // 行带上"哪个方向词的隐赚榜、第几位"，和词榜行同一个形状（没带的话，后面和补拉的词榜行合并会崩）
          cur.rows.push(withBoard(toRow(row, i + 1, today), boardName, i + 1));
        }
      }
      byNode.set(id, cur);
    }
    log?.(
      `隐赚榜「${term}」${res.products.length} 条（每词最多 ${Math.max(1, Math.floor(Number(pagesPerSeed) || 1))} 页）`,
    );
  }
  // 同一个品在多个词下重复出现时，是按节点计数，不按 ASIN 去重——堆得高说明这个类目里"低评高销"成片，不是单个爆款
  const ranked = [...byNode.values()].sort(
    (a, b) => b.hits - a.hits || b.sales - a.sales || a.name.localeCompare(b.name),
  );
  const skipped = [];
  const list = [];
  for (const node of ranked) {
    if (list.length >= needMarkets) break;
    const verdict = discoveryPreFilter(
      {id: node.id, name: node.name, cpc: null, avgPrice: null, avgReviewCount: null, top3BrandShare: null},
      {marketNarrow, excludeWords, allowRegulated, strictChinaSeller, today},
    );
    if (!verdict.pass) {
      const reasons = verdict.reasons ?? [];
      skipped.push({...node, reasons, why: reasons.join('；')});
      continue;
    }
    list.push({
      rec: {id: node.id, name: node.name, direction: node.direction, indexHits: node.hits, indexSales: node.sales},
      score: null,
      tier: 0,
      weight: node.hits,
      // 已经捞到的品直接带下去判，不再按类目词重搜（重搜就是绕圈，还多花钱）
      indexRows: node.rows,
      // 喂过这个类目的词（命中多的在前）：货不够时按它接着翻隐赚榜的后面几页
      indexTerms: [...node.termHits.entries()].sort((a, b) => b[1] - a[1]).map(([term, hits]) => ({term, hits})),
    });
  }
  log?.(
    list.length
      ? `隐赚反推类目：${picked.length} 个种子词、${byNode.size} 个类目命中，留 ${list.length} 个进入市场验证（门禁剔除 ${skipped.length} 个）`
      : `隐赚反推类目：${picked.length} 个种子词没捞出可用类目（榜上没品=进不去或没需求，不拿别的通道补齐）`,
  );
  return {
    total: list.length,
    skipped,
    loose: [],
    rescued: [],
    toppedUp: 0,
    failed,
    stoppedBy,
    topNodesUsed: [],
    list,
    keywordsUsed: picked,
    calls,
  };
}

/**
 * 探路（2026-12-03）：只跑发现层，不扫类目、不查详情，~20–40 次调用。
 * 用途：先看这一批词能捞出多少类目、行业散不散，再决定给多少预算；避免一头扎进去烧 300 次。
 */
export async function probeDiscoveryCore(
  {
    adapter,
    keywords = [],
    marketNarrow = NARROW.market,
    needMarkets = 80,
    maxKeywords = 10,
    pagesPerSeed = 1,
    seed = 0,
    keepOrder = false,
    priceMin = null,
    priceMax = null,
    salesMin = null,
    salesMax = null,
    excludeWords = [],
    allowRegulated = false,
    strictChinaSeller = false,
    today = new Date(),
    log = null,
  } = {},
  pickWords,
) {
  const cats = await stageIndexMarketsCore(
    {
      adapter,
      keywords,
      marketNarrow,
      needMarkets,
      maxKeywords,
      pagesPerSeed,
      seed,
      keepOrder,
      priceMin,
      priceMax,
      salesMin,
      salesMax,
      excludeWords,
      allowRegulated,
      strictChinaSeller,
      today,
      log,
    },
    pickWords,
  );
  const industries = {};
  for (const x of cats.list) industries[x.rec.direction] = (industries[x.rec.direction] ?? 0) + 1;
  return {
    keywords: cats.keywordsUsed ?? [],
    categories: cats.list.length,
    skipped: cats.skipped.length,
    industries,
    sample: cats.list
      .slice(0, 15)
      .map((x) => ({id: x.rec.id, name: x.rec.name, direction: x.rec.direction, hits: x.rec.indexHits})),
    calls: cats.calls ?? null,
  };
}
