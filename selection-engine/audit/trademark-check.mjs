// trademark-check CLI — 用 USPTO 公开商标库查候选品牌（2026-12-15）
//
// 用法：
//   node selection-engine/audit/trademark-check.mjs --run=out/blueocean/<这一轮>
//   node selection-engine/audit/trademark-check.mjs --mark=UHAPEER --classes=18,8
//
// 只查公开库、只做初筛；不是商标 clearance，也不是法律意见。
// 证据写到 out/trademark-evidence/<ASIN 或 mark>.json；不花 Sorftime 积分。
import fs from 'node:fs';
import path from 'node:path';
import {assessTrademarkHits, searchTrademarks, suggestedNiceClasses} from '../compliance/uspto-trademark.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);
if (!args.run && !args.mark) {
  console.error(
    '用法：--run=<blueocean 目录> 或 --mark=品牌名 [--classes=20,14] [--status=live|dead|all] [--limit=20]',
  );
  process.exit(2);
}

/** 从一轮里拿品牌：优先 candidates.jsonl 的 brand，否则回查 passedMarkets 行 */
function brandsFromRun(runDir) {
  const out = new Map();
  const candFile = path.join(runDir, 'candidates.jsonl');
  const boFile = path.join(runDir, 'blueocean.json');
  const bo = fs.existsSync(boFile) ? JSON.parse(fs.readFileSync(boFile, 'utf8')) : {};
  const brandByAsin = new Map();
  for (const m of bo.passedMarkets ?? [])
    for (const r of m.rows ?? []) {
      if (r?.asin && r?.brand) brandByAsin.set(String(r.asin), String(r.brand).trim());
    }
  const candidates = fs.existsSync(candFile)
    ? fs
        .readFileSync(candFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : (bo.candidates ?? []);
  for (const c of candidates) {
    const asin = String(c.asin ?? '');
    const brand = String(c.brand ?? brandByAsin.get(asin) ?? '').trim();
    if (asin && brand) out.set(asin, {brand, title: c.title ?? '', classes: suggestedNiceClasses(c.title ?? '')});
  }
  return out;
}

const targets = [];
if (args.run) {
  for (const [asin, v] of brandsFromRun(String(args.run))) targets.push({asin, ...v});
}
if (args.mark) {
  for (const m of String(args.mark)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    targets.push({asin: null, brand: m, title: '', classes: suggestedNiceClasses(String(args.title ?? ''))});
  }
}
const status = String(args.status ?? 'live');
const limit = Number(args.limit ?? 20);

const dir = 'out/trademark-evidence';
fs.mkdirSync(dir, {recursive: true});
const summary = [];
for (const t of targets) {
  const classes = args.classes
    ? String(args.classes)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : t.classes;
  const search = await searchTrademarks({mark: t.brand, status, size: limit});
  if (!search.ok) {
    const rec = {
      at: new Date().toISOString(),
      asin: t.asin,
      mark: t.brand,
      classes,
      source: 'USPTO tmsearch (public, unofficial)',
      ok: false,
      error: search.error,
    };
    fs.writeFileSync(
      path.join(dir, `${t.asin ?? t.brand.replace(/[^a-zA-Z0-9]+/g, '_')}.json`),
      `${JSON.stringify(rec, null, 1)}\n`,
      'utf8',
    );
    console.log(`${t.brand}${t.asin ? ` (${t.asin})` : ''}: 查不了（${search.error}）`);
    summary.push({brand: t.brand, asin: t.asin, risk: 'error', error: search.error});
    continue;
  }
  const assessed = assessTrademarkHits({mark: t.brand, hits: search.hits, niceClasses: classes});
  const risk = assessed.highRisk.length
    ? 'high'
    : assessed.mediumRisk.length
      ? 'medium'
      : assessed.liveCount
        ? 'low'
        : 'none';
  const rec = {
    at: new Date().toISOString(),
    asin: t.asin,
    mark: t.brand,
    classes,
    status,
    source: 'USPTO tmsearch (public, unofficial)',
    disclaimer: '公开商标检索初筛，不是 clearance，也不是法律意见',
    total: search.total,
    liveCount: assessed.liveCount,
    exactLive: assessed.highRisk.map((r) => ({
      serial: r.serial,
      wordmark: r.wordmark,
      owner: r.owner,
      classes: r.classes,
      status: r.status,
    })),
    note: assessed.highRisk.length
      ? '列表品牌是 USPTO 在册商标：不能沿用这个品牌/跟卖；换自有品牌要另查'
      : assessed.liveCount
        ? '有在册近似/相关商标，人工核'
        : '在册库未检出同名商标（不是 clearance）',
    highRisk: assessed.highRisk.map((r) => ({
      serial: r.serial,
      wordmark: r.wordmark,
      owner: r.owner,
      classes: r.classes,
      status: r.status,
    })),
    mediumRisk: assessed.mediumRisk.map((r) => ({
      serial: r.serial,
      wordmark: r.wordmark,
      owner: r.owner,
      classes: r.classes,
      status: r.status,
    })),
    rows: assessed.rows.slice(0, 20),
  };
  fs.writeFileSync(
    path.join(dir, `${t.asin ?? t.brand.replace(/[^a-zA-Z0-9]+/g, '_')}.json`),
    `${JSON.stringify(rec, null, 1)}\n`,
    'utf8',
  );
  console.log(
    `${t.brand}${t.asin ? ` (${t.asin})` : ''}: 命中 ${search.total} 条（在册 ${assessed.liveCount}）｜风险 ${risk}｜类 ${classes.join('/')}`,
  );
  for (const h of [...assessed.highRisk, ...assessed.mediumRisk].slice(0, 3)) {
    console.log(
      `   ${h.serial} ${h.wordmark}｜${h.status}｜${h.classes.join(',')}｜${String(h.owner[0] ?? '').slice(0, 50)}`,
    );
  }
  summary.push({
    brand: t.brand,
    asin: t.asin,
    risk,
    total: search.total,
    live: assessed.liveCount,
    high: assessed.highRisk.length,
    medium: assessed.mediumRisk.length,
  });
}
console.log(JSON.stringify(summary, null, 1));
