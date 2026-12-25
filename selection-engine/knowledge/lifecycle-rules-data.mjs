// lifecycle-rules-data.mjs — 生命周期规则的常量数据（分层/阶段/清退/加注/退货线/保质期/资金周期）
// 从 lifecycle-rules.mjs 拆出（2026-12-25 模块规模治理）；版本与 AS_OF 仍留在主文件供新鲜度检查读取。

// ───────────────────────── 可枚举的取值（消费方按这些校验，别自己另造） ─────────────────────────

/** 程序只会算这 7 个信号——规则里出现别的 metric 就是自嗨。 */
export const SIGNAL_METRICS = Object.freeze([
  'daysWithoutSale',
  'returnRatePct',
  'adSharePct',
  'inventoryTurnDays',
  'star',
  'salesDropPct',
  'complianceFlag',
]);
export const OPS = Object.freeze(['>', '>=', '<', '<=']);
export const ACTIONS = Object.freeze(['cut', 'watch', 'scale', 'hold']);
/**
 * 与 knowledge/ 下现有文件同一套 confidence 取值。
 * 'measured' = 本仓库自家数据实测（2026-11-30 新增）：SHELF_LIFE 这类由本地留痕跑出来的数，
 *   既不冒充外部标准（documented），也不冒充卖家经验共识（consensus），更不是拍的值（estimate）。
 */
export const CONFIDENCE_LEVELS = Object.freeze(['documented', 'consensus', 'estimate', 'measured']);
/** 阶段里允许记录的字段（前 7 个是程序信号，后 3 个是报告里已经有的经营字段）。 */
export const EVIDENCE_FIELDS = Object.freeze([...SIGNAL_METRICS, 'reviewCount', 'unitsMonthly', 'grossMarginPct']);
// ───────────────────────── 一、三层定义 ─────────────────────────

/**
 * 三层：测试层 / 次要层 / 核心层。
 *
 * 字段口径：
 *   targetSkuRange  该层目标 SKU 数（个）
 *   trialQtyRange   单 SKU 首批试水件数（件）
 *   adShareRange    广告费占销售额的合理区间（%），按该层所处生命周期阶段取
 *   reviewEveryDays 复核频率（天）
 *   enter           从下一层升到本层的条件；缺项 = 不看这一项
 *
 * ⚠️ 这里只给"层"的定义，不给"这个品一定能升到核心层"的承诺——
 *    升级由 SCALE_RULES 的实际信号决定，不由选品报告决定。
 */
export const LAYERS = Object.freeze([
  {
    id: 'test',
    label: '测试层',
    targetSkuRange: [50, 100],
    trialQtyRange: [50, 100],
    adShareRange: [30, 60],
    reviewEveryDays: 7,
    enter: {},
    note:
      'SKU 数与单款备货来自精铺分层表（测试层 50–100 个、单款 50–100 件）；' +
      '广告占比取新品期口径："上架 0–4 周 ≤60%"与"新品 35–50%"，故区间 30–60%。' +
      '复核频率 7 天是我们定的（广告测试窗口 14 天的前半段），不是外部标准。',
    configFields: ['reviewEveryDays'],
    confidence: 'documented',
  },
  {
    id: 'secondary',
    label: '次要层',
    targetSkuRange: [50, 80],
    trialQtyRange: [100, 300],
    adShareRange: [20, 40],
    reviewEveryDays: 14,
    enter: {minDaysListed: 30, minMonthlyUnits: 30, maxReturnRatePct: 10},
    note:
      'SKU 数来自精铺分层表；单款 100–300 件是按"次要层备 1–3 个月库存"从测试层 50–100 件与核心层之间内插，' +
      '无单独依据（estimate 项）。广告占比取成长期：40–50% 与另一口径 25–40% 分歧，取并集 20–40% 并偏保守。' +
      '30 天窗口取"橙线 30 天"；月销 30 件、退货 10% 是我们定的门槛（外部只给了 8% 红线与类目惩罚线）。',
    configFields: ['trialQtyRange', 'enter.minMonthlyUnits', 'enter.maxReturnRatePct'],
    confidence: 'consensus',
  },
  {
    id: 'core',
    label: '核心层',
    targetSkuRange: [20, 30],
    trialQtyRange: [300, 600],
    adShareRange: [15, 25],
    reviewEveryDays: 30,
    enter: {minDaysListed: 90, minMonthlyUnits: 300, maxReturnRatePct: 8},
    note:
      'SKU 数、核心层备 3–6 个月库存来自精铺分层表；单款 300–600 件按"月销 ≥300 件 × 1–2 个月首批"折算，' +
      '不是"精品首单千件起步"那个口径（那是精品模式，别套到精铺核心层）。广告占比取成熟期：' +
      '"成熟期守利润"、"成熟 15–25%"与另一口径"成熟 15–25%"，三源一致。' +
      '90 天 = "12 周以上算成熟期"；月销 300 件、退货 8% 是我们定的门槛。' +
      'minMonthlyProfitUsd 故意不填：外部没有可靠的"月净利多少美元"分层门槛，不编数字；' +
      '利润按毛利底线（30–40%）另判。',
    configFields: ['trialQtyRange', 'enter.minMonthlyUnits', 'enter.maxReturnRatePct'],
    confidence: 'consensus',
  },
]);
/** 层定义的使用口径（给 flow / 报告直接用，别自己再解读一遍）。 */
export const LAYERS_NOTE = Object.freeze({
  totalSkuRangeHint: [120, 210],
  note:
    '三层 SKU 目标相加约 120–210 个，落在精铺"100–300 个"总盘内；这是目标结构，不是必须凑满的数。' +
    '广告预算占比（核心 60–70% / 次要 20–30% / 测试 10%）在 LAYER_BUDGET_SHARE，' +
    '与 adShareRange（广告费占销售额）不是同一个指标，别混用。',
});
/** 广告"预算分配"占比（%），来自精铺分层表；和 adShareRange 的 ACOS 口径分开。 */
export const LAYER_BUDGET_SHARE = Object.freeze({
  core: [60, 70],
  secondary: [20, 30],
  test: [10, 10],
  note: '精铺分层表的广告预算分配；只在做预算分配时用，与 adShareRange（广告费占销售额）不是同一个指标，别混用。',
});
// ───────────────────────── 二、生命周期阶段 ─────────────────────────

/**
 * 五个阶段。next 是**允许的下一步**，不是"努力方向"；
 * 程序只按 next 做状态机，跳级（如 candidate → scale）视为非法。
 */
export const STAGES = Object.freeze([
  {
    id: 'candidate',
    label: '候选',
    next: ['trial', 'exit'],
    enter: '选品报告给出"可做"，且认证 / 类目审核 / 专利三项没有一票否决；成本与毛利底线先算过一遍。',
    evidence: ['complianceFlag', 'grossMarginPct', 'reviewCount'],
    note:
      '候选阶段不下采购单。"5 个问题有 2 个答不上来就先放观察池"在这里执行：' +
      '认证、退货、专利、现金、竞品垄断任一项说不清，就不进 trial。',
    confidence: 'consensus',
  },
  {
    id: 'trial',
    label: '试销',
    next: ['scale', 'watch', 'exit'],
    enter:
      '上架 0–45 天，首批 50–100 件，用小额广告拿点击与转化；' + '必须记录：无单天数、广告占比、退货率、评分、评论数。',
    evidence: ['daysWithoutSale', 'adSharePct', 'returnRatePct', 'star', 'reviewCount'],
    note:
      '窗口有分歧："首批覆盖 30–45 天测试销量" 与 2026 年卖家把上线窗口拉到 60–90 天，' +
      '卖家案例口径：60–90 天无成交才进重点监控。本阶段按 45 天做第一次判断，60–90 天只用于"评论还在爬坡"的二次复核，' +
      '不等于自动续命。',
    confidence: 'documented',
  },
  {
    id: 'scale',
    label: '加注',
    next: ['watch', 'exit'],
    enter:
      'SCALE_RULES 至少 3 条同时触发（连续出单、广告占比回落、退货低于基准、评论/评分健康），' +
      '且补货量按交期与现金流算得出来；缺一项就留在 watch，不许"感觉不错"就加注。',
    evidence: [
      'daysWithoutSale',
      'adSharePct',
      'returnRatePct',
      'star',
      'reviewCount',
      'unitsMonthly',
      'grossMarginPct',
    ],
    note:
      '对应成长期（4–12 周）。加注的前提是广告已经能自己走路：' +
      'ACOS 回落到成长期区间，且自然单占比在涨——只看订单涨、不看广告占比，容易把"烧出来的量"当需求。',
    confidence: 'documented',
  },
  {
    id: 'watch',
    label: '观察',
    next: ['scale', 'exit'],
    enter: '任一 EXIT_RULES 触发但还没到清退线，或刚加注后指标回落；停止加注、给一个明确窗口（默认 14 天）再判。',
    evidence: ['daysWithoutSale', 'adSharePct', 'returnRatePct', 'star', 'salesDropPct', 'inventoryTurnDays'],
    note:
      '观察不是"继续烧"：窗口内只做能救的动作（改图文、调价、查退货归因），' +
      '窗口结束指标没改善就进 exit。黄线/橙线就是给这个窗口用的。',
    confidence: 'documented',
  },
  {
    id: 'exit',
    label: '清退',
    next: [],
    enter:
      'EXIT_RULES 里 action=cut 的规则命中，或人工决定不再投入；' +
      '清退前必须先算清在手库存与清货回收额，不许"先停广告再说"。',
    evidence: ['inventoryTurnDays', 'returnRatePct', 'complianceFlag', 'daysWithoutSale'],
    note:
      '清退不是"删链接"：先按 inventory-health.mjs 算库龄与清货渠道，' +
      '侵权类先解决合法性再谈清货（patent-risk.mjs）；退货导致的清退先归因（return-reasons.mjs）。',
    confidence: 'consensus',
  },
]);

// ───────────────────────── 三、清退规则 ─────────────────────────

/**
 * 清退规则。每条都是"指标 + 比较符 + 阈值 + 窗口 + 动作"，程序可直接算。
 *
 * 动作口径：
 *   'watch' 停止加注、进入观察窗口，不是立刻砍
 *   'cut'   停止补货并启动清退（链接、库存、广告按 inventory-health 收尾）
 *   'hold'  暂停推进，等外部条件（审核 / 认证）解除
 *
 * ⚠️ 退货率是类目相关量：threshold 给的是"无类目信息时的默认线"，
 *    有类目时按 RETURN_PENALTY_THRESHOLDS 覆盖，别拿 10% 去砍服饰。
 */
export const EXIT_RULES = Object.freeze([
  {
    id: 'trial_no_sale_14d',
    label: '试销 14 天无销量（黄线：停止补货）',
    metric: 'daysWithoutSale',
    op: '>=',
    threshold: 14,
    windowDays: 14,
    action: 'watch',
    note:
      '黄线：14 天转化弱→停止补货。程序只能读"连续多少天无销量"，读不到"点击 100 次"；' +
      '人工补核：同一窗口广告点击是否已过 100 次——没到 100 次点击就还没判死刑，属"样本不足"而非"品不行"。',
    confidence: 'documented',
  },
  {
    id: 'trial_no_sale_60d',
    label: '试销 60 天仍无销量（清退）',
    metric: 'daysWithoutSale',
    op: '>=',
    threshold: 60,
    windowDays: 60,
    action: 'cut',
    note:
      '取"60–90 天无有效成交进重点监控"的下沿 60 天，留出清货时间；' +
      '这是店铺级风控口径的保守借用，单 SKU 清退线是我们定的（estimate 项）。',
    confidence: 'consensus',
  },
  {
    id: 'ad_share_over_60',
    label: '广告占比超过新品期上限 60%',
    metric: 'adSharePct',
    op: '>',
    threshold: 60,
    windowDays: 14,
    action: 'watch',
    note:
      '新品期（上架 0–4 周）ACOS ≤60%，竞争激烈的特殊类目可短期更高。' +
      '超 60% 先压预算 / 查转化承载力，不是砍品；14 天窗口与"广告测试 14 天"对齐。',
    confidence: 'documented',
  },
  {
    id: 'ad_loss_making',
    label: '广告花费超过广告销售额（ACOS > 100%）',
    metric: 'adSharePct',
    op: '>',
    threshold: 100,
    windowDays: 30,
    action: 'cut',
    note:
      'ACOS = 广告花费 ÷ 广告销售额，广告订单盈亏平衡 ACOS ≈ 产品变动毛利率；' +
      '超过 100% 意味着广告每卖一件，广告费就超过该件广告销售额本身，30 天还拉不回来就没有加注价值。' +
      '注意：这是"广告口径"，不是全店 TACOS；自然单很强时先看整体再决定。',
    confidence: 'documented',
  },
  {
    id: 'return_over_benchmark',
    label: '退货率超过类目惩罚线（默认 10%）',
    metric: 'returnRatePct',
    op: '>',
    threshold: 10,
    windowDays: 90,
    action: 'watch',
    note:
      '类目中位 / 惩罚线（%）为家居 5.4/8、电子 8.6/12、服饰鞋 14.2/18、美妆 4.8/7、补充剂 3.2/5、' +
      '母婴 6.1/9、宠物 4.4/7、运动 7.2/11、工具 6.8/10；惩罚线≈中位×1.4–1.6。' +
      '10% 是无类目信息时的默认线（工具类惩罚线就是 10%），有类目时用 RETURN_PENALTY_THRESHOLDS 覆盖。' +
      '触发先按 return-reasons.mjs 归因，能救（改图文/包装/供应链）就不清退。',
    confidence: 'documented',
  },
  {
    id: 'return_far_over_benchmark',
    label: '退货率远超类目惩罚线（默认 18%）',
    metric: 'returnRatePct',
    op: '>',
    threshold: 18,
    windowDays: 90,
    action: 'cut',
    note:
      '18% 是服饰鞋的惩罚线；对家居（8%）、美妆（7%）、补充剂（5%）等类目已是 2–3 倍惩罚线，' +
      '属于"归因也救不回来"的档。有类目信息时仍按 RETURN_PENALTY_THRESHOLDS × 约 1.5 判，' +
      '服饰类目可以更高（鞋 28%）——别把服饰的 18% 当红线去砍所有类目。',
    confidence: 'documented',
  },
  {
    id: 'inventory_slow_90d',
    label: '库存周转慢于 90 天（低于 4 次/年）',
    metric: 'inventoryTurnDays',
    op: '>',
    threshold: 90,
    windowDays: 30,
    action: 'watch',
    note:
      '行业口径：健康周转 4–8 次/年≈46–91 天，低于约 4 次/年通常意味压货。' +
      '⚠️ 程序算的应是"在手库存 ÷ 近 30 天日均销量"的在手天数（days on hand），' +
      '不是财务口径的年周转率；两边方向一致但口径不同，报告里要写清用的是哪一种。',
    confidence: 'documented',
  },
  {
    id: 'inventory_aged_180d',
    label: '库存进入 181 天库龄附加费区间',
    metric: 'inventoryTurnDays',
    op: '>',
    threshold: 180,
    windowDays: 30,
    action: 'cut',
    note:
      '行业口径：亚马逊 181+ 天库龄附加费专门惩罚慢周转；仓库 inventory-health.mjs 的档位也是 181–270 天进附加费区间。' +
      '180 天还清不掉，补货和清货的账要分开算，先按 inventory-health 的清货渠道收尾。',
    confidence: 'documented',
  },
  {
    id: 'star_below_4_3',
    label: '评分跌到 4.3 以下（观察）',
    metric: 'star',
    op: '<',
    threshold: 4.3,
    windowDays: 30,
    action: 'watch',
    note:
      '行业口径：4.5 星以上转化最好、4.5 与 5.0 差别很小——所以 4.3 是"明显掉出优质带"的观察线，' +
      '不是平台规则；阈值是我们定的（estimate 项，行业经验，无权威出处）。' +
      '触发先看差评是否集中在同一问题（failure-patterns / return-reasons）。',
    confidence: 'estimate',
  },
  {
    id: 'star_below_4_0',
    label: '评分跌到 4.0 以下（清退）',
    metric: 'star',
    op: '<',
    threshold: 4.0,
    windowDays: 30,
    action: 'cut',
    note:
      '4.0 沿用仓库 failure-patterns.mjs 的"低分高销"线（star < 4 且月销 ≥150 要单独归因）；' +
      '外部只能核到"4.5 星以上转化更好"，没有官方清退线——' +
      '这条属行业经验，无权威出处（estimate 项）。',
    confidence: 'estimate',
  },
  {
    id: 'compliance_hit',
    label: '侵权命中或类目审核不通过',
    metric: 'complianceFlag',
    op: '>=',
    threshold: 0.5,
    windowDays: 1,
    action: 'cut',
    note:
      'complianceFlag 是 0/1 布尔信号（1=命中），>=0.5 即视为命中。' +
      '类目审核未过：先补发票/资质（hold 心态），不要先备货；侵权命中：停止销售与补货，' +
      '按 patent-risk.mjs 先解决合法性再谈库存。解审通常要商业供应商发票等证据，' +
      '2026 还叠加产品安全检测与商业责任险。',
    confidence: 'documented',
  },
]);
// ───────────────────────── 四、加注规则 ─────────────────────────

/**
 * 加注规则。**至少 3 条同时触发才允许加注**（见 SCALE_CONFIRMATION）；
 * 单条触发只是"可以开始观察"，不构成加注理由。
 */
export const SCALE_RULES = Object.freeze([
  {
    id: 'consecutive_sales',
    label: '连续出单（30 天内最长断单 ≤3 天）',
    metric: 'daysWithoutSale',
    op: '<=',
    threshold: 3,
    windowDays: 30,
    action: 'scale',
    note:
      '外部没有"连续出单"的量化标准；3 天是精铺轻库存下的动销连续线' +
      '（首批 50–100 件、7 天复盘一次），属我们定的 config（estimate 项，行业经验，无权威出处）。' +
      '只证明"有单"，不证明"有利润"——必须和广告占比、退货率一起看。',
    confidence: 'estimate',
  },
  {
    id: 'ad_share_falling',
    label: '广告占比回落到成长期上限 40% 以下',
    metric: 'adSharePct',
    op: '<=',
    threshold: 40,
    windowDays: 30,
    action: 'scale',
    note:
      '成长期口径分歧：40–50%，另一口径 25–40%，新品 35–50%；取 40% 作"已回落到成长期"的门槛，' +
      '三源都能接受。注意 ACOS 回落要和自然单占比一起看——只降 ACOS 可能是广告跑窄了，不是品变强了。',
    confidence: 'documented',
  },
  {
    id: 'return_below_benchmark',
    label: '退货率低于多数类目中位（默认 ≤5%）',
    metric: 'returnRatePct',
    op: '<=',
    threshold: 5,
    windowDays: 90,
    action: 'scale',
    note:
      '类目中位：家居 5.4、电子 8.6、服饰 14.2、美妆 4.8、补充剂 3.2、母婴 6.1、宠物 4.4、运动 7.2、工具 6.8。' +
      '5% 低于多数类目中位，是"退货不拖后腿"的通用门槛；有类目时按 RETURN_PENALTY_THRESHOLDS 的对应中位覆盖。',
    confidence: 'documented',
  },
  {
    id: 'review_growth_healthy',
    label: '评论/评分增长健康（评分 ≥4.3，人工复核评论增速）',
    metric: 'star',
    op: '>=',
    threshold: 4.3,
    windowDays: 90,
    action: 'scale',
    manualCheck: true,
    note:
      '评论增速程序算不出来（信号表里只有 star），所以用评分 ≥4.3 作质量代理，另设人工复核：' +
      '行业口径：新品 1–3 个月 20–50 条评论、每周 3+ 条维持"新鲜"；约每月 5–10 条评论 / 每 $10,000 月销。' +
      '人工口径达标才允许这条计入加注；只有星级、没有新增评论的，按"证据不足"处理。',
    confidence: 'documented',
  },
]);
/** 加注需要几条同时绿——这是防"单信号冲动加注"的闸，不是外部标准。 */
export const SCALE_CONFIRMATION = Object.freeze({
  requiredRules: 3,
  note:
    '外部只有"连续出单 + 广告能自己走路"的方向性说法，没有"几条绿就加注"的官方标准；' +
    '3 条是我们定的闸（estimate 项）。4 条里必然要包含 review_growth_healthy 或 return_below_benchmark 之一，' +
    '否则光靠广告回落和出单也能凑满 3 条。',
});
// ───────────────────────── 五、类目退货惩罚线（覆盖默认阈值用） ─────────────────────────

/**
 * 类目退货"惩罚线"（%）：超过它，评论/流量开始被拖，而不只是利润问题。
 * 用法：有类目信息时，把 EXIT_RULES 的 returnRatePct 阈值按这里的值覆盖；
 * 没有类目就用规则里的默认线（10% / 18%）。
 */
export const RETURN_PENALTY_THRESHOLDS = Object.freeze({
  apparel: {label: '服饰鞋', medianPct: 14.2, penaltyPct: 18},
  shoes: {label: '鞋类', medianPct: 22.4, penaltyPct: 28},
  electronics: {label: '电子', medianPct: 8.6, penaltyPct: 12},
  home_kitchen: {label: '家居厨房', medianPct: 5.4, penaltyPct: 8},
  beauty: {label: '美妆个护', medianPct: 4.8, penaltyPct: 7},
  consumables: {label: '补充剂/消耗品', medianPct: 3.2, penaltyPct: 5},
  baby: {label: '母婴', medianPct: 6.1, penaltyPct: 9},
  pet: {label: '宠物', medianPct: 4.4, penaltyPct: 7},
  sports_outdoor: {label: '运动户外', medianPct: 7.2, penaltyPct: 11},
  tools: {label: '工具家装', medianPct: 6.8, penaltyPct: 10},
});
// ───────────────────────── 六、选品结论保质期 ─────────────────────────

/**
 * 选品结论的有效期（2026-11-30 从"拍脑袋的 90 天"换成实测值）。
 *
 * 实测方法：`selection-engine/audit/conclusion-half-life.mjs` 读仓库根 demo_raw.jsonl 里
 * product_trend 的月销序列，从每个基线月出发找第一次累计变化 ≥20% 的月份，取中位数。
 * 2026-11-30 结果：69 个可用 ASIN（每序列中位 15 个月），中位 1 个月 ×30 天 = 30 天，
 * 向下取整到 7 的倍数 = 28 天。两个口径（全基线 / 首基线）都给 1 个月，所以敢拿去改。
 *
 * 到期不是"结论作废"，而是"必须复核后才能继续引用"——这是防止旧结论悄悄变错。
 * 样本不足时（可用 ASIN <10 或每序列有效月 <6）脚本会保持 90 天并写清原因，那时 basis 写 'config'。
 */
export const SHELF_LIFE = Object.freeze({
  /** 实测建议值：中位 1 个月 ×30 = 30 天，向下取整到 7 的倍数 = 28 天。 */
  days: 28,
  /** 'measured' = 本仓库自家数据实测；'config' = 样本不足时沿用的拍定值。 */
  basis: 'measured',
  /**
   * 实测口径快照（2026-11-30 那次）。重跑脚本样本会变，这里要跟着改；
   * 报告引用时按这里抄，别自己再从 JSON 里估一遍。
   */
  measurement: Object.freeze({
    script: 'selection-engine/audit/conclusion-half-life.mjs',
    artifact: 'out/conclusion-half-life.json',
    metric: 'SalesVolume',
    /** 可用 ASIN：有效月数 ≥6 的 69 个（留痕里一共 91 个 ASIN）。 */
    sampleAsins: 69,
    /** 可用序列的有效月数分布（月中位数）。 */
    seriesMonths: Object.freeze({min: 6, median: 15, max: 25}),
    /** 全基线口径：(ASIN, 基线月) 样本 1019 个，越线 928 个；未越线 91 个按右删失计数、不进中位数。 */
    baselineSamples: 1019,
    crossingSamples: 928,
    censoredSamples: 91,
    medianMonths: 1,
    daysBeforeRounding: 30,
    roundTo: 7,
    /** 对照口径（每条序列只取首个有效月当基线）：69 条序列全部越线，中位也是 1 个月。 */
    crossCheckMonths: 1,
    /** 敏感性：只算基线月销 ≥100 件的样本 → 中位 2 个月 / 56 天（低频小销量波动更大，不进主口径）。 */
    sensitivity: Object.freeze({minBaselineUnits: 100, medianMonths: 2, days: 56}),
    note:
      '留痕里只有月销有样本；价格 / 评论数 / 评分三项没有 product_trend 记录，' +
      '"各指标取较小者"这一步实际只有月销一项可用，不补数、不套经验值。',
  }),
  recheck: [
    '价格带与竞品位：有没有被降价穿透、有没有新跟卖 / 新链接蚕食',
    '退货率与评分：类目惩罚线（RETURN_PENALTY_THRESHOLDS）有没有漂移，本品退货归因有没有变',
    '广告成本：CPC / ACOS 阶段基准有没有变（分阶段口径半年可漂）',
    '类目审核与认证：是否新增 gating、产品安全检测、责任险要求（见认证矩阵）',
    '季节性窗口：是否已过旺季，或下一轮备货截止是否已公布',
  ],
  note:
    '样本 69 个 ASIN / 每序列中位 15 个月；中位 1 个月就越过 ±20%，所以取 28 天；' +
    '这是自家数据实测，不是行业标准（更不是平台规则）。到期必须复核：复核时没变就写"无变化"，' +
    '不许为了有产出瞎改数字，新数字要能追到 URL + 抓取日期。',
  confidence: 'measured',
});
// ───────────────────────── 七、回款 / 结算 / 库存周转 ─────────────────────────

/**
 * 资金周期。三条链要分开算，混在一起就会把"回款快"当成"周转快"：
 *   ① 订单资金在送达后多久解冻（DD+7）
 *   ② 解冻后按什么周期结算到银行（14 天）
 *   ③ 银行到账（1–5 个工作日）
 * 库存周转单独一段，别拿回款周期替代它。
 */
export const CASH_CYCLE = Object.freeze({
  /** 送达后多少天资金才可用（DD+7：第 8 天进可用余额） */
  reserveDaysAfterDelivery: 7,
  /** 可用余额转银行的自动结算周期（多数专业卖家双周） */
  disbursementCycleDays: 14,
  /** 银行到账（工作日）；按需提现官方口径 3–5 个工作日 */
  bankTransferDays: {min: 1, max: 5, typical: 3},
  /** 从"送达"到"钱到手"的区间：7+0+1 到 7+14+5 */
  fromDeliveryToCashDays: {min: 8, max: 26, typical: 17},
  /** 库存周转（天）：4–8 次/年折算；>91 天算慢，181 天起进库龄附加费 */
  inventoryTurnDays: {healthyMin: 46, healthyMax: 91, slowAbove: 91, agedFeeFrom: 181},
  note:
    '从"送达"算到手约 8–26 天（常规约 17 天）；从"卖出"算还要再加配送天数。' +
    '仓库 planning-lead-times.mjs 的结论是 7–19 天（不含银行上限）/最坏 26 天，口径一致。' +
    '新账号、绩效差、有 A-to-z 索赔期间可能触发更长储备，本表不适用。',
  caveat:
    '别把 14 天当"卖出后 14 天到账"：DD+7 先压 7 天，再等结算周期，' +
    '旺季前按 26 天上限留现金缓冲，否则容易在补货节点断链。',
  confidence: 'documented',
});
// ───────────────────────── 八、缺失信号的口径 ─────────────────────────

/**
 * 信号缺失怎么处理——消费方必须按这个来，别自己补 0。
 * 例：returnRatePct 没采到就判 unknown，不许当"退货率 0%，很健康"。
 */
export const RULES_MISSING_FALLBACK = Object.freeze({
  policy: 'missing-is-unknown',
  result: 'unknown',
  note:
    '信号为 null / undefined / NaN / 非数字时一律返回 unknown，既不触发也不判通过；' +
    'Number(null) === 0 是本仓库踩过的老坑，缺数据按 0 会把"没采到"判成"表现完美"。' +
    '报告里要写"待核"，并说明缺的是哪个信号。',
});
