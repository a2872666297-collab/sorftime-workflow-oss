// blueocean-batch.mjs — 一次跑多组方向词，合并候选并出"出候选率"（2026-12-12）
//
// 用法：
//   node selection-engine/programs/blueocean-batch.mjs \
//     --directions="leather crafting tools,jewelry display stand;jewelry tray,ring holder;dice tray,embroidery hoop" \
//     --per-run-credit=1500 --total-credit=4000 --want=1 \
//     --profile-text="个人卖家，10万元资金，没有供应链，不能做认证" \
//     [--site=US --mode=精铺 --seeds=6 --markets=8 --index-max-pages=2]
//
// 每轮就是一次独立 blueocean 跑；跑完按 ASIN 合并去重，写 merged.md / merged.json / batch.json。
// 不硬碰接口：某轮失败就记下来继续下一轮。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mergeCandidates, mergeMarkdown} from './blueocean/batch-merge.mjs';
import {traceChildEnv} from '../runtime/trace.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
  }),
);

// 方向组：--directions 用 ; 分组；或 --directions-file 给 JSON（数组的数组，或字符串数组）
let groups = [];
if (args['directions-file']) {
  const j = JSON.parse(fs.readFileSync(String(args['directions-file']), 'utf8'));
  groups = j
    .map((g) => (Array.isArray(g) ? g : String(g).split(',')))
    .map((g) => g.map((s) => String(s).trim()).filter(Boolean));
} else if (args.directions) {
  groups = String(args.directions)
    .split(';')
    .map((g) =>
      g
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .filter((g) => g.length);
}
if (!groups.length && !args.from) {
  console.error('用法：--directions="组1词1,组1词2;组2词1,组2词2" 或 --directions-file=groups.json');
  process.exit(2);
}
if (args.rounds) groups = groups.slice(0, Math.max(1, Number(args.rounds)));

const perRunCredit = Number(args['per-run-credit'] ?? 1500);
const totalCredit = Number(args['total-credit'] ?? 4000);
const outDir = String(args.out ?? `out/blueocean/batch-${Date.now()}`);
const passKeys = [
  'site',
  'mode',
  'seeds',
  'markets',
  'want',
  'index-max-pages',
  'index-price-min',
  'index-price-max',
  'candidate-pool',
  'per-market-deep',
  'patent-batch',
  'account',
  'budget-cny',
  'capital-cap',
  'min-margin',
  'profile-text',
  'profile-json',
  'vision-review',
  'experience',
  'risk',
  'supply-chain',
  'design',
  'content',
  'certification',
];
const common = passKeys.filter((k) => args[k] !== undefined).map((k) => `--${k}=${args[k]}`);

function runOne(group, idx, credit) {
  return new Promise((resolve) => {
    const dirs = group.join(',');
    const childArgs = [
      path.join(ROOT, 'selection-engine/programs/run.mjs'),
      'blueocean',
      `--directions=${dirs}`,
      `--credit-budget=${credit}`,
      ...common,
    ];
    console.log(`\n[${idx + 1}/${groups.length}] 跑：${dirs}（预算 ${credit}）`);
    const started = Date.now();
    const bufs = [];
    const child = spawn(process.execPath, childArgs, {
      cwd: ROOT,
      env: {...process.env, ...traceChildEnv()},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => {
      bufs.push(d);
      process.stdout.write(d);
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('close', (code) => {
      const text = Buffer.concat(bufs).toString('utf8');
      const m = text.match(/产物[:：]\s*(.+)/);
      let runDir = m ? m[1].trim() : null;
      if (runDir) runDir = runDir.replace(/[\\/]blueocean\.(md|json)$/, '');
      if (runDir && !path.isAbsolute(runDir)) runDir = path.join(ROOT, runDir);
      if (!runDir) {
        // 兜底：找本秒开始后最新的 blueocean 目录
        const base = path.join(ROOT, 'out/blueocean');
        const cands = fs.existsSync(base)
          ? fs.readdirSync(base).map((d) => ({d, t: fs.statSync(path.join(base, d)).mtimeMs}))
          : [];
        const newest = cands.filter((x) => x.t >= started - 2000).sort((a, b) => b.t - a.t)[0];
        if (newest) runDir = path.join(base, newest.d);
      }
      let credits = 0;
      let candidates = [];
      if (runDir && fs.existsSync(path.join(runDir, 'blueocean.json'))) {
        try {
          const bo = JSON.parse(fs.readFileSync(path.join(runDir, 'blueocean.json'), 'utf8'));
          credits = Number(bo.credits) || 0;
          candidates = Array.isArray(bo.candidates) ? bo.candidates : [];
        } catch {
          /* 读不了就按 0 记，不猜 */
        }
      }
      resolve({label: `第${idx + 1}组`, group: dirs, runDir, credits, candidates, exitCode: code});
    });
  });
}

const rounds = [];
let used = 0;
if (args.from) {
  // 只合并已有轮次，不再跑（0 积分）：--from="dirA;dirB"
  for (const [, d] of String(args.from)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .entries()) {
    let dir = d.replace(/[\\/]blueocean\.(md|json)$/, '');
    if (!path.isAbsolute(dir)) dir = path.join(ROOT, dir);
    const boPath = path.join(dir, 'blueocean.json');
    if (!fs.existsSync(boPath)) {
      console.log(`跳过 ${d}：没有 blueocean.json`);
      continue;
    }
    const bo = JSON.parse(fs.readFileSync(boPath, 'utf8'));
    rounds.push({
      label: path.basename(dir),
      group: '(reuse)',
      runDir: dir,
      credits: Number(bo.credits) || 0,
      candidates: Array.isArray(bo.candidates) ? bo.candidates : [],
      exitCode: 0,
    });
  }
} else {
  for (let i = 0; i < groups.length; i += 1) {
    const remaining = totalCredit - used;
    if (remaining < 300) {
      console.log(`\n总预算用完（已用 ${used}/${totalCredit}），剩下的组不跑。`);
      break;
    }
    const credit = Math.min(perRunCredit, remaining);
    if (args.dry) {
      console.log(`[dry] ${groups[i].join(',')} --credit-budget=${credit}`);
      continue;
    }
    const r = await runOne(groups[i], i, credit);
    used += r.credits;
    rounds.push(r);
    if (r.exitCode !== 0) console.log(`第 ${i + 1} 组退出码 ${r.exitCode}，记下继续。`);
  }
}

if (args.dry) process.exit(0);

const {merged, stats} = mergeCandidates(rounds);
fs.mkdirSync(outDir, {recursive: true});
fs.writeFileSync(
  path.join(outDir, 'merged.json'),
  `${JSON.stringify({stats, merged: merged.map((m) => ({asin: m.asin, title: m.title, market: m.market, price: m.price, status: m.best?.queueStatus ?? null, workflowStatus: m.best?.workflowStatus ?? null, marginPct: m.marginPct, netAfterAd: m.netAfterAd, rounds: m.rounds, runs: m.runs}))}, null, 1)}\n`,
  'utf8',
);
fs.writeFileSync(path.join(outDir, 'merged.md'), `${mergeMarkdown(merged, stats).join('\n')}`, 'utf8');
fs.writeFileSync(
  path.join(outDir, 'batch.json'),
  `${JSON.stringify({at: new Date().toISOString(), groups: rounds.map((r) => ({label: r.label, group: r.group, runDir: r.runDir, credits: r.credits, exitCode: r.exitCode, candidates: r.candidates.length}))}, null, 1)}\n`,
  'utf8',
);

console.log(`\n${mergeMarkdown(merged, stats).join('\n')}`);
console.log(`\n写入：${path.join(outDir, 'merged.md')} / merged.json / batch.json`);
