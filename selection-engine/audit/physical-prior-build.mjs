// audit/physical-prior-build.mjs — 从原始留痕现算"能不能过重量线"的实测先验表（0 积分、离线）
//
// 数据来源：demo_raw.jsonl 里的 product_detail 原始回包 + out/audit/call-ledger.jsonl（谁调的、哪个站点）。
// 只收"过 / 没过"判得了的详情：重量采到、售价 > 0（给了 --fee 时还要履约费采到）。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/physical-prior-build.mjs                 只看：按时间切一半学一半考，报告预测准不准
//   node selection-engine/audit/physical-prior-build.mjs --write         学完全部，写出 out/physical-prior.json（先备份旧的）
//   node selection-engine/audit/physical-prior-build.mjs --days=14 --write   改了"通过"的定义，往前取 14 天重算整张表
//   node selection-engine/audit/physical-prior-build.mjs --weight=1 --fee=0.30   想按旧口径（重量线 + 履约费线）学时才给 --fee
// 前提：这条预设实际用的重量线就是 --weight（默认 1kg）。履约费占售价 2026-12-04 晚起只提醒、不当硬线，默认不进"通过"的定义；
// 线不同的预设不要混进来。
import fs from 'node:fs';
import {readRawLines} from './raw-log-store.mjs';
import {
  PHYSICAL_PRIOR_VERSION,
  categoryFormTier,
  emptyPhysicalPrior,
  physicalPassOf,
  physicalPassScore,
  physicalPriorKey,
  recordPhysicalProbes,
} from '../programs/select/physical-prior.mjs';

const root = process.cwd().replace(/\\/g, '/') + '/';
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
  // --name=value 也认（2026-12-04 修：以前只认空格隔开的写法，等号写法被悄悄忽略、落到默认值）
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq !== undefined ? eq.slice(name.length + 3) : dflt;
};
const WRITE = argv.includes('--write');
const DAY = flag('day', new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)); // 上海日
const PRESET_LABEL = `select:${flag('preset', 'selection-low-barrier')}`;
const WEIGHT_MAX = Number(flag('weight', 1));
// --fee 不给 = "通过"只看重量线（2026-12-04 晚起履约费占比只提醒）；给了就按旧口径两条线都看
const FEE_ARG = flag('fee', null);
const FEE_MAX = FEE_ARG === null || FEE_ARG === undefined || FEE_ARG === '' ? null : Number(FEE_ARG);
const OUT = flag('out', 'out/physical-prior.json');
// --days=N：往前取 N 天（含 --day 那天），默认 1 = 只看当天。改了"通过"的定义要重算整张表时用（2026-12-04）
const DAYS = Math.max(1, Math.trunc(Number(flag('days', 1))) || 1);
const dayLo = new Date(Date.parse(`${DAY}T00:00:00Z`) - (DAYS - 1) * 86400000).toISOString().slice(0, 10);
const inWindow = (iso) => {
  const d = String(iso).slice(0, 10);
  return d >= dayLo && d <= DAY;
};
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');

// 台账：给详情调用贴"谁调的、哪个站点"
const ledger = [];
for (const line of fs.readFileSync(root + 'out/audit/call-ledger.jsonl', 'utf8').split('\n')) {
  if (!line) continue;
  try {
    const r = JSON.parse(line);
    if (r.tool === 'product_detail' && r.label === PRESET_LABEL && inWindow(r.at)) ledger.push(r);
  } catch {
    // 坏行跳过
  }
}
ledger.sort((a, b) => a.at.localeCompare(b.at));
console.log(`台账：${dayLo} 至 ${DAY}（${DAYS} 天）「${PRESET_LABEL}」的详情调用 ${ledger.length} 次`);

const obs = [];
let scanned = 0;
// 留痕已按日 / 按 run 切成多份：统一入口按写入顺序读全部来源，下面照旧按行首日期先筛窗口
for await (const line of readRawLines({rawPath: root + 'demo_raw.jsonl'})) {
  const m = /^\{"collectedAt":"(\d{4}-\d{2}-\d{2})T/.exec(line);
  if (!m || !(m[1] >= dayLo && m[1] <= DAY)) continue;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    continue;
  }
  scanned++;
  if (j.tool !== 'product_detail') continue;
  const asin = String(j.args?.asin ?? '');
  const t = Date.parse(j.collectedAt);
  // 同一个 ASIN 当天被调多次：认时间最接近的那一次台账记录
  let best = null;
  for (const r of ledger) {
    if (String(r?.args?.asin ?? '') !== asin) continue;
    const d = Math.abs(Date.parse(r.at) - t);
    if (d < 5000 && (!best || d < best.d)) best = {d, r};
  }
  if (!best) continue;
  const d = j.response?.data ?? {};
  const price = Number.isFinite(d.price) && d.price > 0 ? d.price : null;
  const fee = d.is_fba === true ? d.fba_fee : d.ship_cost;
  const share = Number.isFinite(fee) && fee > 0 && price !== null ? fee / price : null;
  const weightKg = Number.isFinite(d.weight_g) && d.weight_g > 0 ? d.weight_g / 1000 : null;
  const passed = physicalPassOf({
    weightKg,
    fulfillmentShare: share,
    weightKgMax: WEIGHT_MAX,
    fulfillmentShareMax: FEE_MAX,
  });
  if (passed === null) continue;
  obs.push({
    at: j.collectedAt,
    site: String(best.r.args?.amz_site ?? ''),
    title: d.title ?? '',
    price,
    categoryName: d.sub_category?.[0]?.[0] ?? null,
    nodeId: d.sub_category?.[0]?.[1] ? String(d.sub_category[0][1]) : null,
    passed,
  });
}
console.log(
  `留痕：${dayLo} 至 ${DAY} 共 ${scanned} 条记录；其中能判过没过的详情 ${obs.length} 次（线：≤${WEIGHT_MAX}kg${
    FEE_MAX === null ? '；履约费占比只提醒、不进"通过"的定义' : ` 且履约费占售价 ≤${FEE_MAX}`
  }）`,
);
if (!obs.length) process.exit(1);

const bySite = new Map();
for (const o of obs) {
  if (!bySite.has(o.site)) bySite.set(o.site, []);
  bySite.get(o.site).push(o);
}

// ---------- 校验：前 LEARN 学，后面的考 ----------
const LEARN = 0.6;
for (const [site, rows] of bySite) {
  rows.sort((a, b) => a.at.localeCompare(b.at));
  const key = physicalPriorKey({platform: 'amazon', site});
  const cut = Math.floor(rows.length * LEARN);
  const learn = rows.slice(0, cut);
  const test = rows.slice(cut);
  const prior = recordPhysicalProbes(emptyPhysicalPrior(), key, learn);
  const scored = test.map((o) => ({...o, s: physicalPassScore(prior, key, o)?.score ?? null}));
  const withScore = scored.filter((o) => o.s !== null);
  const base = withScore.length ? withScore.filter((o) => o.passed).length / withScore.length : NaN;
  console.log(
    `\n=== 站点 ${site}：学 ${learn.length} 条，考 ${test.length} 条（考的那半实际通过率 ${Number.isFinite(base) ? pct(Math.round(base * 1000) / 10, 100) : '—'}）===`,
  );
  // 1) 按把握分四档，看实际通过率是不是跟着分走
  const sorted = [...withScore].sort((a, b) => a.s - b.s);
  const q = Math.floor(sorted.length / 4);
  console.log('  把握从低到高分四档 → 实际通过率：');
  for (let i = 0; i < 4; i++) {
    const part = q > 0 ? sorted.slice(i * q, i === 3 ? undefined : (i + 1) * q) : [];
    if (!part.length) {
      console.log(`    第 ${i + 1} 档  0 条（样本太少，分不了档）`);
      continue;
    }
    console.log(
      `    第 ${i + 1} 档（把握 ${part[0].s.toFixed(2)}–${part[part.length - 1].s.toFixed(2)}）  ${part.length} 条  实际通过 ${pct(part.filter((o) => o.passed).length, part.length)}`,
    );
  }
  // 2) 每个类目挑前 4 个查详情：按把握挑 vs 按实际先后挑
  const cats = new Map();
  for (const o of scored) {
    const k = o.nodeId ?? o.categoryName ?? '?';
    if (!cats.has(k)) cats.set(k, []);
    cats.get(k).push(o);
  }
  let pickScorePass = 0;
  let pickScoreN = 0;
  let pickTimePass = 0;
  let pickTimeN = 0;
  let catScoreHit = 0;
  let catTimeHit = 0;
  let catsUsed = 0;
  for (const arr of cats.values()) {
    if (arr.length < 4 || arr.some((o) => o.s === null)) continue;
    catsUsed++;
    const byScore = [...arr].sort((a, b) => b.s - a.s).slice(0, 4);
    const byTime = [...arr].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 4);
    pickScorePass += byScore.filter((o) => o.passed).length;
    pickScoreN += 4;
    pickTimePass += byTime.filter((o) => o.passed).length;
    pickTimeN += 4;
    if (byScore.some((o) => o.passed)) catScoreHit++;
    if (byTime.some((o) => o.passed)) catTimeHit++;
  }
  console.log(`  每类目挑 4 个查详情（${catsUsed} 个类目查满 4 个）：`);
  console.log(
    `    按实际先后挑：详情通过 ${pct(pickTimePass, pickTimeN)}，${catsUsed} 个类目里 ${catTimeHit} 个至少出 1 个能过的`,
  );
  console.log(
    `    按把握挑    ：详情通过 ${pct(pickScorePass, pickScoreN)}，${catsUsed} 个类目里 ${catScoreHit} 个至少出 1 个能过的`,
  );
  // 3) "最像能过的都不到线就不查详情"：会放过多少、会误杀多少
  console.log('  类目里把握最高的候选都不到线 → 不查详情（线越高省得越多、误杀越多）：');
  for (const theta of [0.05, 0.08, 0.1, 0.12, 0.15]) {
    let skipCats = 0;
    let skipHit = 0;
    for (const arr of cats.values()) {
      if (arr.some((o) => o.s === null)) continue;
      if (Math.max(...arr.map((o) => o.s)) < theta) {
        skipCats++;
        if (arr.some((o) => o.passed)) skipHit++;
      }
    }
    console.log(`    线 ${theta.toFixed(2)}：${cats.size} 个类目里跳过 ${skipCats} 个，其中本来能出货的 ${skipHit} 个`);
  }
  // 4) 类目分层：分层高的类目是不是真的更容易出货
  console.log('  类目按核心名词分三层 → 考的那半里各类目的实际通过率：');
  for (const tier of [0, 1, 2]) {
    const inTier = [...cats.entries()].filter(
      ([id, arr]) => categoryFormTier(prior, key, {id, name: arr[0].categoryName}) === tier,
    );
    const all = inTier.flatMap(([, arr]) => arr);
    const hit = inTier.filter(([, arr]) => arr.some((o) => o.passed)).length;
    console.log(
      `    第 ${tier} 层：${inTier.length} 个类目，详情 ${all.length} 条，实际通过 ${pct(all.filter((o) => o.passed).length, all.length)}，至少出 1 个的类目 ${hit} 个（${pct(hit, inTier.length)}）`,
    );
  }
}

if (!WRITE) {
  console.log('\n（只看没写。要写出表加 --write）');
  process.exit(0);
}

// ---------- 写表：用当天的全部详情学 ----------
let prior = emptyPhysicalPrior();
for (const [site, rows] of bySite)
  prior = recordPhysicalProbes(prior, physicalPriorKey({platform: 'amazon', site}), rows, {day: DAY});
const out = root + OUT;
if (fs.existsSync(out)) {
  const backup = out.replace(/\.json$/, `.before-${DAY}.json`);
  fs.copyFileSync(out, backup);
  console.log(`\n旧表备份到 ${backup.replace(root, '')}`);
}
fs.mkdirSync(out.slice(0, out.lastIndexOf('/')), {recursive: true});
fs.writeFileSync(out, JSON.stringify(prior, null, 1) + '\n');
console.log(`\n写出 ${OUT}（版本 ${PHYSICAL_PRIOR_VERSION}）：`);
for (const [key, s] of Object.entries(prior.sites)) {
  const nouns = Object.entries(s.byNoun)
    .filter(([, e]) => e.probed >= 8)
    .sort((a, b) => b[1].passed / b[1].probed - a[1].passed / a[1].probed)
    .map(([n, e]) => `${n} ${e.passed}/${e.probed}`);
  console.log(`  ${key}：详情 ${s.base.probed} 条，通过 ${s.base.passed} 条；核心名词 ${nouns.length} 个有数`);
  console.log(`    好的：${nouns.slice(0, 8).join('、')}`);
  console.log(`    差的：${nouns.slice(-8).join('、')}`);
}
console.log(
  '\n提醒：这张表只用来排先后（类目分层 / 方向词分带 / 详情候选同档内排序），不改任何判定。校验里没赢的用法（按售价挑详情、没像能过的就不查）没有接进流程。',
);
