// programs/select/select-settings.mjs — 选品流程 settings 组装
import {intArg, numArg} from '../shared.mjs';
import {hasHiddenProfitIndex, productSourceFor} from './sites.mjs';
import {patentScreenFlags} from './select-flags.mjs';
import {CAPITAL_CAP_BY_PLATFORM} from './select-constants.mjs';
import {
  parseAssumeAdShare,
  parseAssumeFulfillmentUsd,
  parseAssumeWeightKg,
  parseReturnRate,
  parseTemuCommissionPct,
  parseTemuDomesticFreightCny,
  parseTemuMode,
  parseTemuShippingFeeUsd,
  parseTemuSupplyPriceCny,
} from './select-settings-validators.mjs';

export function buildSelectSettings(state) {
  const {args, preset, presetKey, platform, site} = state;
  const {directions, typedDirections, usingDefaultDirections, profileResolved} = state;
  const {policy, caps, product, market, budgetTier, savedCapital} = state;
  const {here, seed, portfolio, directionsFrom, noDetail} = state;
  const {seededHot, nonAmazonBankFile, managedMode} = state;
  const settings = {
    preset: presetKey,
    platform,
    site,
    directions,
    directionsProvided: typedDirections,
    usingDefaultDirections,
    profile: profileResolved.profile,
    profileLevel: profileResolved.level,
    policy,
    allowRegulated: Boolean(args['allow-regulated']),
    trendGate: String(args['trend-gate'] ?? 'steady-ok'),
    noCapitalCap: Boolean(args['no-capital-cap']),
    maxReturnRate: args['return-rate-max'] !== undefined ? numArg(args['return-rate-max'], null) : null,
    // 精铺（2026-11-30 修）：15 个深挖名额要跨 15 个细分类目，每个类目先试 1 个；
    // 以前默认 8 个类目 × 每类 6 个，结果 15 个品全挤在前 3 个类目里。
    markets: intArg(args.markets, args.spread ? 15 : 8),
    namesPerMarket: intArg(args['names-per-market'], 3),
    pagesPerName: intArg(args['pages-per-name'], 2),
    perMarket: intArg(args['per-market'], args.spread ? 2 : 4),
    maxPerType: intArg(args['max-per-type'], 2),
    // 2026-12-03 用户定调：有隐赚的站点（Amazon US/GB/DE）品**只从隐赚榜来**，月销榜不参与；
    // 没有隐赚的平台/站点，按平台能力走各自的畅销/热销榜（source 落回 sales），报告首行标清来源。
    source: (() => {
      const wantIndex =
        String(args.source ?? preset.source ?? (caps.bestSellers ? 'sales' : 'index')) === 'index' ||
        (preset.indexOnly === true && args.source === undefined);
      return productSourceFor({platform, site, bestSellers: Boolean(caps.bestSellers), wantIndex});
    })(),
    indexOnly:
      (args['index-only'] !== undefined ? Boolean(args['index-only']) : preset.indexOnly === true) &&
      hasHiddenProfitIndex(platform, site),
    // 隐赚发现层的宽度（2026-12-03 定 10 个词 × 1 页；2026-12-04 加到 16 个词）：
    // 一个方向词的隐赚榜基本对应一两个类目，类目要出 10 个可做、每个类目 4–6 次调用，词少了类目池不够挑。
    // --seeds 加词数；深度不在这里加——类目过了门槛、能判的货不够才接着翻那个词的后面几页（--index-max-pages）
    indexSeedCount: intArg(args.seeds, 16),
    indexPages: intArg(args['pages-per-seed'], 1),
    // 隐赚榜接着翻页（2026-12-04，品只从隐赚榜来）：类目过了大盘 / 关键词 / 广告闸以后，光凭榜上数字能判的货不足
    // --index-topup-rows 条（默认 10）时，翻喂它那个方向词的下一页，直到够、或这个词翻到 --index-max-pages（默认 10）、或翻到底。
    // 留痕实测：同词第 2 页几乎不和第 1 页重复（466 组里 7 组有重复），入选率也差不多（46%–52%）；只给验明了的类目翻，钱不白花。
    // 默认 3 改 10（2026-12-04 用户问"为啥只翻 3 页"后真调抽验）：两个词的第 5 / 10 页不和前面重复、还在原类目，
    // 能用的比例第 5 页 40%–60%、第 10 页 25%–45%（前 3 页 35%–75%），越深评论越多但不是垃圾；一页 2 积分 20 条，翻页比查详情便宜。
    // 多数词的榜够翻（留痕 277 个词里 261 个 ≥4 页、189 个 ≥10 页），翻到没货自然停（一页给本类目带回不足 3 条就不翻这个词）。
    indexMaxPages: intArg(args['index-max-pages'], 10),
    // 一类一个（2026-12-03）：0 = 不限；1 = 同个类目只留一个可做，其余转待核备胎
    maxPicksPerCategory: intArg(args['max-per-category'], preset.maxPicksPerCategory ?? 0),
    // 探路 / 续跑 / 出货率止损（2026-12-03）：
    //   --probe      只跑发现层（~20–40 次调用），看这批词能捞多少类目，再决定投多少
    //   --resume     接着上一轮没扫完的类目继续（跳过已扫过的，不重复花钱）
    //   --min-yield  已扫类目里出货率低于这个值就停，别一条道烧到上限
    probe: Boolean(args.probe),
    resume: Boolean(args.resume),
    minYield: numArg(args['min-yield'], 0.1),
    //   --zero-streak N  连续 N 个类目没出货就停扫（默认 15，0 = 关闭）。出货率止损只换一次词、不停；这条是真停
    zeroStreak: numArg(args['zero-streak'], 15),
    //   --ad-gate=off  默认"广告费占售价比必须能算"，算不出的品只给待核。德站这类关键词接口不返回转化率的站点，
    //                 这条线全站判不了、所有品最多到待核；要绕过就显式关掉（自定线，自己承担广告费没核的风险）
    adGate: args['ad-gate'] === 'off' ? 'off' : 'required',
    // 实测形态通过率表（2026-12-03 夜）：类目先后 / 方向词先后 / 详情候选先后用它，只影响先后、不改判定。
    // 每次跑完把本轮详情结果学进去；--physical-prior=off 关掉（各处按老行为排）；重建：node selection-engine/audit/physical-prior-build.mjs --write
    physicalPriorFile:
      String(args['physical-prior'] ?? 'out/physical-prior.json') === 'off'
        ? null
        : here(args['physical-prior'] ?? 'out/physical-prior.json'),
    // 类目手里光凭榜上数字能判的货不足这个数，就接着翻隐赚榜（默认 10：够挑 6 个详情候选、还能挡住两三个超重的）
    indexTopupRows: intArg(args['index-topup-rows'], 10),
    // 初筛补重量（2026-12-09 用户定调）：可做品里缺重量的，末尾批量补一次详情，再按重量重判。
    // 由来：隐赚榜回包不带重量，详情只花在"判不准"的品上——一轮 42 个可做里 34 个没重量，
    // "只找轻小件"这个画像前提等于没验证。默认开；--no-weight-topup 关，--weight-topup-max=N 控名额。
    // 重判两条硬线都可调：履约费占售价（默认 25%，行业口径 15–25% 健康）、单件重量（默认 2kg）。
    weightTopup: !args['no-weight-topup'],
    weightTopupMax: intArg(args['weight-topup-max'], 60),
    weightTopupFeeShare: numArg(args['weight-topup-fee-share'], 0.25),
    weightTopupWeightMax: numArg(args['weight-topup-weight-max'], 2),
    // 类目精准捞品（2026-12-04）：product_search 按节点 + 价带 + 月销带 + 评论上限 + 评分 + FBA 在服务端筛着捞。
    // **这是非隐赚货源**：2026-12-04 用户定调"只要隐赚指数里的品，不够就多翻隐赚榜"，所以默认 0 = 关；
    // 显式 --node-pages>0 才开（别的实验用），开了报告首屏照实写"品来源 + 类目精准捞品"
    indexNodePages: intArg(args['node-pages'], 0),
    // 类目走势什么时候查（2026-12-04，实测这一调用是整轮最贵的一笔）：
    //   --trend-check=yielding  默认。缓存里已有走势的类目（不花钱）照旧在拉货之前查；要现取的等这个类目出了可做再补查，
    //                            每轮最多 --trend-max 个（默认 3）；没轮到的品，一页结论写"类目走势没查"
    //   --trend-check=all       老行为：每个过了大盘的类目都先查走势
    //   --trend-check=off       不查
    trendCheck: String(args['trend-check'] ?? 'yielding'),
    trendMax: intArg(args['trend-max'], 3),
    // 老出货类目回锅（2026-12-04）：战绩表里最近出过可做的类目，直接放进本轮候选池（最多 N 个，按最近扫描日期排），
    // 货同样从隐赚榜来（按它的榜词翻页，见 flow 里 indexOnly 那一段）。由来讲究的是战绩：往轮出过可做的类目再扫，
    // 出货率高于从没查过的（数字现算：node selection-engine/audit/yield-by-history.mjs）。
    // 默认 4（2026-12-04 用户定调，原 12）：回锅出的多半是往轮已经选过的同一个品，名额大头要留给新类目；--from-history=0 关掉。
    // 只在美国站、隐赚路线生效。报告里这些品单独标"往轮已出过"，不和"本轮新发现的"混在一起数
    fromHistory: intArg(args['from-history'], 4),
    // 新类目优先（2026-12-04 加，2026-12-10 用户定调改成默认开）：出过可做的老类目排到没出过的后面（同一形态层内）。
    // 由头（2026-12-10 实测）：显式关着跑一轮，12 个类目全是"往轮可做 X"最多的老面孔（杯垫 / 书立 / 香料架），
    // 换来的还是同一批日用品；开了之后 12 个类目一个都不重合（垃圾桶 / 抽屉收纳 / 猫砂垫 / 宠物尿垫）。
    // 只排先后、不改判定；出货率上"老出货类目再扫更容易出货"这件事照旧（见 yield-by-history），所以开着它每个可做会贵一些。
    // 要回老顺序用 --no-fresh-first（自定线，用户随时可改）；--fresh-first 显式写上照样认，只是它已经是默认值
    freshFirst: args['no-fresh-first'] !== true && args['fresh-first'] !== false,
    // 中国卖家常识闸（2026-12-06）：查详情前让本地模型按标题判"从 1688 进货、发 FBA、贴自己牌的卖家做不做"，
    // 关键词黑名单补不完的由它兜住。默认开（要开着本地模型）；--no-seller-sense 关。
    // --sense-review 另跑自我复审那一遍：实测在金标准集和真跑标题上都没改判过一条，所以默认不开（省一半推理）
    sellerSense: args['no-seller-sense'] !== true,
    senseReview: Boolean(args['sense-review']),
    // 刚扫过又没出货的类目，这么多天内不重复扫（2026-12-04）：整类超重 / 待核原因详情救不了的类目每个要花 5–13 次调用才排除，
    // 缓存冷了再扫一遍又是这笔钱。只跳"完整扫完、0 可做"的；默认 2 天，--flop-skip=0 关掉
    flopSkipDays: intArg(args['flop-skip'], 2),
    // 详情每轮查几个、出够可做就停（默认 2）
    detailRound: intArg(args['detail-round'], 2),
    // 跨类目盲扫时每个类目最多查几个详情（默认 8，2026-12-04 从 4 放开；0 = 不另设上限，沿用每类目的详情名额）：查详情 1 积分，一次才 8 个
    blindDetailCap: intArg(args['blind-detail-cap'], 8),
    // 严格类目硬线（2026-12-03）：环节 1 默认开，收走"自营 24%、前三 52%、平均评论 3627"那类类目
    strictMarketGates:
      args['strict-gates'] !== undefined ? String(args['strict-gates']) !== 'false' : preset.strictMarketGates === true,
    productSource: hasHiddenProfitIndex(platform, site) ? 'index' : 'sales',
    salesFloor: product.salesMin,
    salesCeiling: product.salesMax,
    // 畅销榜页数默认 1（2026-12-03）：product_search 服务端已按 node_id + 价带 + 月销带 + 评论上限 + 评分 + FBA 筛过，
    // 第 1 页就是"低评论里月销最高"的 20 条黄金区，而详情只查前 4–7 个——第 2 页的 20 条根本轮不到查，纯多花 1 次调用/类目
    salesPages: intArg(args['sales-pages'], 1),
    salesPageStart: args['sales-page-start'] === undefined ? null : intArg(args['sales-page-start'], 1),
    adShareMax: numArg(args['ad-share-max'], 0.5),
    showRows: intArg(args['show-rows'], 20),
    // 侦察（2026-12-01）：SERP 前两页 + 低价带。以前这两个接口在选品流程里从没被调用过。
    // 默认 0（关闭）——亚马逊一次 5–8 积分，只在你要看"挤不挤得进去"时才开。
    recon: intArg(args.recon, 0),
    // 精铺模式（2026-11-30）：一次出一批可小批量试水的品。
    // 和精品模式的区别：深挖品数放大（默认 15）、每个品只取 1 个报价（不追多源比价）、
    // 不做差评/变体/专利复检（贵且不逐品查）。输出按“试水预算 150 件”排序。
    spread: Boolean(args.spread),
    // 卖家要几个（--want）：跑完对着这个数报缺口，不静默成功（2026-12-02）
    want: intArg(args.want, null),
    // 盲扫收手目标（2026-12-03 第三轮复盘：默认 3 个类目太少、还挤在一个行业，卖家没得挑）：
    // --categories=N 至少 N 个不同类目各出可做；--industries=K 且至少跨 K 个行业（不给 K 只看类目数）；--top-pages=P 最对口行业发现层取到第 P 页
    categories: intArg(args.categories, null),
    industries: intArg(args.industries, null),
    topPages: intArg(args['top-pages'], 1),
    // 自动选题（2026-11-30）：精铺不再跨类目抓，先由程序挑一个垂类（≥6 个细分类目），
    // 在垂类里排货。--vertical=off 退回旧行为；--vertical=auto 是精铺默认。
    vertical: String(args.vertical ?? (args.spread ? 'auto' : 'off')),
    verticalMinCategories: intArg(args['vertical-min-categories'], 4),
    // 一次试几个垂类（2026-12-01）：一个垂类常凑不满 15 个，按分数顺序多试一个，名额没占满就轮下一个
    verticalAttempts: intArg(args['vertical-attempts'], 2),
    // 单 SKU 首单资金上限（精铺）：超过这个数的品不进主力，避免一个品压掉半批的钱
    // 2026-12-01：首单上限按"预设 > 平台标价水平 > 500"取。
    // 用同一个 $500 卡所有平台是错的（Shopee 单价 S$3–30、Temu $2–12，$500 等于没卡；
    // Walmart 单价普遍更高，$500 又太紧）。平台值只是默认，随时可用 --capital-cap 覆盖。
    // 首批资金上限：命令行 > 卖家存过的画像 > 预设 > 平台默认。卖家说过的钱优先于预设的默认值。
    capitalCapUsd: numArg(
      args['capital-cap'],
      budgetTier?.capitalCapUsd ??
        preset.capitalCapUsd ??
        (Number.isFinite(savedCapital) && savedCapital > 0 ? savedCapital : null) ??
        CAPITAL_CAP_BY_PLATFORM[platform] ??
        500,
    ),
    // 首单预算档：meta 里留一份，报告口径段照实写（自定线，可 --budget-tier 改）
    budgetTier: budgetTier ? {...budgetTier} : null,
    // 预算档是否软处理：超首单不判死，标"可分批/降起订量"（2026-12-08）
    budgetSoft: Boolean(budgetTier),
    // 精品/精铺模式：精品会启用「精品单品评审」报告段
    mode: preset.mode ?? null,
    // 精品档位（2026-12-01）：卖家常常不知道自己有多少钱，所以默认最保守的轻档，
    // 把"这个品要多少钱"算给他看；--premium-tier=light|mid|heavy 可切换
    premiumTier: String(args['premium-tier'] ?? preset.premiumTier ?? 'light'),
    premiumTierProvided: args['premium-tier'] !== undefined,
    // Temu 托管模式（all / full / semi）：全托管与半托管两套账，混算毛利是错的
    managed: managedMode,
    // 分档阈值同样可覆盖：主力/试款线是拿亚马逊校准的，其他平台要能改
    mainGapPt: numArg(args['main-gap-pt'], preset.mainGapPt ?? 15),
    trialGapPt: numArg(args['trial-gap-pt'], preset.trialGapPt ?? 10),
    // 内容侧证据（2026-12-01 收口）：预设 62/84 的名字写着"查带货视频/达人"，以前只打一行
    // "请用 dive 命令查"的提示，等于**名字许诺了、程序没做**。现在由流程自己采：
    // TikTok adapter 的 signals() 一次覆盖达人与视频（2 次调用/品，按商品 id 缓存）。
    // 只对前 N 个入选品采，默认 3 个 → 一轮最多 6 次调用（约 12 积分）。
    contentEvidence: Boolean(preset.dive) && String(platform) === 'tiktok',
    contentEvidenceLimit: intArg(args['content-checks'], 3),
    deep: intArg(args.deep, args.spread ? 15 : (preset.deep ?? 0)),
    // 深挖缓冲（2026-11-30）：深挖出来的品会被试水线刷掉（打不正/算不出），只挖 15 个常常凑不满
    // 15 个能试的；默认多挖 70%，然后再按"能试"筛到 deep 个。
    deepBuffer: numArg(args['deep-buffer'], args.spread ? 1.7 : 1),
    // 精铺只取 1 个报价：精铺要的是“能不能试”，不是“哪家最便宜”
    maxOffers: intArg(args['max-offers'], args.spread ? 1 : 2),
    // 入围复检（2026-11-30）：默认关闭；开了只查最后 N 个，专利图搜再单独限次数（450 额度/次）
    finalChecks: intArg(args['final-checks'], 0),
    // 深挖复核（2026-12-01）：关键词走势/多平台/货源比价/专利法律状态，默认只查最靠前 3 个品。
    deepChecks: args['no-deep-checks'] ? 0 : intArg(args['deep-checks'], args.spread ? 3 : 0),
    patentLegalLookups: intArg(args['patent-legal-lookups'], 3),
    patentImageChecks: intArg(args['patent-image-checks'], 1),
    // 官方源关键词专利检索（2026-12-01 平台修好后可用）：60 额度/次，
    // 只对"免费源已经有命中"的前 N 个词做交叉核对；默认 0 = 不查。
    patentKeywordLookups: intArg(args['patent-keyword-lookups'], 0),
    // 差评主题（2026-11-30）：product_customers_say 每品 1 次调用，比图搜便宜得多，
    // 所以默认对深挖过的品都拉（精铺 15 个 = 15 次）；--review-checks=N 改数量，--no-review-checks 全关。
    reviewChecks: args['no-review-checks'] ? 0 : intArg(args['review-checks'], null),
    // 专利全量初筛（2026-11-30）：免费关键词级、默认开（仅 amazon；其他平台跳过并写进报告）。
    // 不花 Sorftime 额度；付费外观图搜仍只对入围品做。--patent-screen / --no-patent-screen 是显式开关。
    ...patentScreenFlags({platform, args}),
    qty: intArg(args.qty, 150),
    // 税号：给了才按官方分层算关税；不给就是"未计"，不按 0 冒充免税
    hts: args.hts ? String(args.hts) : null,
    origin: String(args.origin ?? 'CN'),
    // 退货率（2026-12-01）：沃尔玛/Temu/TikTok/Shopee 都不给退货率，净收入与毛利就永远算不出。
    // 卖家可以按自己类目经验显式给一个（0–60），报告会标明"人工给的、不是平台实测"。
    // 不给时：平台有实测用实测；没有就按类目的行业基准估（见下 returnBenchmark）。
    returnRate: parseReturnRate(args),
    // 平台不回退货率时（沃尔玛 / TikTok / Shopee / Temu，2026-12-08）：默认按类目的行业基准共识带上沿估一个，
    // 报告标明"行业口径、不是平台实测"；没有对应类目基准的照旧"算不出"。--no-return-benchmark 关掉，只认 --return-rate 和平台实测。
    returnBenchmark: args['no-return-benchmark'] === undefined,
    // 平台不回重量时（TikTok / Shopee / Temu）：头程和履约费算不出。卖家按手感给一个"每条链接（一组 / 一包）的发货重量"的假设（kg），
    // 每个用到它的品都贴一句提醒。不给就照旧算不出。
    assumeWeightKg: parseAssumeWeightKg(args),
    // 平台没有核实过的履约费率时（Shopee 尾程、Temu）：卖家按自己了解的给一个"每单履约费"的假设（美元/单）。不给就照旧算不出。
    assumeFulfillmentUsd: parseAssumeFulfillmentUsd(args),
    // 平台不给广告数据时（沃尔玛 / TikTok / Shopee / Temu 没有点击价与购买转化率）：卖家按自己的投放经验给一个
    // "每单广告费占售价的比例"的假设（%），广告余量才分得出档；平台有广告数据时以平台为准、这个不用。不给就是"广告判不了"，不拦路只提醒。
    assumeAdShare: parseAssumeAdShare(args),
    // Temu 的账（2026-12-09）。全托管（默认）走供货价账：收入是供货价、不是零售价，四个数全由卖家给、一个都不写死
    // （平台没有公开的统一费率表，准数只在后台）。半托管走跨境模板 + 卖家按后台填的类目佣金。只对 Temu 的选品有效（流程里会拒）。
    temuMode: parseTemuMode(args),
    temuSupplyPriceCny: parseTemuSupplyPriceCny(args),
    temuCommissionPct: parseTemuCommissionPct(args),
    temuShippingFeeUsd: parseTemuShippingFeeUsd(args),
    temuDomesticFreightCny: parseTemuDomesticFreightCny(args),
    // 方向性排除（2026-12-01）：季节性（过季就没量）与抛货（算不出到岸成本）在选类目这一步就挡掉，
    // 别等花了算账的钱才发现。逗号分隔，按类目名的子串匹配，报告里会写明排除了哪些。
    excludeWords: String(args['exclude-words'] ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    seed,
    directionsPerRun: intArg(args['directions-per-run'], null),
    directionsFrom,
    // 组合视图（2026-11-30）：为真时不重新选品，只读台账、取走势、算动作；
    // portfolioLimit 是组合最多取几个品（默认 50，按台账最新状态、已清退的不算）。
    portfolio,
    portfolioLimit: intArg(args['portfolio-limit'], 50),
    ledgerFile: args['no-ledger'] ? null : here(args.ledger ?? 'out/selected-ledger.jsonl'),
    historyFile: args['no-history'] ? null : here(args.history ?? 'out/market-history.json'),
    // 画像里的供应链/品牌能力：准入四问靠它决定"品牌/认证算不算障碍"
    ownBrand: profileResolved.profile.ownBrand === true,
    brandAuthorized: profileResolved.profile.brandAuthorized === true,
    factory: profileResolved.profile.factory === true,
    product: noDetail ? {...product, fulfillmentShareMax: null} : product,
    market,
    detailLookup: noDetail ? 0 : intArg(args['detail-lookup'], null),
    // 热词预筛的账（2026-12-08）：滤掉几个、各为什么——报告 meta.settings 里看得到，跟日志对得上
    hotWords: seededHot,
    // 非亚马逊验证词库的文件路径（'off' = 关）；流程的热词分支（预设 75）用它现读留痕黑名单
    nonAmazonWordBankFile: platform === 'amazon' ? null : nonAmazonBankFile,
  };
  return settings;
}
