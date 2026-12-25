// audit/same-goods.mjs — 同一种货只留一条（词面找候选对 + 本地模型逐对判；0 积分）。
//
// 为什么要有这一步：流程的"一类一个"只按类目名算数，同一种货挂在不同类目名下就各出一条
// （2026-12-04 的清单里嗅闻垫 3 条、咖啡垫 2 条、隔热棉 2 条），清单看着像凑数。
// 两步走：
//   ① 词面找候选对（确定性、求全）：标题去牌子、去虚词、取词干，共有的词组少见或整体够像，就当成"可能是一种货"。
//   ② 本地模型逐对判（求准）：同一种货 = 你会在 1688 同一个链接上进货的那种货，牌子 / 件数 / 颜色 / 尺寸不算。
// 口径：拿不准就当"不是同一种货"，两条都留——宁可多留一条重复的，不许因为模型没答上来把货弄丢。
// 自评：audit/same-goods-eval.mjs 拿 evals/cases/same-goods-gold.json 打分（改提示词、换模型必跑）。
import {runTask, sameGoodsInput} from '../local/tasks.mjs';

/** 标题里的虚词和凑字的形容（取词干以后的写法）：去掉它们，"Over The Door Hooks Heavy Duty" 和 "Over the Door Hook Hanger" 才剩同一组词 */
const STOP = new Set(
  'a an the and or for with of to in on at by from your you non no without per each fits fit size pack pc piece set new design upgraded heavy duty large small extra mini portable durable premium perfect best great ideal multipurpose multi purpose use easy reusable high quality modern simple unique cute indoor outdoor rust free friendly safe'.split(
    ' ',
  ),
);
/** 一个词组在这份清单里最多出现在几条里还算"少见"（同一种货在清单里出现六七次是常事，卡得太紧整组都漏）；一个单词最多出现在几条里才单独拿来配对 */
const MAX_BIGRAM_DF = 8;
const MAX_TOKEN_DF = 3;
/** 整体词面最起码要有多像（杰卡德相似度） */
const MIN_JACCARD = 0.3;
const MIN_JACCARD_RARE = 0.1;
/** 一条标题里的词有这么多也出现在另一条里（不管另一条长多少），且共用的词里至少两个是有辨识度的 → 也算候选 */
const MIN_CONTAINMENT = 0.4;
/**
 * 说了等于没说的词（取词干以后的写法）：品类通名、材质、场地、装法。两条标题共有这些词，说明不了它们是一种货。
 * 判断"有没有辨识度"用这张固定的小表，不按"在清单里出现几次"算——出现次数随清单变，同一种货一多整组就全被当成烂大街的词（2026-12-07 自评时门后挂钩整组漏配）。
 */
const GENERIC = new Set(
  'organizer storage holder rack hook hanger stand mat bag bin box basket tray shelf drawer liner wall mount desk kitchen home house table door cabinet counter bathroom bedroom office garden patio car seat steel stainless metal iron wood wooden bamboo plastic fabric cotton polyester silicone glass ceramic leather paper rope string cover case supply accessory decor gift tool'.split(
    ' ',
  ),
);
const specific = (t) => t.length >= 3 && !GENERIC.has(t);

/** 粗取词干：hooks→hook、boxes→box、dishes→dish；glass / dress 这类以 ss 结尾的不动 */
const stem = (w) =>
  w.length > 4 && /ies$/.test(w)
    ? `${w.slice(0, -3)}y`
    : w.length > 4 && /(ses|xes|zes|ches|shes)$/.test(w)
      ? w.slice(0, -2)
      : w.length > 3 && /[^s]s$/.test(w)
        ? w.slice(0, -1)
        : w;

/** 标题 → 词干序列（去掉牌子的词和虚词；数字不要；保持出现顺序、不重复） */
export function titleTokens(title, {brand = null} = {}) {
  const brandWords = new Set(
    String(brand ?? '')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [],
  );
  const out = [];
  for (const w of String(title ?? '')
    .toLowerCase()
    .match(/[a-z][a-z0-9'+-]+/g) ?? []) {
    if (brandWords.has(w)) continue;
    const s = stem(w);
    if (!s || STOP.has(s) || out.includes(s)) continue;
    out.push(s);
  }
  return out;
}

const bigramsOf = (toks) => toks.slice(1).map((t, i) => `${toks[i]} ${t}`);

/**
 * 词面找候选对。list 里每条至少有 id、title，最好带 brand。
 * 返回 [{a, b, aTitle, bTitle, why}]，a / b 是行 id，按 list 的顺序配对（先出现的在前）。
 */
export function candidatePairs(list) {
  const items = (Array.isArray(list) ? list : [])
    .filter((x) => x?.id && x?.title)
    .map((x) => {
      const toks = titleTokens(x.title, {brand: x.brand});
      return {id: String(x.id), title: String(x.title), toks, bigrams: bigramsOf(toks)};
    });
  const tokDf = new Map();
  const biDf = new Map();
  for (const it of items) {
    for (const t of it.toks) tokDf.set(t, (tokDf.get(t) ?? 0) + 1);
    for (const b of it.bigrams) biDf.set(b, (biDf.get(b) ?? 0) + 1);
  }
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const A = items[i];
      const B = items[j];
      const shared = A.toks.filter((t) => B.toks.includes(t));
      const union = A.toks.length + B.toks.length - shared.length;
      const jaccard = union ? shared.length / union : 0;
      const rareBigram = A.bigrams.find((b) => B.bigrams.includes(b) && (biDf.get(b) ?? 0) <= MAX_BIGRAM_DF);
      const rareToken = shared.find((t) => t.length >= 5 && (tokDf.get(t) ?? 0) <= MAX_TOKEN_DF);
      // 一长一短的标题：短的词大半出现在长的里，共用的词里又有两个有辨识度的（2026-12-07 自评：两条三层吊篮，一条标题多一倍的字，相似度不够、又没有共同的词组，漏了）
      const containment = Math.min(A.toks.length, B.toks.length)
        ? shared.length / Math.min(A.toks.length, B.toks.length)
        : 0;
      const sharedSpecific = shared.filter(specific).length;
      let why = null;
      if (jaccard >= MIN_JACCARD) why = `词面 ${Math.round(jaccard * 100)}% 像`;
      else if (rareBigram) why = `共有少见的词组「${rareBigram}」`;
      else if (rareToken && jaccard >= MIN_JACCARD_RARE) why = `共有少见的词「${rareToken}」`;
      else if (containment >= MIN_CONTAINMENT && sharedSpecific >= 2)
        why = `短标题 ${Math.round(containment * 100)}% 的词出现在长标题里`;
      if (!why) continue;
      out.push({a: A.id, b: B.id, aTitle: A.title, bTitle: B.title, why});
    }
  }
  return out;
}

/**
 * 让本地模型逐对判。pairs 是 candidatePairs 的返回。
 * 返回 {judged: Map<"a|b", {same, kind}>, stats}；没答上来的不在 judged 里（调用方按"不是同一种货"处理）。
 * 一块没跑成只记下这一块、接着问下一块；只有本地模型没开才整层停。
 */
export async function judgeSameGoods(pairs, {run = runTask, size = 24} = {}) {
  const judged = new Map();
  const stats = {pairs: pairs.length, calls: 0, failed: 0, unanswered: 0, same: 0, available: true, ms: 0};
  for (let start = 0; start < pairs.length; start += size) {
    const chunk = pairs.slice(start, start + size);
    let left = chunk;
    // 漏答的单独再问一次；还是没答就不纠缠
    for (let attempt = 0; attempt < 2 && left.length; attempt += 1) {
      // 模型只看两个标题，不给行 id（让它照抄 ASIN 会抄错）
      const input = sameGoodsInput(left.map((p) => ({a: p.aTitle, b: p.bTitle})));
      if (!input.pairs.length) {
        left = [];
        break;
      }
      let res;
      try {
        res = await run('same-goods', input);
      } catch (err) {
        res = {ok: false, errors: [String(err?.message ?? err).slice(0, 80)], available: err?.available};
      }
      stats.calls += 1;
      stats.ms += res?.ms ?? 0;
      if (!res?.ok) {
        stats.failed += 1;
        if (res?.available === false) stats.available = false;
        break;
      }
      const answered = new Map((res.value?.pairs ?? []).map((row) => [String(row.id), row]));
      const still = [];
      for (let i = 0; i < left.length; i += 1) {
        const row = answered.get(String(i + 1));
        if (!row || typeof row.same !== 'boolean') {
          still.push(left[i]);
          continue;
        }
        judged.set(`${left[i].a}|${left[i].b}`, {same: row.same, kind: row.kind ?? ''});
        if (row.same) stats.same += 1;
      }
      left = still;
    }
    stats.unanswered += left.length;
    if (!stats.available) {
      stats.unanswered += pairs.length - start - chunk.length;
      break;
    }
  }
  return {judged, stats};
}

/**
 * 按判定归堆：list 已按"先留谁"排好（排前面的留下）。
 * 返回 {dupOf: Map<行 id, {of: 留下的那条的 id, kind}>, groups: [[留下的, 重复的…], …]}（只列有重复的堆）。
 */
export function groupSameGoods(list, judged) {
  const ids = (Array.isArray(list) ? list : []).map((x) => String(x.id));
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x) => {
    if (!parent.has(x)) return null;
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    parent.set(x, r);
    return r;
  };
  const kindOf = new Map();
  for (const [key, v] of judged ?? []) {
    if (!v?.same) continue;
    const at = key.indexOf('|');
    const aId = key.slice(0, at);
    const bId = key.slice(at + 1);
    const a = find(aId);
    const b = find(bId);
    // 后出现的并到先出现的那一堆下面（candidatePairs 配对时先出现的在前），归堆结果只跟清单顺序有关
    if (!a || !b || a === b) continue;
    parent.set(b, a);
    if (v.kind) for (const x of [aId, bId]) if (!kindOf.has(x)) kindOf.set(x, v.kind);
  }
  const groups = new Map();
  for (const x of Array.isArray(list) ? list : []) {
    const root = find(String(x.id)) ?? String(x.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(x);
  }
  const dupOf = new Map();
  const merged = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    merged.push(members);
    // 留下的是排最前面的那条；货名取这一堆里模型给过的第一个名字
    const [keeper, ...rest] = members;
    const kind = members.map((m) => kindOf.get(String(m.id))).find(Boolean) ?? '同一种货';
    for (const x of rest) dupOf.set(String(x.id), {of: String(keeper.id), kind});
  }
  return {dupOf, groups: merged};
}
