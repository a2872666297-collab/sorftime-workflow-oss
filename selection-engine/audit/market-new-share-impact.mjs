#!/usr/bin/env node
// market-new-share-impact.mjs — "类目新品占比"两条口径的历史回放（只读本地产物，0 积分）
//
// 用途：回答"把新品占比直接当类目硬门会砍掉多少过闸类目"，以及新死水门（2500 评 + 0% 新品）命中几个。
// 数字随轮次变化，所以不写进代码/文档，用这个脚本现算（2026-12-22 评审意见：会变的数不许写死）。
//
// 用法：node selection-engine/audit/market-new-share-impact.mjs [--dir=out/blueocean] [--threshold=5]
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const cliArg = (name, dflt = null, argv = process.argv) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * 汇总历史轮次：类目新品占比的分布，以及"直接当硬门"会拦多少。纯函数，便于离线测试。
 * @param {Array<{file?:string, json:object}>} runs
 * @param {{threshold?:number, deadWaterReviews?:number}} [opts]
 */
export function summarizeImpact(runs = [], {threshold: minShare = 5, deadWaterReviews: minReviews = 2500} = {}) {
  let total = 0;
  let known = 0;
  let under = 0;
  let deadWater = 0;
  let picksTotal = 0;
  let picksUnder = 0;
  const detail = [];
  for (const {file, json} of runs) {
    for (const m of Array.isArray(json?.passedMarkets) ? json.passedMarkets : []) {
      total += 1;
      const sig = m.marketSignals ?? {};
      const share = num(sig.newProduct3mShare);
      const avgRev = num(sig.avgReviewCount);
      if (share === null) continue;
      known += 1;
      if (share < minShare) under += 1;
      if (avgRev !== null && avgRev >= minReviews && share <= 0) {
        deadWater += 1;
        detail.push({run: file ?? null, name: m.name, share, avgRev});
      }
    }
    for (const p of Array.isArray(json?.picks) ? json.picks : []) {
      picksTotal += 1;
      const share = num(p.marketSignals?.newProduct3mShare);
      if (share !== null && share < minShare) picksUnder += 1;
    }
  }
  return {total, known, under, deadWater, picksTotal, picksUnder, detail};
}

export function formatImpact(stats = {}, {threshold: minShare = 5, deadWaterReviews: minReviews = 2500} = {}) {
  const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : 'n/a');
  const lines = [
    `轮次：${stats.runs ?? 0}｜过闸类目：${stats.total}｜有新品占比：${stats.known}`,
    `若按"新品占比 < ${minShare}%"直接当类目硬门：会拦 ${stats.under}/${stats.known}（${pct(stats.under, stats.known)}）`,
    `新死水门（平均评论 ≥ ${minReviews} 且新品占比 = 0%）：命中 ${stats.deadWater} 个过闸类目`,
    `候选里新品占比 < ${minShare}% 的：${stats.picksUnder}/${stats.picksTotal}`,
  ];
  if (stats.detail?.length) {
    lines.push('', '死水命中明细：');
    for (const d of stats.detail.slice(0, 30))
      lines.push(`  ${d.name}｜平均评论 ${d.avgRev}｜新品 ${d.share}%｜${d.run}`);
  }
  lines.push('', '口径：只读历史产物，不调接口；数字随轮次变化，别据此写死阈值。');
  return lines;
}

/** 读一个目录下的所有 blueocean.json（按生成时间排序）。CLI 与测试都只经这里碰磁盘。 */
export function loadRuns(root) {
  if (!existsSync(root)) return null;
  const runs = readdirSync(root, {withFileTypes: true})
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => join(root, d.name, 'blueocean.json'))
    .filter((p) => existsSync(p))
    .map((p) => {
      try {
        return {file: p, json: JSON.parse(readFileSync(p, 'utf8'))};
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(a.json.generatedAt ?? '').localeCompare(String(b.json.generatedAt ?? '')));
  return runs.length ? runs : null;
}

async function main() {
  const root = resolve(cliArg('dir', 'out/blueocean'));
  const opts = {
    threshold: num(cliArg('threshold', 5)) ?? 5,
    deadWaterReviews: num(cliArg('dead-water-reviews', 2500)) ?? 2500,
  };
  const runs = loadRuns(root);
  if (!runs) {
    console.error(`找不到可读的蓝海产物：${root}（先跑一轮，或 --dir= 指到别的目录）`);
    process.exit(2);
  }
  const stats = {...summarizeImpact(runs, opts), runs: runs.length};
  console.log(`目录：${root}`);
  for (const line of formatImpact(stats, opts)) console.log(line);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
