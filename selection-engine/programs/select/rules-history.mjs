// rules-history.mjs — 规则/排除指纹、提示语、类目战绩排序与合并（2026-12-18 由 rules.mjs 拆出，F-008）。
import {createHash} from 'node:crypto';
import {round} from './rules-data.mjs';

/**
 * 类目"排除"记忆的规则指纹（2026-12-02）。
 *
 * 往轮排除的类目默认 7 天不再看（省调用）。但"排除"是某一套规则下的结论：规则一改，旧结论就不该继续压着类目。
 * 2026-12-02 真跑踩到的：退货率上限被当成 0%，5 个类目全记成"排除：退货率高"，下一次跑它们全被锁 7 天，只剩 1 个类目可看。
 * 现在：排除时记下当时的规则指纹；指纹不同（规则改了 / 参数改了 / 旧记录没指纹）就重新看。
 *
 * 改了任何会让"类目被排除"的规则（黑名单、退货率线、广告闸、趋势闸、中国卖家线……）就把版本号 +1。
 */
export const EXCLUSION_RULES_VERSION = 4;

/** 把对象整理成"键顺序无关"的稳定形状：去掉空值、键排序，内容相同就得同一个哈希 */
const stableParts = (v) =>
  Array.isArray(v)
    ? v.map(stableParts)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v)
            .filter((k) => v[k] !== undefined && v[k] !== null && v[k] !== '')
            .sort()
            .map((k) => [k, stableParts(v[k])]),
        )
      : v;

/** 规则指纹：把影响"类目排除"的规则与参数做成短哈希。键顺序无关，只跟内容有关。 */
export function exclusionSig(parts = {}) {
  return createHash('sha1')
    .update(`${EXCLUSION_RULES_VERSION}|${JSON.stringify(stableParts(parts))}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * 品级规则版本：改了"可做 / 待核 / 不做"的口径（哪条线当硬线、哪条只提醒）就 +1。
 * 它只进"刚扫过又没出货"的指纹（流程里的 scanSig），不进类目排除的指纹（exclusionSig）——
 * "0 可做"是某一套品级规则下的结论，规则换了就得重新看；而"自营垄断 / 红海"这类排除跟品级规则无关，不该跟着失忆重扫。
 * 2026-12-04 晚踩过：三条线改成只提醒以后没动这个版本，上一轮 0 出货的类目全被当成"刚扫过"跳掉，验证轮等于白跑。
 *   1 = 2026-12-04 下午以前   2 = 12-04 大词广告费改成只提醒   3 = 12-04 晚 履约费占比、比均价贵、名字猜类目改成只提醒
 *   4 = 12-06 加中国卖家禁忌闸（枪械弹药 / 涉枪周边 / 防身警械 / 烟具电子烟 / 成人用品 / 二手翻新回收）+ 修正 18 处复数写错的正则
 */
export const PRODUCT_RULES_VERSION = 4;

/** 类目状态：首批详情全部超重/履约费超线（实物形态偏大）。排除记忆对它单独记指纹，见 exclusionFormSig */
export const HEAVY_FORM_STATUS = '排除：首批详情全部超重';

/**
 * 类目状态：主词广告费高到价格带内没有品付得起。2026-12-04 用户定调后默认不再按它排除类目（只贴提醒），
 * 只有显式 adShareSoft: false 才会记这个状态。以前按老规则记下的，默认不再压着类目（见 rankMarkets）
 */
export const AD_EXCLUDE_STATUS = '排除：广告费过高';

/** 主词广告费占售价超线时贴的提醒：只是提醒，不改判定。品级 notes、报告、日志共用这一句，别各写各的 */
export const AD_HEAVY_HINT = '大词广告打不动，要靠长尾词或自然流';
/** 履约费占售价超线时贴的提醒（同上，只是提醒） */
export const FEE_HEAVY_HINT = '配送费占售价偏高，算账时留意';
/** 售价高过类目正常价一截时贴的提醒（同上，只是提醒） */
export const PREMIUM_HINT = '比同类贵，先看它凭什么卖这个价';

/**
 * 形态类排除的规则版本：只有"整批超重"这条判定本身改了（比如换了一种挑"标题最轻的候选"的办法）才 +1。
 * 调退货率线、广告闸、趋势闸这类规则不用动它——那些不影响"这个类目的货是不是偏大"。
 */
export const FORM_EXCLUSION_VERSION = 1;

/**
 * 形态类排除的指纹（2026-12-03 夜）：只含决定"整批超重"的几条线（重量上限、履约费占比上限、平台）。
 *
 * "整批超重"是实物形态的事实，跟退货率线、广告闸、中国卖家线这些规则没关系。以前它跟别的排除共用一张规则指纹，
 * 调参期间指纹一变就整批失忆：2026-12-03 一晚指纹变了 9 次，同一批超重类目被重复扫了 92 次（260 次详情调用）。
 * 现在两类各记各的：规则怎么调，已知偏重的类目照旧跳过；重量线或履约费线动了才重新看。
 */
export function exclusionFormSig(parts = {}) {
  return createHash('sha1')
    .update(`form:${FORM_EXCLUSION_VERSION}|${JSON.stringify(stableParts(parts))}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * 选哪几个细分类目进入验证。看的是"类目战绩"，不是"挖没挖过"：
 *   weight = 蓝海分 + 往轮可做数×2（最多 +30） − 往轮已出数×1.5（最多 −25）
 * 另外，往轮判定"排除"的类目在 excludeDays（默认 7 天）内直接跳过，不再花两次调用去验证——
 * 但只跳过"同一套规则"判出来的排除（ruleSig 相同）。不传 ruleSig 时沿用老行为：不管规则一不一样都跳。
 * 形态类排除（整批超重，2026-12-03 夜）另看 formSig：重量线/履约费线没变就继续跳过，不管规则指纹怎么变。不传 formSig 时只认 ruleSig。
 *
 * 轮换规则：
 *   - 只按蓝海分排：天天打同几个类目，台账里的新品很快被挖空（5 轮 83 条挤在 6 个类目）；
 *   - 只按"没挖过"扣分：把唯一稳定出品的 Shower Caddies 扣到 25 分，换上来 6 个被广告闸毙掉的类目，
 *     整轮 0 个可做品。轮换必须奖励"真的出得到品"，不是奖励"没看过"。
 *
 * tierOf（2026-12-03）：可选的分层函数，返回 0/1/…（数字小的先）。盲扫传"类目是不是轻小日用品形态"，
 * 让 Drawer Organizers / Scratching Pads 排在 Modeling Compounds / Cricket 前面——同一层里仍按蓝海分与往轮战绩排，
 * 蓝海分本身一个数字都不改。不传时是老行为。
 *
 * flopSkipDays / preset（2026-12-04）：刚扫过又没出货的类目，这么多天内不重复扫。跨类目盲扫里整类超重、
 * 或者待核原因详情救不了的类目，每个要花 5–13 次调用才排除；缓存冷了（换了一天）再扫一遍又是这笔钱。
 * 只跳"完整扫完、0 可做"的：被调用上限截断的、数据没取到的（status 未取到）不跳；被排除的走各自的排除记忆。
 * 记录带预设标记的，只在同一预设下跳（别的预设放得开的类目，这边不替它跳）。默认 0 = 不跳，老行为。
 *
 * boostOf（2026-12-04）：可选的加分函数，返回值直接加在排序权重上（只排先后，不改判定）。隐赚路线用它让"手里能判的货多"的类目
 * 排在同一层的前面：货多的类目一个详情就出货的比例高，货少的翻几页也常常白翻。不传时是老行为。
 *
 * adExcludeHard / ruleSig 对"广告费过高"的排除（2026-12-04）：这条线默认只贴提醒、不排除类目，所以老规则记下的
 * "排除：广告费过高"默认不算数，类目重新进池子；只有 adExcludeHard=true（显式 adShareSoft: false）才照旧跳过。
 * 别的排除（自营垄断 / 红海 / 退货率高…）不受影响，照旧按规则指纹走，不为这一条把整套排除记忆放出来重扫。
 */
export function rankMarkets(
  list,
  {
    take = 8,
    history = {},
    day = null,
    excludeDays = 7,
    ruleSig = null,
    formSig = null,
    tierOf = null,
    flopSkipDays = 0,
    preset = null,
    boostOf = null,
    adExcludeHard = false,
    scanSig = null,
    freshFirst = false,
  } = {},
) {
  const short = (list ?? []).slice(0, Math.max(take * 3, take));
  const fresh = short.filter((x) => {
    const h = history[String(x.rec?.id ?? '')];
    // "刚扫过又没出货"认 scanSig（含品级规则版本）；没给就退回 ruleSig（老调用方）
    if (flopSkipDays > 0 && isRecentFlop(h, {day, days: flopSkipDays, preset, ruleSig: scanSig ?? ruleSig}))
      return false;
    if (!h?.excludedDay || !day) return true;
    const ageDays = (Date.parse(day) - Date.parse(h.excludedDay)) / 86400000;
    if (ageDays >= 0 && ageDays <= excludeDays) {
      if (h.status === AD_EXCLUDE_STATUS && !adExcludeHard) return true;
      // 形态类排除只认形态指纹（重量线/履约费线）：规则指纹怎么变都不放出来，形态线变了才重新看。
      // 不能让它同时受规则指纹管——只改重量线时规则指纹不变，旧的"超重"会一直挡着，等于重量线改了不生效
      if (h.status === HEAVY_FORM_STATUS && formSig !== null) return h.excludedFormSig !== formSig;
      // 规则指纹不同（或旧记录没指纹）：这条排除是别的规则判的，不算数，重新看
      return !(ruleSig === null || h.excludedSig === ruleSig);
    }
    return true;
  });
  return fresh
    .map((x) => {
      const h = history[String(x.rec?.id ?? '')] ?? {};
      // 出过可做的类目排到没查过的前面（2026-12-04）。台账复盘（复现，数字现算：
      // node selection-engine/audit/yield-by-history.mjs）：以前出过可做的类目再扫，出货率明显高于从没查过的；
      // 查过多次却一个可做都没出的，再扫一次几乎一个都不出货。以前每个可做只加 2 分，还被"已出待核数"倒扣最多 25 分，
      // 结果老出货类目全排在没查过的后面（2026-12-04 真跑：先扫的 11 个类目全是没查过的）。只排先后，不改判定
      const bonus = Math.min(30, (h.viable ?? 0) * 10);
      // "已出很多待核"的倒扣只留给从没出过可做的类目；出过可做的不扣——那不是掏空，是验证过能出货
      const penalty = (h.viable ?? 0) > 0 ? 0 : Math.min(25, (h.picked ?? 0) * 1.5);
      // 往轮空手而归（2026-12-03）：两周内查过、出了 4 个以上待核却 0 个可做 = 这套判据下这类目出货率很低（公告板、水槽下收纳
      // 各 7 条详情全超重），再排到没查过的类目前面就是白烧调用。只降排序（−10，自定线），不排除、不改判定
      const ageDays = h.day && day ? (Date.parse(day) - Date.parse(h.day)) / 86400000 : null;
      const flopPenalty =
        ageDays !== null && ageDays >= 0 && ageDays <= 14 && (h.viable ?? 0) === 0 && (h.picked ?? 0) >= 4 ? 10 : 0;
      return {
        ...x,
        tier: typeof tierOf === 'function' ? Number(tierOf(x.rec)) || 0 : 0,
        priorPicks: h.picked ?? 0,
        priorViable: h.viable ?? 0,
        // --fresh-first 的排位（开了才参与排序，而且排在形态层前面——要的是新品）：没扫过的 0 → 扫过但没出过可做的 1 → 出过可做的 2
        seenRank: (h.viable ?? 0) > 0 ? 2 : (Number(h.picked) || 0) > 0 || h.day ? 1 : 0,
        weight: round(
          (x.score?.total ?? 0) +
            bonus -
            penalty -
            flopPenalty +
            (typeof boostOf === 'function' ? Number(boostOf(x)) || 0 : 0),
        ),
      };
    })
    .sort(
      (a, b) =>
        (freshFirst ? (a.seenRank ?? 0) - (b.seenRank ?? 0) : 0) ||
        (a.tier ?? 0) - (b.tier ?? 0) ||
        b.weight - a.weight,
    )
    .slice(0, take);
}

/**
 * 这条战绩是不是"刚扫过又没出货"（2026-12-04，配合 rankMarkets 的 flopSkipDays）。
 * 认的是"完整扫完、0 可做"：查过至少 2 个详情、或者判过至少 8 行；被调用上限截断的、数据没取到的（status 未取到）不算，
 * 被排除的走各自的排除记忆。记录带预设标记的，只在同一预设下算（别的预设放得开的类目，这边不替它跳）。
 * 规则指纹（2026-12-04）："0 可做"是某一套品级规则下的结论，规则换了就得重新看。传了 ruleSig 时，记录带的指纹和这轮不一样、
 * 或者老记录没带指纹的，都不算"刚扫过又没出货"；不传时是老行为（只看天数和预设）。
 * @param {object} h 战绩表里的一条
 * @param {{day?: string|null, days?: number, preset?: string|null, ruleSig?: string|null}} o day = 这一轮的日期；days = 几天内算"刚扫过"
 */
export function isRecentFlop(h, {day = null, days = 0, preset = null, ruleSig = null} = {}) {
  if (!h || days <= 0 || !h.day || !day || (h.viable ?? 0) !== 0) return false;
  const status = String(h.status ?? '');
  if (status.startsWith('排除') || status === '未取到') return false;
  if (h.preset && preset && h.preset !== preset) return false;
  if (ruleSig !== null && h.scannedSig !== ruleSig) return false;
  if (Number(h.probed ?? 0) < 2 && Number(h.judged ?? 0) < 8) return false;
  const age = (Date.parse(day) - Date.parse(h.day)) / 86400000;
  return age >= 0 && age <= days;
}

/**
 * 合并类目战绩：每个节点记 可做数 / 已出数 / 最近状态 / 被排除的日期 / 排除时的规则指纹。
 * 这是下一轮挑类目的依据，也是"某个类目为什么被跳过"的审计线索。
 * @param {object} prev 上一轮的历史
 * @param {object[]} records 本轮每个类目一行
 * @param {{day:string, ruleSig?:string|null, formSig?:string|null}} [opts] ruleSig = 本轮的规则指纹（exclusionSig），排除时一起记下；
 *   formSig = 本轮的形态指纹（exclusionFormSig），"整批超重"的排除单独记这一份
 */
export function mergeMarketHistory(prev, records, {day, ruleSig = null, formSig = null, scanSig = null} = {}) {
  const out = {...(prev ?? {})};
  for (const r of records ?? []) {
    const key = String(r.nodeId);
    if (!key) continue;
    const old = out[key] ?? {};
    const status = String(r.status ?? '');
    const excluded = status.startsWith('排除');
    const formExcluded = excluded && status === HEAVY_FORM_STATUS;
    // 重新查过、没被排除、还出了品：上一次的排除结论已经被这一轮推翻，整条排除记忆清掉。
    // 不清的话它会被旧指纹挡到 7 天到期——刚出过货的类目下一轮反而进不来
    const cleared = !excluded && (r.picked ?? 0) > 0 && old.excludedDay != null;
    out[key] = {
      name: r.name ?? old.name ?? null,
      day,
      status: r.status ?? old.status ?? null,
      viable: r.viable ?? old.viable ?? 0,
      picked: (old.picked ?? 0) + (r.picked ?? 0),
      runs: (old.runs ?? 0) + 1,
      // 月销榜在这个类目里有多少页：下一轮在整段里轮换起页，不再永远读前 3 页
      salesPages: r.salesPages ?? old.salesPages ?? null,
      excludedReason: excluded ? (r.reason ?? r.status) : null,
      excludedDay: excluded ? day : cleared ? null : (old.excludedDay ?? null),
      excludedSig: excluded ? (ruleSig ?? null) : cleared ? null : (old.excludedSig ?? null),
      excludedFormSig: formExcluded ? (formSig ?? null) : cleared ? null : (old.excludedFormSig ?? null),
      // 这一轮是哪个预设、哪个平台站点扫的（2026-12-04）：老出货类目回锅只在同一预设、同一站点下挑。
      // 战绩表是跨预设累计的，别的预设放得开的类目，这个预设未必放得开
      preset: r.preset ?? old.preset ?? null,
      platform: r.platform ?? old.platform ?? null,
      site: r.site ?? old.site ?? null,
      // 这一轮查了几个详情、判了几行（2026-12-04）："刚扫过又没出货"的类目几天内不重复扫，靠这两个数认"完整扫过"
      probed: r.probed ?? old.probed ?? 0,
      judged: r.judged ?? old.judged ?? 0,
      // 这一轮是按哪套规则扫的（2026-12-04）：scanSig 含品级规则版本；"0 可做"只在同一套规则下才记成"刚扫过又没出货"
      scannedSig: scanSig ?? ruleSig ?? old.scannedSig ?? null,
    };
  }
  return out;
}
