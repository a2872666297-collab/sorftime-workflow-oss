// Continue a B-grade blueocean candidate through the keyword-patent gate.
// This is the same sequence as blueocean.mjs: patent_search_from_keyword,
// then patentLegalVerdict (which uses patent_request only for strong matches).
// It never writes back into the original candidate snapshot; it writes an audit sidecar.
//
// 用法：node selection-engine/audit/blueocean-b-keyword-patent.mjs --asin=B0D7MBCF92 [--max-lookups=3]
import fs from 'node:fs';
import {join} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {startRun, guardedCall, stats, currentRunIds} from '../platforms/core/budget.mjs';
import {patentLegalVerdict} from '../programs/blueocean/screening.mjs';
import {loadBlueoceanBCandidate, readCreditLeft} from './blueocean-b-common.mjs';
import {flagValue} from './cli-common.mjs';

const ASIN = flagValue('asin');
const MAX_LOOKUPS = Math.max(0, Number(flagValue('max-lookups') ?? 3) || 0);
const {c} = loadBlueoceanBCandidate(
  repoRoot,
  ASIN,
  '用法：node selection-engine/audit/blueocean-b-keyword-patent.mjs --asin=<ASIN> [--max-lookups=3]',
);
if (!c.patentKeyword) throw new Error(`${ASIN} 没有 patentKeyword`);

startRun({label: `blueocean-b-keyword-patent:${ASIN}`, maxCalls: 20, platform: 'amazon', noCreditCap: true});
const run = currentRunIds();
const before = await guardedCall('common_usage_query', {});
const creditBefore = Number(before?.data?.credit_left ?? before?.credit_left);
let raw;
let verdict = null;
let error = null;
let outcome;
try {
  raw = await guardedCall('patent_search_from_keyword', {keyword: c.patentKeyword, country: ['US']});
  const list = raw?.data ?? raw?.data?.Data ?? raw?.Data ?? [];
  const patentRaw = Array.isArray(list) ? {data: list} : raw;
  verdict = await patentLegalVerdict(patentRaw, {maxLookups: MAX_LOOKUPS, productTitle: String(c.title ?? '')});
  // Mirror the branch that decides whether the original screen can move on.
  if (verdict.blocked) {
    if ((verdict.strongBlockingDesign ?? 1) === 0 && (verdict.strongBlockingUtility ?? 0) > 0) {
      outcome = 'manual_utility_blocking';
    } else {
      outcome = 'paused_design_blocking';
    }
  } else if ((verdict.strongPending ?? 0) > 0) {
    outcome = 'manual_strong_pending';
  } else {
    outcome = 'pass';
  }
} catch (e) {
  error = String(e?.stack ?? e);
  outcome = e?.name === 'BudgetExceeded' ? 'unchecked_budget' : 'error';
}
const creditAfter = await readCreditLeft(guardedCall);
const out = {
  at: new Date().toISOString(),
  asin: ASIN,
  title: c.title,
  patentKeyword: c.patentKeyword,
  runId: run.runId,
  traceId: run.traceId,
  maxLookups: MAX_LOOKUPS,
  calls: stats().calls,
  outcome,
  error,
  verdict,
  creditBefore,
  creditAfter,
  actualCredits: creditBefore !== null && creditAfter !== null ? creditBefore - creditAfter : null,
  raw,
};
const rawPath = join(repoRoot, 'out/audit', `blueocean-b-keyword-${ASIN}.json`);
fs.writeFileSync(rawPath, `${JSON.stringify(out, null, 1)}\n`);
console.log(
  JSON.stringify(
    {
      asin: ASIN,
      runId: run.runId,
      outcome,
      calls: stats().calls,
      actualCredits: out.actualCredits,
      hits: verdict?.hits ?? null,
      verified: verdict?.verified ?? null,
      failures: verdict?.failures ?? null,
      riskLevel: verdict?.riskLevel ?? null,
      strongPending: verdict?.strongPending ?? null,
      blocked: verdict?.blocked ?? null,
      reason: verdict?.reason ?? null,
      error,
    },
    null,
    2,
  ),
);
console.log(`产物：${rawPath}`);
