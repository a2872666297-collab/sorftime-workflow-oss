// rules-product.mjs — 主词选择、详情事实回填、广告闸与 0 积分早筛（2026-12-18 由 rules.mjs 拆出，F-008）。
import {headNouns, isMissing, round, singular, volumeOf} from './rules-data.mjs';
import {designPatentRiskCue, giftSeasonalCue, petCategoryOf} from './product-rules.mjs';
import {isKnownBrand} from '../../knowledge/known-brands.mjs';

/**
 * 主词怎么定：优先"和这个品标题有共同核心词、且搜索量最大"的词——
 * 2026-11-25 实测教训：直接取类目里搜索量最大的词，会把 $15.99 的层板按 "book shelf"
 * 这种大词算广告费（每单 $39.72），结论必然打不正。
 * 没有共同词时退回搜索量最大，并在 by 里写明。
 */
export function chooseMainKeyword(keywords, grouping, productTitle = null, {needAd = false} = {}) {
  // needAd（2026-12-03）：这个主词要拿去算"每单广告费 = CPC ÷ 转化率"时，只在 CPC 和转化率都齐全的词里挑。
  // 实跑教训：宠物垫类目按"共同词最多"选了 muddy mat dog bed（搜索量第 12），这个词没有转化率 → 整个类目 20 条品
  // 全部"广告费占售价比算不出"，连 0.98kg、履约费 23.8% 的正主都只能算待核；而排第 1 的 dog bed 两项齐全。
  // 全表都没有广告数据时保持原样（照实报"算不出"，不拿没数据的词凑）
  const all = (keywords ?? []).filter((k) => !isMissing(volumeOf(k)));
  const hasAd = (k) => !isMissing(k.cpc) && !isMissing(k.purchaseCvr) && k.purchaseCvr > 0;
  const ranked = (needAd && all.some(hasAd) ? all.filter(hasAd) : all).sort((a, b) => volumeOf(b) - volumeOf(a));
  if (!ranked.length) return {main: null, by: null, ranked};
  const titleHeads = new Set(productTitle ? headNouns(productTitle) : []);
  const toks = (k) =>
    String(k.keyword ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(singular);
  // 共同词多的更贴本品（shelf bracket 对层板有 2 个共同词，book shelf 只有 1 个），先按共同词数再按搜索量
  const shared = (k) => toks(k).filter((t) => titleHeads.has(t)).length;
  const overlap = titleHeads.size
    ? ranked.filter((k) => shared(k) > 0).sort((x, y) => shared(y) - shared(x) || volumeOf(y) - volumeOf(x))
    : [];
  if (overlap.length) {
    const core = grouping?.ok
      ? new Set(
          grouping.value.groups
            .filter((g) => g.intent === 'core')
            .flatMap((g) => g.keywords.map((x) => String(x).toLowerCase())),
        )
      : null;
    const pick = (core && overlap.find((k) => core.has(String(k.keyword).toLowerCase()))) || overlap[0];
    return {main: pick.keyword, by: '与本品标题共同词最多，其中搜索量最大', ranked};
  }
  if (grouping?.ok) {
    const core = new Set(grouping.value.groups.filter((g) => g.intent === 'core').flatMap((g) => g.keywords));
    const hit = ranked.find((k) => core.has(String(k.keyword).toLowerCase()));
    if (hit) return {main: hit.keyword, by: '核心词组里搜索量最大（与标题无共同词）', ranked};
  }
  return {main: ranked[0].keyword, by: '搜索量最大（与标题无共同词）', ranked};
}
/** 把单品事实贴到行上，算"履约费占售价""最长边""重量"。事实对象的字段名跨平台统一，由适配器负责归一 */
export function applyProductDetails(rows, details) {
  return (rows ?? []).map((row) => {
    const hit = details?.get?.(String(row.id));
    if (!hit) {
      // 这一批里没查到的行：以前查过（分轮查详情 / 补抽）就保留"查过"标记和已采到的事实。
      // 以前一律重置成"没查过"，分轮查的时候前几轮的详情等于白查——"整批超重"的判定失灵，还会去补抽
      return row.detailLookedUp ? row : {...row, detailLookedUp: false};
    }
    const share = hit.fulfillmentFee !== null && row.price > 0 ? round(hit.fulfillmentFee / row.price, 3) : null;
    const maxSide = hit.dimsCm ? Math.max(...hit.dimsCm) : null;
    return {
      ...row,
      // 月销补齐（2026-12-08）：榜单行缺月销（哨兵，Temu 畅销榜 12 月初起整榜如此）而详情带回真值的，
      // 用详情的数；行上已有真值的不覆盖（不拿 null 盖真值）
      salesMonthly: isMissing(row.salesMonthly) && !isMissing(hit.salesMonthly) ? hit.salesMonthly : row.salesMonthly,
      platformFulfilled: hit.platformFulfilled ?? null,
      fulfillmentFee: hit.fulfillmentFee ?? null,
      fulfillmentShare: share,
      weightKg: hit.weightKg ?? null,
      dimsCm: hit.dimsCm ?? null,
      maxSideCm: maxSide,
      sellerCountry: hit.sellerCountry ?? null,
      sellerName: hit.sellerName ?? null,
      detailLookedUp: true,
    };
  });
}

/**
 * 广告费闸。
 * 每单广告费 = CPC ÷ 购买转化率；占售价比 = 每单广告费 ÷ 售价。
 * 2026-11-25 实测：层板主词 CPC $1.13、转化 3.61% → 每单 $31.3，占 $39.99 售价的 78%。
 *
 * 两道用法不一样：
 *   - 市场级只判"数学上做不出来"：能付得起广告费所需的最低售价 = 每单广告费 ÷ 允许占比。
 *     这个价超过价格带上限（默认 $40）→ 整个类目不可能，直接跳过（hopeless）。
 *     用"类目均价"判会误杀：Place Mats 均价 $17，整类被毙，但类目里 $35 的品其实付得起——
 *     均价不是每一行，不能一票否决整个市场。
 *   - 品级用本品售价逐条判（share / pass），这才是真正决定"能不能做"的那道。
 * 缺数据不判（记 unknown），不当通过也不当排除。
 */
export function adGate({cpc, cvr, price, maxShare = 0.5, priceCeiling = null, symbol = '$'} = {}) {
  if (isMissing(cpc) || isMissing(cvr) || cvr <= 0) {
    return {
      pass: null,
      adCostPerOrder: null,
      share: null,
      minPrice: null,
      hopeless: null,
      reason: 'CPC / 转化率 有缺项，算不出广告费',
    };
  }
  const adCostPerOrder = cpc / (cvr / 100);
  const minPrice = maxShare > 0 ? adCostPerOrder / maxShare : null;
  const hopeless = priceCeiling !== null && minPrice !== null && minPrice > priceCeiling;
  const share = !isMissing(price) && price > 0 ? adCostPerOrder / price : null;
  const reason = hopeless
    ? `每单广告费 ${symbol}${round(adCostPerOrder, 2)}，要付得起至少卖 ${symbol}${round(minPrice, 2)}，超过价格带上限 ${symbol}${round(priceCeiling, 2)}`
    : share !== null && share > maxShare
      ? `每单广告费 ${symbol}${round(adCostPerOrder, 2)} 占类目均价 ${symbol}${round(price, 2)} 的 ${round(share * 100)}%，超过 ${round(maxShare * 100)}%；售价要 ≥ ${symbol}${round(minPrice, 2)} 才付得起`
      : null;
  return {
    pass: share === null ? null : share <= maxShare,
    adCostPerOrder: round(adCostPerOrder, 2),
    share: share === null ? null : round(share, 3),
    minPrice: round(minPrice, 2),
    hopeless,
    reason,
  };
}

/**
 * 品牌名是否出现在标题里（2026-12-02）。
 * 判"这条链接是不是靠牌子立着的"：品牌前置/带品牌词 = 品牌型号货，白牌卖家碰不得。
 * 只做字面判断，不做"这牌子大不大"的猜测——猜错会误杀通款。
 */
export const normBrandText = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
export function brandInTitle(brand, title) {
  const b = normBrandText(brand);
  const t = normBrandText(title);
  if (!b || b.length < 2) return false;
  const esc = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 词边界：避免 "command" 命中 "commanding"
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(t);
}

/**
 * 选品阶段 0 积分早筛防坑线（2026-12-02，均为自定预警线，只降「待核」不删品）：
 * 起因：2026-12-02 实跑 Battle Bunker 弹力带在 Resistance Bands（均价 $17、平均评论 6,086、近 3 月新品占比 0.2%）
 * 卖 $34.4（均价 2 倍），被标成"可做"排第一；花 54 次深挖积分后才查实是美国健身网红品牌，白牌按正常价卖直接亏穿。
 * 这几项数据在第一轮选品手里早就齐了，不用花深挖积分也能先亮红灯。
 */
export const EARLY_GUARDRAILS = Object.freeze({
  premiumPriceRatio: 1.6, // 售价 ≥ 类目正常价 × 1.6 → 疑似网红/站外品牌/高配套装溢价
  fallbackCheckRatio: 1.3, // 售价 ≥ 类目正常价 × 1.3 → 按类目正常价算白牌退路压力测试
  // 2026-12-03 基于历史 37 个干净全年日常类目实证分位数校准（平均评论 P50=2785, P75=4238；近3月新品占比 P50=0.67%, P75=1.85%）：
  // 以前 2000 评 / ≤1% 新品一刀切把猫抓板(2772)、文件盒(2369)、抽屉分隔(2637)、调料架(3304)、护膝(0.31%) 全杀光。
  // 现在 4500 评以上（如弹力带 6086 / 粘毛器 11749）才算超级红海；2500–4499 且 0% 新品（死水）才降待核；其余靠数据库真实捞 ≤150 评在售品验证。
  redOceanAvgReviews: 4500, // 类目平均评论 ≥ 4500 → 超级红海大盘，单品再好看也不直接标"可做"
  redOceanNewSharePct: 2, // 与高评论联用：近 3 月新品占比 ≤ 2% 属老链接焊死
  deadWaterAvgReviews: 2500, // 与 0% 新品联用：平均评论 ≥ 2500 且近 3 月新品占比为 0% → 死水老类目，降待核
  extremeLowNewSharePct: 0, // 近 3 月新品占比为 0% 且评论偏高时降待核；>0% 但 ≤1% 只记提示不误杀日常类目
  // ── 类目级前置排除线（2026-12-02 补，2026-12-03 实证校准）──
  amazonOwnedExcludePct: 35, // 亚马逊自营 ≥ 35%（如高尔夫球 84%、毛线 52%）→ 直接排除，不拉榜
  top3BrandExcludePct: 65, // 前三品牌 ≥ 65% 巨头焊死 → 直接排除，不拉榜
  redOceanExcludeReviews: 4500, // 平均评论 ≥ 4500 的超级红海（与品级 redOceanAvgReviews 拉齐）→ 盲扫直接排除，不拉榜
  redOceanExcludeNewSharePct: 2,
  priceBandExcludeRatio: 1.5, // 类目均价超预设售价上限 1.5 倍（如均价 $66 的大水管卷盘）→ 直接排除，不拉榜
});

/**
 * 严格类目硬线（2026-12-03，用户要"干净"）：环节 1 的隐赚路线默认用这一套。
 * 原来的 35% / 65% / 4500 是"极点红线"，放进来的类目照样有自营 24%、前三 52%、平均评论 3627 的；
 * 收紧到 15% / 45% / 1500 后这类类目不再进池。代价是出货变少，用 --seeds/--pages-per-seed 把池子翻大补回来。
 */
export const STRICT_MARKET_GATES = Object.freeze({
  // 2026-12-03 实跑校准：15% / 45% / 1500 太狠（50 个类目扫完 0 个可做），
  // 收到 25% / 55% / 2500：只挡"自营四分之一以上、前三过半、平均评论两千五"这三种明显焊死的类目
  amazonOwnedExcludePct: 25,
  top3BrandExcludePct: 55,
  redOceanExcludeReviews: 2500,
});

/**
 * 花深挖积分前的 0 成本必查项（不调接口，只凭已有字段提示人先核）。
 * 重点挡：① 新兴网红/独立站品牌（如 Battle Bunker）；② 非宠物动物造型外观专利；③ 季节/礼品向脉冲品。
 */
export function preDiveChecksOf(row, {siteCountry = null, premiumRatio = null, marketSeasonality = null} = {}) {
  const checks = [];
  const brand = String(row?.brand ?? '').trim();
  const isLocalSeller = Boolean(
    siteCountry && row?.sellerCountry && String(row.sellerCountry).toUpperCase() === String(siteCountry).toUpperCase(),
  );
  const highPremium = !isMissing(premiumRatio) && premiumRatio >= EARLY_GUARDRAILS.premiumPriceRatio;
  if (brand && !isKnownBrand(brand)) {
    const cues = [
      isLocalSeller ? `本土店（${String(row.sellerCountry).toUpperCase()}）` : null,
      highPremium ? `卖到类目正常价 ${round(premiumRatio, 1)} 倍` : null,
      brandInTitle(brand, row?.title) ? '标题自带品牌词' : null,
    ].filter(Boolean);
    if (cues.length) {
      checks.push(
        `先 0 成本搜品牌「${brand}」（${cues.join(' + ')}）：看有没有独立站或 YouTube/社媒大号，是网红/站外溢价品牌就直接跳过，别花积分深挖`,
      );
    }
  }
  const shapeCue = designPatentRiskCue(row?.title, {petCategory: petCategoryOf(row)});
  if (shapeCue) checks.push(shapeCue.reason);
  const giftCue = giftSeasonalCue(row?.title);
  if (giftCue) checks.push(giftCue.reason);
  if (
    marketSeasonality?.ok &&
    (marketSeasonality.level === 'pulse' ||
      (marketSeasonality.level === 'seasonal' && marketSeasonality.arrival?.missesPeak))
  ) {
    checks.push(
      `所在类目季节波动明显（峰谷比 ${marketSeasonality.peakToOffRatio}x，旺季 ${(marketSeasonality.peakMonths ?? []).join('/')} 月）${marketSeasonality.arrival?.missesPeak ? `；按海运 2 个月算预计 ${marketSeasonality.arrival.arrivalMonth} 月到仓，正好撞淡季` : ''}——先确认单品淡季还能出单再深挖`,
    );
  }
  return checks;
}
