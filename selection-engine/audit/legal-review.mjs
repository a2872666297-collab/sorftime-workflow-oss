// legal-review.mjs — 给候选做一份"法律审核准备"材料（2026-12-15）
//
// 不是律师意见，也不能替代律师。它做三件事：
//   1) 把外观专利命中 + 复核分级列全；
//   2) 对关键词检索到的发明专利，拉出独立权利要求、逐特征和商品标题做词面对照；
//   3) 把商标检索结果、缺口和要律师回答的问题写清楚。
//
// 用法：node selection-engine/audit/legal-review.mjs --asin=B0H3DMHYVH [--run=<blueocean 目录>] [--claims=3]
// 产物：out/legal-review/<ASIN>.md / .json
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  findCandidate,
  loadRoundPick,
  loadDesignEvidence,
  loadUtilityHits,
  loadTrademark,
} from './legal-review-evidence.mjs';
import {
  applyQuerySearch,
  expandQueryHits,
  buildDesignHits,
  resolveBrandAndTitleWords,
  rankUtilityHits,
} from './legal-review-query.mjs';
import {resolveDesignDetails, buildCharts} from './legal-review-patents.mjs';
import {renderLegalReviewMarkdown, renderStructureChecklist} from './legal-review-report.mjs';
import {listBlueoceanRuns, parseCliArgs} from './cli-common.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const mod = (rel) => pathToFileURL(path.join(REPO, rel)).href;
const args = parseCliArgs();
const {splitClaims, featureOverlap} = await import(mod('selection-engine/programs/blueocean/claims.mjs'));
const {claimsFromGooglePatents, claimsFromPdf} = await import(
  mod('selection-engine/programs/blueocean/claims-pdf.mjs')
);
const {classifyLegalStatus} = await import(mod('selection-engine/compliance/ip-check.mjs'));
const {ipDepth, depthTableLines} = await import(mod('selection-engine/programs/blueocean/ip-depth.mjs'));
const {fetchTextWithProxy} = await import(mod('selection-engine/platforms/core/proxy.mjs'));
if (args['list-depths']) {
  console.log(
    [
      '用法：--asin=<ASIN> --depth=quick|standard|deep|max [--run=<blueocean 目录>] [--claims=N]',
      '',
      ...depthTableLines(),
    ].join('\n'),
  );
  process.exit(0);
}
if (!args.asin) {
  console.error('用法：--asin=<ASIN> [--run=<blueocean 目录>] [--depth=quick|standard|deep|max] [--claims=N]');
  process.exit(2);
}

const ASIN = String(args.asin).trim();
const DEPTH = ipDepth(args.depth ?? 'standard');
const MAX_CLAIMS = Math.max(1, Number(args.claims ?? DEPTH.top));

// 法律审核材料默认用 Sorftime patent_request 取官方详情（法律状态 + PDF 全文）；
// 付费调用前先 startRun，便于逐次记账；--sorftime=0 可只用本地缓存/公开源。
const USE_SORFTIME = args.sorftime !== '0' && args.sorftime !== 'false';
let guardedCall = null;
if (USE_SORFTIME) {
  const budget = await import(mod('selection-engine/platforms/core/budget.mjs'));
  budget.startRun({
    label: `audit:legal-review:${DEPTH.key}`,
    maxCalls: DEPTH.statusAll ? MAX_CLAIMS + 80 : MAX_CLAIMS + 20,
    platform: 'amazon',
    approveCredits: true,
  });
  guardedCall = budget.guardedCall;
}
const runs = listBlueoceanRuns(REPO, args.run);

const {cand, candRun} = findCandidate(ASIN, runs);
if (!cand) {
  console.error(`没有找到 ${ASIN} 的候选记录（out/blueocean/*/candidates.jsonl）`);
  process.exit(2);
}

const pick = loadRoundPick(candRun, ASIN);
const {review, confirmed, visionApplied, utilityReview} = await loadDesignEvidence(pick);
const {utilityHits, relevance} = loadUtilityHits(ASIN, pick);
const {searchedWith, queryError} = await applyQuerySearch({args, ASIN, utilityHits, guardedCall});
const {expandedCount, queryUnion} = expandQueryHits({DEPTH, ASIN, cand, utilityHits});
const designHits = buildDesignHits({cand, review, confirmed, DEPTH, queryUnion});
const {brand, titleWords} = resolveBrandAndTitleWords({cand, candRun, ASIN});
const utilityRanked = rankUtilityHits({utilityHits, MAX_CLAIMS, titleWords});

const cacheDir = path.join(REPO, 'out/legal-review/cache');
fs.mkdirSync(cacheDir, {recursive: true});
const DETAIL_TTL_MS = 7 * 24 * 3600 * 1000;
await resolveDesignDetails({designHits, USE_SORFTIME, guardedCall, cacheDir, DETAIL_TTL_MS});
const charts = await buildCharts({
  utilityRanked,
  cand,
  brand,
  cacheDir,
  DETAIL_TTL_MS,
  guardedCall,
  DEPTH,
  splitClaims,
  featureOverlap,
  claimsFromGooglePatents,
  claimsFromPdf,
  classifyLegalStatus,
  fetchTextWithProxy,
});
const trademark = loadTrademark(ASIN);

const md = await renderLegalReviewMarkdown({
  ASIN,
  cand,
  brand,
  candRun,
  DEPTH,
  expandedCount,
  designHits,
  charts,
  utilityHits,
  relevance,
  pick,
  trademark,
  visionApplied,
  searchedWith,
  queryError,
  utilityReview,
  cacheDir,
  guardedCall,
  classifyLegalStatus,
});
const outDir = path.join(REPO, 'out/legal-review');
fs.mkdirSync(outDir, {recursive: true});
fs.writeFileSync(path.join(outDir, `${ASIN}.md`), md, 'utf8');
fs.writeFileSync(
  path.join(outDir, `${ASIN}.json`),
  `${JSON.stringify(
    {
      asin: ASIN,
      run: candRun,
      generatedAt: new Date().toISOString(),
      disclaimer: 'not legal advice',
      searchedWith,
      designHits,
      utilityHits: utilityHits.size,
      relevance: relevance
        ? {
            judged: relevance.judged ?? null,
            same: relevance.same ?? null,
            related: relevance.related ?? null,
            unrelated: relevance.unrelated ?? null,
            model: relevance.model ?? null,
          }
        : null,
      ftoTriage: pick?.ftoTriage ?? null,
      visionApplied,
      charts,
      trademark,
    },
    null,
    1,
  )}\n`,
  'utf8',
);
const checklist = renderStructureChecklist({ASIN, charts});
fs.writeFileSync(path.join(outDir, `${ASIN}-structure-checklist.md`), checklist, 'utf8');
console.log(md);
console.log(`写入 out/legal-review/${ASIN}.md / .json / -structure-checklist.md`);
