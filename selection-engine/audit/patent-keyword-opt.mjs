// patent-keyword-opt.mjs — 给候选挑更准的专利检索词（2026-12-15）
//
// 由头：皮革工具的关键词 "leather crafting kit working tool" 搜出 5 件 CRICUT 食品加工设备专利（词面重合 0%）。
// 这里用 Sorftime patent_search_from_keyword（60 积分/次）试几个候选词，按标题相关性挑最准的，
// 供 legal-review --query= 使用。只读公开检索结果，不核法律状态。
//
// 用法：node selection-engine/audit/patent-keyword-opt.mjs --asin=B0FHKM56HM [--run=...] [--max-queries=6]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {listBlueoceanRuns, parseCliArgs} from './cli-common.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const mod = (rel) => pathToFileURL(path.join(REPO, rel)).href;
const args = parseCliArgs();
if (!args.asin) {
  console.error('用法：--asin=<ASIN> [--run=<blueocean 目录>] [--max-queries=6]');
  process.exit(2);
}
const ASIN = String(args.asin).trim();
const MAX_Q = Math.max(1, Number(args['max-queries'] ?? 6));

// 找候选
let cand = null;
const runs = listBlueoceanRuns(REPO, args.run);
for (const dir of runs) {
  for (const line of fs.readFileSync(path.join(dir, 'candidates.jsonl'), 'utf8').trim().split('\n').filter(Boolean)) {
    try {
      const c = JSON.parse(line);
      if (String(c.asin) === ASIN) {
        cand = c;
        break;
      }
    } catch {
      /* skip */
    }
  }
  if (cand) break;
}
if (!cand) {
  console.error(`找不到 ${ASIN}`);
  process.exit(2);
}

const BRAND = String(cand.brand ?? '').trim();
const TITLE = String(cand.title ?? '');
const lower = TITLE.toLowerCase();

// 候选检索词：先按已知品类给，再补通用词（去品牌、去营销词）
const RULES = [
  {
    re: /leather/,
    queries: [
      'leather working tools',
      'leather crafting tools',
      'leather stamping tools',
      'leather carving tools',
      'leather hole punch',
      'leather craft kit',
    ],
  },
  {
    re: /jewelry.*(tray|organizer)|drawer organizer.*jewelry/,
    queries: ['jewelry tray', 'jewelry organizer tray', 'velvet jewelry tray', 'jewelry drawer organizer'],
  },
  {
    re: /(jewelry|ring|necklace).*(display|holder|stand)/,
    queries: ['jewelry display stand', 'ring holder', 'jewelry stand', 'necklace holder'],
  },
  {re: /resin/, queries: ['resin art kit', 'resin crafting', 'resin mold']},
  {re: /dice/, queries: ['dice set', 'dice tray', 'polyhedral dice']},
];
const NOISE = new Set([
  'kit',
  'kits',
  'set',
  'sets',
  'pcs',
  'pc',
  'pack',
  'packs',
  'piece',
  'pieces',
  'with',
  'for',
  'and',
  'the',
  'of',
  'to',
  'from',
  'your',
  'gift',
  'gifts',
  'adult',
  'adults',
  'women',
  'men',
  'beginners',
  'beginner',
  'diy',
  'video',
  'tutorial',
  'supplies',
  'supply',
  'working',
  'tool',
  'tools',
  'large',
  'small',
  'new',
  'premium',
  'professional',
  'upgraded',
]);
const tokens = [
  ...new Set(
    (lower.match(/[a-z][a-z]+/g) ?? []).filter((w) => !NOISE.has(w) && w !== BRAND.toLowerCase() && w.length >= 3),
  ),
];
const pairs = [];
for (let i = 0; i < tokens.length - 1; i += 1) pairs.push(`${tokens[i]} ${tokens[i + 1]}`);
const auto = [...new Set([...pairs.slice(0, 3), tokens.slice(0, 3).join(' ')])];
const rule = RULES.find((r) => r.re.test(lower));
const candidates = [...new Set([...(rule?.queries ?? []), ...auto])].slice(0, MAX_Q);

const {startRun, guardedCall} = await import(mod('selection-engine/platforms/core/budget.mjs'));
startRun({
  label: 'audit:patent-keyword-opt',
  maxCalls: candidates.length + 2,
  platform: 'amazon',
  approveCredits: true,
});

function score(title, query) {
  const words =
    String(title ?? '')
      .toLowerCase()
      .match(/[a-z][a-z]+/g) ?? [];
  const qWords = query.toLowerCase().match(/[a-z][a-z]+/g) ?? [];
  const hitWords = words.filter((w) => qWords.includes(w) && !NOISE.has(w));
  const hitCount = hitWords.length;
  const relevant = hitCount >= 1;
  return {hitCount, relevant};
}

const results = [];
for (const q of candidates) {
  try {
    const res = await guardedCall('patent_search_from_keyword', {keyword: q, country: ['US'], page: 1});
    const rows = res?.data ?? [];
    let rel = 0;
    let sum = 0;
    const sample = [];
    for (const h of rows) {
      const s = score(h.title, q);
      if (s.relevant) rel += 1;
      sum += s.hitCount;
      if (sample.length < 3) sample.push(String(h.title ?? '').slice(0, 70));
    }
    results.push({
      query: q,
      total: rows.length,
      relevant: rel,
      ratio: rows.length ? Math.round((rel / rows.length) * 100) / 100 : 0,
      avgHit: rows.length ? Math.round((sum / rows.length) * 100) / 100 : 0,
      hits: rows,
      sample,
    });
    console.log(`${q} → 命中 ${rows.length}｜标题相关 ${rel}（${results.at(-1).ratio}）｜样本：${sample.join(' / ')}`);
  } catch (e) {
    console.log(`${q} → 失败：${String(e?.message ?? e).slice(0, 80)}`);
  }
}
// 选：相关标题多 → 命中多 → 平均命中词多
const best =
  [...results].sort((a, b) => b.relevant - a.relevant || b.total - a.total || b.avgHit - a.avgHit)[0] ?? null;
const outDir = path.join(REPO, 'out/legal-review/search');
fs.mkdirSync(outDir, {recursive: true});
fs.writeFileSync(
  path.join(outDir, `${ASIN}.json`),
  `${JSON.stringify({asin: ASIN, title: TITLE, brand: BRAND, generatedAt: new Date().toISOString(), candidates: results, best: best?.query ?? null}, null, 1)}\n`,
  'utf8',
);
console.log(`\n最佳：${best?.query ?? '无'}｜写入 out/legal-review/search/${ASIN}.json`);
console.log(
  `\n下一步：node selection-engine/audit/legal-review.mjs --asin=${ASIN} --query="${best?.query ?? ''}" --claims=5`,
);
