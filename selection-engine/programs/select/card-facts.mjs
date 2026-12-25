// card-facts.mjs — 方案卡的情报与组装（cardOf / factsOf）：从 card.mjs 按职责拆出

import {STRATEGIES} from '../../knowledge/playbooks.mjs';
import {planOf} from './modes.mjs';
import {CRITICAL_KEYS, NUM, evaluateLine, lineScore, r2, shortfallOf, thesisOf} from './card-eval.mjs';

// ── 情报：已经采到、但以前从没进过结论的数据 ────────────────────────────
//
// 2026-12-01 自查发现：这 7 个接口在深挖阶段**一直在花钱采**，却从没出现在结论里——
//   广告结构 / 流量词 / 自然位排名 / 卖家画像 / 变体族 / 评论原文 / 日销序列。
// 它们不适合当"硬线"（没有可追溯的阈值），但**非常适合当情报**：对手在打什么词、
// 靠什么词来流量、是几国卖家、有几个变体。所以单独一段呈现，明确标注"情报，不是判据"。
// 这一段不参与 verdict——拿不到就写"没采到"，不影响结论。
export const MISS = '没采到';

/**
 * 一个品 × 一个选品策略 → 一张卡。
 * @returns {{id, market, strategy, verdict:'能做'|'擦线'|'不做', score, thesis, plan, facts, evidence, failed, verify, action, exit}}
 */
export function cardOf(candidate, {strategy, market = null, settings = {}, meta = {}, platform = 'amazon'} = {}) {
  const st = strategy ?? STRATEGIES.jingpu;
  const ctx = {candidate, market, settings, meta};
  const evidence = [];
  const failed = [];
  const verify = [];
  const scores = [];
  for (const line of st.lines) {
    const r = evaluateLine(line, ctx);
    const base = {
      key: line.key,
      label: line.label,
      value: r.value,
      threshold: r.threshold,
      op: line.op,
      unit: line.unit,
      caliber: line.caliber,
      source: line.source,
      note: r.note,
      thresholdNote: r.thresholdNote,
      kind: line.kind,
    };
    const ratio = r.status === 'fail' ? shortfallOf(line, r.value) : null;
    const score = lineScore(r.status, ratio);
    if (score !== null) scores.push(score);
    if (r.status === 'pass') evidence.push(base);
    else if (r.status === 'fail') {
      failed.push({...base, why: line.ifFail, ratio, critical: CRITICAL_KEYS.has(line.key)});
    } else {
      // 参考线缺数据只是个提醒；否决线缺数据才是"你去核"的硬缺口。
      // 重量是人工假设的（平台不回重量、卖家给了 --assume-weight-kg，2026-12-08）：运费已经按假设算了，核对项要说"拿样称重后再核"，不说"运费算不出"
      const assumedW = line.key === 'product.weightKgMax' ? NUM(candidate?.weightAssumedKg) : null;
      verify.push({
        key: line.key,
        label: line.label,
        threshold: r.threshold,
        op: line.op,
        unit: line.unit,
        thresholdNote: r.thresholdNote,
        how: line.how,
        ifUnverified:
          assumedW !== null
            ? `重量没采到：账是按你给的假设 ${r2(assumedW)}kg 算的（运费、履约费都跟着这个假设走），拿样称重后再核`
            : line.ifUnverified,
        required: line.kind === '否决',
      });
    }
  }
  const vetoFailed = failed.filter((f) => f.kind === '否决');
  // 三档结论：一票否决 → 不做；差得远（>50%）→ 不做；只差一点 → 擦线；全过 → 能做
  const criticalFailed = failed.filter((f) => f.critical);
  // 参考线（kind='参考'）不参与"差一半就不做"：它是官方指标/情报，缺或不足只扣分降档，不能单独判死。
  const farFailed = failed.filter((f) => f.kind !== '参考' && f.ratio !== null && f.ratio >= 0.5);
  const verdict = criticalFailed.length || farFailed.length ? '不做' : failed.length ? '擦线' : '能做';
  const score = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) : null;
  // 四维组合：不管是"能做"还是"不做"都给，读者要知道"如果做，怎么搭"
  // currency 必须传进去：非美元站拿本地币种价格比美元阈值会判错
  const plan = planOf(candidate, {strategy: st.id, platform, currency: meta?.currency ?? null});
  // 三个维度的核对项并进卡的核对清单（跟着策略的核对项一起排）
  for (const dim of [plan.supply, plan.brand, plan.platform]) {
    for (const v of dim.verify ?? [])
      verify.push({
        key: `${dim.id}`,
        label: v.label,
        threshold: null,
        op: null,
        unit: '',
        how: v.how,
        ifUnverified: v.ifUnverified,
        required: true,
        dim: dim.axis ?? dim.name,
      });
  }
  return {
    id: String(candidate?.id ?? '').toUpperCase(),
    market: candidate?.market ?? market?.name ?? null,
    productType: candidate?.productType ?? null,
    title: candidate?.title ?? null,
    strategy: st.id,
    verdict,
    score,
    thesis:
      verdict !== '不做'
        ? thesisOf(
            evidence.filter((e) => e.kind === '否决'),
            st,
          )
        : `${(criticalFailed[0] ?? farFailed[0] ?? vetoFailed[0])?.label ?? '硬线'}没过：${(criticalFailed[0] ?? farFailed[0] ?? vetoFailed[0])?.why ?? ''}`,
    plan,
    // 情报：已经采到但本来不进结论的 7 个接口（广告结构/流量词/排名/卖家/变体/评论/日销）
    facts: factsOf(candidate, market),
    evidence,
    failed,
    failedVeto: vetoFailed,
    verify,
    requiredVerify: verify.filter((v) => v.required),
    action: {
      ...st.action,
      budgetUsd: NUM(candidate?.capital?.cashRequiredUsd),
      paybackMonths: NUM(candidate?.capital?.paybackMonths),
    },
    exit: Array.isArray(candidate?.exitRules) && candidate.exitRules.length ? candidate.exitRules : st.exit,
    costBasis: candidate?.econ?.costBasis ?? null,
    price: candidate?.price ?? null,
    priceUsd: candidate?.priceUsd ?? null,
    salesMonthly: candidate?.salesMonthly ?? null,
    reviewCount: candidate?.reviewCount ?? null,
    star: candidate?.star ?? null,
  };
}
/**
 * @returns {Array<{label:string, value:string, note:string|null, source:string}>}
 */
export function factsOf(candidate, market = null) {
  const c = candidate ?? {};
  const facts = [];
  const s = c.signals ?? null;
  pushSerpFact(c, facts);
  pushLowPriceFact(market, facts);
  pushShopFact(c, facts);
  pushContentFact(s, facts);
  pushAdsFact(s, facts);
  pushTrafficFact(s, facts);
  pushRankFact(s, facts);
  pushSellerFact(s, facts);
  pushVariationsFact(c, facts);
  pushReviewsFact(c, facts);
  pushTrendFact(c, facts);
  pushSalesTrendFact(c, facts);
  return facts;
}

function pushSerpFact(c, facts) {
  // 侦察（--recon=N 才采）：前 20 自然位里低评论品占几个——这直接回答"新人挤不挤得进前两页"
  if (c.serpSlots) {
    const x = c.serpSlots;
    if (x.error) facts.push({label: '搜索结果前 20 位', value: MISS, note: x.error, source: 'keyword_search_results'});
    else {
      const organic = Number(x.organic);
      const low100 = Number(x.lowReview100);
      const known = Number.isFinite(organic) && organic > 0 && Number.isFinite(low100);
      const share = known ? Math.round((low100 / organic) * 1000) / 10 : null;
      facts.push({
        label: '搜索结果前 20 位',
        value: known ? `评论<100 占 ${low100}/${organic}（${share}%）` : '低评论数没采到',
        note: [
          // 参考线摆在旁边，读者不用自己记阈值（选品八指标之六）
          known ? `选品参考线是 25%，${share >= 25 ? '达到' : '没达到'}` : null,
          known ? `其中「评论<100 且月销额≥$5,000」${x.lowReview100HighRevenue ?? '?'} 个（指标七）` : null,
          x.lowReview !== undefined ? `评论<200 有 ${x.lowReview} 个` : null,
          `${x.brands} 个品牌${x.ourPos ? `；我们的品在第 ${x.ourPos} 位` : '；我们的品不在前 20'}`,
        ]
          .filter(Boolean)
          .join('｜'),
        source: 'keyword_search_results',
      });
    }
  }
}

function pushLowPriceFact(market, facts) {
  if (market?.lowPriceBand) {
    const b = market.lowPriceBand;
    if (b.error) facts.push({label: '低价商城同类', value: MISS, note: b.error, source: 'category_low_price_search'});
    else if (b.notListed) {
      facts.push({
        label: '低价商城同类',
        value: '不在低价榜上',
        note: `全站低价类目前 ${b.scanned ?? '?'} 里没有这个类目——低价带还没压到这里`,
        source: 'category_low_price_search',
      });
    } else {
      const share = b.lowPriceSalesShare;
      facts.push({
        label: '低价商城同类',
        value: share === null || share === undefined ? '上榜' : `低价段占类目销量 ${Math.round(share * 10) / 10}%`,
        note:
          [
            b.lowPrice?.productCount !== undefined ? `低价品 ${b.lowPrice.productCount} 个` : null,
            b.quality?.avgPrice ? `均价 $${b.quality.avgPrice}` : null,
          ]
            .filter(Boolean)
            .join('、') || null,
        source: 'category_low_price_search',
      });
    }
  }
}

function pushShopFact(c, facts) {
  // 店铺画像（Shopee/Temu 没有对手信号，但店铺侧信息能看）
  if (c.shopProfile) {
    const shop = c.shopProfile;
    if (shop.error) facts.push({label: '卖家店铺', value: MISS, note: shop.error, source: 'shop_request'});
    else {
      const bits = [
        shop.managedType ? `模式 ${shop.managedType}` : null,
        shop.shopType ? `${shop.shopType}` : null,
        shop.shopStar !== null && shop.shopStar !== undefined ? `评分 ${shop.shopStar}` : null,
        shop.productCount !== null && shop.productCount !== undefined ? `在售 ${shop.productCount} 个` : null,
        shop.fansCount !== null && shop.fansCount !== undefined ? `粉丝 ${shop.fansCount}` : null,
        shop.monthlySaleAmount !== null && shop.monthlySaleAmount !== undefined
          ? `月销额 $${Math.round(shop.monthlySaleAmount)}`
          : null,
      ].filter(Boolean);
      facts.push({
        label: '卖家店铺',
        value: bits.join(' / ') || '已采到',
        note: shop.name ? `店铺名 ${shop.name}` : null,
        source: 'shop_request / shop_search',
      });
    }
  }
}

function pushContentFact(s, facts) {
  if (s?.content) {
    // 内容平台（TikTok）：谁在带、带得动不动。样本不足只当参考，不拿三五条视频下结论。
    const ct = s.content;
    const bits = [
      ct.creators ? `带货达人 ${ct.creators}` : null,
      ct.videos ? `相关视频 ${ct.videos}` : null,
      ct.effectiveVideos ? `有播放数据 ${ct.effectiveVideos}` : null,
    ]
      .filter(Boolean)
      .join(' / ');
    facts.push({
      label: '带货内容',
      value: bits || '没采到',
      note:
        [
          ct.sampleSufficient === false ? '样本不足，只作参考' : null,
          ct.topAuthorViewShare !== null && ct.topAuthorViewShare !== undefined
            ? `最高达人占播放 ${ct.topAuthorViewShare}%`
            : null,
          ct.topCreators?.length ? `达人有 ${ct.topCreators.slice(0, 2).join('、')}` : null,
        ]
          .filter(Boolean)
          .join('｜') || null,
      source: 'tiktok_author_search_from_name / tiktok_video_search_from_name',
    });
  }
}

function pushAdsFact(s, facts) {
  if (s?.ads) {
    const a = s.ads;
    if (a.keywordCount > 0) {
      facts.push({
        label: '对手广告投放',
        value: `${a.keywordCount} 个词 / ${a.campaignCount} 个广告组`,
        note: a.sample?.length ? `词例：${a.sample.slice(0, 4).join('、')}` : null,
        source: 'product_sp_ad_structure',
      });
    } else
      facts.push({
        label: '对手广告投放',
        value: MISS,
        note: a.records === 0 ? '这个 ASIN 没有在投 SP 广告（或没被采到）' : null,
        source: 'product_sp_ad_structure',
      });
  }
}

function pushTrafficFact(s, facts) {
  if (s?.traffic) {
    const t = s.traffic;
    if (t.count > 0) {
      const top = (t.top ?? [])
        .slice(0, 3)
        .map((x) => `${x.keyword}${x.volume ? `(${Math.round(x.volume)})` : ''}`)
        .join('、');
      facts.push({
        label: '流量词结构',
        value: `${t.count} 个词有曝光`,
        note: top ? `量最大的：${top}` : null,
        source: 'product_traffic_terms',
      });
    } else facts.push({label: '流量词结构', value: MISS, note: null, source: 'product_traffic_terms'});
  }
}

function pushRankFact(s, facts) {
  if (s?.rank?.points > 0) {
    facts.push({
      label: '自然位排名',
      value: `最好 ${s.rank.min} / 最差 ${s.rank.max} / 摆动 ${s.rank.swing}`,
      note: `样本 ${s.rank.points} 个点`,
      source: 'product_ranking_trend_by_keyword',
    });
  }
}

function pushSellerFact(s, facts) {
  if (s?.seller) {
    const sel = s.seller;
    facts.push({
      label: '卖家画像',
      value:
        [
          sel.nationality,
          sel.productCount !== null ? `在售 ${sel.productCount} 个` : null,
          sel.feedback !== null ? `反馈 ${sel.feedback}` : null,
        ]
          .filter(Boolean)
          .join(' / ') || MISS,
      note: sel.name ? `卖家名 ${sel.name}` : null,
      source: 'seller_detail',
    });
  }
}

function pushVariationsFact(c, facts) {
  if (c.variations) {
    const n = Number(c.variations.count);
    facts.push({
      label: '变体族',
      value: Number.isFinite(n) && n > 0 ? `${n} 个变体` : MISS,
      note:
        (c.variations.variants ?? [])
          .slice(0, 3)
          .map((v) => v.property)
          .filter(Boolean)
          .join(' / ') ||
        c.variations.error ||
        null,
      source: 'product_variations',
    });
  }
}

function pushReviewsFact(c, facts) {
  if (c.reviews?.raw?.count !== undefined) {
    const r = c.reviews.raw;
    facts.push({
      label: '评论原文',
      value: `${r.count ?? 0} 条`,
      note: r.lowStarCount !== undefined ? `其中 ≤3 星 ${r.lowStarCount} 条` : null,
      source: 'product_reviews',
    });
  }
}

function pushTrendFact(c, facts) {
  if (c.trend && Number.isFinite(c.trend.growthPct)) {
    facts.push({
      label: '近 3 月销量走势',
      value: `${c.trend.growthPct > 0 ? '+' : ''}${Math.round(c.trend.growthPct)}%`,
      note: `${c.trend.points} 个数据点`,
      source: 'product_trend',
    });
  }
}

function pushSalesTrendFact(c, facts) {
  if (c.salesTrend && c.salesTrend.points > 0) {
    facts.push({
      label: '日销快照',
      value: `${c.salesTrend.points} 个点`,
      note: c.salesTrend.note ?? null,
      source: 'CLI AsinSalesVolume',
    });
  }
}
