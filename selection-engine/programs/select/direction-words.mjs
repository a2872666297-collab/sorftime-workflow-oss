// direction-words.mjs — 按平台/站点的种子词表（2026-12-03）
//
// 用途：隐赚榜（potential_product）必须带 search_name，站点点不同、语言不同，词得跟着换。
// 口径：
//   · Amazon US / GB：沿用 rules.mjs 的 60 个英文方向词（10 个行业方向 × 6）；
//   · Amazon DE：德文候选词（2026-12-03 联网核实德国站常用商品词），9 组 × 4 = 36 个；
//     落盘后用接口命中率淘汰（见 audit/direction-words-check.mjs：返回 <5 条的删），不凭印象留词；
//   · 其他平台/站点：英文方向词兜底；Shopee/Walmart 有热词接口的，运行时优先用接口热词（本地语言），见 seedWordsFor()。

import {DIRECTION_DOMAINS, mulberry32, seedNumber, headNouns} from './rules.mjs';
import fs from 'node:fs';
import {hasHiddenProfitIndex} from './sites.mjs';
import {CATEGORY_BLACKLIST, PET} from './category-rules.mjs';
import {sellerTabooReasons} from './seller-taboos.mjs';
import {isKnownBrand} from '../../knowledge/known-brands.mjs';

/** 英文方向词：10 个行业方向 × 6 个，与预设的 usingDefaultDirections 同一份 */
export const ENGLISH_DIRECTIONS = Object.freeze(Object.values(DIRECTION_DOMAINS).flat());
/**
 * 德语候选词（9 组 × 4 = 36）。核实方式：2026-12-03 联网查德国站类目与常用搜索词后整理；
 * 每一词都要过接口命中率（<5 条即删），不因为"看着像德语"就留。
 */
export const DE_DIRECTIONS = Object.freeze([
  // 家居收纳
  'Aufbewahrungsbox',
  'Organizer',
  'Schrankregal',
  'Aufbewahrungskorb',
  // 厨卫
  'Küchenschrank Organizer',
  'Spülschrank Organizer',
  'Badregal',
  'Schrankeinsatz',
  // 宠物
  'Hundematte',
  'Kratzmatte',
  'Hundebett',
  'Futternapf',
  // 办公
  'Schreibtisch Organizer',
  'Stiftehalter',
  'Aktenablage',
  'Dokumentenhalter',
  // 手工
  'Bastelbox',
  'Nähzubehör',
  'Malutensilien',
  // 五金
  'Werkzeugkasten',
  'Werkzeugtasche',
  'Haken',
  'Wandhalterung',
  // 园艺
  'Pflanzenständer',
  'Gartenwerkzeug',
  'Pflanzkübel',
  // 运动
  'Yogamatte',
  'Fitnessband',
  'Sporttasche',
  'Trinkflasche',
  // 车品清洁
  'Autoreinigung',
  'Mikrofasertuch',
  'Kofferraum Organizer',
  'Autositz Organizer',
]);
/** 按平台/站点取方向词（静态词表；运行时热词在 seedWordsFor） */
export function directionWords({platform = 'amazon', site = 'US'} = {}) {
  const p = String(platform ?? '').toLowerCase();
  const s = String(site ?? 'US').toUpperCase();
  if (p === 'amazon' && s === 'DE') return DE_DIRECTIONS;
  return ENGLISH_DIRECTIONS;
}
/** 按种子洗牌（换种子换一批；同种子同词库可复现） */
export function shuffleBySeed(words, key) {
  const arr = [...words];
  const rand = mulberry32(seedNumber(String(key)));
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
/**
 * 卖家给了产品词（--term）时，这个词要不要当唯一的方向词（2026-12-08）。
 *
 * 要：没给 --directions，预设也没自带方向词、没指定别的词来源（热词榜 / Reddit 那类预设的词另有来路）。
 * 不要：返回 null，照预设 / 站点词表走。
 * 由来：以前只有标了 directionsFromTerm 的预设才把 --term 当方向词，其余预设拿着 --term 照旧盲扫——
 * 链上真跑，卖家问"收纳这一类"，选品去扫了"跳绳""毛巾夹子"。
 *
 * @param {{term?:string, hasDirectionsArg?:boolean, preset?:object}} p
 * @returns {string|null} 小写、去空格的方向词；不当方向词就是 null
 */
export function termDirection({term = undefined, hasDirectionsArg = false, preset = {}} = {}) {
  if (term === undefined || term === null) return null;
  if (hasDirectionsArg || preset?.directions !== undefined || preset?.directionsFrom) return null;
  const t = String(term).trim().toLowerCase();
  return t || null;
}
// ───────────────────────── 验证词库 ─────────────────────────
// 2026-12-04 用户定调：方向词只用真翻出过货的（验证过的），每轮按种子随机抽，不要每轮都是同一批。
//
// 词库由 selection-engine/audit/word-bank-build.mjs 从原始留痕现算（0 积分、离线），别手改：
//   node selection-engine/audit/word-bank-build.mjs --write
// "验证过" = 实际拿这个词翻过本站隐赚榜、第 1 页回来不少于 5 条。每个词带战绩：翻回多少条、带出哪些细分类目、
// 其中几个出过可做的品、榜上品落在哪个大类。
// 抽样口径（都是自定线，只决定"先翻谁"，不是推荐强度）：
//   · 验证过的词基础权重一样。"第 1 页能判的货多少"和"带不带得出货类目"基本无关（复现：跑上面那条命令不带 --write 看分布），
//     不拿它加权；"带出过出货类目"也不加成——那些多半是老类目，再加成就是翻来覆去出老品。
//   · 降权：今天翻过的 ×0.25、近几天翻过的 ×0.5（按调用台账现算，不用等词库重算）；形态表说这个词出得了货的 ×1.5、出货少的 ×0.5。
//   · 分层：按榜上品所属大类分层，名额按层内权重和分、各层轮流出词 → 首批词摊在不同行业。
//   · 本站验证词不够就借"站点词表是同一份"的站点的词（英国站借美国站的英文词），跑过一轮就有自己的。

/** 验证词库默认落点（仓库根相对路径；--word-bank=<路径> 换文件，--word-bank=off 关） */
export const WORD_BANK_FILE = 'selection-engine/programs/select/word-bank.json';
/** 抽样权重（自定线）：today / recent = 今天、近几天翻过的词乘多少；good / bad = 形态表分带的乘多少；minWords = 本站少于几个就去借 */
export const WORD_WEIGHTS = Object.freeze({today: 0.25, recent: 0.5, good: 1.5, bad: 0.5, minWords: 8, recentDays: 3});
/** 读验证词库。文件不存在 / 坏了 / 结构不对 → null，调用方退回站点词表，不报错不中断 */
export function loadWordBank(file) {
  if (!file) return null;
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (
    !j ||
    typeof j !== 'object' ||
    Array.isArray(j) ||
    !j.sites ||
    typeof j.sites !== 'object' ||
    Array.isArray(j.sites)
  )
    return null;
  return j;
}
export const bankWordsOf = (bank, site) =>
  (Array.isArray(bank?.sites?.[String(site ?? '').toUpperCase()])
    ? bank.sites[String(site ?? '').toUpperCase()]
    : []
  ).filter((x) => typeof x?.word === 'string' && x.word.trim());
/**
 * 最近翻过隐赚榜的词，按调用台账现算：今天翻过的 → 'today'，近 windowDays 天翻过的 → 'recent'。
 * 台账不存在 → 空表（不降权）。只看本站的调用（借别站的词时，降权照旧只认本站翻没翻过）。
 * @param {{ledgerFile?:string|null, site?:string, day?:string|null, windowDays?:number}} p day = 这一轮的上海日期（YYYY-MM-DD）
 */
export function recentIndexWords({
  ledgerFile = null,
  site = 'US',
  day = null,
  windowDays = WORD_WEIGHTS.recentDays,
} = {}) {
  const out = new Map();
  if (!ledgerFile || !day || !Number.isFinite(Date.parse(day))) return out;
  let text;
  try {
    text = fs.readFileSync(ledgerFile, 'utf8');
  } catch {
    return out;
  }
  const want = String(site ?? '').toUpperCase();
  const today = Date.parse(day);
  for (const line of text.split('\n')) {
    if (!line.includes('potential_product')) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r?.tool !== 'potential_product' || String(r.args?.amz_site ?? '').toUpperCase() !== want) continue;
    const word = String(r.args?.search_name ?? '')
      .toLowerCase()
      .trim();
    const at = Date.parse(String(r.at ?? ''));
    if (!word || !Number.isFinite(at)) continue;
    // 台账记的是 UTC 时间戳，按上海日算差几天（和选品报告的"哪一轮"同一天）
    const ageDays = (today - Date.parse(new Date(at + 8 * 3600000).toISOString().slice(0, 10))) / 86400000;
    if (ageDays < 0 || ageDays > windowDays) continue;
    if (out.get(word) !== 'today') out.set(word, ageDays === 0 ? 'today' : 'recent');
  }
  return out;
}
/** 一个词的抽样权重：验证过 = 1；今天 / 近几天翻过的降权；形态表分带加成或降权 */
export function wordWeight(entry, {recent = null, band = null} = {}) {
  let w = 1;
  if (recent === 'today') w *= WORD_WEIGHTS.today;
  else if (recent === 'recent') w *= WORD_WEIGHTS.recent;
  if (band === 'good') w *= WORD_WEIGHTS.good;
  else if (band === 'bad') w *= WORD_WEIGHTS.bad;
  return w;
}
/**
 * 各层该抽几个：按层内权重和分名额（最大余数法）。某层词不够就把多的名额让给别的层；各层都满了，剩下的名额不硬塞。
 * @param {Array<{size:number, weight:number}>} groups 每层的词数、权重和
 * @param {number} count 一共要抽几个
 * @returns {number[]} 每层抽几个（和 groups 等长）
 */
export function allocateByWeight(groups, count) {
  const capOf = (i) => Math.max(0, Math.trunc(Number(groups[i]?.size) || 0));
  const weightOf = (i) => Math.max(0, Number(groups[i]?.weight) || 0);
  const alloc = (groups ?? []).map(() => 0);
  let left = Math.max(0, Math.trunc(Number(count) || 0));
  while (left > 0) {
    const leftAtStart = left;
    const open = alloc.map((_, i) => i).filter((i) => alloc[i] < capOf(i) && weightOf(i) > 0);
    if (!open.length) break;
    const total = open.reduce((a, i) => a + weightOf(i), 0);
    const quota = open.map((i) => ({i, q: (left * weightOf(i)) / total}));
    let used = 0;
    for (const {i, q} of quota) {
      const take = Math.min(Math.floor(q), capOf(i) - alloc[i]);
      alloc[i] += take;
      used += take;
    }
    left -= used;
    // 余数：小数部分大的先补一个，补到层满为止
    const byFrac = [...quota].sort((a, b) => b.q - Math.floor(b.q) - (a.q - Math.floor(a.q)) || a.i - b.i);
    for (const {i} of byFrac) {
      if (left <= 0) break;
      if (alloc[i] >= capOf(i)) continue;
      alloc[i] += 1;
      left -= 1;
    }
    // 这一轮一个名额都没分出去 → 各层都满了，剩下的名额不硬塞
    if (left === leftAtStart) break;
  }
  return alloc;
}
// 按权重不放回抽样的顺序（Efraimidis–Spirakis）：每个词抽一个 u，按 u^(1/权重) 从大到小排，排前的先出
export const weightedOrder = (items, rand) =>
  items
    .map((x) => ({x, key: Math.pow(rand(), 1 / Math.max(x.weight, 1e-9))}))
    .sort((a, b) => b.key - a.key)
    .map((y) => y.x);
// 各层轮流出词：层的顺序按种子洗过，一轮每层出一个 → 首批词摊在不同行业
export const interleave = (lists, rand) => {
  const order = lists.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const at = lists.map(() => 0);
  const out = [];
  for (let remain = lists.reduce((a, l) => a + l.length, 0); remain > 0;) {
    for (const i of order) {
      if (at[i] >= lists[i].length) continue;
      out.push(lists[i][at[i]]);
      at[i] += 1;
      remain -= 1;
    }
  }
  return out;
};
/**
 * 从验证词库按种子随机抽一批方向词。同一种子、同一份词库、同一张"最近翻过"表 → 结果一样；换种子换一批
 * （注意：同一天再跑同一个种子，上一轮翻过的词已经进了"最近翻过"表、会被少抽，所以批次会变——这是故意的）。
 * 抽出来的顺序就是翻的顺序：先抽到的在前、各行业交错。
 * 本站验证词不够时借"站点词表是同一份"的站点的词；借也借不到 → null，调用方退回站点词表。
 * @param {object} p
 * @param {object|null} p.bank loadWordBank 的结果
 * @param {string} p.platform
 * @param {string} p.site
 * @param {string|number} p.seed
 * @param {number} p.count 要抽几个；词库不够就全给（顺序仍是随机的）
 * @param {Map<string,'today'|'recent'>} [p.recency] recentIndexWords 的结果
 * @param {(word:string)=>'good'|'mid'|'bad'|null} [p.bandOf] 形态表给词分带（physical-prior.mjs 的 directionWordBand）
 * @returns {{words:string[], source:'validated-bank', site:string, borrowedFrom:string|null, size:number, asOf:string|null}|null}
 */
export function sampleDirections({
  bank = null,
  platform = 'amazon',
  site = 'US',
  seed = '1',
  count = 16,
  recency = null,
  bandOf = null,
} = {}) {
  const s = String(site ?? 'US').toUpperCase();
  const want = Math.max(0, Math.trunc(Number(count) || 0));
  const floor = Math.min(want, WORD_WEIGHTS.minWords);
  const norm = (e) => ({...e, word: String(e.word).trim().toLowerCase()});
  const clean = (list) => [...new Map(list.map((e) => [norm(e).word, norm(e)])).values()];
  const own = clean(bankWordsOf(bank, s));
  let borrowedFrom = null;
  if (own.length < floor) {
    // 本站不够：找站点词表是同一份、同样有隐赚榜的站点借（同一种语言、同一份词）
    const mine = directionWords({platform, site: s});
    const donors = Object.keys(bank?.sites ?? {}).filter(
      (other) =>
        other !== s && directionWords({platform, site: other}) === mine && hasHiddenProfitIndex(platform, other),
    );
    if (donors.length) {
      const seen = new Set(own.map((e) => e.word));
      for (const other of donors) {
        for (const e of clean(bankWordsOf(bank, other))) {
          if (seen.has(e.word)) continue;
          seen.add(e.word);
          own.push(e);
        }
      }
      borrowedFrom = donors.join('、');
    }
  }
  if (own.length < floor) return null;
  const rand = mulberry32(seedNumber(`${seed}:words:${s}`));
  // 先按词排序：抽样结果只跟种子和词库内容有关，跟词库文件里的行序无关
  const weighted = [...own]
    .sort((a, b) => (a.word < b.word ? -1 : a.word > b.word ? 1 : 0))
    .map((entry) => ({
      entry,
      weight: wordWeight(entry, {
        recent: recency?.get(entry.word) ?? null,
        band: typeof bandOf === 'function' ? bandOf(entry.word) : null,
      }),
    }));
  const take = Math.min(want, weighted.length);
  const strata = new Map();
  for (const x of weighted) {
    const k = String(x.entry.topCat ?? '').trim() || '（没大类名）';
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k).push(x);
  }
  const names = [...strata.keys()];
  const alloc = allocateByWeight(
    names.map((k) => ({size: strata.get(k).length, weight: strata.get(k).reduce((a, x) => a + x.weight, 0)})),
    take,
  );
  const words = interleave(
    names.map((k, i) =>
      weightedOrder(strata.get(k), rand)
        .slice(0, alloc[i])
        .map((x) => x.entry.word),
    ),
    rand,
  );
  return {words, source: 'validated-bank', site: s, borrowedFrom, size: own.length, asOf: bank?.asOf ?? null};
}
/** 日志 / 报告里的一句话：词从哪来、本站词库多大、借没借、词库哪天算的 */
export function describeWordSample(sample) {
  if (!sample || sample.source !== 'validated-bank') return '';
  if (sample.platform && String(sample.platform).toLowerCase() !== 'amazon') {
    const from = sample.borrowedFrom
      ? `${sample.platform} 自己还没有验证词，借 ${sample.borrowedFrom} 的词开局（跑过一轮就换成自己的）`
      : `${sample.platform} 验证词库 ${sample.size} 个词`;
    return (
      `验证词库优先：${from}${sample.asOf ? `（词库算于 ${sample.asOf}）` : ''}` +
      (Number.isFinite(sample.hotKept) ? `；本站热词预筛后剩 ${sample.hotKept} 个做补充` : '')
    );
  }
  const from = sample.borrowedFrom
    ? `${sample.site} 站自己还没有验证词，借 ${sample.borrowedFrom} 站的词开局（跑过一轮就换成自己的）`
    : `${sample.site} 站验证词库 ${sample.size} 个词`;
  return `验证词库随机抽：${from}${sample.asOf ? `（词库算于 ${sample.asOf}）` : ''}`;
}
// ───────────────────────── 亚马逊以外的热词预筛 + 验证词库（2026-12-08）─────────────────────────
// 证据（2026-12-08 对 demo_raw.jsonl 的热词榜回包 + out/boards/*/select-* 逐词盘点，重算走下面那个审计脚本）：
//   沃尔玛热词榜（walmart_keyword_list）出现过的热词没有一个能当"无厂无牌轻小件"的方向词——全是品牌/整机
//   （ipad、airpods、owala、medicube、lego…）、影视/娱乐 IP/成人词（the chosen、gta 6、xxx-videos…）、
//   乱码（"g"）、杂货消耗品、强季节、儿童玩具词。逐词结局：多数搜了回 0 类目（同一个词被重复搜过 5 轮），
//   其余回了类目但几乎全被共识黑名单剔掉，带出过可用细分类目的只有个别（还是本地模型从"模糊带出不沾边"里捞回的）。
//   Shopee 热词榜同理。同期静态英文方向词在沃尔玛过半带回了可用类目。TikTok / Temu 没有热词接口，不走这条路。
// 所以两条规矩：
//   ① 热词先预筛再花调用（0 成本）。词面规则全部复用现有词表，不新造清单：
//      卖家禁忌（seller-taboos.mjs 关键词地板）、大牌名单（knowledge/known-brands.mjs）、
//      类目共识黑名单里的品牌 IP / 强季节 / 带电 / 食品接触 / 日用快消 / 儿童玩具（category-rules.mjs，按词面判）。
//      词面挡不住的新热词照旧花 1 次搜索，搜完没带回可用类目就进留痕黑名单，下轮不再搜。
//   ② 验证词库优先：audit/nonamazon-word-bank-build.mjs 从留痕现算"搜过、带回过可用细分类目"的词（0 积分、离线），
//      日常入口没点名词时先用词库词，热词只做补充。重算：node selection-engine/audit/nonamazon-word-bank-build.mjs --write
// 两条都是自定线（2026-12-08 定），只决定"先翻谁 / 翻不翻"，不是推荐强度。

/** 非亚马逊验证词库默认落点（--nonamazon-word-bank=<路径> 换文件，=off 关；环境变量 SORFTIME_NONAMAZON_WORD_BANK 同效） */
export const NONAMAZON_BANK_FILE = 'selection-engine/programs/select/nonamazon-word-bank.json';
/** 词库词一轮最多翻几个（自定线：1 词 1 次类目搜索；日常档上限 25 次，翻 12 个还留得住扫类目的额度）。战绩只决定进词库，不决定先翻谁 */
export const NONAMAZON_BANK_TAKE = 12;

/**
 * 运行时种子词。
 *   · Amazon：没词就退静态方向词（隐赚路线的词另有验证词库抽样，见 sampleDirections）。
 *   · 亚马逊以外（2026-12-08）：验证词库优先（audit/nonamazon-word-bank-build.mjs 从留痕现算），
 *     热词按词面 + 留痕黑名单预筛后做补充；都没有才退静态词。热词是"买家在搜什么"，多半是品牌/影视 IP 词，
 *     直接当方向词搜类目，26 个词里 24 个白搜（留痕逐词盘过，见文件尾的热词预筛段）。
 * @param {object} p
 * @param {string} p.platform
 * @param {string} p.site
 * @param {object} p.adapter
 * @param {string|number} [p.seed] 词库词按种子换批（换种子换一批，同种子同词库可复现）
 * @param {object|null} [p.bank] loadNonAmazonWordBank 的结果；null = 词库关着 / 没有
 * @param {Function} [p.log] 日志
 * @returns {{words:string[], source:'hot-keywords'|'direction-words'|'validated-bank',
 *            bank:{platform,size,borrowedFrom,asOf,used}|null, hot:{total,kept,dropped}|null}}
 */
export async function seedWordsFor({platform, site, adapter, seed = '1', bank = null, log = null} = {}) {
  const fallback = directionWords({platform, site});
  const hot = typeof adapter?.listHotKeywords === 'function' ? adapter.listHotKeywords : null;
  const isAmazon = String(platform ?? '').toLowerCase() === 'amazon';
  if (!hot) {
    // 没有热词接口的平台（TikTok / Temu / Amazon）：有词库用词库，没词库退静态词
    if (!isAmazon && bank) return bankFirstWords({platform, seed, bank, hotWords: [], log});
    return {words: [...fallback], source: 'direction-words', bank: null, hot: null};
  }
  try {
    const list = await hot.call(adapter);
    const hotWords = [...new Set((Array.isArray(list) ? list : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
    // Amazon 的热词路径照旧（目前没有 Amazon 适配器带热词，这里只是不动它）
    if (isAmazon) {
      if (hotWords.length >= 5) return {words: hotWords, source: 'hot-keywords', bank: null, hot: null};
    } else {
      return await bankFirstWords({platform, seed, bank, hotWords, log});
    }
  } catch {
    // 热词拿不到就退回静态词，不改判定
  }
  return {words: [...fallback], source: 'direction-words', bank: null, hot: null};
}
/** 非亚马逊：词库词在前（按种子换批）、预筛过的热词补充，都没有退静态词 */
export async function bankFirstWords({platform, seed, bank, hotWords, log}) {
  const fallback = directionWords({platform});
  const filtered = filterHotWords(hotWords, {deny: bank?.denyWords ?? [], log});
  const take = bankDirectionsFor(bank, platform);
  let bankUsed = 0;
  let words = [];
  if (take?.words?.length) {
    // 词库词也过一遍词面（词库算完之后规则又升级了的兜底）；deny 不再查——词库词本来就是验证过的
    const bankFiltered = filterHotWords(take.words, {log: null});
    // 一轮最多翻 NONAMAZON_BANK_TAKE 个词库词：每个词 1 次类目搜索，翻太多把扫类目的额度吃光
    words = shuffleBySeed(bankFiltered.keep, `${seed}:nonamazon:${platform}`).slice(0, NONAMAZON_BANK_TAKE);
    bankUsed = words.length;
  }
  for (const w of filtered.keep) if (!words.includes(w)) words.push(w);
  const bankInfo = take
    ? {platform, size: take.size, borrowedFrom: take.borrowedFrom, asOf: take.asOf, used: bankUsed}
    : null;
  const hotInfo = hotWords.length
    ? {total: filtered.total, kept: filtered.keep.length, dropped: filtered.dropped}
    : null;
  if (!words.length) {
    // 热词滤完没剩几个、词库也没有：退回站点词表，这轮照常能出货，报告照实写
    log?.('热词预筛完一个不剩、验证词库也没有：这轮方向词退回站点词表（品牌/IP/强季节词搜了也白搜，不硬凑）');
    return {words: [...fallback], source: 'direction-words', bank: null, hot: hotInfo};
  }
  if (words.length < 5 && !take) {
    log?.(`热词预筛完只剩 ${words.length} 个：补站点词表凑数（这轮方向词少，先翻这些）`);
    for (const w of fallback) if (!words.includes(w)) words.push(w);
    return {words, source: 'hot-keywords', bank: null, hot: hotInfo};
  }
  return {words, source: take ? 'validated-bank' : 'hot-keywords', bank: bankInfo, hot: hotInfo};
}
/** 读非亚马逊验证词库。文件不存在 / 坏了 / 结构不对 → null，调用方退回"热词预筛 + 站点词表"，不报错不中断 */
export function loadNonAmazonWordBank(file) {
  if (!file || file === 'off') return null;
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (
    !j ||
    typeof j !== 'object' ||
    Array.isArray(j) ||
    !j.platforms ||
    typeof j.platforms !== 'object' ||
    Array.isArray(j.platforms)
  )
    return null;
  const deny = Array.isArray(j.denyWords)
    ? j.denyWords
        .filter((x) => x && typeof x.word === 'string' && x.word.trim())
        .map((x) => ({word: String(x.word).toLowerCase().trim(), reason: String(x.reason ?? '')}))
    : [];
  const platforms = {};
  for (const [name, entry] of Object.entries(j.platforms)) {
    const words = Array.isArray(entry?.words)
      ? entry.words.filter((x) => typeof x?.word === 'string' && x.word.trim())
      : [];
    if (words.length) platforms[String(name).toLowerCase()] = {words};
  }
  return {asOf: typeof j.asOf === 'string' ? j.asOf : null, platforms, denyWords: deny};
}
/** 类目共识黑名单里按标签取正则（category-rules.mjs 的 CATEGORY_BLACKLIST 按标签找第一条） */
export const blacklistRegexOf = (label) => CATEGORY_BLACKLIST.find(([l]) => l === label)?.[1] ?? null;
// 两类词面检查的口径不同（都是自定线，2026-12-08）：
//   · "这个词是谁"（品牌 IP / 强季节）：整词判——christmas / advent / nintendo 出现在词里，这个词就是它；
//   · "这个词卖什么"（带电 / 食品接触 / 日用快消 / 儿童玩具）：只看核心名词——
//     整词判会把 pot lid organizer（pot 撞上餐具规则）、under bed storage（bed 撞上大件）这类
//     核心名词是收纳件的验证词误杀。核心名词取 headNouns 的最后一个实词（去停词、单数化）。

/**
 * 一个词的词面硬伤（复用现有词表判，不新造清单）。全部是自定线（2026-12-08，依据见上面的证据段）。
 * 返回原因列表；空数组 = 词面没有硬伤，可以当方向词翻。
 * 留痕黑名单（搜过没带回可用类目）不在这里查——它是运行时数据，由 filterHotWords 传入。
 */
export function hotWordRejectionReasons(word) {
  const w = String(word ?? '')
    .trim()
    .toLowerCase();
  if (!w) return ['空词'];
  const reasons = [];
  if (w.length <= 1) reasons.push('单字符词定不出品类');
  const taboos = sellerTabooReasons(w);
  if (taboos.length) reasons.push(`卖家禁忌（${taboos.join('、')}）`);
  if (isKnownBrand(w)) reasons.push('品牌词（白牌碰不得）');
  for (const label of ['品牌IP风险', '强季节节日']) {
    const re = blacklistRegexOf(label);
    if (re?.test(w) && !reasons.includes(label)) reasons.push(label);
  }
  const heads = headNouns(w);
  const core = heads.length ? heads[heads.length - 1] : '';
  // 宠物豁免与类目层同一条口径（category-rules.mjs）：Pet Bowls / Pet Toys 这类词不因 bowl / toy 被挡
  const isPet = PET.test(w);
  for (const label of ['带电电池照明电子', '食品接触餐具炊具', '日用快消耗材', '儿童婴幼儿玩具']) {
    if ((label === '食品接触餐具炊具' || label === '儿童婴幼儿玩具') && isPet) continue;
    if (!core) continue;
    const re = blacklistRegexOf(label);
    if (re?.test(core) && !reasons.includes(label)) reasons.push(label);
  }
  return reasons;
}
/**
 * 热词预筛（0 调用）：词面硬伤 + 留痕黑名单两条都查。返回留下的词和每个被滤的词的原因。
 * @param {string[]} words 热词榜原始词（保持榜上的顺序）
 * @param {{deny?:Array<{word:string,reason:string}>, log?:Function}} [p]
 * @returns {{keep:string[], dropped:Array<{word:string,reasons:string[]}>, total:number}}
 */
export function filterHotWords(words, {deny = [], log = null} = {}) {
  const denyOf = new Map(
    (Array.isArray(deny) ? deny : []).map((d) => [String(d.word).toLowerCase().trim(), String(d.reason || '')]),
  );
  const keep = [];
  const dropped = [];
  for (const raw of words ?? []) {
    const word = String(raw ?? '').trim();
    if (!word) continue;
    const reasons = hotWordRejectionReasons(word);
    const d = denyOf.get(word.toLowerCase());
    if (d && !reasons.includes(d)) reasons.push(d);
    if (reasons.length) dropped.push({word, reasons});
    else keep.push(word);
  }
  if (dropped.length && log) {
    const show = dropped.slice(0, 6).map((x) => `「${x.word}」${x.reasons[0]}`);
    log(
      `热词预筛：${(words ?? []).length} 个里滤掉 ${dropped.length} 个（${show.join('；')}${dropped.length > show.length ? `；其余 ${dropped.length - show.length} 个的原因在 meta.settings.hotWords` : ''}），剩 ${keep.length} 个`,
    );
  }
  return {keep, dropped, total: (words ?? []).length};
}
/**
 * 从非亚马逊词库取一个平台的词：本平台的，不够（< minWords）就借其他非亚马逊平台的词（同一套英文通款词，
 * 跟站点词表 ENGLISH_DIRECTIONS 全平台共用的道理一样）。词序是词库现成的（战绩排序），取多少由调用方定。
 * @param {object|null} bank loadNonAmazonWordBank 的结果
 * @param {string} platform
 * @param {{minWords?:number}} [p]
 * @returns {{words:string[], size:number, borrowedFrom:string|null, asOf:string|null}|null} null = 词库没有可用的词
 */
export function bankDirectionsFor(bank, platform, {minWords = WORD_WEIGHTS.minWords} = {}) {
  const b = bank?.platforms;
  if (!b) return null;
  const want = String(platform ?? '').toLowerCase();
  const norm = (x) =>
    String(x?.word ?? '')
      .toLowerCase()
      .trim();
  const own = (Array.isArray(b[want]?.words) ? b[want].words : []).map(norm).filter(Boolean);
  const words = [...new Set(own)];
  let borrowedFrom = null;
  if (words.length < minWords) {
    const seen = new Set(words);
    const donors = Object.keys(b).filter((k) => k !== want);
    for (const k of donors) {
      for (const x of Array.isArray(b[k]?.words) ? b[k].words : []) {
        const w = norm(x);
        if (!w || seen.has(w)) continue;
        seen.add(w);
        words.push(w);
      }
    }
    if (donors.length) borrowedFrom = donors.join('、');
  }
  // 借完还不到门槛：词面太薄，退回"热词预筛 + 站点词表"，不硬凑（跟亚马逊词库抽样同一条规矩）
  if (words.length < minWords) return null;
  return {words, size: own.length, borrowedFrom, asOf: bank?.asOf ?? null};
}
