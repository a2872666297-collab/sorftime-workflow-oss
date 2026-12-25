// tasks.mjs — 本地模型的任务白名单：一个任务 = 提示词 + 校验器，两者必须成对出现
//
// 对应 AGENTS.md「云端/本地分工原则」里的加工环节：
//   product-tagging    产品分层标注里的"形态"（价格带、上架时间由程序打标，不劳模型）
//   keyword-grouping   关键词分组（按意图：核心词 / 场景 / 特征 / 人群 / 品牌）
//   supply-match       判单条中文报价标题与英文商品标题是不是同一种产品
//   supply-query       把英文商品标题提炼成 1–2 个地道 1688 中文采购词（防英文搜中文网搜歪）
//   supply-screen      查 1688 报价前批量过滤候选列表，踢掉不同品类/不同材质的假低价（省积分 + 防假毛利）
//   reddit-relevance   判 Reddit 帖子是不是真在说这个品（词命中判不了语义，宽/严口径只能挡字面）
//   category-relevance 判模糊匹配带出来的类目跟方向词是不是同一个方向（TikTok 会带回 Wrenches）
//   patent-relevance   关键词专利命中先用 AI 读标题筛相关性（2026-12-18）：同品/相邻品类/无关，只对相关命中核法律状态
//   entry-policy       画像驱动的入口门槛策略（2026-12-19）：在画像能力上限内决定每条门槛 hard/soft 与阈值 + 理由
//   category-screen    自动审新手盲扫类目是否属带电/服装/医疗/食品/儿童/大件禁区（替代人工不断补词表）
//   candidate-rank     类目里的详情候选排先后（像轻小白牌的先查），流程按它一个一个查详情、出一个可做就停
//   seller-sense       中国卖家常识闸（2026-12-06）：用"从 1688 进货、发 FBA、贴自己牌"的眼光判这货做不做，
//                      初判 + 自我复审两遍；关键词黑名单补不完的（枪套、电击器、水烟壶…）由它兜住
//   same-goods         判两个标题是不是同一种货（2026-12-07）：合并清单时同一种货只留一条。词面先找候选对（求全），它逐对判（求准）；
//                      拿不准按"不是"算，两条都留——流程的"一类一个"只按类目名算数，同一种货换个类目名就各出一条
//   rival-word         判一个搜词对这条线索对口不对口（2026-12-07）：按词找对手时，搜回来的可能是别的货（毯子冒充装饰假书的对手）。
//                      尺子是"搜这个词的人会不会买它"；拿不准按"对口"算，不把线索唯一的对手数据扔掉
//   hts-headings       给新品提议 1–2 个最可能的 4 位美国 HTS 品目（随后程序实时去 USITC 官网拉完整官表）
//   hts-pick           只在 USITC 官网返回的真实 8 位税号清单里挑最贴合的 1 条（不许编税号、不许写税率）
// （2026-11-26 删掉了 voice-clustering：它只给已停用的 18 阶段管线服务，没有生产调用方）
//
// 挑任务的唯一标准：**量大、机械、能校验**。判断和结论不归本地模型，数字更不归它。
// 加任务前先问：这条活云端 AI 每轮都要重读一遍原始数据吗？是，才值得搬到本地。
// 校验器的共同原则：模型只能在输入给过的东西里选（编号、关键词、标题里原有的词），
// 编出来的条目单独丢弃并列入 dropped；数字一律不让模型写。
// 新增任务：在 TASKS 里登记一个带 build 与 validate 的对象即可，别的地方不用改。
import {askLocal} from '../platforms/core/local.mjs';
import {patentUtilityReviewTask} from './tasks.patent-utility.mjs';
import {squeeze, parseRankOrder} from './tasks-helpers.mjs';
export {squeeze, stripIndex, validateById} from './tasks-helpers.mjs';
export * from './tasks-prompt.mjs';
export * from './tasks-nonamazon.mjs';
export * from './tasks-supply.mjs';
export * from './tasks-sense.mjs';
import {
  productTagging,
  keywordGrouping,
  supplyMatch,
  redditRelevance,
  categoryRelevance,
  categoryScreen,
  candidateRank,
} from './tasks-nonamazon.mjs';
import {htsHeadings, htsPick, supplyQuery, supplyScreen} from './tasks-supply.mjs';
import {sellerSense, sameGoods, rivalWord, patentRelevanceTask} from './tasks-sense.mjs';
import {guardPromptMessages} from './tasks-prompt.mjs';
// ---------------------------------------------------------------- 蓝海参考物最终排序
/**
 * 硬门都过完后的参考物 → 本地模型只排先后、写一句理由；数值全部由程序给，模型不许算。
 * 允许缺失；缺的字段不乱补。排序只决定参考先后，不改变谁通过硬门。
 */
export const blueoceanReferenceRankInput = (picks = []) => ({
  rows: (Array.isArray(picks) ? picks : []).map((p, i) => {
    const row = {
      id: i + 1,
      title: squeeze(p?.title).slice(0, 160),
      category: squeeze(p?.market),
    };
    for (const [key, value] of [
      ['price_local', p?.price],
      ['monthly_sales', p?.sales],
      ['reviews', p?.reviews],
      ['rating', p?.star],
      ['months_listed', p?.ageMonths],
      ['category_yoy_pct', p?.trendYoy],
      ['top3_product_share_pct', p?.top3Share],
      ['headroom_pct', p?.headroomPct],
      ['fulfillment_share_pct', p?.costPct],
      ['main_keyword_ad_share_pct', p?.adSharePct],
      ['net_after_ad_local', p?.account?.netAfterAd],
      ['supplier_stock', p?.account?.quote?.stock],
      // 2026-12-23 阶段 1：已付费取回的月销额 / BSR / 券 / 原价差 / 需求档位进综合排序参考（只做参考分，不改硬门）
      ['monthly_revenue_usd', p?.revenueDerived],
      ['bsr_rank', p?.signals?.rank],
      ['coupon', p?.signals?.coupon],
      ['list_price_gap_pct', p?.signals?.listPriceGapPct],
      ['priority_demand', p?.salesTier ? (p.salesTier === 'priority' ? 1 : 0) : null],
      // 2026-12-23 阶段 3 接入：Top100 样本竞争结构参考 + 月销 >3000 爆款标记（只做参考，不设硬门）
      ['sales_over_hot', p?.salesOverHot ? 1 : 0],
      ['category_brand_top3_share_pct', p?.competition?.ok ? p.competition.top3BrandSharePct : null],
      ['new3m_sample_count_share_pct', p?.competition?.ok ? p.competition.new3mCountSharePct : null],
      ['low_review_sales_share_pct', p?.competition?.ok ? p.competition.lowReviewSalesSharePct : null],
      [
        'competition_caution_count',
        p?.competition?.ok && Array.isArray(p.competition.cautionSignals) ? p.competition.cautionSignals.length : null,
      ],
    ]) {
      const n = Number(value);
      if (value !== null && value !== undefined && value !== '' && Number.isFinite(n)) row[key] = n;
    }
    const warnings = [
      ...(Array.isArray(p?.softWarnings) ? p.softWarnings : []),
      ...(Array.isArray(p?.signalRisks) ? p.signalRisks : []),
      ...(Array.isArray(p?.marketRisks) ? p.marketRisks : []),
    ]
      .map((x) => squeeze(x))
      .filter(Boolean)
      .slice(0, 8);
    if (warnings.length) row.soft_warnings = warnings;
    return row;
  }),
});
export const blueoceanReferenceRank = Object.freeze({
  name: 'blueocean-reference-rank',
  version: 1,
  count: (input) => input?.rows?.length ?? 0,
  build({rows}) {
    return [
      {
        role: 'system',
        content:
          'You rank Amazon product candidates that have already passed the hard gates. They are reference products for a small Chinese seller to source from 1688, NOT a promise of profit. ' +
          'Use only the fields given; never invent numbers and never do arithmetic. Put stronger data-supported references first: a growing category (category_yoy_pct above zero), healthy demand that is not saturated (reasonable monthly_sales; lower top3_product_share_pct and higher headroom_pct are better), a credible rating, reviews that are not too high for a newcomer, a sensible local price, a listing age that is not too old, manageable fulfillment_share_pct and main_keyword_ad_share_pct, positive net_after_ad_local and positive supplier_stock. ' +
          'Prefer stable or growing signals over volatile or missing ones. Higher monthly_revenue_usd (monthly sales × price) and priority_demand=1 (monthly sales ≥ 300) are better; a lower bsr_rank is better; a coupon or a large list_price_gap_pct means the price may be propped up by discounts, so treat it as a caution. soft_warnings or risk flags lower a candidate; missing data is unknown, not zero. ' +
          'Stage-3 Top100 sample fields when present: lower category_brand_top3_share_pct and fewer competition_caution_count are better; higher new3m_sample_count_share_pct (new listings count share in last 3 calendar months within the Top100 sample, not category-report basis) and higher low_review_sales_share_pct (sales share of products with low review counts in the sample) mean newcomers can win share. ' +
          'sales_over_hot=1 marks a monthly-sales >3000 hot item (not an automatic reject): prefer it only when low_review_sales_share_pct is healthy and brand concentration is not extreme; otherwise rank it behind less crowded items. ' +
          'Return JSON only: {"order":[ids from most to least preferred],"items":[{"id":<id>,"reason":"short Chinese reason, at most 50 characters"}]}. Every id must appear exactly once in order and come from the input.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({rows}) + '\nSchema: {"order":[1,2],"items":[{"id":1,"reason":"类目在涨，评论少，库存足"}]}',
      },
    ];
  },
  validate(output, input) {
    const {ids, idSet, dropped, order} = parseRankOrder(output, input);
    if (!order.length) return {ok: false, errors: ['order 里没有一条有效 id']};
    for (const id of ids) if (!order.includes(id)) order.push(id);
    const notes = {};
    for (const item of Array.isArray(output?.items) ? output.items : []) {
      const id = String(item?.id ?? '');
      if (!idSet.has(id)) continue;
      const reason = squeeze(item?.reason);
      if (reason) notes[id] = reason.slice(0, 80);
    }
    return {ok: true, value: {order, notes}, dropped};
  },
});
// ---------------------------------------------------------------- 蓝海类目前置排序
/** 付费类目走势之前的类目候选 → 本地模型按名称、来源词、命中数和样本标题排先验 */
export const blueoceanCategoryRankInput = (cats = [], {want = 30} = {}) => ({
  want,
  rows: (Array.isArray(cats) ? cats : []).map((c, i) => {
    const sourceWords = c?.words && typeof c.words[Symbol.iterator] === 'function' ? [...c.words] : [];
    return {
      id: i + 1,
      name: squeeze(c?.name).slice(0, 140),
      source_words: sourceWords.map(squeeze).filter(Boolean).slice(0, 6),
      word_count: sourceWords.length,
      listing_hits: Number(c?.hits) || 0,
      sample_titles: (Array.isArray(c?.rows) ? c.rows : []).slice(0, 3).map((x) => squeeze(x?.title).slice(0, 140)),
    };
  }),
});
export const blueoceanCategoryRank = Object.freeze({
  name: 'blueocean-category-rank',
  version: 1,
  count: (input) => input?.rows?.length ?? 0,
  build({rows, want = 30}) {
    return [
      {
        role: 'system',
        content:
          'You prioritize Amazon categories for a small Chinese seller before any paid category trend lookup. ' +
          'Use only the supplied category name, source words, listing count and sample listing titles. ' +
          'Put categories first when their listings look like generic, light, non-regulated, non-electronic supplies suitable for a small seller to source from 1688. ' +
          'Put obvious regulated/electronic/apparel/large/seasonal/very broad or irrelevant categories later. ' +
          'You cannot know margins or compliance for certain: never reject or drop a category yourself, and never invent numbers. ' +
          `Rank all ids, most promising first; only the first ${Number(want) || 30} will be paid-validated. ` +
          'Return JSON only: {"order":[ids from first to last],"items":[{"id":<id>,"reason":"short Chinese reason, at most 40 characters"}]}. ' +
          'Every id must appear exactly once in order and come from the input.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({rows}) + '\nSchema: {"order":[1,2],"items":[{"id":1,"reason":"通用小件，适合小卖先查"}]}',
      },
    ];
  },
  validate(output, input) {
    const {ids, idSet, dropped, order} = parseRankOrder(output, input);
    if (!order.length) return {ok: false, errors: ['order 里没有一条有效 id']};
    for (const id of ids) if (!order.includes(id)) order.push(id);
    const notes = {};
    for (const item of Array.isArray(output?.items) ? output.items : []) {
      const id = String(item?.id ?? '');
      if (!idSet.has(id)) continue;
      const reason = squeeze(item?.reason);
      if (reason) notes[id] = [...reason].slice(0, 40).join('');
    }
    return {ok: true, value: {order, notes}, dropped};
  },
});
// ---------------------------------------------------------------- 美国 HTS 税号两步归类（2026-12-02）
//
// 为什么拆成两步：USITC 官网的关键词搜索是单字 OR 匹配（搜 dog brush 返回活狗，搜 garlic press 返回鲜蒜），
// 但 exportList 接口按 4 位品目（如 7323、3924、9506）返回完整、权威的美国官方税则树。
//   第一步 hts-headings：看商品标题/类目，给 1–2 个最可能的 4 位 HS 品目（01–97 章，禁 98/99 特殊章）；
//   第二步 hts-pick：程序实时去 USITC 官网拉出这些品目的真实 8 位税号列表后，模型**只能在列表里选 id**，
//     不许自己编税号，也不传税率给模型（防偏心挑低税号）；数字与税率一律由程序从 USITC 官表读。
// 注意：两步 schema 均把 reason 放在结果字段之前——关闭思考（--reasoning off）时先写理由再给 id，准确率明显更高。
// ---------------------------------------------------------------- 1688 中文搜词与查前批量筛同款（2026-12-03）
//
// 为什么要有这两个任务：2026-12-03 深挖 B0F8NQP59J（Wooden Cat Yarn Bowl）暴露出真坑——
// 拿英文标题直接搜中文 1688，1688 认出 "Cat + Bowl" 吐出 0.5 元的塑料猫食盆，joinSupply 没拦住就拿 0.5 元算出了假 54% 毛利。
//   1) supply-query：先把英文标题提炼成 1–2 个地道 1688 中文厂搜词（第 1 词：核心材质+品类，第 2 词：带造型/功能细分）；
//   2) supply-screen：在调 ali1688_product_request 查阶梯价之前，一次性把整页候选里不同品类/不同材质的货踢掉，
//      既省 Sorftime 积分，又杜绝假低价污染成本表（全判不同款则宁缺毋假，拒收报价）。
/** 1688 候选列表 → supply-screen 输入（编号用 1..N，防模型抄错长 product_id） */
/** 按 supply-screen 结果把候选分成匹配与剔除两组（未判出的不按匹配放行） */
// ---------------------------------------------------------------- 中国卖家常识闸（2026-12-06）
//
// 为什么要有这个任务：关键词黑名单是个开放集合，永远补不完——今天漏枪套，明天漏电击器、漏水烟壶。
// 这一层让本地模型用"中国跨境卖家"的眼光看标题：这货你从 1688 进、发 FBA、贴自己的牌，做不做？
// 两遍：第一遍初判（seller-sense）；第二遍把初判结果交给它自己复审，只改判它认为初判错了的（review=true）。
// 纪律不变：结论只能从给定的原因码里选，reason 是一句中文，数字一个都不让它写；
// 它判的是"中国卖家做不做"，价格、重量、评论、需求都另有程序管。
/** 原因码（校验器只认这些） */
/** 哪些原因码任何卖家画像都不放行（和 seller-taboos.mjs 的 SELLER_TABOO_ALWAYS 对齐） */
/** 原因码 → 中文标签（进报告、进台账） */
// 只有原因码和结论必须合法；理由只是给人看的——模型偶尔写成英文、写长了，截断就好，别因为理由把一整行判定扔掉
// （2026-12-06 首测就是这样丢了四成：判定都对，英文理由超过 40 字被整行作废）
/** 标题 → 常识闸的输入。编号用 1..n；first = 上一遍的结论（复审时带上），按行 id 对 */
/** 一遍的结果 → Map<行 id, {code, verdict, reason, changed}>（按输入顺序对回行 id） */
// ---------------------------------------------------------------- 同种货判定
// same 必须是明确的 true / false；kind 只是给人看的标签，没有就补一个默认名，不因为标签把这一对判丢
/** 候选对 → 任务的输入。编号用 1..n；a / b 是两个标题 */
// ---------------------------------------------------------------- 搜词对口判定（按词找对手用）
// 2026-12-07 立的：按词找对手时，流量词会跑偏——装饰假书拿 "stockholm room decor" 去搜，回来的是毯子和相框，
// "对手最高评论 18 万"说的是毯子。这件事词面判不了（挡得住毯子，也会把真对手误杀：擦车巾的标题开头是牌子的噱头）。
// 尺子是"搜这个词的人会不会买它"，不是"是不是同一种货"：花样不同的首饰盒互相对口，same-goods 那把尺子在这里太严。
// onTarget 必须是明确的 true / false；理由只是给人看的，没有就不写
/** 按词找对手 → 任务的输入：lead 是线索的标题；words 每个带搜的词和搜回来的前几个标题（最多 8 条）。编号用 1..n */
// ---------------------------------------------------------------- 蓝海补完重量后、进账前的排序
/** 只给已经核过的榜单/详情字段，不把未核的利润/库存/广告账塞给模型。 */
export const blueoceanWeightRankInput = (picks = []) => ({
  rows: (Array.isArray(picks) ? picks : []).map((p, i) => {
    const row = {id: i + 1, title: squeeze(p?.title).slice(0, 160), category: squeeze(p?.market)};
    for (const [key, value] of [
      ['price_local', p?.price],
      ['monthly_sales', p?.sales],
      ['reviews', p?.reviews],
      ['rating', p?.star],
      ['months_listed', p?.ageMonths],
      ['category_yoy_pct', p?.trendYoy],
      ['top3_product_share_pct', p?.top3Share],
      ['headroom_pct', p?.headroomPct],
      ['fulfillment_share_pct', p?.costPct],
      ['main_keyword_ad_share_pct', p?.adSharePct],
      ['weight_kg', p?.signals?.weightKg],
      // 2026-12-23 阶段 1：已付费取回的月销额 / BSR / 券 / 原价差 / 需求档位进综合排序参考（只做参考分，不改硬门）
      ['monthly_revenue_usd', p?.revenueDerived],
      ['bsr_rank', p?.signals?.rank],
      ['coupon', p?.signals?.coupon],
      ['list_price_gap_pct', p?.signals?.listPriceGapPct],
      ['priority_demand', p?.salesTier ? (p.salesTier === 'priority' ? 1 : 0) : null],
      // 2026-12-23 阶段 3 接入：Top100 样本竞争结构参考 + 月销 >3000 爆款标记（只做参考，不设硬门）
      ['sales_over_hot', p?.salesOverHot ? 1 : 0],
      ['category_brand_top3_share_pct', p?.competition?.ok ? p.competition.top3BrandSharePct : null],
      ['new3m_sample_count_share_pct', p?.competition?.ok ? p.competition.new3mCountSharePct : null],
      ['low_review_sales_share_pct', p?.competition?.ok ? p.competition.lowReviewSalesSharePct : null],
      [
        'competition_caution_count',
        p?.competition?.ok && Array.isArray(p.competition.cautionSignals) ? p.competition.cautionSignals.length : null,
      ],
    ]) {
      const n = Number(value);
      if (value !== null && value !== undefined && value !== '' && Number.isFinite(n)) row[key] = n;
    }
    const warnings = [
      ...(Array.isArray(p?.softWarnings) ? p.softWarnings : []),
      ...(Array.isArray(p?.signalRisks) ? p.signalRisks : []),
    ]
      .map((x) => squeeze(x))
      .filter(Boolean)
      .slice(0, 8);
    if (warnings.length) row.soft_warnings = warnings;
    return row;
  }),
});
export const blueoceanWeightRank = Object.freeze({
  name: 'blueocean-weight-rank',
  version: 1,
  count: (input) => input?.rows?.length ?? 0,
  build({rows}) {
    return [
      {
        role: 'system',
        content:
          'You rank Amazon product candidates that have already passed free hard gates and the paid product_detail weight/variation/certification checks. ' +
          'They have NOT been checked for 1688 price, after-ad profit, supplier stock or patents yet. This is ONLY the order for spending the next paid checks; it is not pass/fail. ' +
          'Use only the supplied fields; never invent numbers or assume missing checks are good or zero. Put stronger data-supported references first: a growing category (category_yoy_pct above zero), healthy demand not saturated (reasonable monthly_sales; higher monthly_revenue_usd and priority_demand=1 are better; lower top3_product_share_pct and higher headroom_pct are better), a credible rating, reviews not too high for a newcomer, a reasonable local price, a listing age not too old, manageable fulfillment_share_pct and main_keyword_ad_share_pct, lower bsr_rank, fewer coupons/list-price gaps, and fewer soft_warnings. Prefer stable or growing signals over volatile or missing ones. ' +
          'Stage-3 Top100 sample fields when present: lower category_brand_top3_share_pct and fewer competition_caution_count are better; higher new3m_sample_count_share_pct (new listings count share in last 3 calendar months within the Top100 sample) and higher low_review_sales_share_pct (sales share of low-review products in the sample) help newcomers win share. ' +
          'sales_over_hot=1 marks a monthly-sales >3000 hot item (not an automatic reject): prefer only when low_review_sales_share_pct is healthy and brand concentration is moderate, otherwise rank behind less crowded items. ' +
          'Return JSON only: {"order":[ids from most to least promising],"items":[{"id":<id>,"reason":"short Chinese reason, at most 50 characters"}]}. Every id must appear exactly once in order and come from the input.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({rows}) +
          '\nSchema: {"order":[3,1,2],"items":[{"id":3,"reason":"类目在涨，月销稳，评论少，履约费低"}]}',
      },
    ];
  },
  validate(output, input) {
    const {ids, idSet, dropped, order} = parseRankOrder(output, input);
    if (!order.length) return {ok: false, errors: ['order 里没有一条有效 id']};
    for (const id of ids) if (!order.includes(id)) order.push(id);
    const notes = {};
    for (const item of Array.isArray(output?.items) ? output.items : []) {
      const id = String(item?.id ?? '');
      if (!idSet.has(id)) continue;
      const reason = squeeze(item?.reason);
      if (reason) notes[id] = [...reason].slice(0, 50).join('');
    }
    return {ok: true, value: {order, notes}, dropped};
  },
});
// ---------------------------------------------------------------- 专利标题相关性（2026-12-18）
//
// 关键词专利检索返回的是标题，常把"词面撞上、其实不是同一类产品"的命中算成弱相关
// （实测：木质书本杯垫搜到"光盘杯垫""互动杯垫"）。2026-12-18 用户定调：先用 AI 读标题筛相关性，
// 只对相关命中核法律状态（最多 3 件），无相关命中不花钱。
// 模型只出三类标签 + 一句理由；公开号、计数、法律状态一律由程序处理。
// ---------------------------------------------------------------- 画像入口门槛策略（2026-12-19）
// 用户定调：入口硬筛随画像走（当前画像必然做不了的继续硬淘汰，画像提升自动解锁），这种判断交给 agent；
// 模型失败/超画像能力上限的放宽由 projects 层校验驳回，这里只校验输出形状。
// 严格数字：只认 number 或纯数字字符串；数组/布尔/空白/对象一律 null（不能 Number() 成 0）
const strictGateNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
export const entryPolicyTask = Object.freeze({
  name: 'entry-policy',
  version: 1,
  count: (input) => input?.gates?.length ?? 0,
  build({profile, gates}) {
    return [
      {
        role: 'system',
        content:
          'You set entry-policy gates for an Amazon private-label seller profile. You get the seller profile and each gate baseline: key, label, mode, value, ceiling, unlockable, baselineReason. ' +
          'For each gate decide mode and (for numeric gates) value, with a short Chinese reason. ' +
          'mode "hard" means the gate drops a product at entry; mode "soft" means keep it in the pool with a tag and lower ranking only. ' +
          'Rules: (1) the baseline limits reflect what this profile can actually do. If unlockable is false, keep the baseline mode (never softer) and keep numeric values equal to or stricter than baseline (never wider). ' +
          '(2) You may choose mode "soft" or widen a non-age value ONLY when unlockable is true, and the value must stay inside ceiling. ageMaxMonths is ALWAYS mode "hard" (never "soft") and its value must never exceed 24 months (stricter values like 12 or 18 are allowed). ' +
          '(3) certification has no numeric value: hard = drop products that require certification, soft = keep them with a tag. ' +
          '(4) For a small individual seller with no supply chain, no design ability, no certification ability and no experience, keep all gates at baseline (do not relax age, variation count, certification, price band or sales band); when a non-age gate baseline value is null, omit that gate. ' +
          '(5) priceBand and salesBand values are objects {min,max}. maxVariationCount value is a number or null (unlimited). ageMaxMonths must always be {"mode":"hard","value":N} with numeric N <= 24. ' +
          'reason: one short Chinese sentence (at most 30 characters). summary: one short Chinese sentence. Output JSON only.',
      },
      {
        role: 'user',
        content:
          JSON.stringify({profile, gates}) +
          '\nSchema: {"summary":"...","gates":{"ageMaxMonths":{"mode":"hard","value":24,"reason":"..."},"maxVariationCount":{"mode":"hard","value":6,"reason":"..."},"certification":{"mode":"hard","reason":"..."},"priceBand":{"mode":"hard","value":{"min":25,"max":60},"reason":"..."}}} (ageMaxMonths must stay hard and <= 24)',
      },
    ];
  },
  validate(output) {
    if (!output || typeof output !== 'object' || Array.isArray(output))
      return {ok: false, errors: ['输出必须是 JSON 对象']};
    const rawGates =
      output.gates && typeof output.gates === 'object' && !Array.isArray(output.gates) ? output.gates : {};
    const items = {};
    const dropped = [];
    for (const key of ['ageMaxMonths', 'maxVariationCount', 'certification', 'priceBand', 'salesBand']) {
      const g = rawGates[key];
      if (g === undefined) continue;
      if (!g || typeof g !== 'object' || Array.isArray(g)) {
        dropped.push({key, reason: '门槛条目不是对象'});
        continue;
      }
      const mode = g.mode === undefined ? undefined : String(g.mode).toLowerCase();
      if (mode !== undefined && !['hard', 'soft'].includes(mode)) {
        dropped.push({key, reason: 'mode 只能是 hard / soft'});
        continue;
      }
      const entry = {};
      if (mode) entry.mode = mode;
      const hasValue = Object.prototype.hasOwnProperty.call(g, 'value') && g.value !== undefined;
      if (key === 'priceBand' || key === 'salesBand') {
        // 2026-12-19 复核补：区间门槛必须给完整 {min,max}，缺 value 不能当没提议糊过去；数字用严格解析
        if (!hasValue || !g.value || typeof g.value !== 'object' || Array.isArray(g.value)) {
          dropped.push({key, reason: '缺 value（需要 {min,max}）'});
          continue;
        }
        const min = strictGateNumber(g.value.min);
        const max = strictGateNumber(g.value.max);
        if (min === null || max === null) {
          dropped.push({key, reason: 'value 必须带数字 min / max'});
          continue;
        }
        entry.value = {min, max};
      } else if (key === 'ageMaxMonths') {
        const age = hasValue ? strictGateNumber(g.value) : null;
        if (age === null) {
          dropped.push({key, reason: 'ageMaxMonths 的 value 必须是数字'});
          continue;
        }
        entry.value = age;
      } else if (key === 'maxVariationCount') {
        // 只有显式 null 才代表不限变体；缺 value / 空串 / 数组 / 布尔 / 非法值一律丢弃重问
        if (!hasValue) {
          dropped.push({key, reason: 'maxVariationCount 缺 value（数字或显式 null）'});
          continue;
        }
        if (g.value === null) entry.value = null;
        else {
          const n = strictGateNumber(g.value);
          if (n === null) {
            dropped.push({key, reason: 'maxVariationCount 的 value 必须是数字或 null'});
            continue;
          }
          entry.value = n;
        }
      }
      const reason = squeeze(g.reason);
      if (reason) entry.reason = [...reason].slice(0, 60).join('');
      items[key] = entry;
    }
    if (!Object.keys(items).length)
      return {
        ok: false,
        errors: ['gates 里没有一条能用的门槛（需要 ageMaxMonths/maxVariationCount/certification/priceBand/salesBand）'],
      };
    const summary = squeeze(output.summary);
    return {ok: true, value: {summary: [...summary].slice(0, 200).join(''), gates: items}, dropped};
  },
});
// ---------------------------------------------------------------- 入口
// 任务表按任务名登记，runTask 也按任务名查
export const TASKS = Object.freeze(
  Object.fromEntries(
    [
      productTagging,
      keywordGrouping,
      supplyMatch,
      supplyQuery,
      supplyScreen,
      redditRelevance,
      categoryRelevance,
      patentRelevanceTask,
      entryPolicyTask,
      categoryScreen,
      candidateRank,
      blueoceanReferenceRank,
      blueoceanCategoryRank,
      blueoceanWeightRank,
      sellerSense,
      sameGoods,
      rivalWord,
      patentUtilityReviewTask,
      htsHeadings,
      htsPick,
    ].map((task) => [task.name, task]),
  ),
);
export const taskNames = () => Object.keys(TASKS);
/** 把 category_keywords 的行变成任务的输入（输入稳定，缓存键才稳定） */
export const keywordInput = (rows) => ({keywords: rows.map((r) => squeeze(r.keyword)).filter(Boolean)});
/** 把榜单行变成产品打标的输入。编号用 1、2、3：2026-11-25 实测让模型照抄 ASIN，20 条里抄错 2 条 */
export const productInput = (rows) => ({
  items: rows.map((r, i) => ({id: i + 1, title: squeeze(r.title), category: r.category ?? null})),
});
/** 把打标结果按编号贴回原来的行；没打上标的行 tag 为 null */
export function applyProductTags(rows, res) {
  const byId = new Map((res?.value?.items ?? []).map((t) => [String(t.id), t]));
  return rows.map((row, i) => ({...row, tag: byId.get(String(i + 1)) ?? null}));
}
/** 跑一个登记过的任务。没登记的任务名直接报错，不发请求 */
export async function runTask(name, input, opts = {}) {
  const task = TASKS[name];
  if (!task) throw new Error(`没有登记的本地任务：${name}（可用：${taskNames().join(', ')}）`);
  // 统一在入口加隔离提示：本地模型和云端补做拿到的 messages 都带这条。
  return askLocal({...task, build: (i) => guardPromptMessages(task.build(i))}, input, opts);
}
