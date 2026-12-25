// audit/pick-scoreboard.mjs — 记分牌的核心（纯函数）：观察名单怎么建、一次复查怎么算变化、三组怎么比。
// 为什么要有它：初筛那些线有没有用，光看清单看不出来——得等品自己走出来。
// 清单里的每个品登记进观察名单（线索 / 备胎 / 不碰三组，基线是清单当天的数），隔一段时间重查一次：
// 卖得多了还是少了、评论涨得快不快、降没降价、链接还在不在。几组的走势要是没差别，就说明这些线没分出什么。
// 口径：
//   · 基线离现在不满 MIN_DAYS 天的不比（几天内的起伏是噪声）；
//   · "卖得多了 / 少了"按月销变动超过 30% 算（我们自己的判断线）；评论、价格同理见下面的常量；
//   · 比例都带区间（威尔逊区间），样本小的时候区间很宽，别把几个百分点的差别当结论。
// "类目难进"单列一组（2026-12-07）：过了初筛、但所在类目评论不多的品分不到量。线索组以后走得比它好，这条线才算有用。

import fs from 'node:fs';
import {parseJsonlText} from './cli-common.mjs';

export const GROUPS = Object.freeze(['线索', '备胎', '不碰', '类目难进']);
// 和 picks-sheet.mjs 的 CROWDED_LABEL 是同一个名字，测试盯着两处别写岔
export const CROWDED_GROUP = '类目难进';
export const MIN_DAYS = 7;
export const SALES_MOVE_PCT = 30;
export const REVIEWS_FAST_PCT = 50;
export const REVIEWS_FAST_MIN = 20;
export const PRICE_CUT_PCT = 10;
/**
 * 复查间隔（自定线，2026-12-08）：隔两三周复查才有意义（见 track-picks.mjs 头注释），这里取两周。
 * 心跳用它判"该不该提醒复查"，不是平台规则也不是行业口径；要改就改这个常量。
 */
export const RECHECK_INTERVAL_DAYS = 14;
/**
 * 这个品能不能拿去复查：复查现在只查亚马逊（每个品 1 次详情调用）。别的平台的编号拿去查亚马逊详情是白花调用——
 * 编号长得像不像 ASIN 靠不住（实测别的平台也有十位纯数字的编号），所以平台得是清单里记的；没记平台的只认 B0 开头的。
 */
export const checkable = (item) => {
  const platform = String(item?.platform ?? '').toLowerCase();
  const id = String(item?.asin ?? '');
  if (platform) return platform === 'amazon' && /^[A-Z0-9]{10}$/.test(id);
  return /^B0[A-Z0-9]{8}$/.test(id);
};
/** 一份清单（hidden-profit-picks.json）→ 观察名单的条目。同一种货并掉的那条按它原来的身份算（线索还是备胎）。platforms：清单里没记平台的老清单，按编号从这里补 */
export function watchItemsFromPicks(picks, {platforms = null} = {}) {
  const out = [];
  const take = (list, group) => {
    for (const x of Array.isArray(list) ? list : []) {
      if (!x?.id) continue;
      out.push({
        asin: String(x.id),
        group,
        platform: x.platform ?? platforms?.get(String(x.id)) ?? null,
        // 所在类目的进入余量档位（松 / 有缝 / 偏紧 / 被焊死）：以后按它拆开看这条线管不管用
        headroomTier: x.headroom?.tier ?? null,
        title: String(x.title ?? ''),
        price: x.price ?? null,
        sales: x.sales ?? null,
        reviews: x.reviews ?? null,
        baselineDay: picks?.day ?? null,
      });
    }
  };
  take(picks?.leads, '线索');
  take(picks?.backups, '备胎');
  take(picks?.crowded, CROWDED_GROUP);
  for (const x of Array.isArray(picks?.dupes) ? picks.dupes : []) {
    if (x?.was === '备胎') take([x], '备胎');
    else if (x?.was === CROWDED_GROUP) take([x], CROWDED_GROUP);
    else take([x], '线索');
  }
  take(picks?.dropped, '不碰');
  take(picks?.cut, '不碰');
  return out;
}
/** 并进观察名单：同一个 ASIN 只认最早的那次（组别、基线都按最早那次算），后来的不覆盖；只补原来缺的平台 */
export function mergeWatchlist(existing, items) {
  const byAsin = new Map();
  for (const it of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(items) ? items : [])]) {
    if (!it?.asin) continue;
    const have = byAsin.get(String(it.asin));
    // 同一天出现两次的，后一条可能带着更全的数：同日就取后一条
    const earlier = have && (it.baselineDay ?? '') < (have.baselineDay ?? '');
    const sameDay = have && (it.baselineDay ?? '') === (have.baselineDay ?? '');
    if (!have || earlier || (sameDay && it.title && !have.title))
      byAsin.set(String(it.asin), {...it, asin: String(it.asin), platform: it.platform ?? have?.platform ?? null});
    else if (!have.platform && it.platform) byAsin.set(String(it.asin), {...have, platform: it.platform});
  }
  return [...byAsin.values()];
}
/**
 * 观察名单文件的信封（2026-12-14）：{updatedAt, items}。track-picks 与 blueocean 都按这一个写。
 * 由头：blueocean 12-11 起自己拼了一段裸数组写盘，把 track-picks 写的信封顶掉，
 * 心跳 12-12~12-14 连着三天报"观察名单读不懂"。写入口只留这一处，别再各写各的。
 */
export function watchlistEnvelope(merged, {at = new Date()} = {}) {
  return `${JSON.stringify({updatedAt: at.toISOString(), items: Array.isArray(merged) ? merged : []}, null, 1)}\n`;
}
/**
 * 从已解析的观察名单里取条目：认现格式 {updatedAt, items}，也认早期蓝海写出的裸数组
 * （读兼容，写回时顺手迁回信封，不把老条目丢掉）；结构不对返回 null。
 * 心跳那边照旧只认 {items}（读不懂算这一步没成），不在这里放宽。
 */
export function watchItemsOf(parsed) {
  if (Array.isArray(parsed)) return parsed;
  return Array.isArray(parsed?.items) ? parsed.items : null;
}
export const pct = (base, now) => (base > 0 && now != null ? Math.round(((now - base) / base) * 1000) / 10 : null);
export const dayDiff = (from, to) => {
  const a = Date.parse(String(from ?? '').slice(0, 10));
  const b = Date.parse(String(to ?? '').slice(0, 10));
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : null;
};
/** 一次复查：基线 vs 现在。接口答了但售价、月销、评论全是 0 的，等于没给数（编号查不到东西时会这样回），算"链接没了"，不算"销量跌没了、降到 0 元" */
export function diffItem(base, now) {
  const days = dayDiff(base.baselineDay, now.at);
  const answered = now.ok && [now.price, now.sales, now.reviews].some((v) => typeof v === 'number' && v > 0);
  if (!answered) return {days, gone: true, salesPct: null, reviewsAdded: null, reviewsPct: null, pricePct: null};
  const reviewsAdded = base.reviews != null && now.reviews != null ? now.reviews - base.reviews : null;
  return {
    days,
    gone: false,
    salesPct: pct(base.sales, now.sales),
    reviewsAdded,
    reviewsPct: pct(base.reviews, now.reviews),
    pricePct: pct(base.price, now.price),
  };
}
export const salesMove = (d) =>
  d.salesPct == null
    ? '算不出'
    : d.salesPct >= SALES_MOVE_PCT
      ? '多了'
      : d.salesPct <= -SALES_MOVE_PCT
        ? '少了'
        : '差不多';
export const reviewsFast = (base, d) =>
  d.reviewsAdded != null &&
  d.reviewsAdded >= Math.max(REVIEWS_FAST_MIN, ((base.reviews ?? 0) * REVIEWS_FAST_PCT) / 100);
export const priceCut = (d) => d.pricePct != null && d.pricePct <= -PRICE_CUT_PCT;
export function median(nums) {
  const a = nums
    .filter((n) => n != null && Number.isFinite(n))
    .map(Number)
    .sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : Math.round(((a[mid - 1] + a[mid]) / 2) * 10) / 10;
}
/** 比例的区间（威尔逊区间，95%）：样本小的时候区间很宽，这是对的 */
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, Math.round((center - half) * 1000) / 10), Math.min(100, Math.round((center + half) * 1000) / 10)];
}
export const share = (k, n) => (n ? Math.round((k / n) * 1000) / 10 : null);
/**
 * 一组里每个品的基线和最新一次复查 → 这一组的数。
 * rows = [{base: 观察名单条目, now: {at, ok, price, sales, reviews}}]
 */
export function groupStats(rows, {minDays = MIN_DAYS} = {}) {
  const compared = [];
  const tooFresh = [];
  for (const r of rows) {
    if (!r.now) continue;
    const d = diffItem(r.base, r.now);
    if (d.days == null || d.days < minDays) {
      tooFresh.push(r);
      continue;
    }
    compared.push({...r, d});
  }
  const alive = compared.filter((r) => !r.d.gone);
  const up = alive.filter((r) => salesMove(r.d) === '多了').length;
  const down = alive.filter((r) => salesMove(r.d) === '少了').length;
  const flat = alive.length - up - down - alive.filter((r) => salesMove(r.d) === '算不出').length;
  return {
    registered: rows.length,
    compared: compared.length,
    tooFresh: tooFresh.length,
    gone: compared.length - alive.length,
    alive: alive.length,
    up,
    down,
    flat,
    upPct: share(up, alive.length),
    downPct: share(down, alive.length),
    upInterval: wilson(up, alive.length),
    downInterval: wilson(down, alive.length),
    medianSalesPct: median(alive.map((r) => r.d.salesPct)),
    reviewsFast: alive.filter((r) => reviewsFast(r.base, r.d)).length,
    reviewsFastPct: share(alive.filter((r) => reviewsFast(r.base, r.d)).length, alive.length),
    medianReviewsPct: median(alive.map((r) => r.d.reviewsPct)),
    priceCut: alive.filter((r) => priceCut(r.d)).length,
  };
}
/** 两组比下来怎么说（只说数据支持的）：月销"涨了三成以上"的比例差多少、区间重不重叠 */
export function pairLine(byGroup, aName, bName) {
  const a = byGroup[aName];
  const b = byGroup[bName];
  if (!a?.compared || !b?.compared) return `${aName}组和${bName}组都还没有满比较期的品，现在比不了。`;
  const gap = a.upPct != null && b.upPct != null ? Math.round((a.upPct - b.upPct) * 10) / 10 : null;
  const overlap =
    a.upInterval[0] != null &&
    b.upInterval[0] != null &&
    a.upInterval[1] >= b.upInterval[0] &&
    b.upInterval[1] >= a.upInterval[0];
  return `${aName}组里月销涨了三成以上的占 ${a.upPct}%（区间 ${a.upInterval[0]}–${a.upInterval[1]}%，n=${a.alive}），${bName}组占 ${b.upPct}%（区间 ${b.upInterval[0]}–${b.upInterval[1]}%，n=${b.alive}），差 ${gap == null ? '算不出' : `${Math.abs(gap)} 个百分点`}。${overlap ? '两组的区间重叠：这个差别还在噪声里，不能说两组有差别。' : '两组的区间不重叠：这个样本量下差别站得住，但要看样本有多大、比较期有多长。'}`;
}
/** 三组怎么比：线索组对不碰组；登记了"类目难进"的再对一次类目难进组 */
export function compareLine(byGroup) {
  const lines = [pairLine(byGroup, '线索', '不碰')];
  if (byGroup[CROWDED_GROUP]?.registered) lines.push(pairLine(byGroup, '线索', CROWDED_GROUP));
  return lines.join('\n');
}
export const signed = (v) => (v == null ? '缺' : `${v > 0 ? '+' : ''}${v}%`);
export const signedCount = (v) => (v > 0 ? `+${v}` : String(v));
export const cell = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');
/** 记分牌（Markdown） */
export function renderScoreboard(byGroup, rows, {day, checkedAt = null, calls = null, skipped = 0} = {}) {
  const L = [];
  // 登记数按组里的"登记"加（rows 只带着已经查过的品）
  const total = GROUPS.reduce((n, g) => n + (byGroup[g]?.registered ?? 0), 0);
  L.push(`# 选品记分牌（${day}）`, '');
  L.push(
    `观察名单里亚马逊的 ${total} 个品，按当初的身份分组：线索（过了初筛）、备胎（过了线但同类目已留更优的）、不碰（被规则摘出去的）、类目难进（过了初筛，但所在类目评论不多的品分不到量）。基线是各自清单那天的数；${checkedAt ? `最近一次复查 ${checkedAt}，${calls ?? '?'} 次详情调用。` : '这次没有重新取数，只用已有的快照。'}${skipped ? `另有 ${skipped} 个别的平台的品没算：复查现在只查亚马逊。` : ''}`,
    '',
  );
  L.push(compareLine(byGroup), '');
  L.push(
    '',
    '| 组 | 登记 | 满比较期 | 链接没了 | 月销多了 | 月销少了 | 月销差不多 | 月销变化中位 | 评论涨得快 | 降价一成以上 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  );
  for (const g of GROUPS) {
    const s = byGroup[g] ?? groupStats([]);
    L.push(
      `| ${g} | ${s.registered} | ${s.compared} | ${s.gone} | ${s.upPct == null ? '—' : `${s.upPct}%（${s.upInterval[0]}–${s.upInterval[1]}%）`} | ${s.downPct == null ? '—' : `${s.downPct}%`} | ${s.flat} | ${signed(s.medianSalesPct)} | ${s.reviewsFastPct == null ? '—' : `${s.reviewsFastPct}%`} | ${s.priceCut} |`,
    );
  }
  const fresh = GROUPS.reduce((n, g) => n + (byGroup[g]?.tooFresh ?? 0), 0);
  if (fresh) L.push('', `另有 ${fresh} 个品基线离现在不满 ${MIN_DAYS} 天，还没比（几天内的起伏是噪声）。`);
  L.push(
    '',
    '## 逐个品（满比较期的）',
    '',
    '| ASIN | 组 | 品 | 基线日 | 月销（基线 → 现在） | 评论（基线 → 现在） | 售价（基线 → 现在） | 读法 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const r of rows.filter((x) => x.d)) {
    const moves = [
      r.d.gone ? '链接没了' : salesMove(r.d),
      !r.d.gone && reviewsFast(r.base, r.d) ? '评论涨得快' : null,
      priceCut(r.d) ? '降价了' : null,
    ].filter(Boolean);
    L.push(
      `| ${r.base.asin} | ${r.base.group} | ${cell(String(r.base.title ?? '').slice(0, 40))} | ${r.base.baselineDay} | ${r.base.sales ?? '缺'} → ${r.d.gone ? '—' : (r.now.sales ?? '缺')}（${signed(r.d.salesPct)}，${r.d.days} 天） | ${r.base.reviews ?? '缺'} → ${r.d.gone ? '—' : (r.now.reviews ?? '缺')}（${r.d.reviewsAdded == null ? '?' : signedCount(r.d.reviewsAdded)}） | $${r.base.price ?? '缺'} → ${r.d.gone ? '—' : `$${r.now.price ?? '缺'}`}（${signed(r.d.pricePct)}） | ${moves.join('、')} |`,
    );
  }
  L.push(
    '',
    '## 口径',
    '',
    '- 月销、评论、售价都是 Sorftime 接口当时返回的值：基线来自清单（没重新取数），"现在"来自最近一次复查（每个品 1 次详情调用）。',
    `- "月销多了 / 少了" = 月销变动超过 ${SALES_MOVE_PCT}%；"评论涨得快" = 评论数新增超过基线的 ${REVIEWS_FAST_PCT}%（且不少于 ${REVIEWS_FAST_MIN} 条）；"降价了" = 售价降了 ${PRICE_CUT_PCT}% 以上。这几条都是我们自己的判断线。`,
    `- 基线离现在不满 ${MIN_DAYS} 天的不比。`,
    '- 比例后面的区间是 95% 置信区间：样本小的时候区间很宽，几个百分点的差别当不了结论。',
    '- 这张表回答的是"线索组后来是不是比不碰组、类目难进组走得更好"，不是"哪个品值得做"。',
  );
  return `${L.join('\n')}\n`;
}
/** 给每个观察对象配上最新的一次快照 → 逐组的数 + 逐个品的行。只算能复查的（亚马逊的）；别的平台的品数进 skipped */
export function scoreboard(watchlist, snapshots, {minDays = MIN_DAYS} = {}) {
  const latest = new Map();
  for (const s of Array.isArray(snapshots) ? snapshots : []) {
    // 调用失败的快照（网络抖、上限）不算数，接着用上一次查到的；接口答了但没给数（missing）才算"链接没了"
    if (!s?.asin || (s.ok === false && s.error && !s.missing)) continue;
    latest.set(String(s.asin), s);
  }
  const list = (Array.isArray(watchlist) ? watchlist : []).filter((base) => checkable(base));
  const rows = list.map((base) => ({base, now: latest.get(String(base.asin)) ?? null}));
  const byGroup = {};
  for (const g of GROUPS)
    byGroup[g] = groupStats(
      rows.filter((r) => r.base.group === g),
      {minDays},
    );
  return {
    byGroup,
    rows: rows.filter((r) => r.now).map((r) => ({...r, d: diffItem(r.base, r.now)})),
    skipped: (Array.isArray(watchlist) ? watchlist.length : 0) - list.length,
  };
}
/** yyyy-mm-dd 加 / 减 n 天 → yyyy-mm-dd（按 UTC 日历日算，纯日期算术，不带时刻） */
export function addDays(day, n) {
  const t = Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}
/**
 * 观察名单现状 + 到没到复查时候（纯函数，2026-12-08）：不发请求、不读文件——文件由调用方读好传进来，
 * 读坏了算调用方那一步没成，这里不吞。给心跳的"记分牌"节用，也方便单独测。
 * 口径（和 track-picks --check 的过滤保持一致，提醒里的预估才对得上真跑要花的调用）：
 *   · 能复查 = checkable（亚马逊的品）；
 *   · 满 minDays 天可复查 = 基线在"今天往前数第 minDays 天"及以前（--check --before=<那天> 查的就是这批）；
 *   · 该复查 = 有满比较期的品，且最近一次复查距今不满 interval 天、或从没查过。
 * 最近一次复查只认"查成了"的快照（接口答了或确认链接没了）：全是调用失败的复查不算数，别拿它当"刚查过"。
 */
export function watchlistStatus(
  watchlist,
  snapshots,
  {today, minDays = MIN_DAYS, interval = RECHECK_INTERVAL_DAYS} = {},
) {
  const items = Array.isArray(watchlist) ? watchlist : [];
  const snaps = Array.isArray(snapshots) ? snapshots : [];
  const byGroup = {};
  const byPlatform = {};
  let earliestBase = null;
  let latestBase = null;
  for (const it of items) {
    const g = String(it?.group ?? '未知');
    byGroup[g] = (byGroup[g] ?? 0) + 1;
    const key = it?.platform ? String(it.platform) : '没记';
    byPlatform[key] = (byPlatform[key] ?? 0) + 1;
    const d = it?.baselineDay ? String(it.baselineDay).slice(0, 10) : null;
    if (d) {
      if (!earliestBase || d < earliestBase) earliestBase = d;
      if (!latestBase || d > latestBase) latestBase = d;
    }
  }
  const before = addDays(today, -minDays);
  const checkableItems = items.filter((it) => checkable(it));
  // 和 track-picks --check --before 一致：基线缺失按最老算（真跑也会查它），免得预估和实际调用对不上
  const ready = checkableItems.filter((it) => String(it?.baselineDay ?? '') <= before);
  const checkableDays = checkableItems
    .map((it) => (it?.baselineDay ? String(it.baselineDay).slice(0, 10) : null))
    .filter(Boolean)
    .sort();
  const answered = snaps
    .filter((s) => s?.at && (s.ok === true || s.missing === true))
    .map((s) => String(s.at).slice(0, 10))
    .sort();
  const lastCheckDay = answered.length ? answered[answered.length - 1] : null;
  const todayMs = Date.parse(`${String(today).slice(0, 10)}T00:00:00Z`);
  const daysSinceCheck =
    lastCheckDay && Number.isFinite(todayMs)
      ? Math.round((todayMs - Date.parse(`${lastCheckDay}T00:00:00Z`)) / 86400000)
      : null;
  const due = ready.length > 0 && (lastCheckDay === null || (daysSinceCheck != null && daysSinceCheck >= interval));
  return {
    total: items.length,
    byGroup,
    byPlatform,
    earliestBase,
    latestBase,
    checkableCount: checkableItems.length,
    readyCount: ready.length,
    // 最早满比较期是哪天（按能复查的品算）：还不到时候时，提醒里告诉人"哪天能开始查"
    earliestReadyDay: checkableDays.length ? addDays(checkableDays[0], minDays) : null,
    lastCheckDay,
    daysSinceCheck,
    interval,
    due,
    // 有得查但刚查过时，哪天又轮到查（lastCheckDay + 间隔）
    nextCheckDay: ready.length > 0 && !due && lastCheckDay ? addDays(lastCheckDay, interval) : null,
  };
}
export const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export const readJsonl = (file) => {
  try {
    return parseJsonlText(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
};
