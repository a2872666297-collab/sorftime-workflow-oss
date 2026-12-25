// direction-words-check.mjs — 站点方向词体检（2026-12-03）
//
// 干什么：把某站点的方向词逐个丢给隐赚榜（potential_product）第 1 页，
// 数这个词能捞到几条、落在几个子类目里。命中 <5 条的词判死，不留在词表里。
//
// 为什么要有这一步：德语/其他语种的词不能靠"看着像"就留；接口说这个词捞不到货，就是捞不到。
//
// 用法：
//   node selection-engine/audit/direction-words-check.mjs --site=DE [--max=40]
// 产物：out/audit/direction-words-<site>.json（每个词命中数、判活/判死）
//
// 走 guardedCall（额度上限 + 台账 + 留痕）：所有调用经 createAmazonAdapter().listBoard，
// 与选品程序同一条通道，缓存也共用（当天重复跑不重复扣额度）。
import {writeFileSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, shanghaiDay} from '../programs/shared.mjs';
import {startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {createAmazonAdapter} from '../programs/select/adapters/amazon.mjs';
import {directionWords} from '../programs/select/direction-words.mjs';
import {resolveSite} from '../programs/select/sites.mjs';

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)), '..');

const args = parseArgs(process.argv.slice(2));
const platform = String(args.platform ?? 'amazon').toLowerCase();
const site = String(args.site ?? 'DE').toUpperCase();
const siteRes = resolveSite({platform, site});
if (!siteRes.ok) throw new Error(siteRes.error);
if (!siteRes.index) throw new Error(`${site} 没有隐赚榜，这个词表体检只对 US/GB/DE 有意义`);

const words = directionWords({platform, site});
const maxCalls = Number(args.max ?? Math.min(words.length + 5, 60));
startRun({label: `direction-words:${site}`, maxCalls, platform});
console.log(`[words] ${site} 方向词 ${words.length} 个；调用上限 ${maxCalls} 次`);

const day = shanghaiDay(new Date());
const adapter = createAmazonAdapter({site, cacheRoot: join(repoRoot, 'out/cache'), day});

const rows = [];
let stoppedBy = null;
for (const word of words) {
  try {
    const res = await adapter.listBoard({term: word, page: 1});
    const products = Array.isArray(res?.products) ? res.products : [];
    const nodes = new Set(products.map((p) => String(p?.taxonomy?.subCategory?.nodeId ?? '')).filter(Boolean));
    const verdict = products.length >= 5 ? 'keep' : 'drop';
    rows.push({word, hits: products.length, nodes: nodes.size, verdict});
    console.log(`[words] ${verdict === 'keep' ? '留' : '删'} ${word}：${products.length} 条 / ${nodes.size} 个子类目`);
  } catch (err) {
    if (String(err?.name) === 'BudgetExceeded') {
      stoppedBy = '调用上限';
      break;
    }
    rows.push({word, hits: null, nodes: 0, verdict: 'error', error: String(err?.message ?? err).slice(0, 120)});
    console.log(`[words] 错 ${word}：${String(err?.message ?? err).slice(0, 80)}`);
  }
}

const kept = rows.filter((r) => r.verdict === 'keep').map((r) => r.word);
const dropped = rows.filter((r) => r.verdict !== 'keep');
const outDir = join(repoRoot, 'out/audit');
mkdirSync(outDir, {recursive: true});
const outFile = join(outDir, `direction-words-${site}.json`);
writeFileSync(
  outFile,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      site,
      calls: budgetStats().calls,
      stoppedBy,
      summary: {total: rows.length, kept: kept.length, dropped: dropped.length},
      kept,
      dropped,
      rows,
    },
    null,
    1,
  ) + '\n',
);
console.log(`[words] 留 ${kept.length} / 删 ${dropped.length}；写入 ${outFile}`);
console.log(`[words] 真实调用 ${budgetStats().calls} 次（失败 ${budgetStats().failed}）`);
