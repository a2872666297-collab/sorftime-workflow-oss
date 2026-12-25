// vision-review CLI — 用视觉模型复核外观专利附图（2026-12-12；2026-12-24 支持本地 qwen4）
//
// 用法：
//   node selection-engine/audit/vision-review.mjs --check [--vision-review=auto|local|api|off]
//   node selection-engine/audit/vision-review.mjs --run=<blueocean 输出目录> [--apply] [--min-confidence=0.6]
//
// 模型选择（与蓝海主流程同一套 resolveVisionProvider）：
//   · 默认 auto：本地 qwen4（llama-server，默认 http://127.0.0.1:8081）可用先用，否则用 VISION_* API；
//   · --vision-review=local 强制本地 qwen4；--vision-review=api 强制 VISION_* API；
//   · VISION_* 是 OpenAI 兼容视觉接口：VISION_API_URL / VISION_API_KEY（可空）/ VISION_MODEL。
//   · harness 的 AI 看图（桥接）是蓝海主流程的 --vision-review=harness，这个独立 CLI 不走桥接。
//
// 没有可用视觉模型时：打印 no_vision_model 并退出码 3，绝不假装看过图。
import fs from 'node:fs';
import {join} from 'node:path';
import crypto from 'node:crypto';
import {applyVisionResults, callVision, resolveVisionProvider} from '../programs/blueocean/vision-review.mjs';
import {imageByAsinOf, readCandidateRecords} from './vision-common.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);

const modeArg = String(args['vision-review'] ?? args.provider ?? process.env.SORFTIME_VISION_PROVIDER ?? 'auto');
let resolved;
try {
  resolved = await resolveVisionProvider({mode: modeArg, env: process.env, allowBridge: false});
} catch (err) {
  console.error(`[vision-review] ${err.message}`);
  process.exit(2);
}
const checkBody = resolved.config
  ? {available: true, provider: resolved.provider, model: resolved.config.model, message: resolved.message}
  : {
      available: false,
      reason: resolved.reason ?? 'no_vision_model',
      provider: resolved.provider,
      message: resolved.message,
    };
if (args.check) {
  console.log(JSON.stringify(checkBody));
  process.exit(resolved.config ? 0 : 3);
}
if (!resolved.config) {
  console.error(`[vision-review] ${resolved.message}`);
  console.error('[vision-review] 未生成任何判定；外观专利保持待核（ip_review）。');
  console.log(JSON.stringify({ok: false, ...checkBody}));
  process.exit(3);
}
if (!args.run) {
  console.error('用法：node selection-engine/audit/vision-review.mjs --run=<runDir> [--apply] [--min-confidence=0.6]');
  process.exit(2);
}

const runDir = String(args.run);
const candFile = join(runDir, 'candidates.jsonl');
if (!fs.existsSync(candFile)) {
  console.error(`找不到 ${candFile}`);
  process.exit(2);
}
const boFile = join(runDir, 'blueocean.json');
const bo = fs.existsSync(boFile) ? JSON.parse(fs.readFileSync(boFile, 'utf8')) : {};
const imageByAsin = imageByAsinOf(bo);
const candidates = readCandidateRecords(candFile);
const config = resolved.config;
const minConfidence = Number(args['min-confidence'] ?? 0.6);
const out = {at: new Date().toISOString(), provider: resolved.provider, model: config.model, asins: {}};
const allResults = [];

for (const c of candidates) {
  const asin = String(c.asin ?? '');
  const productImage = imageByAsin.get(asin) ?? c.mainImage ?? null;
  const blocking = (c.patentImage?.allBlocking ?? []).filter((h) => h?.no && h?.photo);
  if (!asin || !productImage || !blocking.length) continue;
  const rows = [];
  for (const h of blocking) {
    try {
      const r = await callVision({config, productImage, patentImage: h.photo, productTitle: c.title, asin});
      const v = r.verdict ?? {verdict: 'unknown', confidence: null};
      rows.push({no: h.no, productImage, patentImage: h.photo, ...v, model: r.model, usage: r.usage});
      allResults.push({no: h.no, ...v});
      console.log(`${asin} ${h.no} → ${v.verdict}${v.confidence !== null ? ` (${v.confidence})` : ''}`);
    } catch (e) {
      rows.push({no: h.no, error: String(e?.message ?? e).slice(0, 120)});
      console.log(`${asin} ${h.no} → 失败：${String(e?.message ?? e).slice(0, 80)}`);
    }
  }
  out.asins[asin] = {productImage, results: rows};
  const dir = join('out/patent-evidence', asin);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(
    join(dir, 'vision-review.json'),
    `${JSON.stringify({asin, at: out.at, model: config.model, results: rows}, null, 1)}\n`,
    'utf8',
  );
}

fs.writeFileSync('out/patent-review-vision.json', `${JSON.stringify(out, null, 1)}\n`, 'utf8');
console.log(`\n写入 out/patent-review-vision.json（${allResults.length} 件）`);

if (args.apply) {
  const reviewPath = 'out/patent-review.json';
  const confirmedPath = 'out/patent-review-confirmed.json';
  const review = fs.existsSync(reviewPath) ? JSON.parse(fs.readFileSync(reviewPath, 'utf8')) : {};
  const confirmed = fs.existsSync(confirmedPath) ? JSON.parse(fs.readFileSync(confirmedPath, 'utf8')) : [];
  const r = applyVisionResults({results: allResults, review, confirmed, minConfidence});
  const body = `${JSON.stringify(r.review, null, 1)}\n`;
  fs.writeFileSync(reviewPath, body, 'utf8');
  fs.writeFileSync('out/patent-review.snapshot.json', body, 'utf8');
  fs.writeFileSync(
    'out/patent-review.sha256.txt',
    `${crypto.createHash('sha256').update(body).digest('hex')}\n`,
    'utf8',
  );
  const cbody = `${JSON.stringify(r.confirmed, null, 1)}\n`;
  fs.writeFileSync(confirmedPath, cbody, 'utf8');
  fs.writeFileSync(
    'out/patent-review-confirmed.sha256.txt',
    `${crypto.createHash('sha256').update(cbody).digest('hex')}\n`,
    'utf8',
  );
  console.log(`应用：新增 C ${r.applied.length} 件；跳过 ${r.skipped.length} 件`);
  if (r.skipped.length) console.log(JSON.stringify(r.skipped.slice(0, 10), null, 1));
}
