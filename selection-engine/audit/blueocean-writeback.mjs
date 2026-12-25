// audit/blueocean-writeback.mjs — 蓝海跑完后的写回补录 CLI（可复现，0 积分）
//
// 用法（仓库根目录）：
//   node selection-engine/audit/blueocean-writeback.mjs --run=out/blueocean/<轮次目录> [--patch=<patch.json>] [--no-html] [--no-backup]
// 说明：不给 --patch 就只按最终 blueocean.json 重新渲染 blueocean.md / evidence-index.json / report.html，
//       并跑一致性检查；给 --patch 则先按 patch 改 JSON（见 programs/blueocean/writeback.mjs 头部）。
import {existsSync, readFileSync} from 'node:fs';
import {dirname, isAbsolute, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyBlueoceanWriteback} from '../programs/blueocean/writeback.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`) || argv.some((a) => a.startsWith(`--${name}=`));
const arg = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
if (has('help') || !arg('run')) {
  console.log(
    '用法：node selection-engine/audit/blueocean-writeback.mjs --run=out/blueocean/<轮次目录> [--patch=<patch.json>] [--no-html] [--no-backup]',
  );
  process.exit(has('help') ? 0 : 2);
}
const runArg = String(arg('run'));
const runDir = isAbsolute(runArg) ? runArg : resolve(REPO, runArg);
if (!existsSync(runDir)) {
  console.error(`找不到轮次目录：${runDir}`);
  process.exit(2);
}
let patch = null;
if (arg('patch')) {
  const pf = isAbsolute(arg('patch')) ? arg('patch') : resolve(REPO, arg('patch'));
  patch = JSON.parse(readFileSync(pf, 'utf8'));
}
try {
  const out = applyBlueoceanWriteback({runDir, patch, html: !has('no-html'), backup: !has('no-backup')});
  console.log(JSON.stringify(out, null, 1));
} catch (e) {
  console.error(String(e?.message ?? e));
  process.exit(1);
}
