// vertical.mjs — "老运营的选题"：先自动挑一个垂类，再在垂类里排主力/试款。
//
// 职责：精铺按**一个垂类里做宽**来选。跨类目抓 15 个看着分散，其实供应链、广告打法、
// 运营经验全不共用，那不叫精铺。
// 用户不该被问"你要哪个垂类"：那是程序该算出来的事，人只审结果。
//
// 判定全部用程序可算的数：类目需求量级、价格带、Top3 集中度、Amazon 自营占比、
// 评论余量、退货率、季节性。不引入"我觉得这个方向好"。

/** 组词时忽略的泛词：这些词几乎所有类目都有，拿来聚类会把不相干的东西粘在一起 */

import {seeded} from './random.mjs';

export const CLUSTER_STOPWORDS = Object.freeze([
  'the',
  'for',
  'and',
  'with',
  'set',
  'set of',
  'pack',
  'pcs',
  'piece',
  'pieces',
  'inch',
  'inches',
  'large',
  'small',
  'mini',
  'item',
  'items',
  'count',
  'model',
  'style',
  'type',
  'new',
  'best',
  'top',
  'quality',
  'value',
  'organizer',
  'organizers',
  'organiser',
  'storage',
  'holder',
  'holders',
  'rack',
  'racks',
  'stand',
  'stands',
  'shelf',
  'shelves',
  'box',
  'boxes',
  'bin',
  'bins',
  'basket',
  'baskets',
  'bag',
  'bags',
  'container',
  'containers',
  'tray',
  'trays',
  'hook',
  'hooks',
  'home',
  'kitchen',
  'bathroom',
  'bedroom',
  'office',
  'wall',
  'door',
  'desk',
  'cabinet',
  'closet',
  'accessories',
  'accessory',
  'decor',
  'decorations',
  'gift',
  'gifts',
  'women',
  'men',
  'kids',
  'adult',
  'portable',
  'adjustable',
  'foldable',
  'stackable',
  'multi',
  'function',
  'functional',
  'universal',
  'premium',
  'heavy',
  'duty',
  'stainless',
  'steel',
  'plastic',
  'wood',
  'wooden',
  'metal',
  'silicone',
  'black',
  'white',
  'grey',
  'gray',
  'blue',
  'green',
  'pink',
  'red',
  'clear',
  'transparent',
  'large capacity',
]);
export const normalize = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export const tokensOf = (s) =>
  normalize(s)
    .split(' ')
    .filter((t) => t && t.length > 2 && !CLUSTER_STOPWORDS.includes(t));
// 方向词聚类要保留"功能词"：storage organizer / drawer organizer / closet organizer 本来就是一族的，
// 把 organizer 当泛词丢掉，就永远聚不出垂类。功能词只在方向词里保留，类目名里仍是泛词。
export const FUNCTIONAL_WORDS = Object.freeze([
  'organizer',
  'organizers',
  'organiser',
  'storage',
  'holder',
  'holders',
  'rack',
  'racks',
  'shelf',
  'shelves',
  'basket',
  'baskets',
  'tray',
  'trays',
  'hook',
  'hooks',
  'container',
  'containers',
]);
export const DIRECTION_STOPWORDS = new Set(CLUSTER_STOPWORDS.filter((w) => !FUNCTIONAL_WORDS.includes(w)));
export const tokensOfDirection = (s) =>
  normalize(s)
    .split(' ')
    .filter((t) => t && t.length > 2 && !DIRECTION_STOPWORDS.has(t));
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const clamp01 = (x) => Math.max(0, Math.min(1, x));
/**
 * 把候选细分类目按"共用词"聚成垂类。
 * 例：shower caddy / shower shelves / shower curtain → shower 一族；
 *     garlic press / garlic peeler → garlic 一族。
 * 每个类目只进一个族（先到先得，按传入顺序）。
 * @param {Array<{id:string,name:string,direction?:string}>} markets
 * @returns {Array<{key:string, tokens:string[], markets:object[]}>}
 */
export function clusterByKeyword(markets) {
  const clusters = [];
  for (const m of markets ?? []) {
    const toks = [...new Set([...tokensOf(m?.name), ...tokensOfDirection(m?.direction)])];
    if (!toks.length) continue;
    // 找共同非泛词最多的族；没有就新建
    let best = null;
    let bestShared = 0;
    for (const c of clusters) {
      const shared = toks.filter((t) => c.tokens.includes(t));
      if (shared.length > bestShared) {
        best = c;
        bestShared = shared.length;
      }
    }
    if (best) {
      best.markets.push(m);
      for (const t of toks) if (!best.tokens.includes(t)) best.tokens.push(t);
    } else {
      clusters.push({key: toks[0], tokens: [...toks], markets: [m]});
    }
  }
  // 族名取"覆盖类目最多的词"，读起来像垂类名
  for (const c of clusters) {
    const freq = new Map();
    for (const m of c.markets)
      for (const t of new Set([...tokensOf(m?.name), ...tokensOfDirection(m?.direction)]))
        freq.set(t, (freq.get(t) ?? 0) + 1);
    const top = [...freq.entries()].sort(
      (a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]),
    )[0];
    if (top) c.key = top[0];
  }
  return clusters.filter((c) => c.markets.length > 1);
}
export const median = (xs) => {
  const a = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};
/**
 * 给一个垂类打分。分数只用类目记录里的数，不猜。
 * @param {{markets:object[]}} cluster
 * @param {{priceMin?:number, priceMax?:number, minCategories?:number}} [opts]
 */
export function scoreCluster(cluster, {priceMin = 15, priceMax = 45, minCategories = 6} = {}) {
  const ms = cluster?.markets ?? [];
  const recs = ms.map((m) => m.rec ?? m);
  const prices = recs.map((r) => num(r?.demand?.avgPrice)).filter((x) => x !== null);
  const sales = recs.map((r) => num(r?.demand?.monthlySalesVolume)).filter((x) => x !== null);
  const top3 = recs.map((r) => num(r?.competition?.top3ProductShare)).filter((x) => x !== null);
  const owned = recs.map((r) => num(r?.competition?.amazonOwnedShare)).filter((x) => x !== null);
  const headroom = recs.map((r) => num(r?.competition?.reviewHeadroomPct)).filter((x) => x !== null);
  const returns = recs.map((r) => num(r?.quality?.returnRate)).filter((x) => x !== null);
  const seasonalCount = recs.filter((r) => r?.seasonal).length;
  // 类目接口（category_report）不给旺季月份：seasonal 字段缺失时不能当"全年款"，
  // 那会把圣诞装饰算成全年生意。缺数据按中性 0.5 计，报告里写"季节性未判"。
  const seasonKnown = recs.some((r) => r && r.seasonal !== undefined && r.seasonal !== null);

  const medianPrice = median(prices);
  const medianSales = median(sales);
  const parts = {
    // 需求：月销 5 万算 0 分，50 万算 1 分（对数）
    demand:
      medianSales === null
        ? 0
        : clamp01(
            (Math.log10(Math.max(1, medianSales)) - Math.log10(50000)) / (Math.log10(500000) - Math.log10(50000)),
          ),
    // 竞争：Top3 产品份额越低越好；Amazon 自营占比越高越难
    competition:
      top3.length === 0 ? 0 : clamp01(1 - median(top3) / 100) * (owned.length ? clamp01(1 - median(owned) / 100) : 0.6),
    // 新人余量：评论 ≤500 的品能分到多少月销
    headroom: headroom.length ? clamp01(median(headroom) / 100) : 0,
    // 价格带：落在精铺带内得满分，出带按距离扣
    priceFit:
      medianPrice === null
        ? 0
        : medianPrice >= priceMin && medianPrice <= priceMax
          ? 1
          : clamp01(
              1 - Math.min(Math.abs(medianPrice - priceMin), Math.abs(medianPrice - priceMax)) / Math.max(priceMax, 1),
            ),
    // 全年款优于季节款；旺季数据缺失时按中性，不假装是全年款
    season: seasonKnown ? 1 - seasonalCount / Math.max(1, ms.length) : 0.5,
    // 退货：类目退货率 0 得 1，10% 以上得 0
    returns: returns.length ? clamp01(1 - median(returns) / 10) : 0,
  };
  const weights = {demand: 0.3, competition: 0.25, headroom: 0.15, priceFit: 0.15, season: 0.1, returns: 0.05};
  const base = Object.entries(weights).reduce((s, [k, w]) => s + parts[k] * w, 0);
  // 宽度：一个垂类至少 minCategories 个细分类目才撑得起一批 SKU，不够就按比例缩
  const width = clamp01(ms.length / minCategories);
  const score = base * width;

  const reasons = [];
  if (medianPrice !== null) reasons.push(`类目均价中位 $${medianPrice.toFixed(0)}`);
  if (medianSales !== null) reasons.push(`月销中位 ${Math.round(medianSales / 1000)}k`);
  if (top3.length) reasons.push(`Top3 产品份额中位 ${median(top3).toFixed(0)}%`);
  if (owned.length) reasons.push(`自营占比中位 ${median(owned).toFixed(0)}%`);
  if (headroom.length) reasons.push(`评论≤500 的品能分到 ${median(headroom).toFixed(0)}% 月销`);
  if (returns.length) reasons.push(`类目退货率中位 ${median(returns).toFixed(1)}%`);
  reasons.push(
    seasonKnown ? (seasonalCount ? `${seasonalCount} 个季节类目` : '全是全年款') : '季节性未判（类目接口没给旺季月份）',
  );
  if (ms.length < minCategories) reasons.push(`只有 ${ms.length} 个细分类目，撑不起一批`);

  return {
    ok: ms.length >= minCategories,
    score: Number(score.toFixed(3)),
    parts,
    reasons,
    medianPrice,
    medianSales,
    categories: ms.length,
  };
}
/**
 * 自动选垂类：不把选择权丢给用户。返回前 3 名与"为什么是它"。
 * @param {Array<object>} markets 已排好序的细分类目（含 rec）
 * @param {{minCategories?:number, priceMin?:number, priceMax?:number}} [opts]
 */
export function pickVertical(markets, opts = {}) {
  const {minCategories = 6} = opts;
  const clusters = clusterByKeyword(markets).map((c) => ({...c, ...scoreCluster(c, {...opts, minCategories})}));
  const ranked = clusters
    .filter((c) => c.ok)
    .sort((a, b) => b.score - a.score)
    .map((c) => ({
      key: c.key,
      tokens: c.tokens,
      categories: c.categories,
      score: c.score,
      parts: c.parts,
      reasons: c.reasons,
      ids: c.markets.map((m) => String(m.id)),
    }));
  if (!ranked.length) {
    return {ok: false, ranked: [], note: `没有哪个垂类能凑够 ${minCategories} 个细分类目——方向词太散，加词或换批再跑`};
  }
  return {ok: true, best: ranked[0], ranked: ranked.slice(0, 3), note: null};
}
/** 类目名 → 能当 search_name 用的榜词（2026-12-01）：
 *  隐赚榜的 search_name 是"买家会搜的说法"，不是平台类目名。
 *  "Bed Pillows & Positioners" 直接当搜索词是 0 条，"bed pillows" 才有货。
 *  规则：去掉 & / 标点 / 平台腔（organization、accessories、sets…），取前 3 个词。 */
export function boardWordForCategory(name) {
  const drop = new Set([
    'and',
    'the',
    'for',
    'with',
    'organization',
    'organizer',
    'organizers',
    'accessories',
    'accessory',
    'products',
    'product',
    'collections',
    'collection',
    'sets',
    'set',
    'kits',
    'kit',
    'supplies',
    'supply',
    'gear',
    'equipment',
  ]);
  const words = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !drop.has(w));
  // 只取前两个词：三个词会把"平台分类后缀"带进去（bed pillows positioners 搜不到货）
  return words.slice(0, 2).join(' ').trim() || null;
}
export const gapOf = (c) => (typeof c?.econ?.gapPt === 'number' ? c.econ.gapPt.toFixed(1) : '待核');
export const watchReason = (c, {capitalCapUsd, trialGap}) => {
  const cap = c?.capital?.cashRequiredUsd;
  if (cap !== null && cap !== undefined && cap > capitalCapUsd)
    return `首单 $${Math.round(cap)} 超过上限 $${capitalCapUsd}`;
  if (c?.econ?.gapPt === null || c?.econ?.gapPt === undefined)
    return '广告余量判不了（平台不给点击价 / 转化率，账里没扣广告费；想分档加 --assume-ad-share）';
  return `余量 ${gapOf(c)}pt，不到试款线 ${trialGap}pt`;
};
export const shortfallNote = (got, target) =>
  got >= target ? null : `只凑到 ${got} 个够格的（目标 ${target}）——不拿观察档凑数，差 ${target - got} 个`;

/**
 * 一批深挖结果 → 老运营的三档：主力（≥15pt）/ 试款（10–15pt）/ 观察（其余）。
 * 资金上限单列：超过上限的品，再好也不进主力——精铺不能一个品压掉半批的钱。
 * @param {Array<object>} candidates
 * @param {{capitalCapUsd?:number, mainGap?:number, trialGap?:number, target?:number}} [opts]
 */
export function buildTrialPlan(candidates, {capitalCapUsd = 500, mainGap = 15, trialGap = 10, target = 15} = {}) {
  const rows = (candidates ?? []).filter((c) => c?.trial?.ready === true);
  const tier = (c) => {
    const gap = c?.econ?.gapPt;
    const cap = c?.capital?.cashRequiredUsd;
    if (gap === null || gap === undefined) return 'watch';
    if (cap !== null && cap !== undefined && cap > capitalCapUsd) return 'watch';
    if (gap >= mainGap) return 'main';
    if (gap >= trialGap) return 'trial';
    return 'watch';
  };
  const main = [];
  const trial = [];
  const watch = [];
  for (const c of rows) {
    const t = tier(c);
    if (t === 'main') main.push(c);
    else if (t === 'trial') trial.push(c);
    else
      watch.push({
        ...c,
        // 进得了这份清单（trial.ready）却分不了档的，只剩两种：首单超上限、广告余量判不了。
        // 2026-12-08：后者是平台不给点击价 / 转化率（沃尔玛 / TikTok / Shopee / Temu），照实写，别写成"余量待核、不到线"
        planReason: watchReason(c, {capitalCapUsd, trialGap}),
      });
  }
  const byGap = (a, b) => (b?.econ?.gapPt ?? -999) - (a?.econ?.gapPt ?? -999);
  main.sort(byGap);
  trial.sort(byGap);
  const picked = [...main, ...trial].slice(0, target);
  return {
    main,
    trial,
    watch,
    picked,
    shortfall: Math.max(0, target - main.length - trial.length),
    note: shortfallNote(main.length + trial.length, target),
  };
}
/** 垂类种子词：横跨 8 大主流行业，不再全困在家居收纳里。 */
export const VERTICAL_SEEDS = Object.freeze([
  'storage organizer',
  'kitchen gadget',
  'pet supplies',
  'camping accessories',
  'car organizer',
  'garden tools',
  'office organizer',
  'fitness accessories',
]);
/** 同一个种子的可复现伪随机数（与 rules.mjs 的 mulberry32 同算法，避免两个文件互相 import 成环） */
export {seeded};
export const shuffled = (arr, rand) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
/**
 * 跨大类取样计划（2026-12-02）：以前只从 Home & Kitchen 一个大类往下找，
 * 现在按种子轮换挑几个大类、每个大类里再按种子挑几个垂类，总数与旧版持平（count × perDepartment）。
 * 换种子就换一批大类与垂类——跑几轮就能覆盖到户外、宠物、汽配、办公、手工这些以前永远轮不到的行业。
 * @param {Array<{id:string,name:string,children:Array<{id:string,name:string}>}>} tops 一级大类（带二级子类）
 * @param {{seed?:string, count?:number, perDepartment?:number}} [opts]
 * @returns {Array<{department:object, v:object}>}
 */
export function pickDepartments(tops, {seed = '1', count = 4, perDepartment = 3} = {}) {
  const rand = seeded(seed);
  const usable = (tops ?? []).filter((t) => t?.children?.length);
  const depts = shuffled(usable, rand).slice(0, Math.max(1, count));
  const plan = [];
  for (const department of depts) {
    for (const v of shuffled(department.children, rand).slice(0, Math.max(1, perDepartment)))
      plan.push({department, v});
  }
  return plan;
}
/**
 * 要试的垂类（2026-12-02）：第一个取分数最高的；后面的优先从**别的大类**里取分数最高的，
 * 不同大类的都取过了才回头取同大类。保证一批候选尽量跨行业，不会两个垂类都落在同一个大类里。
 * @param {Array<{score:number, department:string}>} ranked 已按分数降序
 * @param {number} [maxAttempts=2]
 */
export function pickVerticalAttempts(ranked, maxAttempts = 2) {
  const rest = [...(ranked ?? [])];
  const out = [];
  while (rest.length && out.length < Math.max(1, maxAttempts)) {
    const takenDepts = new Set(out.map((x) => x.department));
    const idx = rest.findIndex((x) => !takenDepts.has(x.department));
    out.push(rest.splice(idx === -1 ? 0 : idx, 1)[0]);
  }
  return out;
}
/**
 * 从"每个种子词带回多少可用细分类目"里挑垂类：类目多的优先，数量相同看总月销。
 * @param {Array<{seed:string, rows:object[]}>} results
 * @param {{minCategories?:number}} [opts]
 */
export function chooseSeed(results, {minCategories = 4} = {}) {
  const scored = (results ?? [])
    .map((r) => {
      const rows = (r?.rows ?? []).filter(Boolean);
      const sales = rows.map((x) => num((x.rec ?? x)?.demand?.monthlySalesVolume)).filter((x) => x !== null);
      return {seed: r.seed, rows, categories: rows.length, medianSales: median(sales)};
    })
    .filter((r) => r.categories >= minCategories)
    .sort((a, b) => b.categories - a.categories || (b.medianSales ?? 0) - (a.medianSales ?? 0));
  if (!scored.length) {
    return {ok: false, seeds: [], note: `没有哪个垂类词能带回 ${minCategories} 个以上可用细分类目——换种子或加词`};
  }
  return {ok: true, best: scored[0], ranked: scored.slice(0, 3), note: null};
}
