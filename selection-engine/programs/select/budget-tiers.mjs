// 首单预算档（2026-12-08 用户定调：做一个参数，别做三套人设）。
//
// 卖家说"我是小卖/中卖/大卖"，真正的差别是三个数：首单能压多少钱、能扛多重的货、评论门槛敢不敢碰。
// 所以这里只落三个可执行数字，不动打法（铺/精还是预设管），也不改售价带（售价带由首单资金卡）：
//   capitalCapUsd      单 SKU 首单资金上限（flow 的准入"钱"一关用它）
//   reviewMax          评论天花板（比预设更松就不动，比预设更紧就压到档位线）
//   weightKgMax        重量天花板（预设明确要求更重时，不套用并记一条 note）
//   adBudgetUsdPerMonth 建议月广告预算（只进报告，不当筛选线：广告数据没有单品级历史）
//
// 汇率口径：1 USD ≈ 7.2 CNY（2026-12-08 粗算，只用于把人民币档换算成美元上限，不参与利润计算）。
// 三条线都是自定线，不是平台规则；卖家可以用 --capital-cap / --review-max / --weight-max 单独覆盖。
export const BUDGET_TIERS = Object.freeze({
  small: {
    key: 'small',
    label: '小档',
    rmb: '首单 ≤1 万元',
    capitalCapUsd: 1400,
    reviewMax: 150,
    weightKgMax: 1,
    adBudgetUsdPerMonth: 300,
  },
  mid: {
    key: 'mid',
    label: '中档',
    rmb: '首单 1–5 万元',
    capitalCapUsd: 7000,
    reviewMax: 300,
    weightKgMax: 3,
    adBudgetUsdPerMonth: 1000,
  },
  large: {
    key: 'large',
    label: '大档',
    rmb: '首单 5 万元以上',
    capitalCapUsd: 20000,
    reviewMax: 500,
    weightKgMax: 10,
    adBudgetUsdPerMonth: 3000,
  },
});

export const BUDGET_TIER_KEYS = Object.freeze(Object.keys(BUDGET_TIERS));

/**
 * 解析预算档参数。认这些写法（大小写不敏感）：
 *   small / mid / large、小 / 中 / 大、1w / 5w / 20w、纯数字（人民币，按 ≤1万 / ≤5万 / 更大分档）
 * 不给（undefined/null/空字符串）返回 null，表示"不动预设"。
 * 给了但不认识就抛错——不能悄悄忽略，否则卖家以为按小档跑了、其实跑的是原预设。
 */
export function resolveBudgetTier(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;
  const alias = {
    small: 'small',
    s: 'small',
    小: 'small',
    小档: 'small',
    mid: 'mid',
    m: 'mid',
    中: 'mid',
    中档: 'mid',
    large: 'large',
    l: 'large',
    大: 'large',
    大档: 'large',
    '1w': 'small',
    '5w': 'mid',
    '10w': 'large',
    '20w': 'large',
  };
  if (alias[raw]) return BUDGET_TIERS[alias[raw]];
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    if (n <= 10000) return BUDGET_TIERS.small;
    if (n <= 50000) return BUDGET_TIERS.mid;
    return BUDGET_TIERS.large;
  }
  throw new Error(`不认识的预算档：${value}（可用 small/mid/large、小/中/大、1w/5w、或直接给人民币数字）`);
}

/**
 * 把档位套到预设收窄线上。只往"更紧"的方向压，不会把预设放松：
 * 预设评论上限 80 的，小档不会抬到 150；预设要求重量 ≥1.5kg 的，小档不套 1kg 上限。
 * 显式命令行（--review-max / --weight-max）在这之后覆盖，优先级最高。
 * @returns {{product: object, notes: string[]}}
 */
export function applyBudgetTier(product = {}, tier) {
  const out = {...product};
  const notes = [];
  if (!tier) return {product: out, notes};
  if (tier.reviewMax != null && (out.reviewMax == null || out.reviewMax > tier.reviewMax)) {
    notes.push(`评论上限收到 ${tier.reviewMax}（${tier.label}）`);
    out.reviewMax = tier.reviewMax;
  }
  if (tier.weightKgMax != null) {
    const min = out.weightKgMin;
    if (min != null && Number(min) > tier.weightKgMax) {
      notes.push(`预设要求重量 ≥${min}kg，${tier.label}的重量上限 ${tier.weightKgMax}kg 不套用`);
    } else if (out.weightKgMax == null || out.weightKgMax > tier.weightKgMax) {
      notes.push(`重量上限收到 ${tier.weightKgMax}kg（${tier.label}）`);
      out.weightKgMax = tier.weightKgMax;
    }
  }
  return {product: out, notes};
}

/** 报告/日志用：一句话说清这档改了什么 */
export function budgetTierLine(tier) {
  if (!tier) return null;
  return `${tier.label}（${tier.rmb}）：首单 ≤$${tier.capitalCapUsd}、评论 ≤${tier.reviewMax}、重量 ≤${tier.weightKgMax}kg、建议月广告 ≤$${tier.adBudgetUsdPerMonth}/月（自定线；超档不剔除，标在行上）`;
}

/**
 * 超档提示（不剔除）：把"这个品超了哪条线、该怎么办"写进行里。
 * 2026-12-08 用户定调：预算档只止血、不替重量和评论判死刑——
 *   · 评论超档：降"待核"，留口子看差评能不能改良（downgrade=true）
 *   · 重量超档：只标"交履约费判"，不降级（重量影响履约费，不是资金）
 *   · 首单超档：标"可分批/降起订量"，有首批件数就按资金等比折算能先拿几件
 * @param {object} row 报告行（有 reviewCount / weightKg / capital.cashRequiredUsd）
 * @param {object} tier 预算档
 * @param {{capitalCapUsd?: number}} [opts]
 * @returns {{kind:'review'|'weight'|'capital', text:string, downgrade:boolean}[]}
 */
export function budgetNotesForRow(row = {}, tier, {capitalCapUsd = null} = {}) {
  if (!tier) return [];
  const notes = [];
  const review = Number(row.reviewCount);
  if (Number.isFinite(review) && review > tier.reviewMax) {
    notes.push({
      kind: 'review',
      text: `评论 ${review} 超${tier.label}线 ${tier.reviewMax}：降待核，先看差评能不能改良`,
      downgrade: true,
    });
  }
  const weight = Number(row.weightKg);
  if (Number.isFinite(weight) && weight > tier.weightKgMax) {
    notes.push({
      kind: 'weight',
      text: `重量 ${weight}kg 超${tier.label}线 ${tier.weightKgMax}kg：交履约费判，不按重量剔除`,
      downgrade: false,
    });
  }
  const cash = Number(row?.capital?.cashRequiredUsd);
  const cap = Number(capitalCapUsd ?? tier.capitalCapUsd);
  if (Number.isFinite(cash) && Number.isFinite(cap) && cash > cap) {
    const qty = Number(row?.capital?.components?.firstOrderQty);
    const units = Number.isFinite(qty) && qty > 0 && cash > 0 ? Math.max(1, Math.floor((qty * cap) / cash)) : null;
    notes.push({
      kind: 'capital',
      text: `首批 $${Math.round(cash)} 超${tier.label}上限 $${cap}${units ? `：可先拿 ${units} 件试` : '：可分批/降起订量'}`,
      downgrade: false,
    });
  }
  return notes;
}
