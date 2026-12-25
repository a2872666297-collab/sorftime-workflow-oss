// blueocean-dive.mjs — 把一轮蓝海候选逐个算账（调 dive，一条品一个独立进程）。
//
// 为什么单独一个：blueocean 出的品只过了类目闸和品级线，账还没算。
// 之前每个品手动跑一次 dive，10 个品要点 10 次、还容易漏。这里一次跑完，结果汇总到同目录。
//
// 用法：
//   node selection-engine/programs/blueocean-dive.mjs                     # 最新一轮，前 3 个
//   node selection-engine/programs/blueocean-dive.mjs --limit=5           # 前 5 个
//   node selection-engine/programs/blueocean-dive.mjs --picks=out/blueocean/xxx/blueocean.json
//
// 产物：<该轮目录>/blueocean-dive.md（每个品的判定 + 毛利 + 履约占比 + 卡在哪）
import {readFileSync, writeFileSync, readdirSync, existsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {traceChildEnv} from '../runtime/trace.mjs';
import {arg, numArg} from './blueocean/run-args.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..', '..');

const LIMIT = Math.max(1, numArg(arg('limit', 3), 3));
const KEYWORD_MAX = 40;

function latestBlueocean() {
  const root = join(REPO, 'out/blueocean');
  if (!existsSync(root)) throw new Error('没有 out/blueocean 目录：先跑一轮 run.mjs blueocean');
  const dirs = readdirSync(root)
    .map((d) => join(root, d))
    .filter((d) => statSync(d).isDirectory() && existsSync(join(d, 'blueocean.json')))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!dirs.length) throw new Error('out/blueocean 下没有 blueocean.json');
  return join(dirs[0], 'blueocean.json');
}

const picksFile = String(arg('picks', '')) || latestBlueocean();
const dir = picksFile.replace(/[\\/]blueocean\.json$/, '');
const data = JSON.parse(readFileSync(picksFile, 'utf8'));
const picks = Array.isArray(data.picks) ? data.picks : [];
// 选品收到的"首单上限"带进算账（2026-12-11 入口补）：以前 route 认得预算、blueoceanStep 半路丢掉，
// 选品报告里写不出预算，深挖也拿不到库存资金。现在读 picks JSON 的 inputs 传给 dive。
const capitalCap = Number(data.inputs?.capitalCapUsd);
const budgetArg = Number.isFinite(capitalCap) && capitalCap > 0 ? [`--budget=${capitalCap}`] : [];
if (!picks.length) {
  console.log(`${picksFile} 里没有候选品，没什么可算的。`);
  process.exit(0);
}

console.log(`算账：${picks.length} 个候选品，本轮跑前 ${Math.min(LIMIT, picks.length)} 个`);
console.log(`来源：${picksFile}\n`);

const results = [];
for (const p of picks.slice(0, LIMIT)) {
  // 主词优先用选品时查专利的那个货名（2026-12-10）：深挖拿同一个词核专利，两边结论才一致；
  // 没有货名再退广告主词、类目名。类目名搜专利会搜出一堆同类的无关专利，搜社会声量也跑偏。
  const kw = String(p.patentKeyword || p.adKeyword || p.market || '').slice(0, KEYWORD_MAX);
  // 多子体候选（2026-12-17）：算账按主流程选出的代表子体（子体最高月销）ASIN 走；
  // 用榜单/父体 ASIN 会兜不出单子体月销或算成别的子体。独立进程会按这个子体 ASIN 重查一次月销趋势。
  const diveAsin = String(p.salesChild?.asin || p.asin);
  console.log(
    `\n=== ${p.asin}${diveAsin !== p.asin ? `（算账子体 ${diveAsin}）` : ''} ｜ ${String(p.title ?? '').slice(0, 50)} ===`,
  );
  // 先真跑一遍 dive（走 run.mjs 统一入口，跟手动跑同一条路）
  try {
    // 用当前 node 可执行文件，不依赖 PATH 上有 node（2026-12-17 收尾）
    const r = spawnSync(
      process.execPath,
      [
        'selection-engine/programs/run.mjs',
        'single-listing-deep-dive',
        `--id=${diveAsin}`,
        `--keyword=${kw}`,
        ...budgetArg,
      ],
      {
        cwd: REPO,
        encoding: 'utf8',
        timeout: 20 * 60 * 1000,
        env: {...process.env, ...traceChildEnv()},
      },
    );
    if (r?.error) console.log(`  （dive 调用出错：${String(r.error.message ?? r.error).slice(0, 120)}）`);
  } catch (e) {
    console.log(`  （dive 非零退出：${String(e?.message ?? e).slice(0, 120)}）`);
  }
  // 不解析终端输出（Windows 下子进程编码会把中文打乱）：直接找 dive 落的档案文件
  function latestDiveFile(asin) {
    const root = join(REPO, 'out/dive');
    if (!existsSync(root)) return null;
    const hits = readdirSync(root)
      .map((d) => join(root, d, `amazon-US-${asin}.md`))
      .filter((f) => existsSync(f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return hits[0] ?? null;
  }
  // 多子体候选（2026-12-17 评审延期补）：代表子体档案缺失时不回退读父体/榜单 ASIN 的旧档案
  // （那可能是以前轮次的结果，会挂到本轮这一行上）；缺档案就照实判“没有档案”。
  const diveFile = latestDiveFile(diveAsin);
  let verdictText = '没有档案';
  let profit = null;
  let profitPct = null;
  let feeShare = null;
  let blockers = [];
  if (diveFile) {
    const md = readFileSync(diveFile, 'utf8');
    verdictText = String(md.match(/判定[:：]\s*([^\s｜|]+)/)?.[1] ?? '没抓到我').trim();
    profit = Number(md.match(/毛利\s*\$([\d.]+)（[\d.]+%）/)?.[1] ?? NaN);
    profitPct = md.match(/毛利\s*\$[\d.]+（([\d.]+%)）/)?.[1] ?? null;
    feeShare = md.match(/履约[费费]\s*\$[\d.]+\s*占\s*([\d.]+%)/)?.[1] ?? md.match(/履约占\s*([\d.]+%)/)?.[1] ?? null;
    blockers = md
      .split('\n')
      .filter((l) => /^\|\s*[^|]+\s*\|\s*(待核|不通过)/.test(l))
      .map((l) =>
        l
          .split('|')
          .slice(1, 3)
          .map((s) => s.trim())
          .join('：'),
      )
      .slice(0, 4);
  }
  const line = {
    verdict: verdictText,
    price: p.price,
    profit: Number.isFinite(profit) ? profit : null,
    profitPct,
    feeShare,
  };
  results.push({
    asin: p.asin,
    ...(diveAsin !== p.asin ? {diveAsin} : {}),
    title: p.title,
    market: p.market,
    ...line,
    blockers,
    diveFile,
  });
  console.log(
    `  → ${line.verdict}｜毛利 ${line.profitPct ?? '?'}（$${line.profit ?? '?'}）｜履约 ${line.feeShare ?? '?'}`,
  );
}

// 汇总
const md = [];
md.push(`# 蓝海候选算账（${new Date().toISOString().slice(0, 10)}）`, '');
md.push(`来源：${picksFile}`, '');
md.push(
  '| ASIN | 品 | 类目 | 售价 | 毛利 | 履约占比 | 判定 | 卡在哪 |',
  '| --- | --- | --- | ---: | ---: | ---: | --- | --- |',
);
for (const r of results) {
  md.push(
    `| ${r.asin}${r.diveAsin ? `（代表子体 ${r.diveAsin}）` : ''} | ${String(r.title ?? '').slice(0, 30)} | ${r.market} | $${r.price} | ${r.profitPct ?? '?'}（$${r.profit ?? '?'}） | ${r.feeShare ?? '?'} | ${r.verdict} | ${r.blockers.join('；') || '—'} |`,
  );
}
md.push('', '> 判定来自 dive 的硬线：毛利为正、履约费占售价、关税已计、月销口径、同款已盘、专利无未过期命中。', '');
md.push('> 多子体候选的算账按代表子体 ASIN（选品时查到的子体最高月销）走，不按榜单/父体 ASIN。', '');
md.push('> 毛利算不出来的品，先补重量/报价，别当"能做"。', '');
const outFile = join(dir, 'blueocean-dive.md');
writeFileSync(outFile, md.join('\n'));
console.log(`\n汇总：${outFile}`);
