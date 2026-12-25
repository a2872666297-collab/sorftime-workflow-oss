// blueocean-resume — 离线续接 CLI（不调接口）
// 用法：node selection-engine/programs/blueocean-resume.mjs --run=<输出目录> [--review=...] [--confirmed=...]
import {resumeRun, writeResumeReport} from './blueocean/resume.mjs';

const argv = process.argv.slice(2);
const get = (name, d = '') => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return d;
  return hit.includes('=') ? hit.split('=').slice(1).join('=') : 'true';
};
const runDir = get('run', '');
if (!runDir) {
  console.error(
    '用法：--run=<out/blueocean/...>  [--review=out/patent-review.json] [--confirmed=out/patent-review-confirmed.json]',
  );
  process.exit(2);
}
const result = resumeRun({
  runDir,
  reviewPath: get('review', 'out/patent-review.json'),
  confirmedPath: get('confirmed', 'out/patent-review-confirmed.json'),
});
const paths = writeResumeReport({runDir, result});
console.log(`候选 ${result.rows.length}｜ready ${result.ready.length}｜${JSON.stringify(result.counts)}`);
console.log(`写入：${paths.jsonPath} / ${paths.mdPath}`);
