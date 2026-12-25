// audit/competitors-by-word.mjs — 按词找对手：一个品的对手不一定挂在它被归进去的类目名下
// （硅胶冷冻盒挂在"文件盘"下，按类目扫前 160 名一个同款都没有）。买家是搜词找到它的，拿它自己的流量词去搜，搜出来的才是真对手。
// 用法（仓库根）：
//   node selection-engine/audit/competitors-by-word.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--ids=B0…,B0…] [--words=2] [--pages=1] [--all] [--recount] [--rebuild] [--dry] [--force]
//     不给 --ids：清单里带星号的线索（品名和类目名对不上的小众款）全部；再加 --all 是线索和"类目难进"的全部
//     --words    每个品拿几个词去搜（默认 2；至少三个词的词组优先，按搜索量从高到低）
//     --pages    每个词搜几页，一页 20 条（默认 1）
//     --recount  不重新搜：拿上次搜回来的行，让本地模型判每个词对口不对口、重算局面；一个对口的词都没有的，拿它的货名补搜一页
//     --rebuild  配 --recount：老结果缺"哪个词搜回了谁"的，当天的缓存里没有了也重新搜来补（这个才真花积分；默认只补缓存里还有的）
//     --dry      只列计划，不搜
//     --force    已经找过的也重找
// 花积分：每个词每页 1–2 次调用（按名搜优先，没结果再按词搜）；流量词以前没采过的再查 1 次；补搜货名的再 1–2 次。
// 都走适配器（guardedCall + 缓存 + 留痕）。判词对口不对口走本地模型（rival-word 任务，0 积分）。
//
// 搜回来的不一定是它的对手（2026-12-07 实测）：装饰假书拿 "stockholm room decor" 去搜，回来的是毯子和相框，
// "对手最高评论 18 万"说的是毯子；填缝棒拿 "magic crack filler" 去搜，回来的是灌缝胶。所以每个词要判"对口不对口"
// （搜这个词的人会不会买它），局面只按对口的词搜回来的行算。这件事词面判不了（挡得住毯子，也会把真对手误杀：
// 擦车巾的标题开头是牌子的噱头，货名词在后面），所以交给本地模型；本地模型没开时不筛，写明"没判"。
// 结果写同目录的 hidden-profit-picks-rivals.json；清单重出时贴到卡片上、按它排先后（audit/picks-sheet.mjs 的 applyRivals），
// dive-leads.mjs 出一页账时拿它当对手局面（都 0 积分）。
import fs from 'node:fs';
import path from 'node:path';
import {BudgetExceeded, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {slug} from '../platforms/core/response-cache.mjs';
import {fetchCreditLeft} from '../platforms/core/usage.mjs';
import {shanghaiDay} from '../programs/shared.mjs';
import {applyProductTags, productInput, runTask} from '../local/tasks.mjs';
import {readDossier} from './dive-summary.mjs';
import {judgeRivalWords} from './rival-words.mjs';
import {pickRivalWords, productPair, rivalStructure} from './same-style.mjs';
import {flagValue, requirePicksCli} from './cli-common.mjs';

const USAGE =
  '用法：node selection-engine/audit/competitors-by-word.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--ids=…] [--words=2] [--pages=1] [--all] [--recount] [--rebuild] [--dry] [--force]';
const argv = process.argv.slice(2);
const flag = (name) => flagValue(name, null, argv);
const has = (name) => argv.includes(`--${name}`);
const picksFile = flagValue('picks', null, argv);
const {picksAbs, picks} = requirePicksCli(readDossier, repoRoot, picksFile, USAGE);
const leads = Array.isArray(picks.leads) ? picks.leads : [];
const cards = [leads, picks.crowded, picks.backups, picks.dropped, picks.cut, picks.dupes].flatMap((l) =>
  Array.isArray(l) ? l : [],
);
const wordsN = Math.max(1, Number(flag('words') ?? 2) || 2);
const pages = Math.max(1, Number(flag('pages') ?? 1) || 1);
const dry = has('dry');
const force = has('force');
const recount = has('recount');
// --rebuild：老结果缺"哪个词搜回了谁"的，缓存里没有了也重新搜来补（这个才真花积分）
const rebuild = has('rebuild');

const day = shanghaiDay(new Date());
const today = day;
const base = picksAbs.replace(/\.json$/i, '');
const rivalsFile = `${base}-rivals.json`;
const prev = readDossier(rivalsFile);
// 上次挑不出词的（当时流量词没读对）不算找过
const prevItems = new Map((prev?.items ?? []).map((x) => [String(x.asin), x]));
const done = new Set(
  dry || force ? [] : [...prevItems.values()].filter((x) => x.words?.length).map((x) => String(x.asin)),
);
// 没点名：默认只找带星号的（品名和类目名对不上的小众款，按类目扫看不出它们的对手）；--all 找线索和"类目难进"的全部
const picked = flag('ids')
  ? flag('ids')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((id) => cards.find((x) => x?.id === id) ?? {id, title: id, hints: []})
  : [...leads, ...(picks.crowded ?? [])].filter((x) => has('all') || x?.mainstream === false);
// 重算：上次搜过的一律重算（不管这次点名了谁）
const targets = recount
  ? [...new Set([...prevItems.keys(), ...picked.map((x) => String(x.id))])].map(
      (id) => cards.find((x) => x?.id === id) ?? prevItems.get(id) ?? {id, title: id, hints: []},
    )
  : picked;
if (!targets.length) {
  console.log('清单里没有要找对手的品（默认只找带星号的线索，用 --ids 点名或加 --all 找全部）');
  process.exit(0);
}

// 流量词：深挖过的档案里已经采过（dossier.traffic，前 10 个自然位词），没有的现查（适配器按天缓存，回的是映射后的记录：rows 里每条带 raw）
const dossierOf = (id) => {
  const root = path.join(repoRoot, 'out', 'dive');
  let days;
  try {
    days = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of [
    today,
    ...days
      .filter((x) => x < today)
      .sort()
      .reverse()
      .slice(0, 6),
  ]) {
    const file = path.join(root, d, `amazon-US-${id}.json`);
    if (fs.existsSync(file)) return readDossier(file);
  }
  return null;
};
const termsOf = (id) => dossierOf(id)?.dossier?.traffic?.organicTop ?? null;
const termsFromMapped = (rec) =>
  (Array.isArray(rec?.rows) ? rec.rows : [])
    .map((r) => ({
      keyword: r?.keyword ?? r?.raw?.keyword ?? null,
      volume: r?.monthlySearchVolume ?? r?.raw?.monthly_search_volume ?? null,
    }))
    .filter((t) => t.keyword);

console.log(
  `${dry ? '计划（不搜）' : recount ? '重算局面（不重新搜）' : '按词找对手'}：${targets.length} 个品，每个最多 ${wordsN} 个词 × ${pages} 页`,
);
for (const card of targets) {
  const kept = prevItems.get(String(card.id));
  const terms = dry ? termsOf(card.id) : null;
  const words = dry ? pickRivalWords(card.title, terms ?? [], {brand: card.brand ?? null, n: wordsN}) : [];
  const status = kept?.words?.length
    ? `上次搜过 ${kept.rows?.length ?? 0} 条`
    : done.has(String(card.id)) && !force
      ? '找过'
      : '没找过';
  console.log(
    `  ${card.id}  ${status}  ${String(card.title ?? '').slice(0, 46)}${dry ? (terms?.length ? `  → ${words.map((w) => w.word).join(' / ') || '挑不出合适的词'}` : '  → 流量词要现查') : ''}`,
  );
}
if (dry) process.exit(0);

const {createSelectAdapter} = await import('../programs/select/adapters/index.mjs');
const cacheRoot = path.join(repoRoot, 'out', 'cache');
const adapter = await createSelectAdapter('amazon', {site: 'US', cacheRoot, day});
// 这个词当天的搜索结果还在不在缓存里（在：补"哪个词搜回了谁"不花积分）
const cachedSearch = (word) =>
  ['name', 'kw'].some((kind) =>
    fs.existsSync(path.join(cacheRoot, 'search', day, kind, `${slug(String(word), 40)}-p1.json`)),
  );
const toSearch = targets.filter((x) => !recount && (force || !done.has(String(x.id))));
// 调用上限按守卫的算法留足：每个词可能搜两次（按名搜没结果再按词搜），每个品最多补搜一次货名，前后各查一次余额
startRun({
  label: 'audit:competitors-by-word',
  maxCalls: toSearch.length * (wordsN * pages * 2 + 2) + targets.length * 2 + 8,
  platform: 'amazon',
});
let before = null;
let after = null;
try {
  before = (await fetchCreditLeft()).creditLeft;
} catch (err) {
  console.log(`跑前查余额没成：${String(err?.message ?? err).slice(0, 80)}`);
}
const t0 = Date.now();
const asOf = new Date();
const plain = (r) => ({
  id: String(r?.id ?? r?.asin ?? ''),
  title: String(r?.title ?? ''),
  brand: r?.brand ?? null,
  price: r?.price ?? null,
  salesMonthly: r?.salesMonthly ?? null,
  reviewCount: r?.reviewCount ?? null,
  onlineDate: r?.onlineDate ?? r?.online_date ?? null,
});
const items = [];
const llm = {calls: 0, ms: 0, words: 0, off: 0, unanswered: 0, available: true};

/** 这个词搜回来的标题（给模型看的证据） */
const resultsOf = (item, byId, w) =>
  (item.hits?.[w.word] ?? []).map((id) => byId.get(String(id))?.title).filter(Boolean);

/** 每个词对它对口不对口（本地模型，只问还没结论、又有标题可看的词）。返回本地模型开没开 */
const judgeWords = async (card, item) => {
  const byId = new Map((item.rows ?? []).map((r) => [String(r.id), r]));
  // 没有标题可看的不问：不看证据判出来的"对口"不算数（按对口算，数量记在没答里）
  const todo = (item.words ?? []).filter(
    (w) => w.word && typeof w.onTarget !== 'boolean' && resultsOf(item, byId, w).length > 0,
  );
  if (!todo.length) return true;
  const {verdicts, stats} = await judgeRivalWords(
    card.title,
    todo.map((w) => ({word: w.word, results: resultsOf(item, byId, w)})),
  );
  llm.calls += stats.calls;
  llm.ms += stats.ms;
  llm.words += stats.words;
  llm.off += stats.off;
  llm.unanswered += stats.unanswered;
  if (!stats.available) {
    llm.available = false;
    return false;
  }
  for (const w of item.words) {
    const v = verdicts.get(w.word);
    if (!v) continue;
    w.onTarget = v.onTarget;
    w.why = v.reason;
  }
  return true;
};

/**
 * 它是什么货（流量词全跑偏时拿去补搜的词）：先问本地模型的产品打标（1–4 个词，"router shelf""magnetic door organizer"）；
 * 没开本地模型、或者只答出一个词的（太泛），退回标题开头一段的最后两个实词（productPair，标题开头带噱头时会取歪）。
 */
const productName = async (card, item) => {
  if (item.productName) return item.productName;
  let word = '';
  const rows = [{title: String(card.title ?? ''), category: card.market ?? null}];
  try {
    const res = await runTask('product-tagging', productInput(rows));
    llm.calls += 1;
    llm.ms += res?.ms ?? 0;
    if (res?.available === false) llm.available = false;
    const type = applyProductTags(rows, res)[0]?.tag?.productType ?? '';
    if (type.split(/\s+/).filter(Boolean).length >= 2) word = type;
  } catch {
    // 本地模型没开：下面退回词面
  }
  if (!word) word = productPair(card.title, {brand: card.brand ?? null}).join(' ');
  item.productName = word;
  return word;
};

/** 局面只按对口的词搜回来的行算；没有结论的词按对口算（一个可能跑偏的词，好过把这条线索唯一的对手数据扔掉） */
const finish = (card, item) => {
  const rows = item.rows ?? [];
  const ids = new Set((item.words ?? []).filter((w) => w.onTarget !== false).flatMap((w) => item.hits?.[w.word] ?? []));
  const kept = item.hits ? rows.filter((r) => ids.has(String(r.id))) : rows;
  item.scanned = rows.length;
  item.structure = rivalStructure(kept, {asOf, excludeId: card.id});
  item.offWords = (item.words ?? []).filter((w) => w.onTarget === false).map((w) => w.word);
  item.judge = (item.words ?? []).some((w) => typeof w.onTarget === 'boolean') ? 'model' : 'none';
  return item;
};

for (const card of targets) {
  const id = String(card.id);
  const kept = prevItems.get(id);
  // 上次真搜过的沿用它的行；上次没挑出词的不算
  let item = kept && kept.words?.length ? kept : null;
  try {
    if (!item) {
      let terms = termsOf(id);
      if (!terms?.length) {
        terms = termsFromMapped(await adapter.getTrafficTerms(id));
      }
      const pickedWords = pickRivalWords(card.title, terms ?? [], {brand: card.brand ?? null, n: wordsN});
      const words = [];
      const rows = [];
      const hits = {};
      for (const w of pickedWords) {
        let got = 0;
        hits[w.word] = [];
        for (let page = 1; page <= pages; page += 1) {
          const list = await adapter.searchProducts({keyword: w.word, page});
          const ids = (Array.isArray(list) ? list : []).map((r) => String(r?.id ?? '')).filter(Boolean);
          got += ids.length;
          hits[w.word].push(...ids);
          rows.push(...(Array.isArray(list) ? list : []));
        }
        words.push({...w, scanned: got});
      }
      item = {
        asin: id,
        title: card.title,
        brand: card.brand ?? null,
        foundAt: today,
        words,
        hits,
        rows: [...new Map(rows.map((r) => [String(r?.id ?? ''), r])).values()].map(plain),
      };
    }
    // 哪个词搜回了谁（hits）：老结果没记全。缺的词按原词再搜一遍拿对照关系——只在当天的缓存里还有时才做（不花积分）；
    // 缓存里没有了的不补（除非 --rebuild，那才真花积分）；没有标题可看的词不问模型
    for (const w of item.words ?? []) {
      if (item.hits?.[w.word]) continue;
      if (!rebuild && !cachedSearch(w.word)) continue;
      const list = await adapter.searchProducts({keyword: w.word, page: 1});
      item.hits = {
        ...(item.hits ?? {}),
        [w.word]: (Array.isArray(list) ? list : []).map((r) => String(r?.id ?? '')).filter(Boolean),
      };
    }
    const modelOn = await judgeWords(card, item);
    finish(card, item);
    // 对口的词一个都没有：流量词跑偏了（或者它太新、流量词还没带上货名），拿它的货名补搜一页
    let backstop = null;
    if (modelOn && item.structure.n === 0 && !item.backstop) {
      const word = await productName(card, item);
      if (word && !(item.words ?? []).some((w) => w.word === word)) {
        const list = await adapter.searchProducts({keyword: word, page: 1});
        const have = new Set((item.rows ?? []).map((r) => String(r.id)));
        const fresh = (Array.isArray(list) ? list : []).filter((r) => !have.has(String(r?.id ?? '')));
        item.rows = [...(item.rows ?? []), ...fresh.map(plain)];
        item.hits = {
          ...(item.hits ?? {}),
          [word]: (Array.isArray(list) ? list : []).map((r) => String(r?.id ?? '')).filter(Boolean),
        };
        item.words = [
          ...(item.words ?? []),
          {word, volume: null, scanned: Array.isArray(list) ? list.length : 0, backstop: true},
        ];
        await judgeWords(card, item);
        finish(card, item);
        backstop = word;
      }
      item.backstop = backstop ?? '';
    }
    items.push(item);
    console.log(
      `${id}：${(item.words ?? []).map((w) => `「${w.word}」${w.scanned ?? '?'} 条${w.onTarget === false ? '（不对口）' : w.onTarget === true ? '（对口）' : ''}${w.backstop ? '←补搜的货名' : ''}`).join('、') || '没挑出词'} → 搜回 ${item.scanned} 个，对口词下面的 ${item.structure.n} 个，最高评论 ${item.structure.maxReviews ?? '缺'}，近一年上架且月销过 200 的 ${item.structure.freshSelling} 个${item.judge === 'none' ? '（本地模型没开，词没判对口）' : ''}${(item.words ?? []).some((w) => typeof w.onTarget !== 'boolean') ? '（有词模型没答，按对口算）' : ''}`,
    );
  } catch (err) {
    const why = err instanceof BudgetExceeded ? '调用上限' : String(err?.message ?? err).slice(0, 100);
    console.log(`${id} 没找成：${why}`);
    items.push(item ?? {asin: id, title: card.title, brand: card.brand ?? null, foundAt: today, error: why});
    if (err instanceof BudgetExceeded) break;
  }
}
try {
  after = (await fetchCreditLeft()).creditLeft;
} catch (err) {
  console.log(`跑后查余额没成：${String(err?.message ?? err).slice(0, 80)}`);
}
// 真发出去的接口调用以守卫的计数为准（读缓存的不算）
const calls = budgetStats().calls;
const credits = before != null && after != null ? before - after : null;
fs.writeFileSync(
  rivalsFile,
  `${JSON.stringify(
    {
      day: picks.day,
      generatedAt: new Date().toISOString(),
      // spent = 这一次的；total = 这份文件累计实扣（各次跑前跑后免费查余额的差加起来，没核对上的那次不计）
      spent: {calls, credits, seconds: Math.round((Date.now() - t0) / 1000), before, after},
      total: {
        calls: (prev?.total?.calls ?? 0) + calls,
        credits: credits == null ? (prev?.total?.credits ?? null) : (prev?.total?.credits ?? 0) + credits,
      },
      // judge = model（本地模型判过每个词对口不对口）/ none（本地模型没开，没判）
      // words = 拿哪几个词搜的、各搜回几条、对口不对口（onTarget 缺 = 没答，按对口算；backstop = 流量词都不对口时补搜的货名）
      // hits = 每个词搜回了哪些编号；rows = 搜回来的品（几个词搜到同一个品只算一次，它自己不在里面）
      // structure = 对手的局面，只按对口的词搜回来的行算
      items: items.map((it) => ({
        ...it,
        rows: (it.rows ?? []).map((r) =>
          Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'same' && k !== 'kind')),
        ),
      })),
    },
    null,
    1,
  )}\n`,
);
console.log(
  `${rivalsFile}：${items.length} 个品；真发出去 ${calls} 次接口调用，实扣 ${credits ?? '没核对'} 积分；本地模型 ${llm.calls} 次调用、判了 ${llm.words} 个词，其中不对口 ${llm.off} 个${llm.unanswered ? `、没答 ${llm.unanswered} 个` : ''}，用时 ${Math.round(llm.ms / 1000)} 秒${llm.available ? '' : '（本地模型没开）'}`,
);
