// rules-picks.mjs — 提醒标签、排序、打散、首选与详情可救性判断（2026-12-18 由 rules.mjs 拆出，F-008）。
import {NARROW, isMissing, round} from './rules-data.mjs';
import {AD_HEAVY_HINT, FEE_HEAVY_HINT, PREMIUM_HINT} from './rules-history.mjs';
import {lowReviewHighSales} from './product-rules.mjs';

/** 行上带了几条"只提醒"的标签（大词广告打不动 / 履约费偏贵 / 比同类贵）：排详情先后、同类目留哪个、清单排序都用它把带标签的排在同样齐的品后面 */
export function caveatCountOf(x) {
  return (x?.adHeavy ? 1 : 0) + (x?.feeHeavy ? 1 : 0) + (x?.premium ? 1 : 0);
}

/** 行上带的"只提醒"标签各是哪一句（见上面三个 HINT）：日志、报告、一页结论共用，别各写各的 */
export function caveatHintsOf(x) {
  return [
    x?.adHeavy ? AD_HEAVY_HINT : null,
    x?.feeHeavy ? FEE_HEAVY_HINT : null,
    x?.premium ? PREMIUM_HINT : null,
  ].filter(Boolean);
}

/** 可做分的排序值：低评高销、广告费占比低、月销够、评论少、评分高；只看同一套判据，不跨类目比 */
export function viabilityScore(row, {adShare = null, narrow = NARROW.product, rankKnown = true} = {}) {
  let s = 0;
  const hidden = lowReviewHighSales(row, {requireRank: narrow.requireRank !== false && rankKnown});
  if (hidden.pass === true) s += 30;
  if (!isMissing(adShare)) s += (1 - Math.min(Math.max(adShare, 0), 1)) * 20;
  // 隐赚榜的品已经过指数口径（评论少、未进 Top100、综合销量/增长），同等条件下优先于只在月销榜上的品
  if ((row.sources ?? []).includes('index')) s += 10;
  if (!isMissing(row.reviewCount)) s += Math.max(0, 20 - Math.min(row.reviewCount, 500) / 25);
  if (!isMissing(row.salesMonthly)) s += Math.min(row.salesMonthly / 100, 30) * 0.5;
  if (!isMissing(row.star)) s += row.star * 2;
  return round(s);
}

/**
 * 排序：先看判定（可做→待核→不做），同一档里没做过的在前，再按可做分。
 * 为什么判定在前：往轮选过的好品，仍然比没选过的老品/配件更值得看；
 * "每轮不重样"靠同档内换人实现，不能为了新鲜把质量降下去。
 */
export function orderViable(a, b) {
  const seen = (x) => (x.row?.seenBefore ? 1 : 0);
  const rank = (v) => (v === '可做' ? 0 : v === '待核' ? 1 : 2);
  const pend = (x) => (Array.isArray(x?.pending) ? x.pending.length : 0);
  return (
    rank(a.verdict) - rank(b.verdict) ||
    pend(a) - pend(b) ||
    seen(a) - seen(b) ||
    (b.score ?? 0) - (a.score ?? 0) ||
    (a.row?.rank ?? 0) - (b.row?.rank ?? 0)
  );
}

/**
 * 跨细分类目轮询打散（2026-12-02）：同判定档（可做 / 待核）内，
 * 每个细分类目轮流出第 1 名、再出第 2 名……避免报告前 4 个全挤在同一个类目里（如全屏挂钩）。
 * @param {Array<{verdict?:string, market?:string, nodeId?:string}>} rows 已按优先级排好的行
 */
/**
 * 跨细分类目轮询打散：同一档里你一个我一个，避免一屏全挤在同一类目。
 * blockKey（2026-12-02）：给了就只在"同档"内打散（档位顺序 = 传进来时的顺序，由 compareForPick 排好），
 * 档与档之间不穿插——否则"待核 2 项"的会排到"待核 1 项"的前面，先后就没意义了。
 */
export function interleaveByMarket(rows = [], {blockKey = null} = {}) {
  const verdicts = ['可做', '擦线', '待核', '不做'];
  const out = [];
  const seen = new Set();
  const interleaveGroup = (group) => {
    if (group.length <= 1) return group;
    const buckets = new Map();
    for (const r of group) {
      const key = String(r.nodeId || r.market || '_none');
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(r);
    }
    const lists = [...buckets.values()];
    const res = [];
    for (let turn = 0; ; turn += 1) {
      let added = false;
      for (const list of lists) {
        if (turn < list.length) {
          res.push(list[turn]);
          added = true;
        }
      }
      if (!added) break;
    }
    return res;
  };
  if (typeof blockKey === 'function') {
    const blocks = new Map();
    for (const r of rows) {
      const k = String(blockKey(r));
      if (!blocks.has(k)) blocks.set(k, []);
      blocks.get(k).push(r);
    }
    for (const group of blocks.values()) out.push(...interleaveGroup(group));
    return out;
  }
  for (const v of verdicts) {
    const group = rows.filter((r) => r?.verdict === v);
    for (const r of interleaveGroup(group)) {
      out.push(r);
      seen.add(r);
    }
  }
  for (const r of rows) if (!seen.has(r)) out.push(r);
  return out;
}

/**
 * 积分少的人只要一个：程序替他定"先看哪一个"（2026-12-02 用户指出：并列的清单让人选择困难）。
 *
 * 这不是按"谁会卖得好"排——蓝海分、隐赚名次都没验证过（见 docs/选品方法论-固化.md「定案」节）——
 * 是按"谁现在就能下结论"排，每一步都说得出口：
 *   ① 判定：可做 > 待核 > 擦线
 *   ①' 双闸挂了的往后放（2026-12-10 加，用户定调）：同一判定档里，"大词广告费占售价超线"或"专利命中密集"
 *      任一条挂，就沉到后面。由头：那天四个候选全灭——两个死在广告（一件广告 $21.43 占售价 65%）、
 *      两个死在专利；钱都花在"算完账才发现做不了"上。两个信号都比深挖便宜，应该先看。
 *      具体阈值在调用方（--ad-share-max / --patent-dense-max），这里只认 gateFail 标记。
 *   ② 待核项越少越靠前（每一项待核都要再花调用或人工去补，积分少的人补不起）
 *   ③ 售价 / 重量 / 履约费三样都采到的靠前（缺一样就算不了账）
 *   ④ 不带"只提醒"标签的靠前（2026-12-04：大词广告打不动 / 配送费偏贵 / 比同类贵都只贴提醒，但同样齐的品里不用靠长尾/自然流、不用先核高价的先看）
 *   ⑤ 往轮没选过的靠前
 *   ⑥ 以上全一样才看分数：分数没验证过，只当最后一道，不用来分强弱
 */
const pickTierOf = (v) => (v === '可做' ? 0 : v === '待核' ? 1 : 2);
/** 待核项：显式 pending + unknown（没采到的关键数据） */
const pendingCountOf = (x) =>
  (Array.isArray(x?.pending) ? x.pending.length : 0) + (Array.isArray(x?.unknown) ? x.unknown.length : 0);
/** 算账要用的三样：售价、重量、履约费，缺几样 */
const missingFactsOf = (x) =>
  [x?.price ?? x?.row?.price, x?.weightKg ?? x?.row?.weightKg, x?.fulfillmentFee ?? x?.row?.fulfillmentFee].filter(
    (v) => isMissing(v) || v === '',
  ).length;

/** 双闸（2026-12-10）：广告费占售价超线（adHeavy）或专利命中密集（patentDense），任一挂就不该先花积分深挖 */
export const gateFailOf = (x) => (x?.adHeavy === true || x?.patentDense === true ? 1 : 0);

export function compareForPick(a, b) {
  return (
    pickTierOf(a?.verdict) - pickTierOf(b?.verdict) ||
    gateFailOf(a) - gateFailOf(b) ||
    pendingCountOf(a) - pendingCountOf(b) ||
    missingFactsOf(a) - missingFactsOf(b) ||
    caveatCountOf(a) - caveatCountOf(b) ||
    (a?.seenBefore ? 1 : 0) - (b?.seenBefore ? 1 : 0) ||
    (b?.score ?? 0) - (a?.score ?? 0)
  );
}

/** "同档"的档位键：同判定、同双闸结果、同样多待核项、同样齐的数据、同样带几条提醒。同档内才按类目打散 */
export const pickBlockKey = (x) =>
  `${pickTierOf(x?.verdict)}|${gateFailOf(x)}|${pendingCountOf(x)}|${missingFactsOf(x)}|${caveatCountOf(x)}`;

/**
 * 定一个"先看的"，其余当备胎。每行配一句为什么排这儿，报告照抄，不让卖家自己猜。
 * @param {object[]} list 候选清单（picklist 行）
 * @returns {{first:object|null, firstWhy:string|null, rest:{id:string,title:string,verdict:string,why:string}[], tied:number, rule:string}}
 */
export function pickFirst(list = [], {deepRan = false, partial = false} = {}) {
  const order = [...(list ?? [])].filter((x) => x && x.verdict !== '不做').sort(compareForPick);
  // 双闸结果写进每行"为什么排这儿"（2026-12-10）：广告费和专利数都在报告里说清，
  // 不然读者会以为先后是按分数排的
  const patentOf = (x) => {
    const t = Number(x?.patentScreen?.total);
    const bits = [];
    if (Number.isFinite(t) && t > 0) bits.push(`专利库词面命中 ${t} 件${x?.patentDense ? '（超线＝专利密集）' : ''}`);
    if (x?.adHeavy) {
      const share = Number(x?.adShare);
      bits.push(
        `大词广告费占售价 ${Number.isFinite(share) ? `${Math.round(share * 100)}%` : '超线'}${Number.isFinite(share) ? '（超线）' : ''}`,
      );
    }
    return bits.length ? `；${bits.join('；')}${gateFailOf(x) ? '——双闸没过，排后面' : ''}` : '';
  };
  const whyOf = (x) => {
    const items = [...(x?.pending ?? []), ...(x?.unknown ?? [])];
    if (x?.verdict === '可做') {
      if (items.length) return `可做，但还有 ${items.length} 项没核：${items.join('；')}${patentOf(x)}`;
      return deepRan
        ? `可做，没有待核项，成本与走势已核清${patentOf(x)}`
        : `可做，没有待核项（仅过初筛，尚未核成本、外观专利和全年走势，优先拿它做深挖）${patentOf(x)}`;
    }
    return `${x?.verdict ?? '待核'}，差 ${items.length} 项：${items.length ? items.join('；') : '见候选池'}${patentOf(x)}`;
  };
  const first = order[0] ?? null;
  const firstWhy = first ? whyOf(first) : null;
  const rest = order.slice(1).map((x) => ({id: x.id, title: x.title, verdict: x.verdict, why: whyOf(x)}));
  const missingWeightCount = order.slice(1).filter((x) => (x?.pending ?? []).some((p) => /重量没采到/.test(p))).length;
  const partialNote = partial
    ? `本轮撞调用上限未跑完${missingWeightCount ? `（备胎里还有 ${missingWeightCount} 个因缺重量落入待核）` : ''}，头名只代表“已采齐字段里的优先深挖对象”，不代表全池最优`
    : null;
  return {
    first,
    firstWhy,
    rest,
    // 和第一名证据一样齐的个数：有就说明先后只是按类目打散，不分强弱
    tied: rest.filter((x) => pickBlockKey(order.find((o) => o.id === x.id)) === pickBlockKey(first)).length,
    deepRan: Boolean(deepRan),
    partial: Boolean(partial),
    partialNote,
    rule: '按"谁优先值得花积分深挖"排：可做 > 待核 > 擦线；待核项少的在前；售价、重量、履约费都采到的在前。不是"谁会卖得好"的排名（卖得好不好没验证过）',
  };
}

/** 查了单品详情（重量 / 履约费）就有机会变可做的待核原因 */
const DETAIL_FIXABLE = [
  /重量没采到/,
  /履约费没采到/,
  /售价 .* 是(?:类目均价|榜内中位价) .* 的 [\d.]+ 倍：先核靠什么卖高价/,
];
/** 月销没采到：只有详情真能带回月销的平台（caps.detailSalesMonthly）才算详情能救（2026-12-08，Temu 畅销榜月销哨兵） */
const MONTHLY_MISSING_RE = /月销没采到/;
const pendingFixable = (p, o = {}) =>
  DETAIL_FIXABLE.some((re) => re.test(String(p))) || (o.salesRefill === true && MONTHLY_MISSING_RE.test(String(p)));

/**
 * 这一行的"待核"，查了详情有没有机会变"可做"（2026-12-04）。
 * 待核原因里有详情解决不了的——专车专用件、红海类目、上架不到两个月、广告费算不出、靠名字猜的类目、本地模型判成配件——
 * 查了详情也还是待核，这种不该花详情调用。真跑里汽车中控收纳类目 9 次详情全打在"专车专用"的品上，一个可做没出。
 * 详情能救的只有：重量没采到、履约费没采到、高售价要等履约费到了才能算白牌退路；
 * "月销没采到"要 o.salesRefill 开着才算能救——详情带不回月销的平台（亚马逊等）查了也补不上。
 * @param {object} x evaluate() 的一行（带 pending）；没有待核原因的（本来就是可做）回 false
 * @param {{salesRefill?: boolean}} [o] 这个平台的详情能不能带回月销（caps.detailSalesMonthly）
 */
export function detailCanFix(x, o = {}) {
  const pending = Array.isArray(x?.pending) ? x.pending : [];
  return pending.length > 0 && pending.every((p) => pendingFixable(p, o));
}

/**
 * 这一行的"待核"里有没有详情解决不了的原因（见 detailCanFix）。
 * 没有待核原因的（本来就是可做、或者老数据没带 pending）不算解决不了——排详情先后、挑详情对象用这个。
 */
export function detailUnfixable(x, o = {}) {
  const pending = Array.isArray(x?.pending) ? x.pending : [];
  return pending.some((p) => !pendingFixable(p, o));
}
