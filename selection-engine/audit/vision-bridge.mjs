// vision-bridge CLI — 没有视觉 API 时，给"带视觉的 AI"生成看图包，再读回结果（2026-12-12）
//
// 用法：
//   node selection-engine/audit/vision-bridge.mjs --pack=<blueocean 输出目录>
//   然后：带视觉的 AI 逐张看 request 里的商品图 + 专利图，把 results 填进
//        out/vision-bridge/<ASIN>.result.json
//   再跑：node selection-engine/programs/run.mjs blueocean ... --vision-review=bridge
//        （或对已有结果跑 resume；桥接模式会在图搜在权时读取结果）
//
// 这个工具不调用任何视觉模型、不花积分；它只负责把"要看哪些图"整理成文件。
import fs from 'node:fs';
import {join} from 'node:path';
import {APPEARANCE_VISION_INSTRUCTIONS} from '../compliance/vision-prompt.mjs';
import {imageByAsinOf, readCandidateRecords} from './vision-common.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);
const runDir = args.pack ? String(args.pack) : null;
if (!runDir) {
  console.error('用法：node selection-engine/audit/vision-bridge.mjs --pack=<blueocean 输出目录>');
  process.exit(2);
}
const candFile = join(runDir, 'candidates.jsonl');
const boFile = join(runDir, 'blueocean.json');
if (!fs.existsSync(candFile) || !fs.existsSync(boFile)) {
  console.error(`找不到 ${candFile} 或 ${boFile}`);
  process.exit(2);
}
const bo = JSON.parse(fs.readFileSync(boFile, 'utf8'));
const imageByAsin = imageByAsinOf(bo);
const candidates = readCandidateRecords(candFile);

fs.mkdirSync('out/vision-bridge', {recursive: true});
let packs = 0;
for (const c of candidates) {
  const asin = String(c.asin ?? '');
  const productImage = imageByAsin.get(asin) ?? null;
  const patents = (c.patentImage?.allBlocking ?? [])
    .filter((h) => h?.no && h?.photo)
    .map((h) => ({no: h.no, title: h.title ?? null, image: h.photo, similarity: h.similarity ?? null}));
  if (!asin || !productImage || !patents.length) continue;
  const request = {
    asin,
    title: c.title ?? null,
    instructions: APPEARANCE_VISION_INSTRUCTIONS,
    productImage,
    patents,
    results: patents.map((x) => ({no: x.no, verdict: 'unknown', confidence: null, notes: '待带视觉的 AI 填写'})),
  };
  fs.writeFileSync(`out/vision-bridge/${asin}.request.json`, `${JSON.stringify(request, null, 1)}\n`, 'utf8');
  packs += 1;
  console.log(`${asin}: 商品图 1 张 + 专利 ${patents.length} 件 → out/vision-bridge/${asin}.request.json`);
}
console.log(`\n生成 ${packs} 个看图包。填完 <ASIN>.result.json 后，用 --vision-review=bridge 跑。`);
