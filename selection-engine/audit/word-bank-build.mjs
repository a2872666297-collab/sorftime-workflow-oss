// audit/word-bank-build.mjs — 从原始留痕现算"验证词库"（0 积分、离线）
//
// 一个词算"验证过" = 实际拿它翻过隐赚榜（potential_product），第 1 页回来不少于 MIN_ROWS 条。
// 每个词另外记战绩：第 1 页翻回多少条、其中评论少（≤150）又在低价带（$18–55）的有几条、带出了哪些细分类目、
// 其中有几个类目出过可做的品（按 out/market-history.json 的战绩表）。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/word-bank-build.mjs            只看：各站点有多少个验证过的词、战绩分布
//   node selection-engine/audit/word-bank-build.mjs --write   写出 selection-engine/programs/select/word-bank.json
// 数据来源：demo_raw.jsonl 里 potential_product 的原始回包 + out/audit/call-ledger.jsonl（哪次调用、哪天）+ out/market-history.json。
import fs from 'node:fs';
import {readRawLines} from './raw-log-store.mjs';
import {DIRECTION_DOMAINS} from '../programs/select/rules.mjs';
import {mergeLegacySites} from '../programs/select/word-bank-merge.mjs';

const root = process.cwd().replace(/\\/g, '/') + '/';
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq !== undefined) return eq.slice(name.length + 3);
  return i !== -1 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
};
const WRITE = argv.includes('--write');
const MIN_ROWS = Number(flag('min-rows', 5));
const LOW_REVIEW = Number(flag('low-review', 150));
const PRICE_LO = Number(flag('price-lo', 18));
const PRICE_HI = Number(flag('price-hi', 55));
const OUT = flag('out', 'selection-engine/programs/select/word-bank.json');
const AS_OF = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); // 上海日

const domainOf = new Map();
for (const [domain, words] of Object.entries(DIRECTION_DOMAINS)) {
  for (const w of Array.isArray(words) ? words : Object.values(words).flat())
    domainOf.set(String(w).toLowerCase().trim(), domain);
}

// 台账：每个（站点, 词）调过几次、哪天调的
const ledger = new Map();
for (const line of fs.readFileSync(root + 'out/audit/call-ledger.jsonl', 'utf8').split('\n')) {
  if (!line) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  if (r.tool !== 'potential_product') continue;
  const site = String(r.args?.amz_site ?? '').toUpperCase();
  const word = String(r.args?.search_name ?? '')
    .toLowerCase()
    .trim();
  if (!site || !word) continue;
  const k = `${site}|${word}`;
  const o = ledger.get(k) ?? {calls: 0, firstDay: r.at, lastDay: r.at};
  o.calls += 1;
  if (r.at < o.firstDay) o.firstDay = r.at;
  if (r.at > o.lastDay) o.lastDay = r.at;
  ledger.set(k, o);
}

// 原始回包：每个（站点, 词）留最新一次第 1 页的行
const latest = new Map();
let scanned = 0;
// 留痕已按日 / 按 run 切成多份：统一入口按写入顺序读全部来源，下面照旧只认第 1 页
for await (const line of readRawLines({rawPath: root + 'demo_raw.jsonl'})) {
  if (!line.includes('potential_product')) continue;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    continue;
  }
  scanned += 1;
  if (Number(j.args?.page ?? 1) !== 1) continue;
  const site = String(j.args?.amz_site ?? '').toUpperCase();
  const word = String(j.args?.search_name ?? '')
    .toLowerCase()
    .trim();
  if (!site || !word) continue;
  const rows = j.response?.data;
  const k = `${site}|${word}`;
  const prev = latest.get(k);
  if (prev && prev.at >= String(j.collectedAt ?? '')) continue;
  latest.set(k, {at: String(j.collectedAt ?? ''), rows: Array.isArray(rows) ? rows : []});
}

// 战绩表：哪些类目出过可做的品
const history = (() => {
  try {
    return JSON.parse(fs.readFileSync(root + 'out/market-history.json', 'utf8'));
  } catch {
    return {};
  }
})();

const sites = {};
for (const [k, o] of ledger) {
  const [site, word] = k.split('|');
  const page1 = latest.get(k);
  const rows = page1?.rows ?? [];
  if (rows.length < MIN_ROWS) continue;
  const cats = new Set();
  const topCats = new Map(); // 榜上品所属的大类名 → 条数（抽样时按大类分层，每轮摊到不同行业）
  let judgeable = 0;
  for (const r of rows) {
    for (const s of Array.isArray(r?.sub_category) ? r.sub_category : []) {
      if (Array.isArray(s) && s[1] !== undefined && s[1] !== null) cats.add(String(s[1]));
    }
    // 大类名在原始回包里是 [名称, 节点号]（适配器归一化后才叫 category.name）
    const top = String(Array.isArray(r?.category) ? (r.category[0] ?? '') : (r?.category?.name ?? '')).trim();
    if (top) topCats.set(top, (topCats.get(top) ?? 0) + 1);
    const low = Number(r?.rating_count) <= LOW_REVIEW;
    const band = Number(r?.price) >= PRICE_LO && Number(r?.price) <= PRICE_HI;
    if (low && band && Number(r?.ratings) >= 4 && Number(r?.monthly_sales_volume) >= 100) judgeable += 1;
  }
  let yieldCats = 0;
  let knownCats = 0;
  for (const id of cats) {
    const h = history?.[id];
    if (!h) continue;
    knownCats += 1;
    if (Number(h.viable ?? 0) > 0) yieldCats += 1;
  }
  const topCat = [...topCats].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
  const entry = {
    word,
    domain: domainOf.get(word) ?? 'other',
    topCat,
    calls: o.calls,
    rows: rows.length,
    judgeable,
    cats: cats.size,
    knownCats,
    yieldCats,
    lastDay: String(o.lastDay ?? '').slice(0, 10),
  };
  (sites[site] ??= []).push(entry);
}
for (const list of Object.values(sites))
  list.sort((a, b) => b.yieldCats - a.yieldCats || b.judgeable - a.judgeable || a.word.localeCompare(b.word));

console.log(
  `原始回包 ${scanned} 条；台账里翻过的词 ${ledger.size} 个（站点×词）；第 1 页 ≥${MIN_ROWS} 条才算验证过。AS_OF ${AS_OF}`,
);
for (const [site, list] of Object.entries(sites)) {
  const proven = list.filter((x) => x.yieldCats > 0).length;
  const judge = list.reduce((a, x) => a + x.judgeable, 0);
  console.log(
    `${site}：验证过 ${list.length} 个词；其中带出过出货类目的 ${proven} 个；第 1 页能判的货合计 ${judge} 条`,
  );
  for (const x of list.slice(0, 12))
    console.log(
      `    ${x.word}｜出货类目 ${x.yieldCats}/${x.cats}｜能判的货 ${x.judgeable}/${x.rows}｜${x.domain}｜${x.topCat}`,
    );
  // 定权重用的两份分布：词落在哪些大类、第 1 页"能判的货"多少跟带不带得出货类目有没有关系
  const byTop = new Map();
  for (const x of list) byTop.set(x.topCat || '（没大类名）', (byTop.get(x.topCat || '（没大类名）') ?? 0) + 1);
  console.log(
    `    大类分布：${[...byTop]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([k, n]) => `${k} ${n}`)
      .join('；')}`,
  );
  const touched = list.filter((x) => x.knownCats > 0);
  console.log(
    `    第 1 页类目被扫过的词 ${touched.length} 个（其中带出过出货类目 ${touched.filter((x) => x.yieldCats > 0).length} 个）；没扫过的 ${list.length - touched.length} 个`,
  );
  for (const [lo, hi] of [
    [0, 3],
    [4, 7],
    [8, 11],
    [12, 20],
  ]) {
    const t = touched.filter((x) => x.judgeable >= lo && x.judgeable <= hi);
    const all = list.filter((x) => x.judgeable >= lo && x.judgeable <= hi);
    const y = t.filter((x) => x.yieldCats > 0).length;
    console.log(
      `    能判的货 ${lo}–${hi}：共 ${all.length} 个词，扫过的 ${t.length} 个，其中出货 ${y} 个${t.length ? `（${Math.round((y / t.length) * 100)}%）` : ''}`,
    );
  }
}
if (WRITE) {
  // 2026-12-23：留痕/台账会按归档裁剪，重算不出来的站点（如 DE，原始回包已不在本机）要保留旧词库里的那份，
  // 否则重算一次就把该站验证词清零（抽样退回 5 个兜底词）。重算得出来的站点照旧整份替换。
  let oldPayload = null;
  try {
    oldPayload = JSON.parse(fs.readFileSync(root + OUT, 'utf8'));
  } catch {
    /* 首次生成没有旧文件 */
  }
  const oldSites = oldPayload?.sites ?? null;
  const keptRaw = mergeLegacySites(sites, oldSites);
  const keptSites = keptRaw.map((x) => `${x.site} +${x.added} 个旧词${x.keptWhole ? '（整站沿用旧词库）' : ''}`);
  const payload = {
    asOf: AS_OF,
    minRows: MIN_ROWS,
    ...(keptRaw.length
      ? {
          legacySites: keptRaw.map((x) => ({
            site: x.site,
            added: x.added,
            keptWhole: x.keptWhole,
            fromAsOf: oldPayload?.asOf ?? null,
          })),
        }
      : {}),
    note: '由 selection-engine/audit/word-bank-build.mjs 从原始留痕现算，别手改；重算：node selection-engine/audit/word-bank-build.mjs --write',
    sites,
  };
  fs.writeFileSync(root + OUT, JSON.stringify(payload, null, 1) + '\n');
  console.log(
    `写出 ${OUT}（${Object.values(sites).reduce((a, l) => a + l.length, 0)} 个词${keptSites.length ? `；保留旧词库里重算不出的词：${keptSites.join('、')}` : ''}）`,
  );
}
