// audit/trend-cache-from-raw.mjs — 用原始留痕重建"类目走势"缓存（0 积分、离线、只写 out/cache）
//
// 由来（2026-12-04）：category_trend 实测 25 额度一次，是选品整轮最贵的一笔。当天接口把返回从文本
// （"2024-11=498373"）换成了数字对（[202411, 498373, …]），旧解析器读成 0 个点；而缓存里存的是"解析结果"，
// 付过钱的走势全部作废。留痕（demo_raw.jsonl）里有原始回包，适配器现在改存原始回包、读取时才解析，
// 所以把留痕里的回包按新格式写回缓存，解析器修好后这些额度就找回来了。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/trend-cache-from-raw.mjs               只看：能重建几条
//   node selection-engine/audit/trend-cache-from-raw.mjs --write       写进 out/cache/trend/<站点>-<节点>.json
//   --days=7        只认最近 N 天的留痕；savedAt 按留痕时间记，过没过期由读取方照常判断
//   --cache=out/cache
// 不发任何请求。缓存里已经有更新的那一份时不覆盖。
import fs from 'node:fs';
import {readRawLines} from './raw-log-store.mjs';
import {CACHE_SCHEMA, readFresh} from '../platforms/core/response-cache.mjs';
import {fromCategoryTrend} from '../platforms/amazon/catalog.mjs';
import {fileSafe} from '../programs/select/adapters/common.mjs';

const root = process.cwd().replace(/\\/g, '/') + '/';
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return dflt;
  return hit === `--${name}` ? true : hit.slice(name.length + 3);
};
const write = argv.includes('--write');
const days = Math.max(1, Number(flag('days', 7)) || 7);
const cacheRoot = String(flag('cache', 'out/cache')).replace(/\\/g, '/');
const since = Date.now() - days * 86400000;

const latest = new Map(); // `${site}:${node}` → {collectedAt, site, node, response}
let scanned = 0;
// 留痕已按日 / 按 run 切成多份：统一入口按写入顺序读全部来源，下面照旧先按 tool 字样快筛
for await (const line of readRawLines({rawPath: `${root}demo_raw.jsonl`})) {
  const s = String(line ?? '').trim();
  if (!s || !s.includes('"category_trend"')) continue;
  let rec;
  try {
    rec = JSON.parse(s);
  } catch {
    continue;
  }
  if (rec?.tool !== 'category_trend') continue;
  scanned += 1;
  const at = Date.parse(rec.collectedAt);
  if (!Number.isFinite(at) || at < since) continue;
  const node = String(rec.args?.node_id ?? '').trim();
  const site = String(rec.args?.amz_site ?? 'US')
    .trim()
    .toUpperCase();
  if (!node) continue;
  const key = `${site}:${node}`;
  const prev = latest.get(key);
  if (!prev || Date.parse(prev.collectedAt) < at)
    latest.set(key, {collectedAt: rec.collectedAt, site, node, response: rec.response});
}

let usable = 0;
let written = 0;
let kept = 0;
for (const rec of [...latest.values()].sort((a, b) => a.site.localeCompare(b.site) || a.node.localeCompare(b.node))) {
  let points;
  try {
    points = fromCategoryTrend(rec.response, {nodeId: rec.node, site: rec.site}).points.length;
  } catch {
    points = 0;
  }
  const file = `${cacheRoot}/trend/${rec.site.toLowerCase()}-${fileSafe(rec.node)}.json`;
  const status = points === 0 ? '解析不出点，不写' : !write ? `可写（${points} 个点）` : null;
  if (status) {
    console.log(`  ${rec.site} ${rec.node.padEnd(14)} ${rec.collectedAt}  ${status}`);
    if (points > 0) usable += 1;
    continue;
  }
  usable += 1;
  const existing = readFresh(file, {maxAgeDays: 36500});
  if (existing !== null) {
    // 已经有一份（新旧都算）：不拿留痕里的旧回包盖掉更新的缓存
    kept += 1;
    console.log(`  ${rec.site} ${rec.node.padEnd(14)} 缓存里已有，不覆盖`);
    continue;
  }
  fs.mkdirSync(`${root}${cacheRoot}/trend`, {recursive: true});
  fs.writeFileSync(
    `${root}${file}`,
    JSON.stringify({savedAt: rec.collectedAt, schema: CACHE_SCHEMA, payload: rec.response}, null, 1) + '\n',
  );
  written += 1;
  console.log(`  ${rec.site} ${rec.node.padEnd(14)} ${rec.collectedAt}  已写入（${points} 个点）`);
}
console.log(
  `\n留痕里的走势调用 ${scanned} 次；最近 ${days} 天每个站点 + 节点取最新一条，共 ${latest.size} 条，能读出点的 ${usable} 条；${write ? `写入 ${written} 条，缓存里已有不覆盖 ${kept} 条` : '没写（加 --write 才写）'}`,
);
