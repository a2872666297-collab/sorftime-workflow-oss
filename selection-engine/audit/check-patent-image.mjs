// check-patent-image.mjs — 按图搜外观专利（比关键词准，一次 450 积分 + 状态核实 150/件）。
//
// 为什么单独做：dive 的专利初筛是**关键词级、免费源**，只给"命中 30 条、法律状态未核实"。
// 那个结论没法用——30 条里可能全是无关专利，也可能有真雷。这里用主图做图搜 + 逐件核法律状态。
//
// 用法：node selection-engine/audit/check-patent-image.mjs --asin=B0HKVG73NF [--lookups=2]
// 产物：out/patent-image/<asin>.json
import {writeFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {flagValue, repoModuleUrl, repoRootFrom} from './cli-common.mjs';

const REPO = repoRootFrom(import.meta.url);
const mod = (rel) => repoModuleUrl(REPO, rel);

const ASIN = String(flagValue('asin', ''));
const {startRun, guardedCall, stats} = await import(mod('selection-engine/platforms/core/budget.mjs'));
const {parseLookups} = await import(mod('selection-engine/programs/shared.mjs'));
// 2026-12-18 审计修 F-021：以前 Number(...) || 2 把显式 --lookups=0 当成 2，用户想跳过状态核验还被多扣 2×150 积分
const LOOKUPS = parseLookups(flagValue('lookups', null), 2);
if (Number.isNaN(LOOKUPS)) {
  console.error('--lookups 要是 ≥ 0 的整数（0 = 不核法律状态）');
  process.exit(1);
}
if (!ASIN) {
  console.error('缺 --asin=<ASIN>');
  process.exit(1);
}
startRun({label: 'audit:check-patent-image', maxCalls: 8, platform: 'amazon', approveCredits: true});
const {screenIpRisk} = await import(mod('selection-engine/compliance/ip-check.mjs'));

// ① 拿主图（图搜要一个可访问的图片 URL；product_detail 的 main_image 是数组，实测）
let imageUrl = null;
let productTitle = null;
try {
  const d = await guardedCall('product_detail', {asin: ASIN, amz_site: 'US'});
  const data = d?.data ?? d;
  productTitle = data?.title ?? null;
  const mi = data?.main_image ?? data?.images;
  imageUrl = Array.isArray(mi) ? (mi[0] ?? null) : typeof mi === 'string' ? mi : null;
  if (!imageUrl) {
    const c = await guardedCall('product_content', {asin: ASIN, amz_site: 'US'});
    const cd = c?.data ?? c;
    const ci = cd?.images ?? cd?.main_image;
    imageUrl = Array.isArray(ci) ? (ci[0] ?? null) : typeof ci === 'string' ? ci : null;
  }
} catch (e) {
  console.log(`主图取不到：${String(e?.message ?? e).slice(0, 100)}`);
}

if (!imageUrl) {
  console.log('没有主图 URL：专利图搜做不了，只能用关键词级初筛（结论不可当核实）。');
} else {
  console.log(`① 主图：${String(imageUrl).slice(0, 90)}`);

  // ② 图搜 + 法律状态核实
  console.log(
    LOOKUPS === 0
      ? '② 图搜外观专利（query_mode=1 智能关联），跳过法律状态核验（--lookups=0，不产生每件约 150 积分的核实调用）…'
      : `② 图搜外观专利（query_mode=1 智能关联），最多核 ${LOOKUPS} 件法律状态（预估约 ${LOOKUPS * 150} 积分）…`,
  );
  const res = await screenIpRisk({imageUrl, productTitle, country: ['US'], queryMode: 1, maxStatusLookups: LOOKUPS});

  const s = stats();
  console.log(`\n风险等级：${res.riskLevel}｜命中 ${res.hits?.length ?? 0} 条｜${res.reason ?? ''}`);
  if (res.statusLookup) {
    const sl = res.statusLookup;
    // 2026-12-10 修：以前打印 lookedUp / activeOrUnknown，可 screenIpRisk 回的字段名是
    // requested / resolved / failures / skipped，于是永远打"核了 0 件"——数据其实核了，只是读错了键。
    console.log(
      `法律状态：请求核 ${sl.requested ?? 0} 件，核成 ${sl.resolved ?? 0}，失败 ${sl.failures ?? 0}，未核 ${sl.skipped ?? 0}${sl.stopped ? `（${sl.stopped}）` : ''}`,
    );
  }
  for (const h of (res.hits ?? []).slice(0, 5)) {
    console.log(`  · ${h.publicationNo ?? h.pubNo ?? '?'}｜${String(h.title ?? '').slice(0, 50)}｜${h.risk ?? ''}`);
  }
  for (const c of (res.caveats ?? []).slice(0, 3)) console.log(`  ⚠ ${c}`);
  console.log(`\n调用 ${s.calls} 次，积分约 ${s.creditUsed}`);

  mkdirSync(join(REPO, 'out/patent-image'), {recursive: true});
  const outFile = join(REPO, 'out/patent-image', `${ASIN}.json`);
  writeFileSync(
    outFile,
    `${JSON.stringify({asin: ASIN, imageUrl, checkedAt: new Date().toISOString(), ...res}, null, 1)}\n`,
  );
  console.log(`产物：${outFile}`);
}
