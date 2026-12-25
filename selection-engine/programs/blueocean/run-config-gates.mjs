// run-config-gates.mjs — 蓝海主程序的判定线/闸门/专利复核配置（从 blueocean.mjs 拆出，行为不变）
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {arg, numArg, optNum, hasArg, boolArg} from './run-cli.mjs';
import {REPO, mod} from './run-paths.mjs';
import {adValidationRequirement} from './report.mjs';
import {parsePatentLegalLookups} from './patent-lookup-limit.mjs';
import {ipDepth, ipDepthKeyIsKnown} from './ip-depth.mjs';

export async function loadConfigGates(core) {
  const {SITE, SITE_LABEL, MODE, RESOLVED, POLICY, BASE_LINES, USD_CNY_RATE, switchOn} = core;

  // 三道闸（自定线，参数可改）：默认 = BASE_LINES；--mode 换档；同名参数单条压过档位
  const TREND_MIN = RESOLVED.lines.trendMin; // 同比 > 0 才算在涨
  const TOP3_MAX = RESOLVED.lines.top3Max; // 前三产品份额上限（%）
  // 进入余量：评论 ≤500 的品能分到类目月销的百分之几（category_report 的 ratings_list 现算，接口直接给）
  const HEADROOM_MIN = RESOLVED.lines.headroomMin;
  // 2026-12-24：逆势类目小配额（自定线，默认 5 个；0 = 关）。只放仅类目同比一项没过、其它类目闸都过的类目。
  const CONTRARIAN_QUOTA = Math.max(0, Math.floor(numArg(arg('contrarian-quota', 5), 5)));
  // 2026-12-25：类目付费验证前的结构预筛（自定线，0 = 关；默认 1 = 榜上至少一条过得了便宜品级线的行才送验证）
  const STRUCT_PREFILTER_MIN = Math.max(0, Math.floor(numArg(arg('struct-prefilter-min', 1), 1)));
  // 季节脉冲闸：默认拦强季节（峰值/淡季 ≥5 倍，或一年 ≥5 个月休眠）；铺货档默认关
  const BLOCK_SEASONAL = RESOLVED.lines.blockSeasonal;
  // 常识闸（2026-12-10 接回来）：本地模型不在、也没配云端 AI 时这一层不存在，照实写、不假装跑过
  const NO_SELLER_SENSE = switchOn(process.argv, 'no-seller-sense');
  // 判定线的唯一出处（2026-12-10）：履约 30%、广告 35%，不在这里各写一份。
  // 做法：playbooks 的 BASE_LINES 从 thresholds.mjs 取值，这里再对一次账（下面那个 if），防止有人在蓝海另写一份。
  const {SELECTION_LINES} = await import(mod('selection-engine/knowledge/thresholds.mjs'));
  // 看货信号（2026-12-11 用户定调"全部补"）：类目/单品那些"接口给了但没判"的字段，计算都放这里
  const {
    marketSignals,
    productRowSignals,
    productRiskOf,
    trendSignalOf,
    patentCountriesFor,
    certificationFor,
    categoryGatingOf,
    lifeMonthlyAvg,
    MARKET_SIGNAL_LINES,
    PRODUCT_SIGNAL_LINES,
  } = await import(mod('selection-engine/programs/blueocean/signals.mjs'));

  // 成本闸：履约费占售价上限（2026-12-10 真跑补：植物架毛利算完只剩 9%，履约占 35.4%）
  // 默认值从 thresholds.mjs 来（经 BASE_LINES）；铺货档会收到 20、精品放到 35（都是自定线）
  const FEE_SHARE_MAX = MODE || hasArg('fee-share-max') ? RESOLVED.lines.feeShareMax : POLICY.feeShareMax;
  // 对账：四档基线里这两条必须来自 thresholds.mjs，不许在本文件另写一份
  if (
    BASE_LINES.feeShareMax !== SELECTION_LINES.fulfillmentShareMaxPct ||
    BASE_LINES.adShareMax !== SELECTION_LINES.adShareMaxPct
  ) {
    throw new Error('打法基线与 thresholds.mjs 不一致：判定线只有一个出处');
  }
  // 广告闸：每单广告费占售价上限（2026-12-10 真跑补：长凳坐垫每单广告 $90.77，毛利才 $18.33）
  // 2026-12-10 用户定调：只有美国站能验证广告；英德数据源没有转化率，未验证就记待核，不装作看过；
  // 线从 25 放到 35：25 时那一轮 6 个候选全灭（最低 34%），等于每轮空手。
  const AD_SHARE_MAX = MODE || hasArg('ad-share-max') ? RESOLVED.lines.adShareMax : POLICY.adShareMax;
  // 要不要看广告这一关：只有美国站有转化率数据
  const AD_GATE_ON = SITE === 'US';
  // 广告账（2026-12-11 用户定调）：光有"主词广告费"一条粗线不够，说蓝海之前要把这个品的广告查全。
  // 候选排出来以后逐个查（默认开启；每个约 10–20 次调用，只有美国站算得出）。
  // 0 = 关闭完整广告账，候选停在广告待核；不许把主词估算当作广告打得动。
  const AD_AUDIT_N = Math.max(0, numArg(arg('ad-audit', 100), 100));
  const AD_VALIDATION = adValidationRequirement({site: SITE, adAuditN: AD_AUDIT_N, siteLabel: SITE_LABEL});
  if (AD_VALIDATION.notice) console.warn(AD_VALIDATION.notice);
  // 广告账要不要顺手拉 CLI 实时搜索页：只有 CLI 有，慢，默认关
  const AD_AUDIT_CLI = switchOn(process.argv, 'ad-audit-cli');
  // 算账闭环（2026-12-11 用户定调）：给排前面的候选跑拿货价/关税/头程/毛利/货源。
  // 不跑这一段的候选只能叫"线索"，不能叫"可做"。
  const ACCOUNT_N = Math.max(0, numArg(arg('account', 100), 100));
  // --min-margin 是本轮毛利率硬门的正式参数；卖家入口给的 --margin-pct 是同一个目标。
  // 两者同时出现时以 --min-margin 为准；只给 --margin-pct 时，它也必须是硬门，不能只写进报告。
  const MIN_MARGIN_PCT = hasArg('min-margin')
    ? numArg(arg('min-margin', 15), 15)
    : hasArg('margin-pct')
      ? numArg(arg('margin-pct'), POLICY.minMarginPct)
      : POLICY.minMarginPct;

  // 看货信号（2026-12-11 用户定调"全部补"）：这些线都是自定线，只贴标签、沉底，不硬砍。
  // 类目报告和商品行本来就在回包里，补上不花额外调用。
  const MARKET_LINES = {
    returnRateMaxPct: numArg(
      arg('return-rate-max', MARKET_SIGNAL_LINES.returnRateMaxPct),
      MARKET_SIGNAL_LINES.returnRateMaxPct,
    ),
    amazonOwnedMaxPct: numArg(
      arg('amazon-owned-max', MARKET_SIGNAL_LINES.amazonOwnedMaxPct),
      MARKET_SIGNAL_LINES.amazonOwnedMaxPct,
    ),
    top3BrandMaxPct: numArg(
      arg('top3-brand-max', MARKET_SIGNAL_LINES.top3BrandMaxPct),
      MARKET_SIGNAL_LINES.top3BrandMaxPct,
    ),
    newProductMinPct: numArg(
      arg('new-product-min', MARKET_SIGNAL_LINES.newProductMinPct),
      MARKET_SIGNAL_LINES.newProductMinPct,
    ),
    // 死水硬门（2026-12-22 用户定调）：平均评论与近 3 个月新品占比同时过线才淘汰类目。
    deadWaterAvgReviews: numArg(
      arg('dead-water-reviews', MARKET_SIGNAL_LINES.deadWaterAvgReviews),
      MARKET_SIGNAL_LINES.deadWaterAvgReviews,
    ),
    deadWaterNewSharePct: numArg(
      arg('dead-water-new-share', MARKET_SIGNAL_LINES.deadWaterNewSharePct),
      MARKET_SIGNAL_LINES.deadWaterNewSharePct,
    ),
  };
  // 新面孔硬门（2026-12-22 用户定调）：类目近 3 个月新品占比低于 --new-product-min 时，
  // 候选自己必须上架 ≤ --new-face-months 个月才算"新人挤得进去"；否则淘汰（缺上架月数转待核）。
  // 不把"类目新品占比 < 5%"直接当类目硬门：美站日常类目该值普遍很低，单门会把绝大多数过闸类目砍光
  // （具体比例用 node selection-engine/audit/market-new-share-impact.mjs 现算，不写死在代码里）。
  const NEW_FACE_GATE = !switchOn(process.argv, 'no-new-face-gate');
  const NEW_FACE_MONTHS = Math.max(1, numArg(arg('new-face-months', 12), 12));
  // 单品走势：产品趋势接口已经为判季节取过一次，顺手判同比/环比；低于这条线沉底（自定线）
  const PRODUCT_TREND_MIN = numArg(arg('product-trend-min', 0), 0);
  // 专利受理局：默认跟站点（US / GB+EP / DE+EP）；显式给了就按给的查
  const PATENT_COUNTRY = String(arg('patent-country', ''))
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  // 默认关掉的贵检查（用户明确要"补"的是能力，不是默认花这笔钱）
  const BUYER_VOICE_N = Math.max(0, numArg(arg('buyer-voice', 0), 0));
  const SAME_GOODS_IMAGE_N = Math.max(0, numArg(arg('same-goods-image', 0), 0));
  // 商标（2026-12-15）：Sorftime 没接口，走 USPTO 公开商标库；免费、失败不拦跑。
  const TRADEMARK_CHECK = !hasArg('trademark-check') || boolArg('trademark-check');
  // 卖家自己的品牌（可逗号分隔多个）；商标审查的重点是它，不是竞品的列表品牌。
  const OWN_BRANDS = hasArg('seller-brand')
    ? String(arg('seller-brand'))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  // 卖家约束（2026-12-17 统一）：budget-cny / capital-cap 是同一笔商业预算；
  // 广告预算含在商业预算里；毛利目标和商业预算都只在成本齐全后判，不因暂时拿不到数误淘汰。
  const CAPITAL_CAP =
    optNum('capital-cap') ??
    (hasArg('budget-cny') && numArg(arg('budget-cny'), null) !== null
      ? Math.round((numArg(arg('budget-cny'), null) / USD_CNY_RATE) * 100) / 100
      : null);
  const MARGIN_PCT = optNum('margin-pct');

  // 专利闸（2026-12-10 补，吸收老流程）：关键词级检索，一次约 60 积分，只回答"命中几条"，
  // 不给法律状态（要状态得逐件核，走深挖 --patent-legal-lookups）。放在最后一步：别的闸都过了才花这 60 分。
  const PATENT_CHECK = !switchOn(process.argv, 'no-patent');
  const PATENT_DENSE_MAX = RESOLVED.lines.patentDenseMax;
  // 图搜那道（2026-12-11 用户定调：默认查前 2 个）：查的是外观专利，不是关键词。
  // 一次 450 积分 + 状态核实 150/件；有在权命中就直接不进候选（比压货、TRO 便宜）。
  // 外观图搜库以美国为主，所以 GB/DE 站不默认跑；显式给了 --patent-image-gate 才跑。
  const PATENT_IMAGE_GATE =
    SITE === 'US' || hasArg('patent-image-gate') ? Math.max(0, RESOLVED.lines.patentImageGate) : 0;
  // 每个外观候选核几件法律状态（默认 2；0 = 只搜不核）
  const PATENT_IMAGE_LOOKUPS = Math.max(0, numArg(arg('patent-image-lookups', 5), 5));
  // 外观 A/B/C 复核（2026-12-11 第十阶段后加）：分级只能来自看图，不从标题/相似度猜
  // （实测 USD948386S 标题"Shock absorber"、相似度 75，实际是喷嘴）。复核结果放 out/patent-review.json：
  // {"USD123456S":"A"}；没有这个文件时，图搜在权一律转 manual，不再直接 paused。
  let PATENT_REVIEW_RAW = null;
  // 2026-12-13：从 const 改 let——视觉复核结果要能写回（以前 bridge/API 分支给 const 赋值会直接抛错）。
  const PATENT_REVIEW = (() => {
    try {
      PATENT_REVIEW_RAW = readFileSync(join(REPO, 'out/patent-review.json'), 'utf8');
      const raw = JSON.parse(PATENT_REVIEW_RAW);
      return raw && typeof raw === 'object' ? raw : null;
    } catch {
      PATENT_REVIEW_RAW = null;
      return null;
    }
  })();
  // 独立复核确认的 C（2026-12-11）：只有第二遍也确认"错配"的外观命中，才允许从 uncertain 降到 low。
  // 文件：out/patent-review-confirmed.json，数组或 {公告号:true}；没有就全部按未确认。
  let PATENT_REVIEW_CONFIRMED;
  let PATENT_REVIEW_CONFIRMED_RAW = null;
  try {
    PATENT_REVIEW_CONFIRMED_RAW = readFileSync(join(REPO, 'out/patent-review-confirmed.json'), 'utf8');
    const arr = JSON.parse(PATENT_REVIEW_CONFIRMED_RAW);
    PATENT_REVIEW_CONFIRMED = new Set(Array.isArray(arr) ? arr : Object.keys(arr).filter((k) => arr[k] === true));
  } catch {
    PATENT_REVIEW_CONFIRMED = null;
  }
  // 发明专利独立复核（2026-12-11）：out/utility-review.json → {公告号: {verdict:'no_corresponding_features'|'weak'|'strong', note}}
  // 只有"已抽到权利要求 + 独立复核认为没有对应技术特征"才允许降到 low；没有文件一律按未复核。
  let UTILITY_REVIEW;
  let UTILITY_REVIEW_RAW = null;
  try {
    UTILITY_REVIEW_RAW = readFileSync(join(REPO, 'out/utility-review.json'), 'utf8');
    UTILITY_REVIEW = JSON.parse(UTILITY_REVIEW_RAW);
  } catch {
    UTILITY_REVIEW = null;
  }
  // 出钱前的两道硬闸（2026-12-10 用户定调）：同款焊死、专利在权，过不了就不进候选。
  // 由头：上一轮 3 个候选深挖全灭，全是"新链接 + 同款做透 + 在权专利"，选品阶段却一个都没拦。
  const SAME_GOODS_GATE = !switchOn(process.argv, 'no-same-goods-gate');
  const PATENT_LEGAL_LOOKUPS = parsePatentLegalLookups(arg('patent-legal-lookups', null));
  // IP 调查深度（2026-12-22 接进主流程）：默认 standard = 接线前的范围（不扩展检索、只看权利要求 1）。
  // 显式给了没登记的档位名就警告并按 standard 走，不静默把它当 max 花大钱。
  const IP_DEPTH_ARG = arg('ip-depth', null);
  if (IP_DEPTH_ARG !== null && !ipDepthKeyIsKnown(IP_DEPTH_ARG)) {
    console.warn(`不认识的 --ip-depth=${IP_DEPTH_ARG}，按 standard 档跑（可选：quick / standard / deep / max）`);
  }
  const IP_DEPTH = ipDepth(IP_DEPTH_ARG ?? 'standard');
  // 一条命令跑完：--dive=N 跑完选品自动接着给前 N 个算账（0 = 不算，默认）
  const DIVE_N = Math.max(0, numArg(arg('dive', 0), 0));
  // 品级线（默认 = 今天的蓝海线；四档各有一套，见 playbooks.mjs）
  const P_REVIEW_MAX = MODE || hasArg('review-max') ? RESOLVED.lines.reviewMax : POLICY.reviewMax;
  const P_SALES_MIN = MODE || hasArg('sales-min') ? RESOLVED.lines.salesMin : POLICY.salesMin;
  // 蓝海不是爆款：月销超过上限的是被卷死的头部，不是新人能挤的位置（精品 / 品牌化档另说）
  const P_SALES_MAX = MODE || hasArg('sales-max') ? RESOLVED.lines.salesMax : POLICY.salesMax;
  // 太老的链接评论壁垒已经成型；默认只看近两年内上架的
  const P_AGE_MAX_MONTHS = MODE || hasArg('age-max-months') ? RESOLVED.lines.ageMaxMonths : POLICY.ageMaxMonths;
  const P_PRICE_MIN = MODE || hasArg('price-min') ? RESOLVED.lines.priceMin : POLICY.priceMin;
  const P_PRICE_MAX = MODE || hasArg('price-max') ? RESOLVED.lines.priceMax : POLICY.priceMax;
  const P_RATING_MIN = MODE || hasArg('rating-min') ? RESOLVED.lines.ratingMin : POLICY.ratingMin;
  const P_WEIGHT_MAX = POLICY.maxWeightKg;
  const P_MOQ_MAX = POLICY.moqMax;
  const P_BUDGET_CNY = POLICY.maxFirstOrderCny;

  return {
    CONTRARIAN_QUOTA,
    STRUCT_PREFILTER_MIN,
    TREND_MIN,
    TOP3_MAX,
    HEADROOM_MIN,
    BLOCK_SEASONAL,
    NO_SELLER_SENSE,
    SELECTION_LINES,
    marketSignals,
    productRowSignals,
    productRiskOf,
    trendSignalOf,
    patentCountriesFor,
    certificationFor,
    categoryGatingOf,
    lifeMonthlyAvg,
    MARKET_SIGNAL_LINES,
    PRODUCT_SIGNAL_LINES,
    FEE_SHARE_MAX,
    AD_SHARE_MAX,
    AD_GATE_ON,
    AD_AUDIT_N,
    AD_VALIDATION,
    AD_AUDIT_CLI,
    ACCOUNT_N,
    MIN_MARGIN_PCT,
    MARKET_LINES,
    NEW_FACE_GATE,
    NEW_FACE_MONTHS,
    PRODUCT_TREND_MIN,
    PATENT_COUNTRY,
    BUYER_VOICE_N,
    SAME_GOODS_IMAGE_N,
    TRADEMARK_CHECK,
    OWN_BRANDS,
    CAPITAL_CAP,
    MARGIN_PCT,
    PATENT_CHECK,
    PATENT_DENSE_MAX,
    PATENT_IMAGE_GATE,
    PATENT_IMAGE_LOOKUPS,
    PATENT_REVIEW_RAW,
    PATENT_REVIEW,
    PATENT_REVIEW_CONFIRMED_RAW,
    PATENT_REVIEW_CONFIRMED,
    UTILITY_REVIEW,
    UTILITY_REVIEW_RAW,
    SAME_GOODS_GATE,
    PATENT_LEGAL_LOOKUPS,
    IP_DEPTH,
    DIVE_N,
    P_REVIEW_MAX,
    P_SALES_MIN,
    P_SALES_MAX,
    P_AGE_MAX_MONTHS,
    P_PRICE_MIN,
    P_PRICE_MAX,
    P_RATING_MIN,
    P_WEIGHT_MAX,
    P_MOQ_MAX,
    P_BUDGET_CNY,
  };
}
