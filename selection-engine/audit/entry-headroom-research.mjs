// entry-headroom-research.mjs — 「进入余量」样本的可复现调研脚本。
//
// 档位线（10/20/35）取自类目实测，不是拍的。样本会随每次真跑变多，
// 数量与分布不手抄，一律跑这个脚本现算——写死的数字必然过期。
//
// 数据来源两路，都不重复花钱：
//   ① demo_raw.jsonl 里已有的 category_report 留痕（不用调接口）
//   ② 需要补采样时加 --names，按类目名现查（走 guardedCall，有上限）
//
// 用法：
//   node selection-engine/audit/entry-headroom-research.mjs
//   node selection-engine/audit/entry-headroom-research.mjs --names="dress,bluetooth headphones,sofa" --max=6
//
// 产物：out/entry-headroom-research.json（类目 → 进入余量 + 分档分布 + 汇总分位）
import {writeFileSync, mkdirSync} from 'node:fs';
import {readRawLinesSync} from './raw-log-store.mjs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = join(HERE, '..', '..');
const RAW = join(REPO, 'demo_raw.jsonl');
const OUT = join(REPO, 'out/entry-headroom-research.json');
/** Windows 绝对路径不能直接 import，要转成 file:// URL */
const mod = (rel) => pathToFileURL(join(REPO, rel)).href;

const arg = (name, dflt = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
const T_MINUS_2 = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 2);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

/** 从留痕里挑出所有带评论分档的类目（同一节点只留最新一条） */
function loadFromTraces() {
  const byNode = new Map();
  // 留痕已按日 / 按 run 切成多份：走统一入口（同步版）。没有留痕时一条也不产出，与"文件不存在"同样返回空表。
  for (const line of readRawLinesSync({rawPath: RAW})) {
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.tool !== 'category_report' || !j.response?.data) continue;
    const d = j.response.data;
    if (!Array.isArray(d.ratings_list) || !d.ratings_list.length) continue;
    const node = String(d.node_id);
    const prev = byNode.get(node);
    if (!prev || String(j.collectedAt ?? '') > String(prev.at ?? ''))
      byNode.set(node, {data: d, at: j.collectedAt ?? null});
  }
  return byNode;
}

export async function main() {
  const {entryHeadroom, parseReviewBucket} = await import(mod('selection-engine/analyzers/entry-headroom.mjs'));
  const nameList = (arg('names') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const max = Number(arg('max', 12)) || 12;

  const nodes = loadFromTraces();
  let fetched = 0;

  // ① 需要补采样：按类目名现查（只走 guardedCall）
  if (nameList.length) {
    // ⚠️ 必须用 guardedCall：它管额度上限、逐次记账、抖动重试。
    // 裸调 mcp.mjs 的 callTool 不会进台账，调用无法追溯。
    const {startRun, stats, guardedCall} = await import(mod('selection-engine/platforms/core/budget.mjs'));
    startRun({label: `entry-headroom-research@${T_MINUS_2}`, maxCalls: max * 2});
    for (const name of nameList) {
      if (fetched >= max) break;
      try {
        const found = await guardedCall('category_name_search', {category_name: name, amz_site: 'US'});
        const list = found?.data ?? found?.categories ?? [];
        const hit = Array.isArray(list) ? list[0] : null;
        const nodeId = hit?.node_id ?? hit?.id;
        if (!nodeId) {
          console.log(`  「${name}」按名字没找到类目，跳过`);
          continue;
        }
        const rep = await guardedCall('category_report', {
          node_id: String(nodeId),
          amz_site: 'US',
          query_date: T_MINUS_2,
        });
        const d = rep?.data;
        if (!d || !Array.isArray(d.ratings_list) || !d.ratings_list.length) {
          console.log(`  「${name}」→ ${nodeId} 没回评论分档，跳过`);
          continue;
        }
        nodes.set(String(d.node_id), {data: d, at: new Date().toISOString()});
        fetched += 1;
        console.log(`  采样 ${name} → ${d.node_id}`);
      } catch (err) {
        console.log(`  「${name}」失败：${String(err?.message ?? err).slice(0, 80)}`);
      }
    }
    console.log(`补采样 ${fetched} 个类目，实际调用 ${stats().calls} 次`);
  }

  // ② 逐类目算进入余量
  const rows = [];
  for (const [node, {data, at}] of nodes) {
    const h = entryHeadroom(data.ratings_list, {cap: 500});
    if (!h.ok) continue;
    const buckets = data.ratings_list.map((r) => parseReviewBucket(r.star_range)).filter(Boolean);
    rows.push({
      node,
      lowReviewSalesPct: h.lowReviewSalesPct,
      heavySalesPct: h.heavySalesPct,
      tier: h.tier?.key ?? null,
      top3ProductShare: Number(String(data.top3_product_sales_volume_share ?? '').replace('%', '')) || null,
      bucketCount: buckets.length,
      sampledAt: at,
    });
  }
  rows.sort((a, b) => a.lowReviewSalesPct - b.lowReviewSalesPct);

  const vals = rows.map((r) => r.lowReviewSalesPct);
  const pct = (p) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] : null);
  const summary = {
    categories: rows.length,
    min: vals[0] ?? null,
    p25: pct(0.25),
    median: pct(0.5),
    p75: pct(0.75),
    max: vals.at(-1) ?? null,
    below10: vals.filter((v) => v < 10).length,
    below20: vals.filter((v) => v < 20).length,
    // 阈值影响：不同门槛会筛掉多少个类目
    cutoffImpact: Object.fromEntries([5, 8, 10, 12, 15, 20].map((c) => [c, vals.filter((v) => v < c).length])),
  };

  mkdirSync(join(REPO, 'out'), {recursive: true});
  writeFileSync(
    OUT,
    `${JSON.stringify({generatedAt: new Date().toISOString(), source: 'demo_raw.jsonl 的 category_report 留痕 + 可选补采样', asOf: T_MINUS_2, summary, rows}, null, 2)}\n`,
  );

  console.log(`\n样本 ${summary.categories} 个类目（进入余量 = 评论 ≤500 的品占类目月销%）`);
  console.log(
    `  最小 ${summary.min}% / P25 ${summary.p25}% / 中位 ${summary.median}% / P75 ${summary.p75}% / 最大 ${summary.max}%`,
  );
  console.log(`  被焊死(<10%)：${summary.below10} 个；偏紧(<20%)：${summary.below20} 个`);
  console.log(
    `  阈值影响：${{5: '≥5%', 8: '≥8%', 10: '≥10%', 12: '≥12%', 15: '≥15%', 20: '≥20%'}[10]} 会筛掉 ${summary.cutoffImpact[10]} 个`,
  );
  console.log(`\n写入 ${OUT}`);
  return {summary, rows};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
