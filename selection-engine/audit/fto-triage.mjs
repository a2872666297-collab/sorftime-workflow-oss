// audit/fto-triage.mjs — 给已有蓝海候选补生成 FTO triage 底稿（与 blueocean 流程用同一个模块）
//
// 用法：node selection-engine/audit/fto-triage.mjs --asin=B0GFYFTX88 [--run=out/blueocean/<目录>]
// 产物：<run 目录>/fto-triage/<ASIN>.md 与 .json
// 红线：不调用任何接口、不花积分；不是 FTO 法律意见，不写"不侵权/安全"。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFtoTriage} from '../programs/blueocean/fto-triage.mjs';
import {findCandidate} from './legal-review-evidence.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const arg = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const ASIN = String(arg('asin') ?? '').trim();
if (!ASIN) {
  console.error('用法：node selection-engine/audit/fto-triage.mjs --asin=<ASIN> [--run=<blueocean 目录>]');
  process.exit(2);
}
const base = path.join(REPO, 'out/blueocean');
const runs = arg('run')
  ? [path.isAbsolute(arg('run')) ? arg('run') : path.join(REPO, arg('run'))]
  : fs
      .readdirSync(base)
      .map((d) => path.join(base, d))
      .filter((d) => fs.existsSync(path.join(d, 'candidates.jsonl')))
      .sort()
      .reverse();
const {cand, candRun: runDir} = findCandidate(ASIN, runs);
if (!cand) {
  console.error(`找不到 ${ASIN} 的候选记录（out/blueocean/*/candidates.jsonl）`);
  process.exit(2);
}
// picks 里有更新的运行时字段（patentHits / patentWeakSamples / ownBrands 等），优先合并
let pick = null;
try {
  const bo = JSON.parse(fs.readFileSync(path.join(runDir, 'blueocean.json'), 'utf8'));
  pick = (bo.picks ?? []).find((x) => String(x.asin) === ASIN) ?? null;
} catch {
  /* 没 blueocean.json 也能用 candidates.jsonl 的字段生成 */
}
const merged = {...cand, ...(pick ?? {})};
const r = writeFtoTriage({outDir: runDir, candidate: merged, generatedAt: new Date().toISOString()});
console.log(
  JSON.stringify(
    {
      asin: ASIN,
      run: path.relative(REPO, runDir).replace(/\\/g, '/'),
      result: r.summary.result,
      reason: r.summary.reason,
      gapCount: r.summary.gapCount,
      gaps: r.summary.gaps,
      md: path.relative(REPO, r.mdFile).replace(/\\/g, '/'),
      json: path.relative(REPO, r.jsonFile).replace(/\\/g, '/'),
    },
    null,
    1,
  ),
);
