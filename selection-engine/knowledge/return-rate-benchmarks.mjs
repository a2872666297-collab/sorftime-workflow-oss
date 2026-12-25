// return-rate-benchmarks.mjs — 退货率基准与官方规则（2026-11-27 建）
//
// 为什么这个文件：
//   程序早就能拿到 category_report.return_rate 这一个数字，但拿到之后没参照系——
//   8% 到底算高还是正常？报告里只能说"8%"，说不了判断。这个文件补的就是参照系。
//
// ⚠️ 建库时纠正的两个错认知（旧文档写过，是错的，别再抄）：
//
//   1. **不是"退货率 >10% 就被打高退货标签"。**
//      亚马逊 2026-02-16 上线的高退货率标签（Frequently Returned Item）是**相对排名**：
//      过去 12 个月配送量 >250 件的商品，退货率排进**同类目前 25%** 就上标。
//      这意味着绝对数值低也可能被打标（只要同类目整体更低），绝对数值高也可能没事（只要同类目更高）。
//      ">10%"是另一个规则——**退货处理费**的计费阈值，两件事别混。
//
//   2. **"平台平均 5%–15%"这种说法没法用。**
//      类目之间差一个数量级（家居 4–8% vs 服装 15–30%），给一个全局区间等于没给判断。
//      本文件按类目分开，并且明确标出**各来源分歧有多大**——分歧本身就是信息。
//
// 纪律：
//   - 'official'  = 平台官方规则原文（规则本体）
//   - 'documented'= 多个独立来源给出区间且方向一致（行业基准值）
//   - 任何类目的基准值都只是**数量级参考**，不是判定线。判定线在 thresholds 里单独写。
//   - 接口给的是"这个类目 Top100 实测值"（口径：category_report.return_rate），
//     和本文件的"行业基准"不是同一口径。判断时：**接口数 → 对比基准 → 出货区间结论**，不许拿基准替代实测。

export const RETURN_RATE_VERSION = '2026-11-27.1';
/** 上次核对的日期。程序据此判断是否过期（见 knowledge/freshness.mjs），复核后必须改。 */
export const RETURN_RATE_AS_OF = '2026-11-27';

/**
 * 核心规则（硬的，能直接进代码判逻辑）。改任何一条都要同步改 asOf。
 */
export const OFFICIAL_RULES = Object.freeze({
  /** 高退货率前台标签：相对排名，不是绝对值 */
  highReturnBadge: Object.freeze({
    id: 'high_return_badge',
    since: '2026-02-16',
    rule: '近 12 个月配送量 >250 件，且退货率排同类目前 25% → 商品页强制显示"高退货率"标识',
    relativeNotAbsolute: true,
    basis: '亚马逊 2026-02-16 生效公告（多渠道转述一致）',
    level: 'documented',
    operationalNote:
      '因为是相对排名，**没法只看自己的数字判断会不会被打标**——必须知道同类目的分布。' +
      '程序只能给"相对基准偏高/偏低"的提示，给不了"会不会被打标"的结论。别把提示写成保证。',
  }),

  /** 退货处理费：10% 是计费阈值，不是标签阈值 */
  returnProcessingFee: Object.freeze({
    id: 'return_processing_fee',
    thresholdPct: 10,
    rule: '发货当月及其后两个月，退货件数超过已发货件数的 10%，超出部分收退货处理费',
    basis: '亚马逊 2026 年退货处理费变更规则',
    level: 'official',
    operationalNote: '这是**成本**规则，不是**曝光**规则。10% 这条线进成本模型（economics），不进选品否决。',
  }),

  /** 账户级审核线：这是卖家绩效口径，不是单品口径 */
  accountLevelReview: Object.freeze({
    id: 'account_level_review',
    thresholdPct: 5,
    rule: '账户级退货率持续高于 5% 可能触发绩效审核',
    basis: '行业转述（多方一致）',
    level: 'consensus',
    operationalNote: '账户级 ≠ 单品级。单品 8% 但类目 12% 是正常的；账户整体 8% 才要紧张。别混着说。',
  }),
});

/**
 * 类目基准区间。
 *
 * 字段说明：
 *   low / high —— 各来源区间的**并集**（最宽），用途：判断"低得反常/高得反常"
 *   typical    —— 各来源**交集**（最稳的共识带），用途：判断"正常"
 *   sources    —— 给出了这个类目数字的来源数（样本量，别忽略）
 *   dispersion —— 来源分歧程度：'低'（方向一致、数字接近）/ '中' / '高'（差一倍以上）
 *
 * ⚠️ dispersion 为 '高' 的类目，**典型值只能当数量级**，不能当判定线。
 *     程序在报告里必须原样带上这个标记。
 */
export const CATEGORY_BENCHMARKS = Object.freeze({
  home_kitchen: {
    label: '家居/厨房（Home & Kitchen）',
    low: 4,
    high: 10,
    typical: [5, 8],
    sources: 4,
    dispersion: '低',
    note: '家居厨房是跨境主战场里退货率最温和的一档；收纳、厨房小工具多在 5% 上下。',
  },
  electronics: {
    label: '消费电子（Consumer Electronics）',
    low: 3,
    high: 15,
    typical: [8, 12],
    sources: 4,
    dispersion: '中',
    note: '分歧大在"电子"口径太宽：配件（线材/壳）3–5%，带屏带电池的整机 10–15%。按具体品型判。',
  },
  apparel: {
    label: '服装鞋包（Apparel & Footwear）',
    low: 14,
    high: 40,
    typical: [15, 30],
    sources: 4,
    dispersion: '高',
    note: '全品类最高。尺码不合是主因（女装尤甚），鞋类次之。低价服装反而退货更高。',
  },
  consumables: {
    label: '快消消耗品',
    low: 2,
    high: 5,
    typical: [3, 4],
    sources: 2,
    dispersion: '低',
    note: '补充剂、日化、咖啡滤纸这类：只要品质稳定，退货极低。注意补充剂本身是选品黑名单。',
  },
  toys: {
    label: '玩具',
    low: 5,
    high: 10,
    typical: [5, 8],
    sources: 2,
    dispersion: '中',
    note: '样本少。玩具的真实成本不在退货率，在 CPSIA/ASTM 认证与召回风险。',
  },
  furniture: {
    label: '家具/大件',
    low: 8,
    high: 15,
    typical: [10, 15],
    sources: 2,
    dispersion: '中',
    note: '退货率高不是因为不合意，是因为**运输破损**；大件退货一次吃掉好几个单的利润。',
  },
  sports_outdoor: {
    label: '运动户外',
    low: 5,
    high: 12,
    typical: [6, 10],
    sources: 2,
    dispersion: '中',
    note: '偏向"用一次就退"的品（露营装备、健身小件）退货率偏高，消耗品型配件偏低。',
  },
  pet: {
    label: '宠物用品',
    low: 3,
    high: 8,
    typical: [4, 7],
    sources: 2,
    dispersion: '中',
    note: '宠物用品退货率温和，但"宠物玩具/啃咬类"会因材质与尺寸判断失误而退货偏高。',
  },
});

/**
 * 归一化类目键：把平台返回的类目名往本文件的键上靠。
 *
 * ⚠️ 顺序即正确性（2026-11-27 被测试抓出来的）：
 *   "Apparel & Accessories" 含 accessor，若先判电子就会被归成 electronics——
 *   服饰和电子产品差 2–4 倍退货率，归错等于给了个反的判断。
 *   一律**先判具体的，再判宽泛的**，模糊词（accessor / game）放最后。
 */
export function normalizeCategoryKey(name = '') {
  const t = String(name).toLowerCase();
  // 服饰/鞋包：明确的词优先，别被 accessor 带跑
  if (/apparel|clothing|footwear|shoe|jewel|watch|fashion|handbag|purse|wallet/.test(t)) return 'apparel';
  // 家具：要在家居前判，否则 'Furniture' 里含 home 类词会被吞成 home_kitchen
  if (/furniture|mattress|sofa|desk|cabinet/.test(t)) return 'furniture';
  if (/kitchen|home|storage|bath|bedding|garden/.test(t)) return 'home_kitchen';
  if (/electronic|computer|phone|camera|audio|laptop|tablet/.test(t)) return 'electronics';
  // 'Video Games' 是电子不是玩具：先排除带 video/console 的再判玩具
  if (/video game|console/.test(t)) return 'electronics';
  if (/toy|game|puzzle/.test(t)) return 'toys';
  if (/sport|outdoor|fitness|camping|cycling/.test(t)) return 'sports_outdoor';
  if (/pet|dog|cat|aquarium/.test(t)) return 'pet';
  if (/supplement|vitamin|grocery|consumable|household supplies/.test(t)) return 'consumables';
  return null;
}

/**
 * 平台不回退货率时，算账可以用的"假设值"（2026-12-08 加；沃尔玛 / TikTok / Shopee / Temu 的选品算账要用）。
 *
 * 这是**算账用的假设**，不是判定线，也不是平台实测——调用方必须把返回的 source 原样带进报告。
 * 取该类目"共识带"的上沿（typical 的高值），偏保守。两种情况不给，调用方照旧写"算不出"：
 *   · 本库没有这个类目的基准 → 不套全局平均（类目之间差一个数量级，硬套就是误导）；
 *   · 基准分歧大（dispersion '高'）→ 共识带本身只能当数量级，拿一个点去算毛利是假精确。
 *
 * @param {string} category 平台返回的类目名（原样）
 * @returns {{ratePct:number, key:string, label:string, band:[number,number], range:[number,number], dispersion:string, sources:number, source:string}|null}
 */
export function assumedReturnRateFor(category = '') {
  const key = normalizeCategoryKey(category);
  const bench = key ? CATEGORY_BENCHMARKS[key] : null;
  if (!bench || bench.dispersion === '高') return null;
  const [tLow, tHigh] = bench.typical;
  return {
    ratePct: tHigh,
    key,
    label: bench.label,
    band: [tLow, tHigh],
    range: [bench.low, bench.high],
    dispersion: bench.dispersion,
    sources: bench.sources,
    source: `行业基准共识带上沿 ${tHigh}%（${bench.label}常态 ${tLow}–${tHigh}%，行业区间 ${bench.low}–${bench.high}%，${bench.sources} 个来源、分歧${bench.dispersion}；行业口径，不是平台实测）`,
  };
}

/**
 * 拿一个实测退货率去比基准，给出**判断**而不是复述数字。
 *
 * 诚实纪律（这是本函数存在的意义）：
 *   - 没有对应类目基准 → 明确返回 'no_benchmark'，不许硬套全局平均。
 *   - 基准分歧大（dispersion='高'）→ 结论降级成 'coarse'，明确说只能当数量级。
 *   - 永远不输出"会不会被打标"——那是相对排名，没有同类目分布就算不出来。
 *
 * @param {object} p
 * @param {number} p.ratePct          实测退货率（%，来自 category_report.return_rate 或用户给）
 * @param {string} [p.category]       类目名（平台返回原样）
 * @param {string} [p.categoryKey]    直接给基准键（优先于 category）
 * @returns {object} {band, level, benchmark, message, caveats}
 */
export function assessReturnRate({ratePct, category = '', categoryKey = null} = {}) {
  const rate = Number(ratePct);
  if (!Number.isFinite(rate)) {
    return {
      band: 'unknown',
      level: 'none',
      benchmark: null,
      message: '退货率没采到 → 不能判高低（**不许按 0 算**）',
      caveats: ['category_report.return_rate 为 null 时，退货成本与净利都无法计算'],
    };
  }

  const key = categoryKey ?? normalizeCategoryKey(category);
  const bench = key ? CATEGORY_BENCHMARKS[key] : null;

  if (!bench) {
    return {
      band: 'no_benchmark',
      level: 'none',
      benchmark: null,
      message: `退货率 ${rate}%：本库没有该类目的基准（类目="${category || '未给'}"），**判不了高低**`,
      caveats: ['没有基准时不要套全局平均——类目间差一个数量级，硬套就是误导'],
    };
  }

  const [tLow, tHigh] = bench.typical;
  let band;
  if (rate <= bench.low) band = '极低';
  else if (rate < tLow) band = '偏低';
  else if (rate <= tHigh) band = '常态';
  else if (rate <= bench.high) band = '偏高';
  else band = '极高';

  const coarse = bench.dispersion === '高';
  const caveats = [
    `基准来自 ${bench.sources} 个来源，分歧${bench.dispersion}；区间 ${bench.low}–${bench.high}%，共识带 ${tLow}–${tHigh}%`,
    '这是**行业参考值**，口径与接口实测（category_report）不同——实测优先，基准只用来判"算不算高"',
  ];
  if (coarse) caveats.push('该基准分歧大，结论只能当数量级，不能当判定线');
  if (band === '偏高' || band === '极高') {
    caveats.push('偏高≠会被打高退货标签：标签是"同类目前 25%"的相对排名，没有同分布数据算不出来');
  }

  const costNote =
    rate > OFFICIAL_RULES.returnProcessingFee.thresholdPct
      ? `已超退货处理费阈值 ${OFFICIAL_RULES.returnProcessingFee.thresholdPct}%，超出部分每件都是净成本`
      : `未超退货处理费阈值 ${OFFICIAL_RULES.returnProcessingFee.thresholdPct}%`;

  return {
    band,
    level: coarse ? 'coarse' : 'normal',
    benchmark: {...bench, key},
    message: `退货率 ${rate}%：${band}（${bench.label}常态 ${tLow}–${tHigh}%）——${costNote}`,
    caveats,
  };
}

/** 审计入口：测试用它保证区间不写反、来源数不为 0。 */
export function returnBenchmarkAudit() {
  const problems = [];
  for (const [key, b] of Object.entries(CATEGORY_BENCHMARKS)) {
    if (!(b.low < b.high)) problems.push(`${key}: low(${b.low}) 必须小于 high(${b.high})`);
    if (!(b.low <= b.typical[0] && b.typical[0] <= b.typical[1] && b.typical[1] <= b.high)) {
      problems.push(`${key}: typical 必须落在 [low, high] 内`);
    }
    if (!(b.sources > 0)) problems.push(`${key}: sources 必须 > 0`);
  }
  return {
    version: RETURN_RATE_VERSION,
    categoryCount: Object.keys(CATEGORY_BENCHMARKS).length,
    officialRuleCount: Object.keys(OFFICIAL_RULES).length,
    problems,
  };
}
