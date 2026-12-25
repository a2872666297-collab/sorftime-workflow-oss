// audit/picks-provenance.mjs — 核验清单里的每个 ASIN 是否真的出现在隐赚榜（potential_product）的原始回包里（0 积分、离线）。
// 用法（仓库根）：node selection-engine/audit/picks-provenance.mjs [清单路径]   → 默认读 out/boards/2026-12-04/hidden-profit-picks.md，流式扫 demo_raw.jsonl
// "品只从隐赚榜来"这条规矩，靠这个对原始留痕，不靠报告里的自述。
import fs from 'node:fs';
import {readRawLines} from './raw-log-store.mjs';

const mdFile = process.argv[2] ?? 'out/boards/2026-12-04/hidden-profit-picks.md';
const md = fs.readFileSync(mdFile, 'utf8');
const wanted = new Set([...md.matchAll(/^\| (B0[A-Z0-9]{8}) \|/gm)].map((m) => m[1]));
const inIndex = new Set();
const inSearch = new Set(); // 别的取品通道（product_search / 畅销榜）里出现过的
let scanned = 0;
// 留痕已按日 / 按 run 切成多份：统一入口按写入顺序流式读全部来源（切分文件 + 遗留文件未迁移尾部）
const rawLines = readRawLines({rawPath: 'demo_raw.jsonl'});
const collect = (rows, into) => {
  if (!Array.isArray(rows)) return;
  for (const r of rows) {
    const a = r?.asin ?? r?.ASIN ?? r?.Asin;
    if (a && wanted.has(String(a))) into.add(String(a));
  }
};
for await (const line of rawLines) {
  if (!line.includes('"asin"') && !line.includes('"ASIN"')) continue;
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    continue;
  }
  const tool = String(j.tool ?? j.endpoint ?? '');
  if (tool === 'potential_product') {
    scanned += 1;
    collect(j.response?.data, inIndex);
  } else if (/product_search|best.?sellers|ProductRequest|category_products/i.test(tool)) {
    collect(j.response?.data ?? j.response?.products ?? j.response?.result, inSearch);
  }
}
const missing = [...wanted].filter((a) => !inIndex.has(a));
console.log(`清单里 ${wanted.size} 个 ASIN；原始留痕里隐赚榜回包 ${scanned} 条`);
console.log(
  `在隐赚榜回包里找到：${wanted.size - missing.length} 个（${Math.round(((wanted.size - missing.length) / wanted.size) * 100)}%）`,
);
console.log(`没找到：${missing.length} 个${missing.length ? `：${missing.join('、')}` : ''}`);
console.log(
  `（参考）也在别的取品通道回包里出现过：${[...wanted].filter((a) => inSearch.has(a)).length} 个——只是出现过，来源仍记为隐赚榜`,
);
