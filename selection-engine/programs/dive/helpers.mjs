// programs/dive/helpers.mjs — 单品深挖的纯计算小工具与成本行（从 dive/flow.mjs 拆出，行为不变）
import {platformFeeProfile} from '../../economics/platform-fees.mjs';

/** 从 joinSupply 的单件经济里抽成本行（金额口径，不再用售价×费率重算） */
export function linesFromEconomics(econ) {
  if (!econ?.values) return null;
  const v = econ.values;
  const i = econ.inputs ?? {};
  const line = (usd, field) =>
    usd === null || usd === undefined
      ? null
      : {usd, source: i[field]?.source ?? 'derived', basis: i[field]?.basis ?? econ.outputs?.[field]?.formula ?? null};
  // 单件模型的 returnCost 只含"处理 + 不可再售"，退款收入是在 netRevenue 里扣的；
  // 档案从售价起算，所以退货预提要把退款收入一起加回来，否则毛利会虚高一个退货率。
  const price = i.price?.value;
  const returnRatePct = i.returnRate?.value;
  const returnsUsd =
    v.returnCost == null
      ? null
      : price != null && returnRatePct != null
        ? price * (returnRatePct / 100) + v.returnCost
        : v.returnCost;
  return {
    goods: line(v.cogsInPriceCurrency, 'cogs'),
    duty: line(v.dutyCost, 'duty'),
    freight: line(v.freightCost, 'freight'),
    referral: v.referralFee == null ? null : {...line(v.referralFee, 'referralPct'), pct: i.referralPct?.value ?? null},
    fulfillment: line(v.fulfillmentFee, 'fulfillment'),
    affiliate: v.extraVariableFee
      ? {...line(v.extraVariableFee, 'extraVariablePct'), pct: i.extraVariablePct?.value ?? null}
      : null,
    returns:
      returnsUsd === null
        ? null
        : {
            usd: returnsUsd,
            source: 'derived',
            basis: `退款收入 ${price}×${returnRatePct}% + 退货处理/不可再售 $${v.returnCost}（模型口径）`,
          },
  };
}

/** 成本行里 source=config 的项单独列出来（报告里要标"假设"） */
export function assumedLines(lines) {
  return Object.entries(lines ?? {})
    .filter(([, l]) => l && l.source === 'config')
    .map(([key, l]) => ({key, usd: l.usd ?? null, basis: l.basis ?? null}));
}

export const num = (v) => {
  // Number(null)=0、Number('')=0——不先判空会把"没给"算成 0
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * 手工成本行（非 1688 链路：TikTok/Shopee/Walmart/Temu，或亚马逊用 --no-supply）。
 * 命令行手工给的优先；没给的用 platform-fees 的费率档并如实标来源（config = 我们的假设，未核实）。
 * @param {object} p
 * @param {string} p.platform
 * @param {string} p.site
 * @param {object} p.product 商品记录（取售价）
 * @param {object} [p.overrides] {cogsUsd, dutyUsd, freightUsd, fulfillmentUsd, returnsUsd, referralPct, affiliatePct, category, promoXtra, mall, mode, date}
 * @param {number|null} [p.weightKg] [p.dimsCm]
 */
export function manualCostLines({
  platform,
  site = 'US',
  product = {},
  overrides = {},
  weightKg = null,
  dimsCm = null,
} = {}) {
  const o = overrides ?? {};
  const price = num(product?.price);
  const lines = {};
  const given = (key, label) =>
    num(o[key]) === null ? null : {usd: num(o[key]), source: 'config', basis: `调用方手工给（--${label}），非平台实测`};
  const goods = given('cogsUsd', 'cogs-usd');
  const duty = given('dutyUsd', 'duty-usd');
  const freight = given('freightUsd', 'freight-usd');
  const returns = given('returnsUsd', 'returns-usd');
  if (goods) lines.goods = goods;
  if (duty) lines.duty = duty;
  if (freight) lines.freight = freight;
  if (returns) lines.returns = returns;

  const profile = platformFeeProfile(platform, {
    category: o.category ?? null,
    weightKg,
    dimsCm,
    salePrice: price,
    site,
    promoXtra: Boolean(o.promoXtra),
    mall: Boolean(o.mall),
    mode: o.mode ?? null,
    date: o.date ?? null,
  });
  const pick = (manualKey, label, prof) => {
    const manual = num(o[manualKey]);
    if (manual !== null) return {value: manual, source: 'config', basis: `调用方手工给（--${label}）`};
    if (!prof) return null;
    return {value: prof.value ?? null, source: prof.source ?? 'config', basis: prof.basis ?? '平台费率档'};
  };
  const referral = pick('referralPct', 'referral-pct', profile?.referralPct);
  if (referral && referral.value !== null)
    lines.referral = {pct: referral.value, source: referral.source, basis: referral.basis};
  const fulfillment = pick('fulfillmentUsd', 'fulfillment-usd', profile?.fulfillment);
  if (fulfillment && fulfillment.value !== null)
    lines.fulfillment = {usd: fulfillment.value, source: fulfillment.source, basis: fulfillment.basis};
  // 交易费/达人佣金：profile 里的额外变动费率也要进账（Shopee SG 3.27%、TikTok 达人 15%）
  const affiliate = pick('affiliatePct', 'affiliate-pct', profile?.extraVariablePct);
  if (affiliate && affiliate.value !== null)
    lines.affiliate = {pct: affiliate.value, source: affiliate.source, basis: affiliate.basis};
  return lines;
}

/** 带货达人清单 → 判断要用的数（"谁在带、粉丝多少、最近 15 条视频平均播放"） */
export function summarizeAuthors(authors = [], error = null) {
  const list = (authors ?? []).filter(Boolean);
  // "没取到"（接口没数据/报错）与"查到 0 个"不是一回事
  if (!list.length && error) {
    return {
      count: null,
      error: error.detail ?? null,
      fansKnown: 0,
      fansTotal: null,
      blueVerified: 0,
      mcn: 0,
      relationShop: 0,
      avgRecent15Views: null,
      top: [],
      note: `没取到带货达人：${error.detail ?? '接口没数据'}`,
    };
  }
  const withFans = list.filter((a) => a.fansCount !== null && a.fansCount !== undefined);
  const views = list.map((a) => a.recent15?.avgViews).filter((v) => typeof v === 'number');
  return {
    count: list.length,
    fansKnown: withFans.length,
    fansTotal: withFans.length ? withFans.reduce((s, a) => s + a.fansCount, 0) : null,
    blueVerified: list.filter((a) => a.flags?.blueVerified === true).length,
    mcn: list.filter((a) => a.flags?.mcn === true).length,
    relationShop: list.filter((a) => a.flags?.relationShop === true).length,
    avgRecent15Views: views.length ? Math.round(views.reduce((s, v) => s + v, 0) / views.length) : null,
    top: [...list]
      .sort((a, b) => (b.fansCount ?? -1) - (a.fansCount ?? -1))
      .slice(0, 5)
      .map((a) => ({
        id: a.id,
        name: a.name,
        fansCount: a.fansCount,
        avgViews: a.recent15?.avgViews ?? null,
        promoProductCount: a.promoProductCount ?? null,
        blueVerified: a.flags?.blueVerified ?? null,
      })),
    note: '粉丝数 0 与"没采到"不可区分，已归为未知；"近 15 条视频平均播放"是达人最近 15 条的均值，不等于带本品视频的播放',
  };
}

/** 带货视频清单 → 判断要用的数（内容集中度：是不是单条爆款带动）；summarizeVideos 由入口注入 */
export function summarizeVideoEvidenceWith(videos = [], error = null, summarizeVideos) {
  if (!videos.length) {
    return {
      count: 0,
      error: error?.detail ?? null,
      note: error ? `没取到带货视频：${error.detail}` : '这个品没有查到带货视频',
    };
  }
  const top = [...videos]
    .sort((a, b) => (b.metrics?.views ?? 0) - (a.metrics?.views ?? 0))
    .slice(0, 5)
    .map((v) => ({
      id: v.id,
      title: v.title,
      views: v.metrics?.views ?? null,
      likes: v.metrics?.likes ?? null,
      publishedAt: v.publishedAt,
      author: v.author?.name ?? null,
      estimatedPromoSales: v.metrics?.estimatedPromoSales ?? null,
    }));
  return {
    count: videos.length,
    ...summarizeVideos(videos),
    top,
    note: '这是 TikTok 推广短视频（不是 listing 自带视频）；播放量是平台给的视频播放，不等于成交',
  };
}
