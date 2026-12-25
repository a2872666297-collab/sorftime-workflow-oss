// audit/picks-sheet.mjs — 把同一天几轮选品结果并成一份清单。纯函数为主（不发 Sorftime 请求、0 积分），命令行入口是 consolidate-picks.mjs。
//
// 这份清单的几条口径（2026-12-07 定，来自"从外面看这个工作流"那轮检查）：
//   · 看得见货：每一行带主图（榜上的行回包里就有，以前没带出来），另出一份网页版的图片墙；
//   · 同一种货只算一条：流程的"一类一个"只按类目名算数，同一种货换个类目名就各出一条；这里按货去重，重复的单列；
//   · 不把"线索"说成"可做"：过了初筛只说明没被排除，拿货价 / 头程 / 关税 / 专利都还没核，算过账的才算数；
//   · 所在类目新人难进的（评论不多的品分不到量）从线索里拿出来单列（2026-12-07）：验类目时接口就给了这个数，
//     以前只进了类目打分、没贴到品上。口径核实（2026-12-07 联网）：业内判一个类目饱和不饱和，看的也是头部评论数、
//     评论数的分布、近一年上架的品能不能进榜这三样；档位线（10 / 20 / 35）是我们自己按样本定的，没验证过。
// 合并时照旧按"现在"的中国卖家禁忌规则重判一遍：各轮 select.json 里的判定是跑当时那套规则给的，
// 规则后来补了枪械 / 防身 / 烟具 / 成人 / 二手翻新，旧结果里混进来的要摘出去。

import fs from 'node:fs';
import path from 'node:path';
import {candidatePairs, groupSameGoods, judgeSameGoods, titleTokens} from './same-goods.mjs';
import {SELLER_TABOO_ALWAYS, SELLER_TABOO_NOTES, sellerTabooReasons} from '../programs/select/seller-taboos.mjs';
import {isKnownBrand} from '../knowledge/known-brands.mjs';
import {SELLER_SENSE_ALWAYS, SELLER_SENSE_LABELS, runTask} from '../local/tasks.mjs';
import {productVetoReasons} from '../programs/select/product-rules.mjs';
import {BARRIER_HIGH} from './same-style.mjs';

import {
  LEAD_LABEL,
  CROWDED_LABEL,
  RIVAL_QUIET_MAX,
  RIVAL_QUIET_HINT,
  TIER_LABEL,
  hintsOf,
  isBackup,
  fromIndex,
  bySeen,
  firstUrl,
  tally,
  CARRIED_HINT,
  WATCHLIST_HINT,
  isCarriedHint,
} from './picks-sheet-common.mjs';
export * from './picks-sheet-common.mjs';
export * from './picks-sheet-render.mjs';

/** 过了初筛、还没算账的品，在清单里叫什么。"可做"是流程内部的判定名，对外的清单不再这么叫 */
/** 过了初筛、但所在类目评论不多的品分不到量：从线索里拿出来单列，叫这一组 */
/** 按词找的对手里，老链接评论过千、近一年上架还卖得动的不到 3 个：提醒"几乎没有新面孔"（我们自己的判断线） */
/** 类目进入余量的档位（档位线在 analyzers/entry-headroom.mjs，是按样本定的自定线，没验证过） */
/** 读各轮的 select.json；读不了的记下原因跳过，不拖垮整次合并 */
export function readRuns(dirs) {
  const runs = [];
  const skipped = [];
  for (const d of Array.isArray(dirs) ? dirs : []) {
    try {
      const rep = JSON.parse(fs.readFileSync(path.join(d, 'select.json'), 'utf8'));
      runs.push({
        name: path.basename(String(d).replace(/[\\/]+$/, '')),
        seed: rep.meta?.seed ?? '?',
        calls: rep.meta?.callsUsed ?? 0,
        day: rep.meta?.day ?? '',
        platform: rep.meta?.platform ?? null,
        // 每个类目验类目时算过的数（进入余量在这里），清单行要按节点号回查
        markets: Array.isArray(rep.markets) ? rep.markets : [],
        rows: Array.isArray(rep.picklist) ? rep.picklist : [],
      });
    } catch (err) {
      skipped.push({dir: d, reason: String(err?.message ?? err).slice(0, 80)});
    }
  }
  return {runs, skipped};
}
// 排先后：没见过的先；同一档里按词找的对手"老人焊死"的（见 applyRivals）沉到最后，类目余量再松也排在后面；
// 再按类目进入余量松的先（没有数的排在有缝后面）；按词找的对手里新面孔卖得动多的先（没找过的排后面）；不带提醒的先；月销高的先
/**
 * 品名和类目名对不对得上：类目名的词有一半以上出现在标题里，就是"这个类目的主流款"（跳绳在跳绳类目里）。
 * 对得上，类目的数说的就是它的对手；对不上多半是大类里的小众款（硅胶冷冻盒挂在"文件盘"类目下），类目的数套不到它头上。
 */
export function isMainstream(title, category) {
  const norm = (s) => String(s ?? '').replace(/-/g, ' ');
  const cat = titleTokens(norm(category));
  if (!cat.length) return null;
  const tok = new Set(titleTokens(norm(title)));
  return cat.filter((w) => tok.has(w)).length / cat.length >= 0.5;
}
/**
 * 这条线索要不要从线索里拿出来单列（"类目难进"）：它就是所在类目的主流款（品名带着类目名），
 * 而那个类目里评论 ≤500 的品只分到不到两成销量（偏紧 / 被焊死）。
 * 大类里的小众款（品名和类目名对不上）不按这个拿：类目的数说的不是它的对手，它留着带星号，同款局面要另盘。
 * 返回原因；不用拿出来的返回空串。档位线是按样本定的自定线、没验证过，所以只是拿出来单列，不是剔除。
 */
export function crowdedWhy(x) {
  const pct = x?.headroom?.pct;
  const tier = x?.headroom?.tier;
  if (pct == null || !tier || !TIER_LABEL[tier] || x?.mainstream !== true) return '';
  if (tier !== 'tight' && tier !== 'sealed') return '';
  return `所在类目评论 ≤500 的品只分到 ${pct}% 的销量（${TIER_LABEL[tier]}），而它就是这个类目的主流款`;
}
/**
 * 各轮的清单行 → 卡片。同一个 ASIN 在甲轮是可做、乙轮是备胎的，以可做为准（先收可做，再收备胎里还没出现的）。
 * images：老结果的清单行里没有主图，按 ASIN 从这里补（见 collectMainImages）。
 */
export function buildCards(runs, {images = null} = {}) {
  const taken = new Map();
  const take = (p, run, kind) => {
    if (!p?.id || taken.has(String(p.id))) return;
    const title = String(p.title ?? '').trim();
    if (!title) return;
    // 所在类目验类目时算的进入余量：按节点号回查（老结果的 select.json 里没有这一项就是 null，写"缺"，不猜）
    const headroom = run.markets?.find((m) => String(m?.nodeId ?? '') === String(p?.nodeId ?? ''))?.headroom;
    taken.set(String(p.id), {
      kind,
      card: {
        id: String(p.id),
        title,
        // 哪个平台的品：编号长得像不像 ASIN 靠不住（别的平台也有十位数字编号），复查时只认这个
        platform: run.platform,
        market: p.market ?? '?',
        headroom: headroom?.pct != null && headroom?.tier ? {pct: headroom.pct, tier: headroom.tier} : null,
        mainstream: isMainstream(title, p.market),
        brand: String(p.brand ?? '').trim() || null,
        price: p.price ?? null,
        sales: p.salesMonthly ?? null,
        reviews: p.reviewCount ?? null,
        weightKg: p.weightKg ?? null,
        fee: p.fulfillmentShare ?? null,
        ad: p.adShare ?? null,
        hints: hintsOf(p),
        seen: p.seenBefore
          ? String(p.seenBefore.firstDay ?? '') === run.day
            ? '今天前几轮见过'
            : '往日见过'
          : '从没见过',
        seed: run.seed,
        index: fromIndex(p),
        image: p.image ?? images?.get(String(p.id).toLowerCase()) ?? null,
        // 按现在的禁忌规则重判
        taboos: sellerTabooReasons(title),
        brandKnown: isKnownBrand(p.brand),
      },
    });
  };
  for (const run of runs) for (const p of run.rows) if (p?.verdict === '可做') take(p, run, 'pick');
  for (const run of runs) for (const p of run.rows) if (isBackup(p)) take(p, run, 'backup');
  return {
    picks: [...taken.values()]
      .filter((t) => t.kind === 'pick')
      .map((t) => t.card)
      .sort(bySeen),
    backups: [...taken.values()]
      .filter((t) => t.kind === 'backup')
      .map((t) => t.card)
      .sort(bySeen),
  };
}
/** 本地模型常识闸的结论贴到卡片上（只贴不是普货的；x.sense 以"剔除｜"或"不碰｜"开头） */
export function attachSense(list, gate, {labels = SELLER_SENSE_LABELS} = {}) {
  for (const x of list) {
    const s = gate?.get?.(x.id);
    if (!s || s.verdict === 'pass') continue;
    const label = labels?.[s.code] ?? s.code;
    x.sense = `${s.verdict === 'veto' && SELLER_SENSE_ALWAYS.has(s.code) ? '剔除' : '不碰'}｜常识闸${label ? `（${label}）` : ''}：${s.reason}`;
  }
}
/** 这张卡片现在算什么：线索 / 不碰（降为待核）/ 剔除，以及为什么 */
export function whyOf(x) {
  const hard = x.taboos.filter((t) => SELLER_TABOO_ALWAYS.has(t));
  if (hard.length) return {kind: '剔除', why: hard.map((t) => `${t}：${SELLER_TABOO_NOTES[t]}`).join('；')};
  if (x.sense?.startsWith('剔除')) return {kind: '剔除', why: x.sense.slice(3)};
  const soft = x.taboos.filter((t) => !SELLER_TABOO_ALWAYS.has(t)).map((t) => `${t}：${SELLER_TABOO_NOTES[t]}`);
  // 老的关键词规则（带电、刃具喷雾、食品接触、抛货…）：跑那几轮时规则没这么全，现在按现在的词表重判，命中的同样降为待核
  const vetoes = productVetoReasons(x.title).filter((v) => !x.taboos.includes(v));
  const rule = vetoes.length ? [`关键词规则：${vetoes.join('、')}`] : [];
  const brand = x.brandKnown ? [`${x.brand}：已知大牌，白牌不能直接照抄这个链接`] : [];
  const sense = x.sense ? [x.sense.slice(3)] : [];
  if (soft.length || rule.length || brand.length || sense.length)
    return {kind: '不碰', why: [...soft, ...rule, ...brand, ...sense].join('；')};
  return {kind: 'keep', why: ''};
}
export function splitByRule(list) {
  const keep = [];
  const drop = [];
  const cut = [];
  for (const x of list) {
    const {kind, why} = whyOf(x);
    if (kind === 'keep') keep.push(x);
    else if (kind === '不碰') drop.push({...x, why});
    else cut.push({...x, why});
  }
  return {keep, drop, cut};
}
/**
 * 同一种货只留一条。leads 已排好"先留谁"，排在备胎前面：备胎和线索是同一种货的，并给线索。
 * crowded（类目难进的）排在最后：它和一条线索是同一种货的，并给线索，省得一条线索因为它被并掉。
 * judge=false 只数候选对、不问模型（明确关掉时用），一条都不并；run 换掉问模型的函数（测试用）。
 */
export async function dedupeCards({leads, backups, crowded = []}, {judge = true, run = runTask} = {}) {
  const ordered = [...leads, ...backups, ...crowded];
  const pairs = candidatePairs(ordered);
  let judged = new Map();
  let stats = {pairs: pairs.length, calls: 0, failed: 0, unanswered: 0, same: 0, available: judge, ms: 0, merged: 0};
  if (judge && pairs.length) {
    const one = await judgeSameGoods(pairs, {run});
    judged = one.judged;
    stats = {...stats, ...one.stats};
  }
  const {dupOf} = groupSameGoods(ordered, judged);
  stats.merged = dupOf.size;
  const wasOf = new Map([
    ...leads.map((x) => [x.id, LEAD_LABEL]),
    ...backups.map((x) => [x.id, '备胎']),
    ...crowded.map((x) => [x.id, CROWDED_LABEL]),
  ]);
  return {
    leads: leads.filter((x) => !dupOf.has(x.id)),
    backups: backups.filter((x) => !dupOf.has(x.id)),
    crowded: crowded.filter((x) => !dupOf.has(x.id)),
    dupes: ordered
      .filter((x) => dupOf.has(x.id))
      .map((x) => ({...x, dup: dupOf.get(x.id), was: wasOf.get(x.id) ?? '备胎'})),
    stats,
  };
}
/**
 * 按 ASIN 从取数缓存里把主图地址找出来（老结果的清单行没带图，用这个补；只读缓存、不发请求）。
 * 缓存里榜单行和详情的原始回包都带 main_image（字符串；类目扩展接口是数组）。
 */
export function collectMainImages(asins, roots = ['out/cache/boards', 'out/cache/detail']) {
  const want = new Set((Array.isArray(asins) ? asins : []).map((a) => String(a ?? '').toLowerCase()).filter(Boolean));
  const out = new Map();
  if (!want.size) return out;
  const probe = new RegExp([...want].map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
  const visit = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      for (const v of o) visit(v);
      return;
    }
    const asin = o.asin ?? o.ASIN ?? o.Asin;
    if (typeof asin === 'string' && want.has(asin.toLowerCase()) && !out.has(asin.toLowerCase())) {
      const url = firstUrl(o.main_image);
      if (url) out.set(asin.toLowerCase(), url);
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v);
  };
  const walk = (dir) => {
    let ents;
    try {
      ents = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.json')) {
        let text;
        try {
          text = fs.readFileSync(p, 'utf8');
        } catch {
          continue;
        }
        if (!probe.test(text)) continue;
        try {
          visit(JSON.parse(text));
        } catch {
          // 坏文件跳过
        }
      }
    }
  };
  for (const r of roots) walk(r);
  return out;
}
/** 亚马逊主图换成指定宽度的小图（原图上千像素，塞进表格和卡片里太大）；别的地址原样返回 */
/**
 * 把算账结果贴到清单上（dive = hidden-profit-dive.json 里的 rows，每条带 asin 和 klass）。
 * 深挖过的线索 / 备胎 / 重复的卡片上记 dived = 档；没算过的不动。返回贴了几条。
 */
export function applyDive(sheet, dive) {
  const klass = new Map(
    (Array.isArray(dive?.rows) ? dive.rows : [])
      .filter((r) => r?.asin && r.klass)
      .map((r) => [String(r.asin), String(r.klass)]),
  );
  let n = 0;
  for (const list of [sheet.leads, sheet.backups, sheet.crowded, sheet.dupes]) {
    for (const x of Array.isArray(list) ? list : []) {
      const k = klass.get(String(x.id));
      if (k) {
        x.dived = k;
        n += 1;
      }
    }
  }
  sheet.diveStats = {
    n,
    // 只数线索里的（备胎和重复的不算"线索算过账"）
    leads: sheet.leads.filter((x) => x.dived).length,
    tally: sheet.leads.filter((x) => x.dived).reduce((m, x) => ((m[x.dived] = (m[x.dived] ?? 0) + 1), m), {}),
    // "类目难进"那一组里算过账的条数（那组不在线索里）
    crowded: (sheet.crowded ?? []).filter((x) => x.dived).length,
  };
  return n;
}
/**
 * 按词找的对手贴到卡片上（rivals = audit/competitors-by-word.mjs 出的 hidden-profit-picks-rivals.json）。
 * 对手 = 对口的词搜回来的行（词对口不对口由本地模型判过，见 audit/rival-words.mjs），局面的数只按它们算。
 * 贴完线索重排：同一档里"老人焊死"的（老链接评论过千、新面孔卖得动不到 3 个）沉到最后、提醒里写一句；其余新面孔卖得动多的排前面。
 * 只是排先后加提醒，不剔除：线是我们自己定的、没验证过。返回贴了几条。
 */
export function applyRivals(sheet, rivals) {
  const by = new Map(
    (Array.isArray(rivals?.items) ? rivals.items : []).filter((x) => x?.words?.length).map((x) => [String(x.asin), x]),
  );
  let n = 0;
  for (const list of [sheet.leads, sheet.backups, sheet.crowded, sheet.dupes]) {
    for (const x of Array.isArray(list) ? list : []) {
      const r = by.get(String(x.id));
      if (!r) continue;
      const s = r.structure ?? {};
      // 重出清单时卡片上可能还挂着上一轮贴的这句（对手数据后来重算过）：先摘掉，再按现在的对手重判
      if (x.hints.includes(RIVAL_QUIET_HINT)) x.hints = x.hints.filter((h) => h !== RIVAL_QUIET_HINT);
      x.rivalHint = undefined;
      x.rivals = {
        n: s.n ?? 0,
        // 一个对手都没有（词都跑偏了）：数是"不知道"，不写 0，排在最后
        maxReviews: s.n ? (s.maxReviews ?? null) : null,
        freshSelling: s.n ? (s.freshSelling ?? null) : null,
        scanned: r.scanned ?? null,
        // 对口的词和不对口的词分开放：读的人要知道对手是按哪几个词找的、哪几个词跑偏了
        words: (r.words ?? []).filter((w) => w.onTarget !== false).map((w) => w.word),
        offWords: r.offWords ?? [],
        judged: r.judge !== 'none',
      };
      if ((x.rivals.maxReviews ?? 0) >= BARRIER_HIGH && (x.rivals.freshSelling ?? 99) <= RIVAL_QUIET_MAX) {
        x.rivalHint = true;
        if (!x.hints.includes(RIVAL_QUIET_HINT)) x.hints = [...x.hints, RIVAL_QUIET_HINT];
      }
      n += 1;
    }
  }
  for (const list of [sheet.leads, sheet.crowded, sheet.backups]) if (Array.isArray(list)) list.sort(bySeen);
  if (sheet.stats) {
    sheet.stats.clean = sheet.leads.filter((x) => x.hints.length === 0).length;
    sheet.stats.rivals = {
      // 找过的 = 搜过词的；有对手的 = 对口的词搜回来了行
      found: sheet.leads.filter((x) => x.rivals).length,
      withRivals: sheet.leads.filter((x) => x.rivals?.n > 0).length,
      quiet: sheet.leads.filter((x) => x.rivalHint).length,
    };
  }
  return n;
}
/** 沿用上一份清单的卡片带的提醒（写在"提醒"一栏，所以不算"不带任何提醒"） */

/**
 * 并成一份。dirs = 各轮输出目录。
 *   sense：再让本地模型用中国卖家的眼光过一遍（要开着本地模型服务 llama-server；0 积分）
 *   dedupe：同一种货只留一条（没开本地模型就只数候选对、不并）
 *   imagesRoots：清单行没带主图的，按 ASIN 从这些缓存目录里补
 */
export async function buildSheet({
  dirs,
  sense = false,
  dedupe = true,
  imagesRoots = null,
  judgeRun = runTask,
  log = null,
  previous = null,
  restore = false,
} = {}) {
  const {runs, skipped} = readRuns(dirs);
  if (!runs.length) return {error: '没有读到任何一轮的 select.json', runs, skipped};
  const raw = buildCards(runs);
  const all = [...raw.picks, ...raw.backups];
  const noImage = all.filter((x) => !x.image).length;
  let imageStats = {with: all.length - noImage, without: noImage, filled: 0};
  if (noImage && Array.isArray(imagesRoots) && imagesRoots.length) {
    const found = collectMainImages(
      all.filter((x) => !x.image).map((x) => x.id),
      imagesRoots,
    );
    for (const x of all) {
      if (x.image) continue;
      x.image = found.get(x.id.toLowerCase()) ?? null;
    }
    imageStats = {
      with: all.filter((x) => x.image).length,
      without: all.filter((x) => !x.image).length,
      filled: found.size,
    };
  }
  let senseStats = null;
  if (sense) {
    const {sellerSenseGate} = await import('../programs/select/flow.mjs');
    const todo = all.filter((x) => !x.taboos.length);
    const gate = await sellerSenseGate(
      todo.map(({id, title, brand}) => ({id, title, brand})),
      {ledger: null, note: 'consolidate'},
    );
    senseStats = gate.stats;
    attachSense(todo, gate.byId, {labels: SELLER_SENSE_LABELS});
  }
  const leadPart = splitByRule(raw.picks);
  const backupPart = splitByRule(raw.backups);
  const dropped = [...leadPart.drop, ...backupPart.drop];
  const cut = [...leadPart.cut, ...backupPart.cut];
  // 所在类目评论不多的品分不到量的，从线索里拿出来单列（见 crowdedWhy）
  const open = [];
  const crowded = [];
  for (const x of leadPart.keep) {
    const why = crowdedWhy(x);
    if (why) crowded.push({...x, why});
    else open.push(x);
  }
  let same = {leads: open, backups: backupPart.keep, crowded, dupes: [], stats: null};
  if (dedupe) same = await dedupeCards({leads: open, backups: backupPart.keep, crowded}, {run: judgeRun});
  else same.stats = null;
  if (same.stats?.unanswered && log)
    log(`同种货判定：有 ${same.stats.unanswered} 对没拿到结论，按"不是同一种货"处理（两条都留）`);
  // 清单不许悄悄变短（见 carryOver）：上一份清单里有、这一份没有、又没被任何规则剔除的，照上一份清单原样留着。
  // previous 可以是上一份清单的 json，也可以是 (day) => json（默认输出路径要到读完各轮、知道是哪天之后才定得下来）。
  // 上一份清单里的各轮这一回都还在、没被换过 → 没有哪一轮丢，清单变短是规则 / 判定变了，不沿用（同一天改了判据就得照新判据走）；
  // --restore 才强行找回（上一份清单自己也被盖掉的时候，调用方另外拿记分牌的登记当"上一份"）
  const prev = typeof previous === 'function' ? previous(runs[0]?.day) : previous;
  const buckets = {leads: same.leads, backups: same.backups, crowded: same.crowded, dupes: same.dupes, dropped, cut};
  let kept = carryOver(buckets, prev);
  const countCarried = (k) => k.carried.leads + k.carried.crowded + k.carried.backups;
  if (countCarried(kept) && !restore && Array.isArray(prev?.runs) && !runsLost(runs, prev.runs)) {
    log?.('上一份清单里的各轮这一回都还在、没被换过：清单变短是规则 / 判定变了，不沿用（要照上一份留着加 --restore）');
    kept = carryOver(buckets, null);
  }
  const carriedN = countCarried(kept);
  if (carriedN && log)
    log(
      `沿用上一份的记录 ${carriedN} 条（线索 ${kept.carried.leads}、类目难进 ${kept.carried.crowded}、备胎 ${kept.carried.backups}）：它们所在那一轮的输出已经不在了，没被任何规则剔除，照原样留着`,
    );
  const leads = kept.leads;
  const bySeenCount = tally(leads);
  const carriedCards = [...kept.leads, ...kept.backups, ...kept.crowded].filter((x) => x.carried === true);
  return {
    day: runs[0]?.day ?? 'today',
    runs,
    skipped,
    leads,
    backups: kept.backups,
    crowded: kept.crowded,
    dupes: same.dupes,
    dropped,
    cut,
    senseStats,
    sameStats: same.stats,
    usedSense: sense === true,
    stats: {
      bySeen: bySeenCount,
      clean: leads.filter((x) => x.hints.length === 0).length,
      notIndex: leads.filter((x) => !x.index).length,
      images: {
        with: imageStats.with + carriedCards.filter((x) => x.image).length,
        without: imageStats.without + carriedCards.filter((x) => !x.image).length,
        filled: imageStats.filled,
      },
      // 线索按所在类目的进入余量分档各几条（没有数的记"缺"）
      tiers: leads.reduce((m, x) => ((m[x.headroom?.tier ?? '缺'] = (m[x.headroom?.tier ?? '缺'] ?? 0) + 1), m), {}),
      crowded: kept.crowded.length,
      carried: kept.carried,
    },
  };
}
/** 上一份清单自己也没了、从记分牌的登记里找回来的卡片带的提醒（leads-pipeline.mjs 的 carriedPrevious 把登记翻成卡片） */
/**
 * 上一份清单里的各轮，这一回是不是有哪一轮不在了 / 被换过了（同一目录里重跑了一轮，种子或调用数就不一样了）。
 * 都还在、没换过 → 清单变短不是丢了数据，是规则 / 判定变了。
 * @param {object[]} runs 这一回读到的各轮
 * @param {object[]} prevRuns 上一份清单 json 里的 runs
 */
export function runsLost(runs, prevRuns) {
  const now = new Map((runs ?? []).map((r) => [String(r?.name), r]));
  return (prevRuns ?? []).some((p) => {
    const cur = now.get(String(p?.name));
    return !cur || String(cur.seed ?? '') !== String(p.seed ?? '') || Number(cur.calls) !== Number(p.calls);
  });
}
/**
 * 清单不许悄悄变短（2026-12-08）：上一份清单里有、这一份没有、又不在这一份任何一栏里的，照上一份清单留下来。
 * 由头：并清单是从磁盘上各轮的输出重并的，某一轮的输出被盖掉或删了，那一轮出的线索就跟着从清单里掉——
 * 当天四条沃尔玛层板线索就这么掉的（记分牌里还登记着，清单里没了）。默认输出目录已经改成不盖（select.mjs 的 nextFreeOutDir），
 * 这里是第二道：显式 --out 盖掉一轮、或者有人手动删了某一轮的目录，清单也不掉线索。
 * 只沿用上一份的线索 / 类目难进 / 备胎；不重新判（原始行已经没了）、不参与同种货去重，卡片带一句"沿用"的提醒。
 * 同一个编号在这一份的任何一栏里出现了（线索 / 类目难进 / 备胎 / 同种货 / 中国卖家不碰 / 已剔除）就不沿用——那是规则处置过的。
 * @returns {{leads:object[], backups:object[], crowded:object[], carried:{leads:number, backups:number, crowded:number}}}
 */
export function carryOver(
  {leads = [], backups = [], crowded = [], dupes = [], dropped = [], cut = []} = {},
  previous = null,
) {
  const out = {
    leads: [...leads],
    backups: [...backups],
    crowded: [...crowded],
    carried: {leads: 0, backups: 0, crowded: 0},
  };
  if (!previous || !Array.isArray(previous.leads)) return out;
  // 同一个编号在各栏里出现过：编号 → 平台集合。哪一边没记平台的，只按编号算（老清单的卡片没有 platform）
  const seen = new Map();
  const note = (x) => {
    if (!x?.id) return;
    const s = seen.get(String(x.id)) ?? new Set();
    if (x.platform) s.add(String(x.platform));
    seen.set(String(x.id), s);
  };
  for (const x of [...leads, ...backups, ...crowded, ...dupes, ...dropped, ...cut]) note(x);
  const present = (x) => {
    const s = seen.get(String(x.id));
    if (!s) return false;
    return !x.platform || !s.size || s.has(String(x.platform));
  };
  const add = (from, to) => {
    for (const card of Array.isArray(from) ? from : []) {
      if (!card?.id || present(card)) continue;
      const hints = Array.isArray(card.hints) ? card.hints : [];
      out[to].push({
        ...card,
        carried: true,
        hints: hints.some(isCarriedHint) ? hints : [...hints, card.fromWatchlist ? WATCHLIST_HINT : CARRIED_HINT],
      });
      note(card);
      out.carried[to] += 1;
    }
  };
  add(previous.leads, 'leads');
  add(previous.crowded, 'crowded');
  add(previous.backups, 'backups');
  return out;
}
/** 清单里混着别的平台的品时，编号不叫 ASIN（2026-12-08：沃尔玛 / Shopee / Temu 的清单表头也写着 ASIN） */
/** 品来源那一行（报告首行要写明品来源）：亚马逊的品不是隐赚榜来的才要警告；别的平台本来就没有隐赚榜，说的是"类目畅销榜" */
/** "不是隐赚榜来的"那一节的标题：全是别的平台的品时不打警告——它们本来就没有隐赚榜 */
/** 沿用上一份记录的说明（md 和 html 共用一句话）；没有沿用的返回 null */
/** 清单行里没有主图地址、但图落盘那一步之前把图下到了本地（images/<编号>.jpg，和清单同一个目录）：用本地那张，离线也看得见 */

/** 清单正文（Markdown）。图列是热链的小图，要联网才显示；不想看图用 image=false */
/** 网页版：一面图片墙（图是热链的小图，要联网才显示；本文件不含任何脚本逻辑） */
