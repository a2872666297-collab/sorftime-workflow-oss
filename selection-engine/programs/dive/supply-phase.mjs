// programs/dive/supply-phase.mjs — 深挖第 3 步：1688 报价/成本行/Temu 供货价账（从 dive/flow.mjs 拆出）
import {guardedCall} from '../../platforms/core/budget.mjs';
import {cnyPerUsdNow, usdOf} from '../../economics/config.mjs';
import {temuSupplyLines} from '../../economics/temu-supply-account.mjs';
import {mainImageOf} from '../select/adapters/common.mjs';
import {linesFromEconomics, manualCostLines, num} from './helpers.mjs';

export async function supplyPhase(state, deps) {
  const {
    platform,
    site,
    id,
    adapter,
    product,
    facts,
    listingContent,
    weightKg,
    dimsCm,
    itemsPerPackage,
    quantity,
    packages,
    maxOffers,
    marketRec,
    keywordRec,
    htsUsed,
    origin,
    liveDuty,
    htsRes,
    useLocal,
    options,
    log,
    call,
    caps,
  } = state;
  // 3 算账：美元站点 + 平台接了货源报价 → 1688 图搜报价 → 到岸成本 → 单件经济；否则走手工/费率档
  let supply = null;
  let lines = null;
  const canQuote = !options.noSupply && caps.supplyQuote && adapter.currency === 'USD';
  if (canQuote) {
    supply = await call('quoteSupply', () =>
      adapter.quoteSupply({
        id,
        product,
        weightKg,
        dimsCm,
        imageUrl: facts?.imageUrl ?? mainImageOf(product),
        // Listing 内容这一轮已经取过就递下去，1688 找货那一步不再取第二遍（2026-12-08 真跑：同一份内容取了两遍）
        ...(listingContent ? {content: listingContent} : {}),
        quantity,
        packages,
        maxOffers,
        marketRec,
        keywordRec,
        duty: htsUsed ? {hts: htsUsed, origin, live: liveDuty} : null,
        useLocal,
        ...(options.runLocal ? {runLocal: options.runLocal} : {}),
        log,
      }),
    );
    // 1688 变体（ali1688_product_variations）：报价那条链接有没有多规格/不同价——之前这个接口只在覆盖验证里调过
    // B 级相似商品挂牌价报价不是某一条详情已验证的 offer：不拿代表 offer 去查付费变体（多半白花一次调用）
    const quoteOffer =
      supply?.quote?.priceBasis === 'similar-listing'
        ? null
        : (supply?.quote?.productId ?? supply?.quote?.offerId ?? null);
    if (quoteOffer) {
      supply.variations = await call(
        'ali1688_variations',
        async () => {
          try {
            const v = deps.fromAliVariations(
              await guardedCall('ali1688_product_variations', {product_id: String(quoteOffer)}),
            );
            return {
              offer: String(quoteOffer),
              count: v?.count ?? v?.variations?.length ?? 0,
              sample: (v?.variations ?? []).slice(0, 3),
            };
          } catch (err) {
            return {offer: String(quoteOffer), error: String(err?.message ?? err).slice(0, 80)};
          }
        },
        null,
      );
    }
    if (supply?.economics) {
      lines = linesFromEconomics(supply.economics); // 税号是自动查出来的候选：成本行里写明来源与归类依据，别让读者以为归类已定
      if (htsRes.note && lines?.duty) {
        lines = {...lines, duty: {...lines.duty, basis: `${lines.duty.basis ?? ''}；${htsRes.note}`}};
      }
      // 人民币原值（2026-12-11）：货款 / 头程 / 关税都是拿人民币折成美元的，把原值留在行上，
      // 以后换汇率能重算（economics/cost-stack.mjs 的 refx），不用靠 basis 里的文字猜。
      // 挂之前先核一遍：原值 ÷ 当前汇率要和这一行现有的美元数对得上，对不上就不挂——免得重算改错行。
      {
        const landed = supply.landed ?? null;
        if (landed) {
          const rateNow = cnyPerUsdNow().value;
          const attachCny = (key, cnyValue) => {
            const cur = lines?.[key];
            const cny = num(cnyValue);
            const usd = num(cur?.usd);
            if (!cur || cny === null || usd === null || usd <= 0 || !(rateNow > 0)) return;
            if (Math.abs(cny / rateNow - usd) / usd > 0.02) return;
            lines[key] = {...cur, cny};
          };
          // 货款按"每包"算：单价 × 每包件数（landedCostPerPackage 有时是区间对象，不能直接当数字）
          const packs = num(supply?.unitBasis?.itemsPerPackage) ?? num(itemsPerPackage) ?? 1;
          const unitCny = num(supply?.quote?.unitPriceCny);
          const landPerPackage = landed.landedCostPerPackage;
          const goodsCny =
            unitCny !== null
              ? unitCny * packs
              : typeof landPerPackage === 'object' && landPerPackage !== null
                ? num(landPerPackage.midCny)
                : num(landPerPackage);
          attachCny('goods', goodsCny);
          attachCny('freight', landed.freight?.perUnitCny?.mid);
          attachCny('duty', landed.duty?.perUnitCny?.low ?? landed.duty?.perUnitCny?.mid);
        }
      }
      // 2026-12-02 修：1688 链路算出的 economics 里常常缺平台佣金/履约费（没有类目就取不到费率表），
      // 但商品详情本身带 platformFee / fulfillmentFee。这里用详情补，缺哪个补哪个，不覆盖已有值。
      const priceForFee = num(product?.price);
      const fee = (v) => {
        const x = num(v);
        return x === null ? null : {usd: x, source: 'detail', basis: '商品详情带回的费用'};
      };
      if (lines && (lines.referral?.usd ?? null) === null) {
        const r = fee(facts?.platformFee);
        if (r) lines.referral = {...r, basis: '商品详情 platformFee'};
        else if (fee(facts?.referralFee) !== null)
          lines.referral = {...fee(facts.referralFee), basis: '商品详情 referralFee'};
        else if (num(facts?.platformFee) === null && priceForFee) {
          // 详情连费用都没有：只提醒，不编 15%
        }
      }
      if (lines && (lines.fulfillment?.usd ?? null) === null) {
        const f = fee(facts?.fulfillmentFee);
        if (f) lines.fulfillment = {...f, basis: '商品详情 fulfillmentFee'};
      }
    }
  }
  if (!lines) {
    // 2026-12-02 修：商品详情已经带回 platformFee（平台佣金）与 fulfillmentFee（履约费），
    // 但这里只用了 --referral-pct/--fulfillment-usd 手工参数，导致"详情有费用却报缺费用"、毛利永远算不出。
    // 现在把详情里的费用作为默认值补进 overrides（手工参数优先）。
    const detailOverrides = {};
    const detailPrice = num(product?.price);
    if (num(facts?.platformFee) !== null && detailPrice)
      detailOverrides.referralPct = Math.round((num(facts.platformFee) / detailPrice) * 1000) / 10;
    if (num(facts?.fulfillmentFee) !== null) detailOverrides.fulfillmentUsd = num(facts.fulfillmentFee);
    lines = manualCostLines({
      platform,
      site,
      product,
      overrides: {...detailOverrides, ...(options.manualCost ?? {})},
      weightKg,
      dimsCm,
    });
  }
  // Temu 全托管供货价账（2026-12-09）：收入是卖家报的供货价、不是榜上的零售价。卖家给了供货价 / 后台扣点率 / 国内段单价才算
  //（--temu-supply-price / --temu-commission-pct / --temu-domestic-freight，平台运费 --temu-shipping-fee 可不给），缺哪个就写缺什么。
  // 不给这几个数时照旧是跨境模板的账，档案里写明那本账对全托管不成立
  let temuLines = null;
  const ts = options.temuSupply ?? null;
  if (
    platform === 'temu' &&
    ts &&
    [ts.supplyPriceCny, ts.commissionPct, ts.shippingFeeUsd, ts.domesticFreightPerKgCny].some(
      (v) => v !== null && v !== undefined,
    )
  ) {
    const fx = cnyPerUsdNow().value;
    const cogsUsd = num(options.manualCost?.cogsUsd);
    const fromQuote = num(supply?.quote?.unitPriceCny);
    const purchasePriceCny =
      fromQuote ?? (cogsUsd !== null && fx !== null ? Math.round(cogsUsd * fx * 10000) / 10000 : null);
    const priceNum = num(product?.price);
    const retailPriceUsd =
      priceNum === null ? null : adapter.currency === 'USD' ? priceNum : usdOf(priceNum, adapter.currency);
    temuLines = temuSupplyLines({
      supplyPriceCny: ts.supplyPriceCny ?? null,
      commissionPct: ts.commissionPct ?? null,
      shippingFeeUsd: ts.shippingFeeUsd ?? null,
      domesticFreightPerKgCny: ts.domesticFreightPerKgCny ?? null,
      purchasePriceCny,
      weightKg,
      retailPriceUsd,
      cnyPerUsd: fx,
      purchaseSource: fromQuote !== null ? 'mcp' : 'config',
      purchaseBasis:
        fromQuote !== null
          ? `1688 报价 ¥${fromQuote}/件（${String(supply?.quote?.title ?? '').slice(0, 24)}）`
          : cogsUsd !== null
            ? `拿货价按你给的 $${cogsUsd}（--cogs-usd）× ${fx} 折成人民币`
            : null,
    });
    if (temuLines.lines) {
      lines = temuLines.lines;
      log?.(
        `Temu 供货价账：到手 ¥${temuLines.account.settlementCny}、毛利 ¥${temuLines.account.grossProfitCny}（${temuLines.account.grossMarginPct}%）、保本拿货价 ¥${temuLines.account.maxPurchasePriceCny}/件`,
      );
    } else {
      log?.(`Temu 供货价账没算成：缺${temuLines.account.missing.join('、')}；成本行照旧是跨境模板的`);
    }
  }
  const temuNotes = temuLines
    ? temuLines.lines
      ? [temuLines.note, ...temuLines.account.notes]
      : [
          `Temu 供货价账没算成（缺${temuLines.account.missing.join('、')}），上面的成本行是跨境模板（海运 + 关税 + 佣金）的数，对全托管不成立：别拿它判这个品值不值得做`,
        ]
    : null;
  return {supply, lines, canQuote, temuLines, temuNotes};
}
