// audit/lead-evidence.mjs — 清单里每条线索都补上"判断用的数"，不只补入围那三五个。
// 补的是：SP 广告结构（对手在打什么词、几个广告组）、反查流量词（买家搜什么找到它）、卖家画像（谁在卖）、
// 买家原声（平台聚合的评论主题 + 差评原文）。这四样在流程里本来就有接口，只是以前只给入围品采。
// 用法（仓库根）：
//   node selection-engine/audit/lead-evidence.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--groups=线索,类目难进] [--limit=N] [--ids=B0…,B0…] [--force] [--dry]
//     不给 --groups：线索和"类目难进"都补（备胎/不碰不补，没意义）
//     --limit      这次最多补几条（贵的日子先抽着补）
//     --force      已经补过的也重补（默认只补没有的）
//     --dry        只列计划，不取数
// 花积分：每个品 4–6 次调用（详情 1、SP 广告结构 1、反查词 1、卖家 1、买家原声 1、差评原文 1）。
// 当天缓存有效：同一天重跑不再花。结果写同目录的 hidden-profit-picks-evidence.json（按 ASIN 归并，后取的覆盖先取的）。
// 这一步只采事实、不改判定：采回来的东西怎么进清单（格子/提醒/排序）是下一步的事，先让数和人对上。
import fs from 'node:fs';
import path from 'node:path';
import {BudgetExceeded, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {shanghaiDay} from '../programs/shared.mjs';
import {createSelectAdapter} from '../programs/select/adapters/index.mjs';
import {readDossier} from './dive-summary.mjs';
import {flagValue, requirePicksCli} from './cli-common.mjs';

const USAGE =
  '用法：node selection-engine/audit/lead-evidence.mjs --picks=out/boards/<日期>/hidden-profit-picks.json [--groups=线索,类目难进] [--limit=N] [--ids=…] [--force] [--dry]';
const argv = process.argv.slice(2);
const flag = (name) => flagValue(name, null, argv);
const has = (name) => argv.includes(`--${name}`);
const picksFile = flagValue('picks', null, argv);
const {picksAbs, picks} = requirePicksCli(readDossier, repoRoot, picksFile, USAGE);
const base = picksAbs.replace(/\.json$/i, '');
const outFile = `${base}-evidence.json`;
const groups = flag('groups')
  ? flag('groups')
      .split(',')
      .map((s) => s.trim())
  : ['线索', '类目难进'];
const limit = Number(flag('limit') ?? 0) || null;
const force = has('force');
const dry = has('dry');
const ids = flag('ids')
  ? new Set(
      flag('ids')
        .split(',')
        .map((s) => s.trim()),
    )
  : null;
const day = shanghaiDay(new Date());

// 清单里的卡片：线索 + 类目难进；点了名的按名字取
const cards = [
  ...(Array.isArray(picks.leads) ? picks.leads : []).map((x) => ({...x, group: '线索'})),
  ...(Array.isArray(picks.crowded) ? picks.crowded : []).map((x) => ({...x, group: '类目难进'})),
].filter((x) => x?.id && (ids ? ids.has(String(x.id)) : groups.includes(x.group)));

const prev = readDossier(outFile);
const prevItems = new Map((prev?.items ?? []).map((x) => [String(x.asin), x]));
const todo = (force ? cards : cards.filter((x) => !prevItems.has(String(x.id)))).slice(0, limit ?? undefined);
console.log(
  `清单 ${cards.length} 条要补的里面，这次补 ${todo.length} 条（已有 ${prevItems.size} 条）；每个品约 4–6 次调用`,
);
if (dry) {
  for (const x of todo) console.log(`  计划：${x.id}  ${String(x.title ?? '').slice(0, 50)}`);
  console.log(`预估上限 ${todo.length * 6} 次调用（20 积分以内按实测单价）`);
  process.exit(0);
}
if (!todo.length) {
  console.log('没有要补的：都补过了，加 --force 重补');
  process.exit(0);
}

const adapter = await createSelectAdapter('amazon', {site: 'US', cacheRoot: path.join(repoRoot, 'out', 'cache'), day});
startRun({label: 'audit:lead-evidence', maxCalls: todo.length * 6 + 2, platform: 'amazon'});
const items = [];
let failed = 0;
for (const x of todo) {
  const id = String(x.id);
  try {
    // 详情（当天缓存里一般已有）：只为拿 buybox 卖家名，再拿它查卖家画像
    let sellerName = null;
    try {
      const p = await adapter.getProduct(id);
      sellerName = p?.buyboxSeller ?? null;
    } catch {
      // 详情拿不到不影响后面：卖家画像空着写"没采到"
    }
    const sig = await adapter.signals({id, keyword: null, sellerName});
    const rev = await adapter.getReviews(id);
    const neg = rev?.raw ?? null;
    items.push({
      asin: id,
      at: day,
      title: String(x.title ?? '').slice(0, 120),
      ads: sig?.ads ?? null,
      traffic: sig?.traffic ?? null,
      seller: sig?.seller ?? null,
      // 卖家画像没取到就照实写原因，不写 0
      sellerNote: sig?.seller ? null : sellerName ? 'seller_detail 没返回' : '详情里没有卖家名',
      reviews: rev?.analysis ?? null,
      negative: neg
        ? {
            count: neg.count ?? null,
            lowStar: neg.lowStarCount ?? null,
            sample: (Array.isArray(neg.reviews) ? neg.reviews : [])
              .slice(0, 3)
              .map((r) => ({rating: r?.rating ?? null, text: String(r?.text ?? r?.review_text ?? '').slice(0, 160)})),
          }
        : null,
      error: sig?.error ?? null,
    });
  } catch (err) {
    failed += 1;
    items.push({
      asin: id,
      at: day,
      error: err instanceof BudgetExceeded ? '调用上限' : String(err?.message ?? err).slice(0, 80),
    });
    if (err instanceof BudgetExceeded) break;
  }
}
// 归并：老条目保留，新的按 ASIN 覆盖
for (const it of items) prevItems.set(String(it.asin), it);
const merged = [...prevItems.values()].sort((a, b) => String(a.asin).localeCompare(String(b.asin)));
const s = budgetStats?.() ?? {};
fs.mkdirSync(path.dirname(outFile), {recursive: true});
fs.writeFileSync(
  outFile,
  `${JSON.stringify({day, generatedAt: new Date().toISOString(), calls: s.calls ?? null, failed: s.failed ?? null, items: merged}, null, 1)}\n`,
);
const got = items.filter((x) => !x.error);
const withAds = got.filter((x) => (x.ads?.records ?? 0) > 0).length;
const withSeller = got.filter((x) => x.seller?.name).length;
const withSay = got.filter((x) => x.reviews?.ok).length;
console.log(
  `补完 ${items.length} 条（失败 ${failed} 条）：广告结构有数据 ${withAds} 条、卖家画像 ${withSeller} 条、买家原声 ${withSay} 条 → ${outFile}`,
);
