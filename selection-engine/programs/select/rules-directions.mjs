// rules-directions.mjs — 方向词池、轮换抽样与月销榜起页/合并（2026-12-18 由 rules.mjs 拆出，F-008 文件规模治理）。
// DOMAIN_LOOKUP 在模块加载时由 DIRECTION_DOMAINS 组装完成，供 rotateDirections 使用。
import {isMissing} from './rules-data.mjs';
import {mulberry32, seedNumber} from './random.mjs';
export {mulberry32, seedNumber};

/**
 * 跨 10 大日常轻小件安全行业词池（2026-12-03 清理毒词重构）：
 * 清掉此前会带出餐具/带电/刃具/化工/车型适配/服饰箱包/大件的 40+ 个毒词，
 * 保留非带电、非直接入口、非强适配、低退货、轻小可试水的日常刚需词；
 * DEFAULT_DIRECTIONS 按行业交错展开，rotateDirections 按行业轮询抽样。
 */
export const DIRECTION_DOMAINS = Object.freeze({
  homeOrg: Object.freeze([
    'storage organizer',
    'drawer organizer',
    'closet organizer',
    'laundry hamper',
    'hanging organizer',
    'over door organizer',
  ]),
  kitchenBath: Object.freeze([
    'shower caddy',
    'spice rack',
    'coaster',
    'cabinet organizer',
    'pan organizer',
    'placemat',
  ]),
  pet: Object.freeze([
    'cat scratching pad',
    'pet feeding mat',
    'dog leash',
    'cat litter mat',
    'pet hair remover',
    'pet toy basket',
  ]),
  outdoor: Object.freeze([
    'camping storage',
    'picnic blanket',
    'water bottle carrier',
    'dry bag',
    'beach towel clips',
    'camping gear organizer',
  ]),
  fitness: Object.freeze([
    'jump rope',
    'resistance bands',
    'foam roller',
    'exercise sliders',
    'hand grip strengthener',
    'yoga strap',
  ]),
  office: Object.freeze([
    'desk organizer',
    'desk pad',
    'file organizer',
    'bookends',
    'pen holder',
    'whiteboard organizer',
  ]),
  garden: Object.freeze([
    'plant hanger',
    'plant labels',
    'seed organizer',
    'garden kneel pad',
    'hose hanger',
    'potting mat',
  ]),
  autoClean: Object.freeze([
    'car cleaning brush',
    'windshield scraper',
    'trunk organizer',
    'car trash can',
    'detailing brush',
    'microfiber towel',
  ]),
  crafts: Object.freeze([
    'craft storage',
    'bead organizer',
    'bead storage',
    'yarn storage',
    'art supply organizer',
    'ribbon organizer',
  ]),
  toolsTravel: Object.freeze([
    'tool organizer',
    'shelf bracket',
    'wall hooks',
    'cable organizer bag',
    'toiletry bag',
    'jewelry organizer',
  ]),
});

const DOMAIN_LOOKUP = new Map();
for (const [domain, words] of Object.entries(DIRECTION_DOMAINS)) {
  for (const w of words) DOMAIN_LOOKUP.set(w.toLowerCase(), domain);
}

/** 交错展开：前 10 个词就是 10 个完全不同的行业 */
export const DEFAULT_DIRECTIONS = Object.freeze(
  (() => {
    const groups = Object.values(DIRECTION_DOMAINS);
    const maxLen = Math.max(...groups.map((g) => g.length));
    const out = [];
    for (let i = 0; i < maxLen; i += 1) {
      for (const g of groups) if (g[i]) out.push(g[i]);
    }
    return out;
  })(),
);

// ---------------------------------------------------------------- 每轮换批 + 月销榜 + 可做判定

/**
 * 每轮换一批方向词。
 * 为什么：方向词表固定时，蓝海分排前几的细分类目永远是那几个，跑三轮选出来的还是同一批品。
 * 用种子做确定性洗牌，取前 take 个；种子写进报告，同一种子可复现，换种子就是另一批。
 */

export function rotateDirections(directions, {seed = '1', take = null} = {}) {
  const list = [...(directions ?? [])];
  const rand = mulberry32(seedNumber(seed));
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  // 跨大类分层轮询（2026-12-02）：如果词池涵盖 ≥3 个已知大行业，先各自行业内洗牌、
  // 再洗行业顺序并轮询抽样，确保每轮抽到的方向词均匀分散在不同大类，不再扎堆家居收纳。
  const buckets = new Map();
  for (const w of list) {
    const dom = DOMAIN_LOOKUP.get(String(w ?? '').toLowerCase()) ?? '_custom';
    if (!buckets.has(dom)) buckets.set(dom, []);
    buckets.get(dom).push(w);
  }
  const realDomains = [...buckets.keys()].filter((k) => k !== '_custom');
  if (realDomains.length >= 3) {
    const keys = shuffle([...buckets.keys()]);
    for (const k of keys) shuffle(buckets.get(k));
    const interleaved = [];
    const maxLen = Math.max(...keys.map((k) => buckets.get(k).length));
    for (let i = 0; i < maxLen; i += 1) {
      for (const k of keys) {
        const w = buckets.get(k)[i];
        if (w !== undefined) interleaved.push(w);
      }
    }
    return take && take < interleaved.length ? interleaved.slice(0, take) : interleaved;
  }
  shuffle(list);
  return take && take < list.length ? list.slice(0, take) : list;
}
/**
 * 月销榜从第几页起读。未知页数时保守取 1–4；知道页数后在整个带内轮换（最多到第 24 页起）。
 * 为什么必须轮换：同一节点带内有 28–36 页（实测），永远读前 3 页的话，一天跑两轮就把那 60 个品挖完；
 * 往深页走月销更低、评论更少，反而更接近"低评高销"的目标池。
 * 起页由 seed + nodeId 决定：同一轮可复现，换种子换一段。
 */
export function salesPageStartFor({nodeId, seed, pages = 3, knownPageCount = null, maxStart = 24} = {}) {
  const span = knownPageCount ? Math.max(1, Math.min(knownPageCount - pages + 1, maxStart)) : 4;
  return 1 + (seedNumber(`${seed}:${nodeId}`) % span);
}

/** 两路货源合并：同一个 ASIN 只留一条，来源、两张榜的名次都记下，不悄悄丢任何一路 */
export function combineRows(indexRows = [], saleRows = []) {
  const map = new Map();
  const put = (r, source) => {
    const key = String(r.id);
    const hit = map.get(key);
    // 行不一定带榜（月销榜的行就没有）；带了才合并，没带的当空榜，不许因此崩
    const boards = Array.isArray(r.boards) ? r.boards : [];
    if (hit) {
      if (!hit.sources.includes(source)) hit.sources.push(source);
      if (source === 'sales' && isMissing(hit.salesRank)) hit.salesRank = r.rank;
      for (const b of boards) {
        if (!hit.boards.some((x) => x.name === b.name && x.rank === b.rank)) hit.boards.push(b);
      }
      // 榜合并完，"最好名次 / 上了几张榜"跟着榜重算，不沿用第一条行的旧值
      const ranks = hit.boards.map((x) => x.rank).filter((x) => !isMissing(x));
      if (ranks.length) hit.bestRank = Math.min(...ranks);
      hit.boardCount = hit.boards.length;
      return;
    }
    map.set(key, {
      ...r,
      boards,
      sources: [source],
      salesRank: source === 'sales' ? r.rank : null,
    });
  };
  for (const r of indexRows) put(r, 'index');
  for (const r of saleRows) put(r, 'sales');
  return [...map.values()];
}
