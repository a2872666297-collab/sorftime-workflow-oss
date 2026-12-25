// verify-index-by-category.mjs — 验证"类目 → 核心词 → 隐赚榜 → 按类目过滤"这条路到底行不行。
//
// 背景：仓库文档 2026-12-01 写过这条路是错误做法（用类目名查隐赚榜，回来大量跨类品，过滤后没几个），
// 但它当时用的是"类目名当词"，不是类目的真实核心词。这次用 category_keywords 拿真词再测一遍。
//
// 用法：node selection-engine/audit/verify-index-by-category.mjs --node=215542947011 --name="Mattress Bags" --keywords=3
import {flagValue, repoModuleUrl, repoRootFrom} from './cli-common.mjs';

const REPO = repoRootFrom(import.meta.url);
const mod = (rel) => repoModuleUrl(REPO, rel);

const NODE = String(flagValue('node', ''));
const NAME = String(flagValue('name', ''));
const KW_MAX = Math.max(1, Number(flagValue('keywords', 3)) || 3);
if (!NODE) {
  console.error('缺 --node=<类目 node_id>');
  process.exit(1);
}

const {startRun, guardedCall, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));
startRun({label: 'audit:verify-index-by-category', maxCalls: 12, platform: 'amazon', approveCredits: true});

const rows = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.data)) return raw.data;
  if (raw && raw.data && Array.isArray(raw.data.data)) return raw.data.data;
  return [];
};

// ① 类目核心词
const kwRaw = await guardedCall('category_keywords', {node_id: NODE, amz_site: 'US', page: 1});
const kws = rows(kwRaw)
  .map((r) => r.keyword ?? r.name ?? r.search_term ?? '')
  .filter(Boolean);
console.log(`类目 ${NAME || NODE} 核心词 ${kws.length} 个，取前 ${Math.min(KW_MAX, kws.length)} 个：`);
console.log(`  ${kws.slice(0, KW_MAX).join(' / ')}`);

// ② 每个词查隐赚榜，看回来的品有多少属于本类目
let total = 0;
let hit = 0;
for (const kw of kws.slice(0, KW_MAX)) {
  const raw = await guardedCall('potential_product', {amz_site: 'US', search_name: kw, page: 1});
  const items = rows(raw);
  const hits = items.filter((p) => {
    const subs = Array.isArray(p.sub_category) ? p.sub_category : [];
    return subs.some((s) => Array.isArray(s) && (String(s[1]) === NODE || String(s[0]) === NAME));
  });
  total += items.length;
  hit += hits.length;
  console.log(`  「${kw}」→ ${items.length} 条，属于本类目 ${hits.length} 条`);
  if (items[0] && !items[0]._logged) {
    items[0]._logged = true;
    console.log(
      `    首条字段：${Object.keys(items[0])
        .filter((k) => k !== '_logged')
        .join(',')}`,
    );
  }
}

console.log(`\n合计 ${total} 条，命中本类目 ${hit} 条，命中率 ${total ? Math.round((hit / total) * 100) : 0}%`);
console.log(`调用 ${stats().calls} 次，积分约 ${stats().creditUsed}`);
