// Continue a B-grade blueocean candidate through the design-image-patent gate.
// Same inputs as blueocean.mjs: screenIpRisk({imageUrl, productTitle, maxStatusLookups:5}).
// Writes a sidecar; does not modify the original candidate snapshot.
//
// 用法：node selection-engine/audit/blueocean-b-image-patent.mjs --asin=B0D7MBCF92 --image-lookups=5
import fs from 'node:fs';
import {join} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {startRun, guardedCall, stats, currentRunIds} from '../platforms/core/budget.mjs';
import {screenIpRisk} from '../compliance/ip-check.mjs';
import {loadBlueoceanBCandidate, readCreditLeft} from './blueocean-b-common.mjs';
import {flagValue} from './cli-common.mjs';

const ASIN = flagValue('asin');
const MAX_LOOKUPS = Math.max(0, Number(flagValue('image-lookups') ?? 5) || 0);
const {c} = loadBlueoceanBCandidate(
  repoRoot,
  ASIN,
  '用法：node selection-engine/audit/blueocean-b-image-patent.mjs --asin=<ASIN> [--image-lookups=5]',
);
if (!c.image) throw new Error(`${ASIN} 没有主图，做不了外观图搜`);

startRun({label: `blueocean-b-image-patent:${ASIN}`, maxCalls: 20, platform: 'amazon', noCreditCap: true});
const run = currentRunIds();
const before = await guardedCall('common_usage_query', {});
const creditBefore = Number(before?.data?.credit_left ?? before?.credit_left);
let risk = null;
let error = null;
try {
  risk = await screenIpRisk({imageUrl: c.image, productTitle: c.title, maxStatusLookups: MAX_LOOKUPS});
} catch (e) {
  error = String(e?.stack ?? e);
}
const creditAfter = await readCreditLeft(guardedCall);
const counts = risk?.counts ?? null;
const blocking = (risk?.hits ?? []).filter((h) => h.legalStatus?.bucket === 'blocking');
const summary = {
  at: new Date().toISOString(),
  asin: ASIN,
  title: c.title,
  runId: run.runId,
  traceId: run.traceId,
  imageLookupsRequested: MAX_LOOKUPS,
  calls: stats().calls,
  riskLevel: risk?.riskLevel ?? null,
  reason: risk?.reason ?? null,
  dataAvailable: risk?.dataAvailable ?? null,
  error: error ?? risk?.error ?? null,
  counts,
  statusLookup: risk?.statusLookup ?? null,
  creditEstimate: risk?.creditEstimate ?? null,
  blockingHits: blocking.map((h) => ({
    no: h.publicationNo ?? null,
    title: String(h.title ?? '').slice(0, 120),
    publicationDate: h.publicationDate ?? null,
    similarity: h.similarity ?? null,
    bucket: h.legalStatus?.bucket ?? null,
    rawStatus: h.legalStatus?.raw ?? null,
  })),
  creditBefore,
  creditAfter,
  actualCredits: creditBefore !== null && creditAfter !== null ? creditBefore - creditAfter : null,
  risk,
};
const outPath = join(repoRoot, 'out/audit', `blueocean-b-image-${ASIN}.json`);
fs.writeFileSync(outPath, `${JSON.stringify(summary, null, 1)}\n`);
console.log(
  JSON.stringify(
    {
      asin: ASIN,
      runId: run.runId,
      calls: stats().calls,
      actualCredits: summary.actualCredits,
      riskLevel: summary.riskLevel,
      reason: summary.reason,
      counts: summary.counts,
      statusLookup: summary.statusLookup,
      creditEstimate: summary.creditEstimate,
      blockingHits: summary.blockingHits,
      error: summary.error,
    },
    null,
    2,
  ),
);
console.log(`产物：${outPath}`);
