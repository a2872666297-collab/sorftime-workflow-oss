// platform-fees.mjs — 各平台费率：能核到官方的带出处，核不到的留空，不用占位数冒充。
//
// 分工：
//   platform-fee-schedules.mjs     Walmart / TikTok / Shopee 的官方费率表（或明确标 mirror 的镜像）
//   amazon-fee-schedule.mjs        Amazon 佣金费率表
//   amazon-fulfillment-2026.mjs    Amazon FBA 官方规则（尺寸分段 + 体积重 + 旺季 + 附加费）
//   freight-rates.mjs              头程渠道表（唯一的一张）
//   config.mjs                     汇率、退货处理等我们自己的假设
//   unit-economics.mjs             只做算术，不知道自己跑在哪个平台
//
// 纪律：
//   source 'official' = 官方公开费率（带 sourceRef）；'config' = 我们的假设或占位。
//   某项算不出来就给 null 并进 missing，不拿扁平经验值顶替（2026-11-26 删掉了 Walmart 6.5、Shopee 2.6 这类占位数）。
import {CONFIG_VERSION} from './config.mjs';
import {AMAZON_FEES_2026, referralFor} from './amazon-fee-schedule.mjs';
import {amazonFulfillment2026, SOURCES as FBA_SOURCES, kgToLb} from './amazon-fulfillment-2026.mjs';
import {chargeableWeight} from './chargeable-weight.mjs';
import {FREIGHT_VERSION, freightPerUnit} from './freight-rates.mjs';
import {
  PLATFORM_FEE_VERSION,
  shopeeFees,
  temuFees,
  tiktokFulfillment,
  tiktokReferral,
  walmartFulfillment,
  walmartReferral,
} from './platform-fee-schedules.mjs';
import {num} from '../platforms/core/schema.mjs';

/** 我们的假设 / 占位：source 恒为 'config' */
const A = (value, unit, basis, status = '待核') => ({
  value,
  unit,
  source: 'config',
  status,
  basis,
  configVersion: CONFIG_VERSION,
});

/** 官方公开费率：source 标 official，并带出处 */
const O = (value, unit, basis, status = '已核', sourceRef = null) => ({
  value,
  unit,
  source: 'official',
  status,
  basis,
  sourceRef,
  configVersion: PLATFORM_FEE_VERSION,
});

/** 公开资料镜像（不是官方原文）：source 仍是 config，status=approx，但带出处 */
const M = (value, unit, basis, sourceRef = null) => ({
  value,
  unit,
  source: 'config',
  status: 'approx',
  basis,
  sourceRef,
  configVersion: PLATFORM_FEE_VERSION,
});

/** 已接入费率的平台（其它平台返回 null，不做假数据） */
export const FEE_PLATFORMS = Object.freeze(['amazon', 'walmart', 'shopee', 'temu', 'tiktok']);

export function listFeePlatforms() {
  return [...FEE_PLATFORMS];
}

/** TikTok 达人佣金：卖家自设 1%–80%，这里取常见档 15% 当默认；它是卖家成本，不是平台收费 */
export const TIKTOK_AFFILIATE_PCT = Object.freeze({
  value: 15,
  basis: '达人带货佣金常见档位（卖家可在 1%–80% 间自设）；未核，按实际合作比例覆盖',
});

/** Amazon / Walmart 只收佣金 + 履约费，没有单独的支付通道费（收费结构事实，不是假设） */
const NO_TRANSACTION_FEE = Object.freeze({value: 0, basis: '平台只收佣金与履约费，无单独的支付通道手续费'});

function weightOf(ctx) {
  const lb = num(ctx.weightLb);
  if (lb !== null && lb > 0) return {lb, kg: lb / 2.2046226218, basis: `weightLb ${lb}`};
  const kg = num(ctx.weightKg);
  if (kg !== null && kg > 0) return {lb: kgToLb(kg), kg, basis: `weightKg ${kg}`};
  return null;
}

/** 头程：按计费重（实重与体积重取大）× 渠道参考价的中值；没重量就 null。导出给 inputs.mjs 在没有平台费率档时用 */
export function estimateFreight(ctx) {
  const w = weightOf(ctx);
  if (!w) return null;
  const cw = chargeableWeight({actualWeightKg: w.kg, dimsCm: ctx.dimsCm ?? null});
  const channel = ctx.freightChannel ?? '海运普船';
  const f = freightPerUnit({
    chargeableWeightKg: cw.chargeableWeightKg,
    channel,
    quoteCnyPerKg: ctx.freightCnyPerKg ?? null,
    textile: Boolean(ctx.textile),
  });
  if (!f.ok) {
    return {
      value: null,
      unit: 'USD/件',
      source: 'config',
      status: '待核',
      basis: f.note,
      channel,
      missing: f.missing,
      configVersion: FREIGHT_VERSION,
    };
  }
  return {
    value: f.perUnitUsd.mid,
    unit: 'USD/件',
    source: 'config',
    status: f.status,
    basis: `${f.basis}｜${cw.basis}`,
    channel,
    days: f.days,
    range: {lowUsd: f.perUnitUsd.low, highUsd: f.perUnitUsd.high},
    chargeable: {
      actualWeightKg: cw.actualWeightKg,
      dimWeightKg: cw.dimWeightKg,
      chargeableWeightKg: cw.chargeableWeightKg,
      bulkyLight: cw.bulkyLight,
    },
    configVersion: FREIGHT_VERSION,
  };
}

function buildProfile(platform, {pricingBasis, fields, notes = [], missing = []}) {
  const out = {
    platform,
    pricingBasis,
    feeCurrency: 'USD',
    configVersion: CONFIG_VERSION,
    referralPct: fields.referralPct ?? null,
    fulfillment: fields.fulfillment ?? null,
    extraVariablePct: fields.extraVariablePct ?? null,
    freight: fields.freight ?? null,
    notes,
    missing,
  };
  for (const key of ['referralPct', 'fulfillment', 'extraVariablePct', 'freight']) {
    const f = out[key];
    if (f === null || f?.value === null || f?.value === undefined) {
      out[key] = null;
      out.missing.push(key);
    }
  }
  // 哪些字段还是"我们的假设"——报告里要显示，不能当官方费率
  out.unverified = ['referralPct', 'fulfillment', 'extraVariablePct', 'freight'].filter(
    (k) => out[k]?.source === 'config',
  );
  out.missing = [...new Set(out.missing)];
  return out;
}

function amazonFeeProfile(input, salePrice, w) {
  const ref = referralFor({category: input.category, salePrice});
  const hasDims = Boolean(input.dimsCm ?? input.dimsIn);
  const official = w
    ? amazonFulfillment2026({
        weightLb: w.lb,
        dimsCm: input.dimsCm ?? null,
        dimsIn: input.dimsIn ?? null,
        // 没包装尺寸时按"大号标准尺寸"算：同重量下它不低于小号标准，是个偏保守的上界；标 partial
        tier: hasDims ? null : 'large-standard',
        salePrice,
        category: input.category,
        date: input.date ?? null,
      })
    : null;
  const full = official?.ok && official.confidence === 'official-rule';
  const partial = official?.ok && !full;

  const notes = [
    ref.needsSalePrice ? '阶梯类目佣金需要总售价定档，当前缺售价 → 佣金只给费率未给金额' : null,
    `佣金口径：${AMAZON_FEES_2026.referralBasis}；最低 $${AMAZON_FEES_2026.minimumReferralPerItemUsd}/件；费率自 ${AMAZON_FEES_2026.referralFrozenSince} 未变（2025/2026 冻结）`,
    ref.minimumApplied ? `本单佣金触发 $${AMAZON_FEES_2026.minimumReferralPerItemUsd} 最低收费` : null,
    official?.ok
      ? `FBA 按官方规则：${official.tierBasis}；${official.weightBasis}；${official.window === 'peak' ? '旺季价' : '非旺季价'}${official.surchargeUsd ? ` + 3.5% 附加费 $${official.surchargeUsd}` : ''}`
      : null,
    partial
      ? '缺包装尺寸：按大号标准尺寸档算（同重量下不低于小号标准，偏保守）；体积重没核，薄而大的货实际可能更高'
      : null,
    !w ? '缺重量（weightKg 或 weightLb），FBA 算不出' : null,
    official && !official.ok ? `FBA 官方规则算不出：${(official.missing ?? []).join('、')}` : null,
  ].filter(Boolean);

  return buildProfile('amazon', {
    pricingBasis: 'retail',
    notes,
    fields: {
      // 佣金是公开资料转录（多方一致），不是官方页直读：source 仍 config，status documented
      referralPct:
        ref.pct === null
          ? null
          : {
              ...A(ref.pct, '%', `Amazon 佣金：${ref.basis}`, 'documented'),
              sourceRef: {
                name: 'Amazon US 佣金费率表（2026）',
                scheduleVersion: AMAZON_FEES_2026.version,
                note: '公开资料转录，多方一致；没有卖家后台实费',
              },
            },
      fulfillment: official?.ok
        ? {
            ...O(
              official.feeUsd,
              'USD/件',
              `FBA ${official.tier} / ${official.shippingWeightLb} lb / ${official.window}`,
              full ? '已核' : 'approx',
              {
                name: '亚马逊美国站配送费（2026）',
                rule: FBA_SOURCES.dimWeight.note,
                scheduleVersion: official.version,
                window: official.window,
                confidence: official.confidence,
              },
            ),
            confidence: official.confidence,
            ruleBasis: official.ruleBasis,
            breakdown: official.breakdown,
          }
        : null,
      extraVariablePct: A(NO_TRANSACTION_FEE.value, '%净收入', NO_TRANSACTION_FEE.basis, '已核'),
      freight: estimateFreight(input),
    },
  });
}

function walmartFeeProfile(input, salePrice, w) {
  const wr = walmartReferral({category: input.category, salePrice});
  const wf = walmartFulfillment({
    weightKg: w?.kg ?? null,
    weightLb: w?.lb ?? null,
    dimsCm: input.dimsCm ?? null,
    dimsIn: input.dimsIn ?? null,
    apparel: /apparel|clothing/i.test(String(input.category ?? '')),
    priceUsd: salePrice,
  });
  const notes = [
    wr.known ? `佣金：${wr.basis}（官方表，2026-03-09）` : `佣金：${wr.basis}`,
    wf.ok
      ? `WFS ${wf.shippingLb} 磅：$${wf.feeUsd}${wf.surcharges.length ? `（含附加费 ${wf.surcharges.map((s) => s.item).join('、')}）` : ''}`
      : null,
    wf.ok ? 'WFS 费率表由多来源一致转述，官方页当前不可读 → 标 approx，下单前核 Seller Center' : null,
    !wf.ok && w ? `重量/尺寸不足以分档：${wf.missing.join('、')}` : null,
    !w ? '缺重量，WFS 算不出（不拿扁平值顶替）' : null,
  ].filter(Boolean);
  return buildProfile('walmart', {
    pricingBasis: 'retail',
    notes,
    fields: {
      referralPct: O(wr.pct, '%', `Walmart 佣金：${wr.basis}`, wr.known ? '已核' : 'approx', wr.source),
      fulfillment: wf.ok
        ? O(wf.feeUsd, 'USD/件', `WFS ${wf.shippingLb} 磅（体积重 ÷139、+0.25 lb、向上取整）`, 'approx', wf.source)
        : null,
      extraVariablePct: A(NO_TRANSACTION_FEE.value, '%净收入', NO_TRANSACTION_FEE.basis, '已核'),
      freight: estimateFreight(input),
    },
  });
}

function shopeeFeeProfile(input, salePrice) {
  const site = String(input.site ?? 'SG').toUpperCase();
  const sf = shopeeFees({
    site,
    category: input.category,
    salePrice,
    promoXtra: Boolean(input.promoXtra),
    mall: Boolean(input.mall),
    date: input.date,
  });
  const mirror = sf.known && sf.verified === 'mirror';
  const notes = sf.known
    ? [
        `${site} 佣金：${sf.basis}`,
        sf.infrastructureFee
          ? `基础设施费另计 ${sf.infrastructureFee.amount} ${sf.infrastructureFee.currency}/单（未折进单件毛利，需按客单价摊）`
          : null,
        sf.transactionPct === null
          ? '该站交易费未核到官方/镜像数字，未计入'
          : '交易费按净收入近似；Shopee 以成交额为基数，差一个退货率',
        mirror ? '跨境费率来自公开资料镜像，不是 Shopee 官方原文 → 标 approx，下单前核卖家后台' : null,
        'Shopee 尾程运费按重量和站点计（SLS 费率表），未核实 → 履约费留空，需手工给',
      ].filter(Boolean)
    : [sf.note, 'Shopee 尾程运费按重量和站点计（SLS 费率表），未核实 → 履约费留空，需手工给'];
  const profile = buildProfile('shopee', {
    pricingBasis: 'retail',
    notes,
    fields: {
      referralPct: sf.known
        ? mirror
          ? M(sf.commissionPct, '%', `Shopee ${site} 跨境佣金：${sf.basis}`, sf.source)
          : O(sf.commissionPct, '%', `Shopee ${site} 佣金：${sf.basis}`, '已核', sf.source)
        : null,
      // 未核到就不给数：ID 不能用别的站点或本土卖家费率顶替
      fulfillment: null,
      extraVariablePct:
        sf.known && sf.transactionPct !== null
          ? mirror
            ? M(sf.transactionPct, '%净收入', `Shopee ${site} 交易费 ${sf.transactionPct}%（成交额基数）`, sf.source)
            : O(
                sf.transactionPct,
                '%净收入',
                `Shopee ${site} 交易费 ${sf.transactionPct}%（含 GST，成交额基数）`,
                '已核',
                sf.source,
              )
          : null,
      freight: estimateFreight(input),
    },
  });
  profile.feeBreakdown = {
    commissionPct: sf.known ? sf.commissionPct : null,
    commissionCapUsd: sf.commissionCapUsd ?? null,
    transactionPct: sf.known ? sf.transactionPct : null,
    infrastructureFee: sf.infrastructureFee ?? null,
    vatIncluded: sf.vatIncluded ?? null,
    sourceDate: sf.effectiveFrom ?? null,
    verification: sf.verified ?? false,
  };
  return profile;
}

function tiktokFeeProfile(input, salePrice, w) {
  const tr = tiktokReferral({category: input.category, salePrice});
  const tf = tiktokFulfillment({weightKg: w?.kg ?? null, weightLb: w?.lb ?? null, units: input.units ?? 1});
  const notes = [
    tr.known ? `US 佣金：${tr.basis}（官方 Seller University，2026-10-08）` : `US 佣金：${tr.basis}`,
    tf.ok
      ? `FBT ${tf.tierLabel} × ${tf.units} 件：$${tf.feeUsd}（官方费率卡 2026-11-10，含拣货/包装/包材/尾程，不含仓储）`
      : `FBT 算不出：${(tf.missing ?? []).join('、')}`,
    `达人佣金按 ${TIKTOK_AFFILIATE_PCT.value}% 计入额外变动费（config）；不含坑位费/寄样`,
  ].filter(Boolean);
  return buildProfile('tiktok', {
    pricingBasis: 'retail',
    notes,
    fields: {
      referralPct: O(tr.pct, '%', `TikTok US 佣金：${tr.basis}`, tr.known ? '已核' : 'approx', tr.source),
      fulfillment: tf.ok ? O(tf.feeUsd, 'USD/件', `FBT ${tf.tierLabel} × ${tf.units} 件`, '已核', tf.source) : null,
      extraVariablePct: A(TIKTOK_AFFILIATE_PCT.value, '%净收入', TIKTOK_AFFILIATE_PCT.basis),
      freight: estimateFreight(input),
    },
  });
}

function temuFeeProfile(input) {
  const mode = input.mode === 'semi' ? 'semi' : 'full';
  // 半托管：卖家定价（要过核价），平台按类目抽佣——没有公开的统一费率表，卖家按后台填（选品 --temu-mode=semi --temu-commission-pct=…）。
  // 2026-12-09：以前这里只有"缺佣金"一种结果，半托管的毛利永远算不出。
  const manualPct = num(input.manualCommissionPct);
  const semiPct = mode === 'semi' && manualPct !== null && manualPct >= 0 && manualPct <= 100 ? manualPct : null;
  const tf = temuFees({mode, commissionPct: semiPct});
  return buildProfile('temu', {
    // 全托管卖的是供货价；半托管卖的是零售价
    pricingBasis: mode === 'semi' ? 'retail' : 'supply',
    notes: [
      tf.note,
      mode === 'semi'
        ? '半托管：收入按零售价（你定的价，要过核价）；扣类目佣金（按后台填）、头程、关税、海外仓与尾程（履约费按你给的假设）、拿货价、退货'
        : '全托管：price 必须传供货价（选品里走供货价账，见 temu-supply-account.mjs）；履约、国内段运费按后台结算手填',
    ],
    fields: {
      referralPct:
        semiPct === null
          ? null
          : A(semiPct, '%', 'Temu 半托管类目佣金：你按卖家后台填的（平台没有公开的统一费率表，不是接口数据）'),
      fulfillment: null,
      extraVariablePct: null,
      freight: null,
    },
  });
}

/**
 * 取某平台的费率档。
 * @param {string} platform amazon|walmart|shopee|temu|tiktok
 * @param {{category?:string, weightKg?:number, weightLb?:number, dimsCm?:number[], dimsIn?:number[],
 *          salePrice?:number, date?:string, site?:string, units?:number, promoXtra?:boolean, mall?:boolean, mode?:string,
 *          freightChannel?:string, freightCnyPerKg?:number, textile?:boolean}} ctx
 * @returns {object|null} 未接入的平台返回 null（由 compare 记为 failed，不编数）
 */
export function platformFeeProfile(platform, ctx = {}) {
  const input = ctx ?? {};
  const salePrice = num(input.salePrice ?? input.price);
  const w = weightOf(input);

  if (platform === 'amazon') return amazonFeeProfile(input, salePrice, w);
  if (platform === 'walmart') return walmartFeeProfile(input, salePrice, w);
  if (platform === 'shopee') return shopeeFeeProfile(input, salePrice);
  if (platform === 'tiktok') return tiktokFeeProfile(input, salePrice, w);
  if (platform === 'temu') return temuFeeProfile(input);

  return null;
}
