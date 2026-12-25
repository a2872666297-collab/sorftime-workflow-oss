// programs/select/physical-prior.mjs — "能不能过重量 / 运费线"的实测先验（2026-12-03 夜）
//
// 为什么要有这张表：选品的详情调用（查重量和运费，每类目 4–6 次）以前靠手写的"像大件 / 像轻小"关键词排先后。
// 2026-12-03 实测：低门槛预设当天查了 700 多次详情，只有约四分之一同时过"≤1kg"和"履约费占售价 ≤25%"；
// 而过不过跟三件查详情之前就能看见的事强相关——售价档、类目核心名词、标题用词（刷子 / 挂钩类大半能过，
// 收纳盒 / 储物 / 箱子类几乎全栽）。手写的形态表还有错：把"托盘"排最前，实测通过率垫底。
//
// 这张表把"什么样的品以前过了"现算出来，给三处排先后。都只影响先后，不改任何判定（铁律 4）：
//   1) 类目先后：核心名词实测出货少的类目排到最后；实测好的和没数的没差别，不单独提前
//      （留一验证：出货类目占比 实测好 ≈ 没数 > 实测差，见 audit/physical-prior-build.mjs）
//   2) 详情候选：三条手工线索（像大件 / 像轻小 / 偏低价）分不出先后时，用它打破平局
//      （按时间切一半学一半考过：把握分从低到高有信号，但拿它整段替换手工线索没赢，所以只当平局裁决）
//   3) 方向词：名词实测能出货的词先取，实测出货少的词最后取，没数的居中（换种子换的是"没数"那一带）
// 没接进来的用法（留出检验没赢，不上）：按售价挑详情、"没一个像能过的就不查详情"（省不了几次还误杀）。
// 另有一个不靠这张表、发现层一回来就能算的信号：类目在隐赚榜里的售价构成（INDEX_PRICE_SIGNAL）。
// 数字全部来自 detail 调用的实际返回（铁律 3 / 11）：每次选品跑完把本轮的详情结果累加进去，不写死任何通过率。
// 表按"平台:站点"分开记（币种、运费结构不同）；不按预设分——线不同的预设会混进同一张表，目前只有低门槛预设开了线。
// ⚠️ 表记的是"当时那套线下过没过"：改了线的预设，旧记录不自动作废，读的时候要记得这一点。
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';

/** 表的结构版本：改了"通过"的定义或分档办法就 +1，旧表作废重算。
 *  2 = 2026-12-04 低门槛预设的履约费占售价线 25% → 30%（用户同意）：重算 node selection-engine/audit/physical-prior-build.mjs --write
 *  3 = 2026-12-04 晚 履约费占售价改成只提醒、不当硬线（用户定调）："通过"只看重量线，重算
 *      node selection-engine/audit/physical-prior-build.mjs --days=14 --write（不给 --fee 就只按重量线学） */
export const PHYSICAL_PRIOR_VERSION = 3;

/** 售价分档的边界（美元口径，自定线）。档位是按实测的"栽在哪条线上"划的：低价档栽运费占比，高价档栽超重 */
export const PRICE_BUCKET_EDGES = Object.freeze([22, 26, 30, 36, 45]);

/** 平滑强度（当成"多少条未知样本"）：样本少的档位往总通过率靠，不让一两条记录说了算 */
export const SMOOTH = Object.freeze({base: 12, price: 20, noun: 12, node: 10, token: 10});

/** 样本下限：少于这个数的档位 / 名词 / 词不参与打分（只影响先后，不冒险） */
export const MIN_PROBES = Object.freeze({noun: 8, node: 5, token: 15});

/** 单个信号最多把把握放大 / 缩小到几倍，最终把握夹在这个范围（不让一个词把分打到 0 或 1） */
const LR_CLIP = Object.freeze({lo: 0.3, hi: 2.5});
const SCORE_CLIP = Object.freeze({lo: 0.01, hi: 0.97});

/** 方向词分带：名词通过率 ≥ GOOD 算"出得了货"，< BAD 且样本够多算"出货少"，其余算"没数" */
export const WORD_BANDS = Object.freeze({good: 0.3, bad: 0.15, badMinProbes: 15});

/** 类目分层的线：通过率 ≥ TIER1 正常排（1），低于它沉到最后（2）；没数按正常排（老行为）。实测好的不单独提前 */
export const CATEGORY_TIERS = Object.freeze({tier1: 0.18});

/**
 * 发现层的售价构成（2026-12-03 夜）：一个类目在隐赚榜里的品，便宜的不多 → 多半是大件 → 出货少。
 * 这个信号在花任何类目调用之前就看得见。留出检验（把类目反复对半切，一半挑线、另一半看结果）：
 *   便宜品占比低的类目，出货类目占比明显低于其余类目，挑中的线稳定；复现：node selection-engine/audit/index-price-holdout.mjs
 * 三条都是自定线（铁律 4），只在美国站、美元、开了重量或履约费线时用；只排先后，不删类目、不改判定。
 */
export const INDEX_PRICE_SIGNAL = Object.freeze({cheapBelowUsd: 24, minRows: 10, demoteBelow: 0.25});

/** 标题里不值得统计的词：介词冠词连词，还有到处都是的泛词 */
const STOP_TOKENS = new Set([
  'for',
  'with',
  'and',
  'the',
  'of',
  'in',
  'to',
  'a',
  'an',
  'on',
  'or',
  'by',
  'at',
  'from',
  'your',
  'you',
  'our',
  'inch',
  'inches',
  'pack',
  'set',
  'piece',
  'pieces',
  'pcs',
]);

/** 类目名 / 方向词里的泛词尾巴：不是核心名词 */
const GENERIC_TAILS = new Set([
  'accessory',
  'accessories',
  'product',
  'products',
  'supply',
  'supplies',
  'set',
  'sets',
  'kit',
  'kits',
]);

const bucketLabel = (lo, hi) => (hi === Infinity ? `${lo}+` : `${lo}-${hi}`);
const BUCKETS = PRICE_BUCKET_EDGES.map((hi, i) => [i === 0 ? 0 : PRICE_BUCKET_EDGES[i - 1], hi]).concat([
  [PRICE_BUCKET_EDGES[PRICE_BUCKET_EDGES.length - 1], Infinity],
]);

/** 售价落在哪一档；没有售价返回 null */
export function priceBucketOf(price) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return null;
  const b = BUCKETS.find(([, hi]) => p < hi) ?? BUCKETS[BUCKETS.length - 1];
  return bucketLabel(b[0], b[1]);
}

/** 类目名 / 方向词的核心名词（每一段 & , and 的最后一个实词，去复数、英式拼写归一） */
export function headNounsOf(name) {
  const out = [];
  for (const seg of String(name ?? '')
    .toLowerCase()
    .split(/&|,|\band\b/)) {
    const toks = seg.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = toks.length - 1; i >= 0; i--) {
      const tok = toks[i];
      if (GENERIC_TAILS.has(tok) && i > 0) continue;
      if (GENERIC_TAILS.has(tok)) break;
      const singular = tok
        .replace(/isers?$/, (m) => (m.endsWith('s') ? 'izers' : 'izer'))
        .replace(/isation$/, 'ization')
        .replace(/ies$/, 'y')
        .replace(/(ch|sh|x|z|ss)es$/, '$1')
        .replace(/(?<!s|u|i)s$/, '');
      out.push(singular);
      break;
    }
  }
  return out;
}

/** 标题里的词：单词（≥3 个字母）+ 相邻两词（"2 tier" / "under sink" 这类组合单独算） */
export function titleTokens(title) {
  const w = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set();
  for (let i = 0; i < w.length; i++) {
    const t = w[i];
    if (/^[a-z.]{3,}$/.test(t) && !STOP_TOKENS.has(t)) out.add(t);
    if (i < w.length - 1) {
      const bi = `${t} ${w[i + 1]}`;
      if (
        (/^\d/.test(t) || /^[a-z]{3,}$/.test(t)) &&
        /^[a-z]{3,}$/.test(w[i + 1]) &&
        !STOP_TOKENS.has(t) &&
        !STOP_TOKENS.has(w[i + 1])
      )
        out.add(bi);
    }
  }
  return [...out];
}

/** 这个品过没过重量线和运费线。缺任何一项返回 null（判不了的不进表，不补 0 也不当通过） */
export function physicalPassOf({weightKg, fulfillmentShare, weightKgMax = null, fulfillmentShareMax = null} = {}) {
  const w = Number.isFinite(Number(weightKg)) && weightKg !== null ? Number(weightKg) : null;
  const f = Number.isFinite(Number(fulfillmentShare)) && fulfillmentShare !== null ? Number(fulfillmentShare) : null;
  const useW = weightKgMax !== null && weightKgMax !== undefined;
  const useF = fulfillmentShareMax !== null && fulfillmentShareMax !== undefined;
  if (!useW && !useF) return null;
  if (useW && w === null) return null;
  if (useF && f === null) return null;
  if (useW && w <= 0) return null;
  if (useF && f <= 0) return null;
  if (useW && w > Number(weightKgMax)) return false;
  if (useF && f > Number(fulfillmentShareMax)) return false;
  return true;
}

export function emptyPhysicalPrior() {
  return {version: PHYSICAL_PRIOR_VERSION, sites: {}};
}

export function physicalPriorKey({platform = null, site = null} = {}) {
  return `${String(platform ?? '')}:${String(site ?? '')}`;
}

const bump = (bag, key, passed) => {
  const cur = bag[key] ?? {probed: 0, passed: 0};
  bag[key] = {probed: cur.probed + 1, passed: cur.passed + (passed ? 1 : 0)};
};

const siteBucket = (prior, key) => {
  const p = prior ?? emptyPhysicalPrior();
  return {...p, sites: {...(p.sites ?? {}), [key]: p.sites?.[key] ?? emptySite()}};
};
const emptySite = () => ({asOf: null, base: {probed: 0, passed: 0}, byPrice: {}, byNoun: {}, byNode: {}, byToken: {}});

/**
 * 把一批详情结果累加进表（不改动入参，返回新表）。只收"过 / 没过"判得了的：判不了的不进表。
 * @param {object} observations [{title, price, categoryName, nodeId, passed}]，passed 必须是 true / false
 */
export function recordPhysicalProbes(prior, key, observations, {day = null} = {}) {
  const next = siteBucket(prior, key);
  const s = next.sites[key];
  for (const o of observations ?? []) {
    if (o?.passed !== true && o?.passed !== false) continue;
    s.base = {probed: (Number(s.base?.probed) || 0) + 1, passed: (Number(s.base?.passed) || 0) + (o.passed ? 1 : 0)};
    const pb = priceBucketOf(o.price);
    if (pb) bump(s.byPrice, pb, o.passed);
    const nodeId = String(o.nodeId ?? '').trim();
    if (nodeId) bump(s.byNode, nodeId, o.passed);
    for (const noun of new Set(headNounsOf(o.categoryName))) bump(s.byNoun, noun, o.passed);
    for (const tok of titleTokens(o.title)) bump(s.byToken, tok, o.passed);
  }
  if (day) s.asOf = day;
  return next;
}

/** 平滑通过率：(过了几个 + 强度 × 总通过率) ÷ (查了几个 + 强度) */
export function smoothedRate(entry, base, strength) {
  const probed = Number(entry?.probed) || 0;
  const passed = Number(entry?.passed) || 0;
  return (passed + strength * base) / (probed + strength);
}

const siteOf = (prior, key) => prior?.sites?.[key] ?? null;
const baseRateOf = (site) => smoothedRate(site?.base, 0.25, SMOOTH.base);

/** 某个核心名词的实测通过率；样本不够返回 null */
export function nounPassRate(prior, key, noun) {
  const site = siteOf(prior, key);
  const e = site?.byNoun?.[noun];
  if (!e || (Number(e.probed) || 0) < MIN_PROBES.noun) return null;
  return {rate: smoothedRate(e, baseRateOf(site), SMOOTH.noun), probed: Number(e.probed)};
}

/**
 * 一个类目的形态通过率：自己查过 ≥5 个详情就用自己的，不然借同名核心名词的经验，都没有返回 null。
 * 只认"形态事实"，不随预设的别的线变——它只用于排序和要不要查详情。
 */
export function categoryFormRate(prior, key, {name = null, nodeId = null} = {}) {
  const site = siteOf(prior, key);
  if (!site) return null;
  const base = baseRateOf(site);
  const node = site.byNode?.[String(nodeId ?? '').trim()];
  if (node && (Number(node.probed) || 0) >= MIN_PROBES.node) {
    return {rate: smoothedRate(node, base, SMOOTH.node), probed: Number(node.probed), by: 'node'};
  }
  const nouns = headNounsOf(name);
  const known = nouns.map((n) => site.byNoun?.[n]).filter((e) => e && (Number(e.probed) || 0) >= MIN_PROBES.noun);
  if (!known.length) return null;
  const probed = known.reduce((n, e) => n + Number(e.probed), 0);
  const passed = known.reduce((n, e) => n + Number(e.passed), 0);
  return {rate: smoothedRate({probed, passed}, base, SMOOTH.noun), probed, by: 'noun'};
}

/** 类目排在第几层：1 正常，2 沉到最后（见 CATEGORY_TIERS）；没数返回 1 */
export function categoryFormTier(prior, key, rec) {
  const r = categoryFormRate(prior, key, {name: rec?.name, nodeId: rec?.id ?? rec?.nodeId});
  if (!r) return 1;
  return r.rate >= CATEGORY_TIERS.tier1 ? 1 : 2;
}

/**
 * 发现层捞到的品的售价构成 → 这个类目排正常（1）还是沉底（2）。
 * 只在美国站（USD）且开了线时生效；品不够 minRows 条判不了，按正常排。
 * @param {Array} rows 发现层捞到的品（归一化后的行，带 price）
 */
export function indexPriceTier(rows, {site = null, currency = null, enabled = false} = {}) {
  if (!enabled || String(site ?? '').toUpperCase() !== 'US' || String(currency ?? '').toUpperCase() !== 'USD') return 1;
  const prices = (Array.isArray(rows) ? rows : [])
    .map((r) => Number(r?.priceUsd ?? r?.price))
    .filter((p) => Number.isFinite(p) && p > 0);
  if (prices.length < INDEX_PRICE_SIGNAL.minRows) return 1;
  const cheap = prices.filter((p) => p < INDEX_PRICE_SIGNAL.cheapBelowUsd).length / prices.length;
  return cheap < INDEX_PRICE_SIGNAL.demoteBelow ? 2 : 1;
}

/** 方向词属于哪一带：good（名词实测出得了货）/ mid（没数或居中）/ bad（实测出货少） */
export function directionWordBand(prior, key, term) {
  const nouns = headNounsOf(term);
  let best = null;
  for (const n of nouns) {
    const r = nounPassRate(prior, key, n);
    if (r && (!best || r.probed > best.probed)) best = {...r, noun: n};
  }
  if (!best) return {band: 'mid', rate: null, probed: 0, noun: nouns[0] ?? null};
  if (best.rate >= WORD_BANDS.good) return {band: 'good', ...best};
  if (best.rate < WORD_BANDS.bad && best.probed >= WORD_BANDS.badMinProbes) return {band: 'bad', ...best};
  return {band: 'mid', ...best};
}

/**
 * 这轮用哪些方向词（隐赚发现层）。有表时按带取：出得了货的词先取，再取没数的（要去学），实测出货少的最后；
 * 每一带里面仍按种子轮换起点，所以换种子换的是"没数"那一带里的词，好的词不会被种子转掉。
 * 没有表（或这个站点没数、所有词都没数）就是老行为：整个词池按种子轮换取前 take 个。
 * @param {string[]} pool 方向词池（进来的顺序已经是按种子打乱过的）
 * @param {{seed?:number, take?:number, prior?:object|null, key?:string|null}} p
 */
export function pickDirectionWords(pool, {seed = 0, take = null, prior = null, key = null} = {}) {
  const list = (pool ?? []).filter((x) => typeof x === 'string' && x.trim());
  const n = Math.max(0, Math.floor(Number(take) || 0));
  const start = Math.max(0, Math.trunc(Number(seed) || 0));
  const plain = list.map((w, i) => list[(start + i) % list.length]).slice(0, n);
  if (!prior || !key) return plain;
  const groups = {good: [], mid: [], bad: []};
  for (const w of list) groups[directionWordBand(prior, key, w).band].push(w);
  const picked = [];
  for (const band of ['good', 'mid', 'bad']) {
    const arr = groups[band];
    const off = arr.length ? start % arr.length : 0;
    for (let i = 0; i < arr.length && picked.length < n; i += 1) picked.push(arr[(off + i) % arr.length]);
  }
  // 一带都没分出来（全是"没数"）→ 等价于整个池子按种子轮换，直接还老行为的结果
  return groups.good.length + groups.bad.length > 0 ? picked : plain;
}

/**
 * 一个候选"能过重量线和运费线"的把握（0–1）。把售价档、类目核心名词、标题用词三样实测通过率
 * 各自相对总通过率放大 / 缩小，再乘起来；每个信号都打折、都夹上下限，免得一个词说了算。
 * 没有表（或这个站点没数）返回 null。
 */
export function physicalPassScore(prior, key, {title = null, price = null, categoryName = null, nodeId = null} = {}) {
  const site = siteOf(prior, key);
  if (!site || (Number(site.base?.probed) || 0) < SMOOTH.base) return null;
  const base = baseRateOf(site);
  const parts = [{label: '总通过率', rate: base, probed: Number(site.base.probed)}];
  let score = base;
  const pb = priceBucketOf(price);
  if (pb && site.byPrice?.[pb]) {
    const r = smoothedRate(site.byPrice[pb], base, SMOOTH.price);
    score *= Math.max(LR_CLIP.lo, Math.min(LR_CLIP.hi, r / base)) ** 0.9;
    parts.push({label: `售价 ${pb}`, rate: r, probed: Number(site.byPrice[pb].probed)});
  }
  const node = site.byNode?.[String(nodeId ?? '').trim()];
  let nounRate = null;
  if (node && (Number(node.probed) || 0) >= MIN_PROBES.node) {
    nounRate = smoothedRate(node, base, SMOOTH.node);
    parts.push({label: '本类目实测', rate: nounRate, probed: Number(node.probed)});
  } else {
    const known = headNounsOf(categoryName)
      .map((n) => ({n, e: site.byNoun?.[n]}))
      .filter((x) => x.e && (Number(x.e.probed) || 0) >= MIN_PROBES.noun);
    if (known.length) {
      const probed = known.reduce((s, x) => s + Number(x.e.probed), 0);
      const passed = known.reduce((s, x) => s + Number(x.e.passed), 0);
      nounRate = smoothedRate({probed, passed}, base, SMOOTH.noun);
      parts.push({label: `核心名词 ${known.map((x) => x.n).join('/')}`, rate: nounRate, probed});
    }
  }
  if (nounRate !== null) score *= Math.max(LR_CLIP.lo, Math.min(LR_CLIP.hi, nounRate / base)) ** 0.9;
  // 标题词：各词的放大倍数取几何平均再开方（打折），词越多越不会被单个词带偏
  const lrs = [];
  for (const tok of titleTokens(title)) {
    const e = site.byToken?.[tok];
    if (!e || (Number(e.probed) || 0) < MIN_PROBES.token) continue;
    const r = smoothedRate(e, base, SMOOTH.token);
    lrs.push({tok, lr: Math.max(LR_CLIP.lo, Math.min(LR_CLIP.hi, r / base)), rate: r, probed: Number(e.probed)});
  }
  if (lrs.length) {
    const geo = Math.exp(lrs.reduce((s, x) => s + Math.log(x.lr), 0) / lrs.length);
    score *= Math.sqrt(geo);
    const worst = [...lrs].sort((a, b) => a.lr - b.lr)[0];
    const best = [...lrs].sort((a, b) => b.lr - a.lr)[0];
    parts.push({label: `标题词（最拖后腿「${worst.tok}」、最帮忙「${best.tok}」）`, rate: null, probed: lrs.length});
  }
  return {score: Math.max(SCORE_CLIP.lo, Math.min(SCORE_CLIP.hi, score)), base, parts};
}

/** 读表：文件不存在 / 坏了 / 版本不对 → 空表（流程按老行为走，不拦路） */
export function loadPhysicalPrior(file) {
  try {
    if (!file) return emptyPhysicalPrior();
    const p = JSON.parse(readFileSync(file, 'utf8'));
    if (!p || p.version !== PHYSICAL_PRIOR_VERSION || typeof p.sites !== 'object' || !p.sites)
      return emptyPhysicalPrior();
    return p;
  } catch {
    return emptyPhysicalPrior();
  }
}

export function savePhysicalPrior(file, prior) {
  if (!file) return false;
  try {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify(prior, null, 1) + '\n');
    return true;
  } catch {
    return false;
  }
}
