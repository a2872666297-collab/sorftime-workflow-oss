// programs/select/modes.mjs — 另外三个维度的组合建议
//
// 选品策略（铺货/精铺/精品/品牌化）只是**一个**维度。
// 供应链怎么办、要不要建品牌、谁发货——是三个独立维度，可以交叉。
// 所以方案卡不能只写"建议走精品"，要写：
//   选品策略=精品 / 供应链=开模改结构 / 品牌=自有品牌 / 履约=海外仓
//
// 本文件只做**建议**：每条建议必须带依据（拿的哪个数）或带核对项（缺哪个数）。
// 不做的事：不发明阈值；拿不到数据就说"判不了"，不兜底成最便宜的选项。
//
// 阈值来源：全部复用已有常量（NARROW / 运费与履约的经济学模块 / PREMIUM_TIERS），
// 这里只写"在哪条线之上选哪个"，不新增数字口径。

import {SUPPLY_MODES, BRAND_MODES, FULFILLMENT_MODES} from '../../knowledge/playbooks.mjs';
import {platformModesOf} from '../../knowledge/platform-modes.mjs';

export const NUM = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const r2 = (v) => (NUM(v) === null ? null : Math.round(NUM(v) * 100) / 100);
/**
 * 美元售价：priceUsd 是折算值；本位美元时它常常为空，此时才允许拿 price 当美元。
 * 非美元站拿本地币种去比美元阈值会判错，宁缺勿错。
 */
export const usdPriceOf = (c, currency) => {
  const usd = NUM(c?.priceUsd);
  if (usd !== null) return usd;
  return String(currency ?? '').toUpperCase() === 'USD' ? NUM(c?.price) : null;
};
/** 月销额：件数跨价格带不可比，所以三个维度都看钱不看件 */
export const revenueOf = (c, currency) => {
  const s = NUM(c?.salesMonthly);
  const p = usdPriceOf(c, currency);
  return s === null || p === null ? null : s * p;
};
export const pick = (catalog, id, why, evidence = [], verify = []) => ({
  id,
  name: catalog[id]?.name ?? id,
  what: catalog[id]?.what ?? null,
  costNote: catalog[id]?.costNote ?? null,
  why,
  evidence,
  verify,
});
/**
 * 店铺画像（--recon=N 才采，各平台字段不同，这里统一成一套）。
 * 2026-12-01：这个字段以前只贴在报告的"情报"段，供应链/品牌/平台模式三个维度一个都没用它。
 * 现在接进依据与核对项——**只改建议的措辞与核对项，不新造阈值**（店铺数据没有可追溯的拐点，
 * 硬造一条"官方店占比 >30% 就怎样"就是编）。
 */
export const BRANDED_SHOP = /官方|旗舰|品牌|专卖/;
export const shopOf = (c) => {
  const s = c?.shopProfile;
  if (!s || s.error) return null;
  const name = s.name ?? null;
  const shopType = s.shopType ?? s.shop_type ?? null;
  const star = NUM(s.shopStar ?? s.sellerStar);
  const productCount = NUM(s.productCount ?? s.sellerProductCount);
  const top500ProductCount = NUM(s.top500ProductCount);
  const fans = NUM(s.fansCount);
  const salesAmount = NUM(s.monthlySaleAmount ?? s.top500SalesAmount);
  const managedType = s.managedType ?? null;
  if (
    !name &&
    !shopType &&
    star === null &&
    productCount === null &&
    top500ProductCount === null &&
    fans === null &&
    salesAmount === null &&
    !managedType
  )
    return null;
  return {
    name,
    shopType,
    star,
    productCount,
    top500ProductCount,
    fans,
    salesAmount,
    managedType,
    looksBranded: shopType !== null && BRANDED_SHOP.test(String(shopType)),
  };
};
/** 店铺画像 → 证据行（三个维度共用；采到了就摆出来，标签写平台真给的口径） */
export const shopEvidence = (c) => {
  const s = shopOf(c);
  if (!s) return [];
  const ev = [];
  const bits = [
    s.shopType,
    s.star !== null ? `评分 ${s.star}` : null,
    // "在售"只用于平台真给全店商品数的平台；Shopee 只给 Top500 快照，就照实写，别让 114 个看着像全店
    s.productCount !== null
      ? `在售 ${Math.round(s.productCount)} 个`
      : s.top500ProductCount !== null
        ? `Top500 内商品 ${Math.round(s.top500ProductCount)} 个`
        : null,
    s.fans !== null ? `粉丝 ${s.fans}` : null,
  ]
    .filter(Boolean)
    .join(' / ');
  if (bits || s.name)
    ev.push({
      label: '卖家店铺',
      value: [s.name, bits].filter(Boolean).join(' · '),
      unit: '',
      caliber: '实测',
      source: 'shop_request / shop_search（--recon 采）',
    });
  if (s.managedType)
    ev.push({
      label: '对手店铺模式',
      value: String(s.managedType),
      unit: '',
      caliber: '实测',
      source: 'temu_shop_request',
    });
  if (s.salesAmount !== null)
    ev.push({
      label: '店铺 Top500 月销额',
      value: Math.round(s.salesAmount),
      unit: '美元',
      caliber: '估算',
      source: 'shop_request（Top500 快照口径，不是全店）',
    });
  return ev;
};
/**
 * ② 供应链模式。
 * 判序有意从"最轻"排到"最重"：先看能不能现货改款，再逐步上升投入。
 * 缺报价/缺重量时返回 unknown，**不兜底成现货**——兜底会让"没数据"看起来像"已经有方案"。
 */
export function supplyModeOf(c, {strategy = 'jingpu', currency = null} = {}) {
  const weight = NUM(c?.weightKg);
  const price = usdPriceOf(c, currency);
  const revenue = revenueOf(c, currency);
  const hasQuote = Boolean(c?.econ?.costBasis) || NUM(c?.econ?.landedCost) !== null;
  const patentClean = c?.patent ? !['medium', 'high'].includes(String(c.patent.riskLevel ?? '').toLowerCase()) : null;
  const ev = [];
  const vf = [];

  if (NUM(c?.econ?.landedCost) !== null)
    ev.push({
      label: '到岸成本',
      value: r2(c.econ.landedCost),
      unit: '美元',
      caliber: '推算',
      source: 'economics/unit-economics.mjs',
    });
  if (c?.econ?.costBasis)
    ev.push({label: '成本口径', value: c.econ.costBasis, unit: '', caliber: '实测', source: '1688 报价'});

  if (!hasQuote) {
    return pick(
      SUPPLY_MODES,
      'spot',
      '判不了：没有 1688 报价，开不开模这笔钱算不出来。默认先按现货沟通，但不作为结论。',
      ev,
      [
        {
          label: '1688 同款报价',
          how: '拿主图去 1688 以图搜货，问 3 家的阶梯价与起订量',
          ifUnverified: '没有报价：供应链方案定不了，后面的毛利与首单全部是空的',
        },
      ],
    );
  }
  if (weight !== null && weight > 2) {
    return pick(
      SUPPLY_MODES,
      'factory',
      `单件 ${r2(weight)}kg，属重大件：走小单现货不划算，量做起来必须直对工厂压成本。`,
      [...ev, {label: '重量', value: r2(weight), unit: 'kg', caliber: '实测', source: 'product_detail'}],
      vf,
    );
  }
  if (
    (strategy === 'jingpin' || strategy === 'pinpai') &&
    price !== null &&
    price >= 30 &&
    revenue !== null &&
    revenue >= 6000
  ) {
    if (patentClean === true) {
      return pick(
        SUPPLY_MODES,
        'mold',
        `单价 $${r2(price)}、月销额 $${Math.round(revenue)}，模具钱摊得开；专利初筛干净，可以走私模做独占外观。`,
        [
          ...ev,
          {label: '月销额', value: Math.round(revenue), unit: '美元', caliber: '推算', source: '月销 × 售价'},
          {label: '专利', value: '未命中中高风险', unit: '', caliber: '实测', source: 'patent_search'},
        ],
        vf,
      );
    }
    vf.push({
      label: '外观专利',
      how: '拿产品图去做外观专利图搜（450 额度/次），或委托代理做 FTO',
      ifUnverified: '专利没查/没查清：私模投进去可能白投，开模前必须过这一关',
    });
    return pick(
      SUPPLY_MODES,
      'remold',
      `单价 $${r2(price)}、月销额 $${Math.round(revenue)}，撑得起改模；但专利状态没确认，先小改结构（不动整体外观），别直接上私模。`,
      ev,
      vf,
    );
  }
  if (price !== null && price >= 35 && revenue !== null && revenue >= 6000) {
    return pick(
      SUPPLY_MODES,
      'remold',
      `单价 $${r2(price)}、月销额 $${Math.round(revenue)}：改一处结构/加个配件就能做出差异，模具钱不重。`,
      [...ev, {label: '月销额', value: Math.round(revenue), unit: '美元', caliber: '推算', source: '月销 × 售价'}],
      vf,
    );
  }
  // 重量没采到、但算账用了卖家给的假设（平台不回重量 + --assume-weight-kg，2026-12-08）：明说"按假设算的"，不说"运费算不出"
  const assumed = NUM(c?.weightAssumedKg);
  return pick(
    SUPPLY_MODES,
    'spot',
    `单价 ${price === null ? '缺' : `$${r2(price)}`}、重量 ${weight !== null ? `${r2(weight)}kg` : assumed !== null ? `按假设 ${r2(assumed)}kg（平台不回重量）` : '缺'}：先换包装/换色/加配件做微差异，不值得开模。`,
    ev,
    weight !== null
      ? vf
      : [
          {
            label: '单品重量',
            how: '拿样称重，或问 1688 包装重量（含包装）',
            ifUnverified:
              assumed !== null
                ? `重量是按你给的假设 ${r2(assumed)}kg 算的：运费跟着这个假设走，拿样称重后再核`
                : '重量没采到：运费与是否该开模都判断不了',
          },
        ],
  );
}
/**
 * ③ 品牌策略。
 * 白牌不是"低端"，是"先不投品牌资产"——由评论规模与打法决定，不由人的偏好决定。
 */
export function brandModeOf(c, {strategy = 'jingpu'} = {}) {
  const review = NUM(c?.reviewCount);
  const star = NUM(c?.star);
  const ev = [];
  if (review !== null)
    ev.push({label: '评论数', value: Math.round(review), unit: '条', caliber: '实测', source: '榜单回包'});
  if (star !== null)
    ev.push({label: '评分', value: Math.round(star * 10) / 10, unit: '星', caliber: '实测', source: '榜单回包'});
  // 店铺画像（--recon 采）：同款卖家是不是品牌店，直接决定"白牌起步"要不要先解决品牌词壁垒。
  // 不新造阈值——店铺数据没有可追溯的拐点，只作为依据与核对项。
  const shop = shopOf(c);
  ev.push(...shopEvidence(c));
  const brandedVerify = shop?.looksBranded
    ? [
        {
          label: '对手是不是品牌店',
          how: `${shop.name ?? '同款卖家'}的店铺类型是「${shop.shopType}」：去前台确认这个类目有没有品牌词壁垒、品牌店占了多少首页位`,
          ifUnverified: '品牌店占位没核：白牌可能一上来就撞品牌词',
        },
      ]
    : [];

  if (strategy === 'puhuo') {
    return pick(
      BRAND_MODES,
      'white',
      '铺货不投品牌资产：品牌投入要靠复购摊，铺货是"测出一个是一个"，不适用。',
      ev,
      brandedVerify,
    );
  }
  if (strategy === 'pinpai') {
    return pick(BRAND_MODES, 'own', '品牌化必须自有品牌：商标 + 旗舰店 + A+ 内容，否则复购落在平台不在你这。', ev, [
      {
        label: '复购证据',
        how: '看类目 top 品的回头客占比（Customers Say / 品牌旗舰店数据），确认这个品有复购',
        ifUnverified: '没有复购证据：品牌化投入可能打在一个一次性需求上',
      },
      {
        label: '品牌词搜索量',
        how: '查这个细分类目的品牌词搜索量（keyword_detail）',
        ifUnverified: '没有品牌词数据：品牌能不能立起来判不了',
      },
    ]);
  }
  if (review !== null && review >= 500 && star !== null && star >= 4.3) {
    return pick(
      BRAND_MODES,
      'own',
      `评论 ${Math.round(review)} 条、评分 ${Math.round(star * 10) / 10}：这个位置已经有品牌资产的价值，值得注册商标做自有品牌。`,
      ev,
    );
  }
  return pick(
    BRAND_MODES,
    'white',
    `评论 ${review === null ? '缺' : `${Math.round(review)} 条`}：还没到要建品牌的位置，白牌起步、把预算留给测款。`,
    ev,
    [
      ...(review === null
        ? [{label: '评论数', how: '去前台看这个 ASIN 的评论条数', ifUnverified: '评论数没采到：品牌策略只能先按白牌'}]
        : []),
      ...brandedVerify,
    ],
  );
}

/**
 * ④ 履约方式。
 * 判据只有两条硬约束：重量（履约费按分档）、单价（低单价承担不了头程与仓储）。
 * 平台自己的仓（WFS / Temu 托管）单独处理。
 */
export function fulfillmentModeOf(c, {platform = 'amazon', currency = null} = {}) {
  const weight = NUM(c?.weightKg);
  const price = usdPriceOf(c, currency);
  const ev = [];
  if (weight !== null)
    ev.push({label: '单件重量', value: r2(weight), unit: 'kg', caliber: '实测', source: 'product_detail'});
  if (price !== null) ev.push({label: '售价', value: r2(price), unit: '美元', caliber: '实测', source: '榜单回包'});

  const p = String(platform ?? '').toLowerCase();
  if (p === 'temu') {
    return pick(
      FULFILLMENT_MODES,
      'platform',
      'Temu 的履约主体是平台：定价权也在平台手上，毛利被核价压，账要按托管模式分开算。',
      ev,
    );
  }
  if (p === 'walmart') {
    return pick(
      FULFILLMENT_MODES,
      'platform',
      'Walmart 走 WFS（或自发货）：WFS 费率与尺寸重量上限要先核，超限就不能入仓。',
      ev,
      [
        {
          label: 'WFS 尺寸重量上限',
          how: '查 Walmart Marketplace Learn 的 WFS 禁售与尺寸重量上限',
          ifUnverified: '没核上限：可能备了货进不了仓',
        },
      ],
    );
  }
  if (weight === null) {
    // 算账用了人工重量假设时（2026-12-08）：仓费是按假设算的，核对项照实说
    const assumed = NUM(c?.weightAssumedKg);
    return pick(
      FULFILLMENT_MODES,
      'fba',
      '判不了：没有实测重量，平台仓费与头程只能按假设估。默认先按 FBA 沟通，但不作为结论。',
      ev,
      [
        {
          label: '单品重量/尺寸',
          how: '拿样称重并量三边；或问 1688 包装重量',
          ifUnverified:
            assumed !== null
              ? `重量是按你给的假设 ${r2(assumed)}kg 算的：仓费跟着这个假设走，拿样称重后再核`
              : '没有重量：FBA 还是 FBM、运费多少、毛利多少全部算不出',
        },
      ],
    );
  }
  if (weight > 2) {
    return pick(
      FULFILLMENT_MODES,
      'fbm',
      `单件 ${r2(weight)}kg：平台仓费按分档跳，这个重量走平台仓会吃掉毛利，自发货/海外仓更合适。`,
      ev,
    );
  }
  if (price !== null && price > 80) {
    return pick(
      FULFILLMENT_MODES,
      'overseas',
      `单价 $${r2(price)}：高客单值得用海外仓换 3–5 天时效，退货处理也更可控。`,
      ev,
    );
  }
  return pick(FULFILLMENT_MODES, 'fba', `单件 ${r2(weight)}kg、售价 $${r2(price)}：走平台仓，吃 Prime 流量。`, ev);
}
/**
 * 一个品 × 一个策略 → 四维组合。
 * @returns {{strategy, supply, brand, fulfillment}}
 */
/**
 * 平台自有模式轴的推荐（2026-12-01）。
 *
 * 关键认识：**模式选择主要取决于卖家能力，不取决于品的数据**。
 * 有没有海外仓、有没有当地主体、有没有直播团队——这些品的数据里没有，也不该由程序猜。
 * 所以这里只做三件事：
 *   ① 给一个"什么都不具备时唯一能走"的默认模式；
 *   ② 把其他模式需要的**能力前提**和**代价**列出来，让卖家自己对号入座；
 *   ③ 用能拿到品数据的地方给风险提示（重量、毛利）。
 * 不做的：不假装能替卖家判断"你有没有海外仓"。
 */
export function platformModeOf(c, {platform = 'amazon', currency = null} = {}) {
  const p = String(platform ?? '').toLowerCase();
  const cat = platformModesOf(p);
  if (!cat)
    return {
      axis: null,
      id: null,
      name: '判不了',
      why: `没有 ${p} 的模式定义：不许套亚马逊`,
      alternatives: [],
      evidence: [],
      verify: [],
    };
  const weight = NUM(c?.weightKg);
  const price = usdPriceOf(c, currency);
  const margin = NUM(c?.econ?.marginPct);
  const ev = [];
  if (weight !== null)
    ev.push({label: '单件重量', value: r2(weight), unit: 'kg', caliber: '实测', source: 'product_detail'});
  // 实测重量没有、算账用了卖家给的假设：依据里写明是假设，别让人读成实测（2026-12-08）
  else if (NUM(c?.weightAssumedKg) !== null)
    ev.push({
      label: '单件重量（你给的假设）',
      value: r2(NUM(c?.weightAssumedKg)),
      unit: 'kg',
      caliber: '假设',
      source: '--assume-weight-kg',
    });
  // Temu 全托管供货价账（2026-12-09）：榜上的价是平台定的零售价、不是卖家的收入；账算了就把四个数和保本拿货价摆出来
  const temuAcc = c?.econ?.temu ?? null;
  if (price !== null) {
    ev.push(
      temuAcc
        ? {
            label: '美元售价（平台零售价，不是你的收入）',
            value: r2(price),
            unit: '美元',
            caliber: '实测',
            source: '榜单回包',
          }
        : {label: '美元售价', value: r2(price), unit: '美元', caliber: '实测', source: '榜单回包'},
    );
  }
  if (margin !== null) {
    ev.push({
      label: '毛利率',
      value: Math.round(margin * 10) / 10,
      unit: '%',
      caliber: '推算',
      source: temuAcc?.ok ? 'temu-supply-account（供货价口径：收入是供货价）' : 'unit-economics（售价口径）',
    });
  }
  if (temuAcc?.ok) {
    ev.push({
      label: '供货价（你报的）',
      value: r2(temuAcc.supplyPriceCny),
      unit: '元/件',
      caliber: '假设',
      source: '--temu-supply-price',
    });
    ev.push({
      label: '平台扣点',
      value: r2(temuAcc.commissionCny),
      unit: '元/件',
      caliber: '推算',
      source: `后台扣点率 ${temuAcc.commissionPct}% × 扣运费后的零售价（--temu-commission-pct）`,
    });
    ev.push({
      label: '保本拿货价',
      value: r2(temuAcc.maxPurchasePriceCny),
      unit: '元/件',
      caliber: '推算',
      source: '供货价 − 平台扣点 − 国内段运费',
    });
  }
  // 店铺画像（--recon 采）：同款卖家怎么运营，是"这个平台的这条模式在这个类目跑不跑得通"的直接证据。
  // 只加依据与核对项，不替卖家判断"你有没有海外仓/当地主体"。
  const shop = shopOf(c);
  ev.push(...shopEvidence(c));

  const mk = (id, why, verify = []) => {
    const m = cat.modes[id];
    return {
      axis: cat.axis,
      id,
      name: m.name,
      what: m.what,
      risk: m.risk,
      why,
      // 其他模式 + 各自的能力前提：让卖家自己对号入座，而不是程序替他判
      alternatives: Object.values(cat.modes)
        .filter((x) => x.id !== id)
        .map((x) => ({id: x.id, name: x.name, need: x.when, risk: x.risk})),
      evidence: ev,
      verify,
    };
  };

  if (p === 'temu') {
    const v = [
      {
        label: '海外仓/跨境履约能力',
        how: '你现在有没有海外仓或能做跨境直发？没有就只能全托管',
        ifUnverified: '没有履约能力：全托管是唯一选择，定价权交给平台',
      },
    ];
    // 同款对手的托管模式（--recon 采到才算）：半托管有人跑通 ≠ 你也能跑，但至少说明这条路在这个类目不被平台卡死
    const semi = shop?.managedType ? /半托管|semi/i.test(String(shop.managedType)) : null;
    if (semi === true) {
      v.push({
        label: '半托管要做到哪一档',
        how: '同款对手做的是半托管：先确认你走 Y1（海外仓备货）还是 Y2（国内直发约 14 天）——两档的成本与时效差很多',
        ifUnverified: '没有定 Y1/Y2：半托管的履约成本算不出来',
      });
    }
    if (margin !== null && margin < 35) {
      return mk(
        'full',
        `毛利只有 ${Math.round(margin * 10) / 10}%，全托管下平台核价会把这层薄毛利再压一遍——这个价位的品进 Temu 要非常小心。`,
        v,
      );
    }
    if (semi === true) {
      return mk(
        'full',
        `同款对手在做${shop.managedType}（店铺 Top500 月销额 ${shop.salesAmount === null ? '未采到' : `$${Math.round(shop.salesAmount)}`}）：说明这个品有跨境直发/海外仓这条路，但核价权仍在平台；没有履约能力时全托管仍是唯一选择。`,
        v,
      );
    }
    return mk(
      'full',
      'Temu 默认从全托管起：卖家只管供货，定价/物流/售后归平台。想拿回定价权就要有海外仓（半托管 Y1）或能接受 14 天履约（Y2）。',
      v,
    );
  }
  if (p === 'tiktok') {
    const v = [
      {
        label: '内容产能',
        how: '你能自己拍短视频/开播，还是只能靠达人寄样？',
        ifUnverified: '没有内容团队：只能走达人带货',
      },
    ];
    if (shop?.looksBranded) {
      v.push({
        label: '官方店占位',
        how: `同款卖家是「${shop.shopType}」（${shop.name ?? '店名未采到'}）：去看它的短视频/直播是不是主流量来源，别默认达人带货能绕开品牌内容`,
        ifUnverified: '官方店的内容打法没核：可能你寄样的达人全在给它导流',
      });
    }
    if (shop?.fans !== null && shop?.fans !== undefined) {
      return mk(
        'affiliate',
        `同款店铺粉丝 ${shop.fans}、类型「${shop.shopType ?? '未采到'}」：TikTok 是"货找人"，最容易起步的还是达人带货（寄样+设佣）；有粉丝底子的对手已经在自播/短视频上占了位。`,
        v,
      );
    }
    return mk(
      'affiliate',
      'TikTok 是"货找人"：没有内容就没有流量。最容易起步的是达人带货（寄样+设佣），自播和自建短视频要有人。',
      v,
    );
  }
  if (p === 'shopee') {
    const v = [
      {
        label: '当地主体与本地仓',
        how: '你有没有当地公司主体和本地仓？没有就只能开跨境店',
        ifUnverified: '没有当地主体：只能跨境店，时效 5–15 天、权重更低',
      },
    ];
    if (shop?.shopType) {
      v.push({
        label: '同款店铺类型',
        how: `同款卖家是「${shop.shopType}」（${shop.location ?? shop.name ?? '位置未采到'}）：看它是不是本土店——本土店有流量倾斜，跨境店跟它同台要接受权重更低`,
        ifUnverified: '对手店铺类型没核：本土店与跨境店的权重差多少判不了',
      });
    }
    const t = shop?.shopType ? String(shop.shopType) : '';
    if (/本土|local/i.test(t) && !/跨境|cross/i.test(t)) {
      return mk(
        'crossBorder',
        `同款卖家是本土店（${shop.name ?? shop.location ?? '店名未采到'}）：这个类目是本土店在打，你没有当地主体就只能先跨境店跑量，别指望同台拼时效。`,
        v,
      );
    }
    return mk('crossBorder', 'Shopee 本土店与跨境店是两套成本结构，不是运营深浅：没有当地主体就只能走跨境店。', v);
  }
  if (p === 'walmart') {
    if (weight !== null && weight > 2)
      return mk('sfs', `单件 ${r2(weight)}kg，超出 WFS 常规尺寸重量带的概率高：先按自发货核费，别默认能入仓。`);
    if (weight === null) {
      return mk(
        'sfs',
        '判不了该走 WFS 还是自发货：没有重量就核不了 WFS 尺寸重量上限。默认先按自发货沟通，但不作为结论。',
        [{label: '单品重量/尺寸', how: '拿样称重并量三边', ifUnverified: '没有重量：WFS 能不能入仓、运费多少都算不出'}],
      );
    }
    return mk('wfs', `单件 ${r2(weight)}kg，在 WFS 常规范围内：入仓换流量权重，比自发货划算。`);
  }
  // amazon 沿用 fulfillmentModeOf 的判法，这里只做统一出口
  const f = fulfillmentModeOf(c, {platform: p, currency});
  return {
    axis: cat.axis,
    id: f.id,
    name: f.name,
    what: f.what,
    risk: f.costNote,
    why: f.why,
    alternatives: Object.values(cat.modes)
      .filter((x) => x.id !== f.id)
      .map((x) => ({id: x.id, name: x.name, need: x.when, risk: x.risk})),
    evidence: ev,
    verify: f.verify ?? [],
  };
}
export function planOf(candidate, {strategy = 'jingpu', platform = 'amazon', currency = null} = {}) {
  return {
    strategy,
    supply: supplyModeOf(candidate, {strategy, currency}),
    brand: brandModeOf(candidate, {strategy}),
    // 平台自有模式轴（Temu 托管 / TikTok 内容 / Shopee 主体 / Walmart 履约），没有就用通用履约
    platform: platformModeOf(candidate, {platform, currency}),
  };
}
