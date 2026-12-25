// seed-pick.mjs — 蓝海方向词加权抽样（2026-12-20 评审返工：纯函数，可离线测）
// 口径：
//   · 验证词按产出加权（yieldCats/cats），没产出记录的词保留底权 1，不会消失；
//   · 画像建议词若已在词库里按 ×2.5 加权；词库没有的建议词按底权 2 并入候选池（抽样时同样 ×2.5），
//     让画像方向真的能抽到（文本由调用方决定是否并入，例如 DE 站不并英文建议词）；
//   · 画像/平台禁忌词抽出前先剔除，不花隐赚榜调用，并记下被剔除的词；
//   · 确定性可复现：同一个 seed 抽同一批、换 seed 换一批（FNV-1a + mulberry32 + Efraimidis 加权无放回）。
// 2026-12-23 用户定调（A 方案：重算 + 硬停用 + 软降权 + 探索池；均为自定线，可按 seed-pick 导出常量改）：
//   · 硬停用（不参与抽样）：违规/成人/道具钞（不管有没有战绩）；或【零产出】且属于节日季节、带电/需认证、
//     大牌垄断、任意单个英文单词（organizer/basket 泛词与 scissors/trivet 单字具体品，零产出才停）
//     ——有战绩的一律不硬删，只降权，别把验证过的线索扔掉。
//   · 软降权：节日/带电/大牌/纯泛词（有战绩）×0.4–0.5；零产出且覆盖 ≥10 个类目的泛词 ×0.35；
//     近重复词（同一组只留权重最高那个）其余 ×0.3。
//   · 探索池：每轮抽词留 EXPLORE_SHARE（15%）名额，从"没被停用的全体"均匀随机抽，避免越筛越窄。
//   · 只影响"先翻哪些词"，不改任何判定；手写 --directions 不经过这套清理；画像建议走 suggestDirections 与混流自己的停用/禁忌/抛货过滤，不吃这里的加权抽样清理规则。
import {LIGHT_FORM_WORDS} from '../light-forms.mjs';

export const ALWAYS_STOP_PHRASES = ['adult novelty', 'prop money'];
const ALWAYS_STOP_RE = new RegExp(`(^|[^a-z])(${ALWAYS_STOP_PHRASES.join('|')})([^a-z]|$)`, 'i');
export const SEASONAL_RE =
  /\b(christmas|snow|holiday|thanksgiving|friendsgiving|birthday|party|wedding|wreath|garland|ornament|ornaments|stocking|stockings|gift|halloween|easter|valentine|ceremony|invitation|invitations|favors|topper|toppers|cake|cakes|cards)\b/;
export const ELECTRIC_RISK_RE =
  /\b(steamer|iron|ironing|rechargeable|hand warmers|hot hands|air compressor|jump starter|tire inflator|chainsaw|first aid|light|lights|led|battery|electric|motor|charger|usb|blade|drill|saw|heater|lamp)\b/;
export const BRAND_RE = /\b(oxo|klein|command hooks|genie cloth|tidy cats|gibbon|kindle|ipad|iphone|dyson|keurig)\b/;
export const EXPLORE_SHARE = 0.15;
export const DUP_FACTOR = 0.3;
/** 宽词口径（2026-12-24 晚，自定线可改）：词库一个词带出过的类目数（cats）≥ 10 视为宽词——
 *  画像建议位不推（建议位留给窄方向），加权抽样仍按 wordNarrowFactor 降权 0.7，探索池不排除。 */
export const WIDE_WORD_CATS = 10;

/** 近重复归一：去掉 for/with 及其后、修饰词、量词，末词单数化，取末两个词作组键。 */
const DUP_MODIFIERS = new Set([
  'mini',
  'metal',
  'plastic',
  'stainless',
  'steel',
  'acrylic',
  'felt',
  'wood',
  'wooden',
  'bamboo',
  'fabric',
  'leather',
  'microfiber',
  'magnetic',
  'adjustable',
  'retractable',
  'expandable',
  'collapsible',
  'foldable',
  'stackable',
  'quilted',
  'portable',
  'handheld',
  'hanging',
  'indoor',
  'outdoor',
  'wall',
  'large',
  'small',
  'medium',
  'sized',
  'big',
  'heavy',
  'duty',
  'clear',
  'white',
  'black',
  'pink',
  'blue',
  'cute',
  'decorative',
  'silicone',
  'wire',
  'mesh',
  'personalized',
  'travel',
  'kids',
  'toddler',
  'baby',
  'mount',
  'mounted',
  'freestanding',
  'elevated',
  'raised',
  'low',
  'high',
  'tall',
  'wide',
  'long',
  'short',
  'thick',
  'thin',
]);
export function duplicateKey(word) {
  const raw = String(word ?? '')
    .toLowerCase()
    .trim();
  let t = raw.split(/[^a-z0-9]+/).filter(Boolean);
  for (const tok of ['for', 'with']) {
    const i = t.indexOf(tok);
    if (i > 0) t = t.slice(0, i);
  }
  t = t.filter((x, i) => !((x === 'set' || x === 'pack') && t[i + 1] === 'of'));
  t = t.filter((x) => !DUP_MODIFIERS.has(x) && !/^\d+$/.test(x));
  if (!t.length) return raw;
  let last = t[t.length - 1];
  if (last.length > 3 && /(ch|sh|ss|x|z)es$/.test(last)) last = last.slice(0, -2);
  else if (last.length > 2 && last.endsWith('s') && !last.endsWith('ss')) last = last.slice(0, -1);
  t[t.length - 1] = last;
  return t.slice(-2).join(' ');
}

/**
 * 词库条目的清理结论（自定线，只认词库条目；手写/画像建议词不调用）。
 * @param {string} word
 * @param {{yieldCats?:number, cats?:number}} entry
 * @param {{site?:string}} [opts] site=DE 时停用/降权"单个纯泛词"（德语复合词都是一个词，按英语泛词规则会误杀）
 * @returns {{action:'stop'|'down'|'keep', factor:number, reason:string}}
 */
export function seedDisposition(word, entry = {}, {site = 'US'} = {}) {
  const w = String(word ?? '')
    .toLowerCase()
    .trim();
  const yielded = Math.max(0, Number(entry?.yieldCats) || 0);
  const cats = Math.max(0, Number(entry?.cats) || 0);
  if (ALWAYS_STOP_RE.test(w)) return {action: 'stop', factor: 0, reason: 'restricted'};
  const single = String(site ?? 'US').toUpperCase() !== 'DE' && /^[a-z]+$/.test(w);
  if (yielded === 0) {
    if (SEASONAL_RE.test(w)) return {action: 'stop', factor: 0, reason: 'seasonal'};
    if (ELECTRIC_RISK_RE.test(w)) return {action: 'stop', factor: 0, reason: 'electric'};
    if (BRAND_RE.test(w)) return {action: 'stop', factor: 0, reason: 'brand'};
    if (single) return {action: 'stop', factor: 0, reason: 'generic'};
  }
  if (SEASONAL_RE.test(w)) return {action: 'down', factor: 0.4, reason: 'seasonal'};
  if (ELECTRIC_RISK_RE.test(w)) return {action: 'down', factor: 0.5, reason: 'electric'};
  if (BRAND_RE.test(w)) return {action: 'down', factor: 0.4, reason: 'brand'};
  if (single) return {action: 'down', factor: 0.4, reason: 'generic'};
  if (yielded === 0 && cats >= WIDE_WORD_CATS) return {action: 'down', factor: 0.35, reason: 'broad-none'};
  return {action: 'keep', factor: 1, reason: 'ok'};
}

export const PROFILE_SUGGESTED_BASE_WEIGHT = 2;
export const PROFILE_SUGGESTED_BOOST = 2.5;

// 抽词配额（2026-12-22 用户定调"太大众而且算抛货"）：
// 以前按"产出类目数"加权，出得多的泛词权重越高，越抽越是大路货，形成正反馈。
// 现在两层修正：① 泛词降权（带出类目 ≥10 的词不再垄断池子）；② 形态权重——箱/柜/架/筐这类
// 天然偏抛货的方向降权，垫/托/钩/夹/袋这类轻小形态提权。只影响"先翻哪些词"，不删词、不改判定。
// 抛货形态用短语匹配，不用裸 box/tote：`jewelry box`、`key lock box` 是轻小小众方向，
// 被误判成抛货会正好和这次"往小众走"的目标相反。
export const BULKY_FORM_PHRASES = [
  'storage box',
  'storage boxes',
  'storage bin',
  'storage bins',
  'storage tote',
  'storage totes',
  'storage basket',
  'storage baskets',
  'storage rack',
  'storage racks',
  'storage shelf',
  'storage shelves',
  'storage cabinet',
  'storage cabinets',
  'shoe rack',
  'shoe racks',
  'garage shelf',
  'garage shelves',
  'book shelf',
  'book shelves',
  'shelf',
  'shelves',
  'cabinet',
  'cabinets',
  // 2026-12-23 补：同样属大件/抛货形态的方向词（房车/家具类，新手无资源不碰），仍只降权不删词
  'hamper',
  'laundry basket',
  'curtain rod',
  'curtain rods',
  'step stool',
  'plant stand',
  'plant stands',
  'umbrella stand',
  'bulletin board',
  'easel',
  'cat tower',
  'wastebasket',
  'wastebaskets',
  'dog bed',
  'cat bed',
  'pet stairs',
  'dog stairs',
  'hat rack',
  'tie rack',
  'pot rack',
  'bookshelf',
  'bookcase',
  'file cabinet',
];
const BULKY_RE = new RegExp(`(^|[^a-z])(${BULKY_FORM_PHRASES.join('|')})([^a-z]|$)`, 'i');
export {LIGHT_FORM_WORDS};

/** 是否命中大件/抛货形态短语（BULKY_FORM_PHRASES），供画像建议源头不推抛货词复用 */
export const isBulkyPhrase = (word) => BULKY_RE.test(String(word ?? '').toLowerCase());

/** 形态权重：抛货形态 ×0.5、轻小形态 ×1.6，其余 1。 */
export function wordFormFactor(word, {bulky = 0.5, light = 1.6} = {}) {
  const text = String(word ?? '').toLowerCase();
  const toks = text.split(/[^a-z]+/).filter(Boolean);
  if (BULKY_RE.test(text)) return bulky;
  if (toks.some((t) => LIGHT_FORM_WORDS.has(t))) return light;
  return 1;
}

/** 宽窄权重：窄词（带出类目 ≤3 且真有产出）×1.4；大词（≥10）×0.7；其余 1。 */
export function wordNarrowFactor(entry) {
  const cats = Math.max(0, Number(entry?.cats) || 0);
  const yielded = Math.max(0, Number(entry?.yieldCats) || 0);
  if (cats === 0) return 1;
  if (cats <= 3 && yielded > 0) return 1.4;
  if (cats < WIDE_WORD_CATS) return 1.1;
  return 0.7;
}

/** 验证词产出权重：没有产出记录的词也有底权 1；再乘宽窄权重（泛词降权、窄词提权）。 */
export function wordBankWeight(entry) {
  const y = Math.max(0, Number(entry?.yieldCats) || 0);
  const cats = Math.max(0, Number(entry?.cats) || 0);
  return (1 + 2 * Math.min(y, 3) + (cats > 0 ? 0.5 : 0)) * wordNarrowFactor(entry);
}

function fnv1a(str) {
  let h = 2166136261;
  for (const ch of String(str ?? '1')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h || 1;
}

/** 确定性 PRNG（mulberry32）：输出 [0,1)。 */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {Array<{word:string, weight?:number, yieldCats?:number, cats?:number}>} entries
 * @param {{count?:number, seedTag?:string, suggested?:Iterable<string>, isTaboo?:(word:string)=>boolean, exploreShare?:number, site?:string}} opts
 * @returns {{words:string[], droppedTaboo:string[], stopped:Array<{word:string, reason:string}>}}
 */
export function pickWeightedWords(
  entries = [],
  {count = 0, seedTag = '1', suggested = [], isTaboo = null, exploreShare = EXPLORE_SHARE, site = 'US'} = {},
) {
  const suggestedSet = new Set(
    [...suggested]
      .map((w) => String(w ?? '').trim())
      .filter(Boolean)
      .map((w) => w.toLowerCase()),
  );
  const seen = new Set();
  const pool = [];
  for (const item of Array.isArray(entries) ? entries : []) {
    const word = String(item?.word ?? item ?? '').trim();
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    pool.push({
      word,
      bank: true,
      weight: Math.max(0.01, Number(item?.weight) || 1),
      yieldCats: Math.max(0, Number(item?.yieldCats) || 0),
      cats: Math.max(0, Number(item?.cats) || 0),
    });
  }
  for (const lower of suggestedSet) {
    if (seen.has(lower)) continue;
    seen.add(lower);
    pool.push({word: lower, bank: false, weight: PROFILE_SUGGESTED_BASE_WEIGHT});
  }
  const usable = [];
  const droppedTaboo = [];
  const stopped = [];
  for (const item of pool) {
    if (typeof isTaboo === 'function' && isTaboo(item.word)) {
      droppedTaboo.push(item.word);
      continue;
    }
    let factor = 1;
    const isSuggested = suggestedSet.has(item.word.toLowerCase());
    // 画像建议词不经过清理（评审重要-2）：即使它在词库里、零产出、是单个词，也保留并只吃 ×2.5 加权
    if (item.bank && !isSuggested) {
      // 词库条目先过清理规则（2026-12-23 用户定调）：停用词不花积分；降权词保留在池里
      const disp = seedDisposition(item.word, item, {site});
      if (disp.action === 'stop') {
        stopped.push({word: item.word, reason: disp.reason});
        continue;
      }
      factor = disp.factor;
    }
    const boost = suggestedSet.has(item.word.toLowerCase()) ? PROFILE_SUGGESTED_BOOST : 1;
    // 形态权重对所有词生效（包括画像建议词），只乘一次：词库词的 wordBankWeight 里没有形态因子。
    usable.push({
      word: item.word,
      weight: Math.max(0.01, item.weight * factor * boost * wordFormFactor(item.word)),
      yieldCats: item.yieldCats ?? 0,
    });
  }
  // 近重复组：同组只留权重最高（并列看战绩、再看词序）的那个，其余 ×DUP_FACTOR
  const groups = new Map();
  for (const item of usable) {
    const k = duplicateKey(item.word);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const best = [...list].sort(
      (a, b) => b.weight - a.weight || b.yieldCats - a.yieldCats || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0),
    )[0];
    for (const item of list) if (item !== best) item.weight = Math.max(0.01, item.weight * DUP_FACTOR);
  }
  const randMain = mulberry32(fnv1a(seedTag));
  const ranked = usable.map((item) => ({word: item.word, key: Math.pow(randMain(), 1 / item.weight)}));
  ranked.sort((a, b) => b.key - a.key);
  const take = Math.max(0, Math.min(Math.floor(Number(count) || 0), ranked.length));
  // 探索池：留 exploreShare 名额从"没被停用的全体"均匀随机抽（独立随机流，改占比不影响主抽样）
  const exploreN = Math.min(take, Math.max(0, Math.floor(take * Math.max(0, Number(exploreShare) || 0))));
  const mainWords = ranked.slice(0, take - exploreN).map((x) => x.word);
  let exploreWords = [];
  if (exploreN > 0) {
    const chosen = new Set(mainWords);
    const rest = usable.filter((x) => !chosen.has(x.word));
    // 2026-12-24 晚：探索位优先给未验证过的新词（yieldCats=0），不够再退回有战绩词（与 blendProfileDirections 同口径）
    const shuffleWords = (list, tag) => {
      const a = list.map((x) => x.word);
      const randExp = mulberry32(fnv1a(tag));
      for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.floor(randExp() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const fresh = shuffleWords(
      rest.filter((x) => !(Number(x.yieldCats) > 0)),
      `${seedTag}#explore`,
    );
    const old = shuffleWords(
      rest.filter((x) => Number(x.yieldCats) > 0),
      `${seedTag}#explore-old`,
    );
    exploreWords = [...fresh, ...old].slice(0, exploreN);
  }
  return {words: [...mainWords, ...exploreWords], droppedTaboo, stopped};
}
