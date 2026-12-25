// planning-lead-times.mjs — 时间与钱：旺季提前期、FBA 入仓截止规律、回款周期、资金档位（2026-11-27 建）
//
// 为什么这个文件：
//   选品报告判完"这个品能做"，下一步永远是"什么时候下单、要压多少钱"。
//   这两件事现在散在三个地方：restock-plan.mjs（备货公式）、formulas.md（备货口径）、
//   判据文档（资金档位），而且**时间口径彼此对不上**。这个文件把"日历"和"现金流"收在一处。
//
// ⚠️ 建这个库时纠正的一个偏差：
//
//   **"回款 14 天"是乐观说法。** 真实链路是三段：
//     ① 订单**送达后 7 天**才从储备转可用（Amazon 的 DD+7 / delivery-date reserve，多国卖家论坛一致）
//     ② 大多数专业卖家是 **14 天（双周）结算周期**——可用余额按周期转银行，落在周期头还是尾差两周
//     ③ 银行到账再 1–5 个工作日
//   所以从"送达"算起，到手约 7–19 天；从"卖出"算还要再加配送天数。
//   资金计划按 14 天估会少压半个月现金——旺季前资金断链多半就断在这里。
//
// ⚠️ 第二个坑：**具体入仓截止日期每年都变，不能当规则用。**
//   2026 黑五网一的截止日（10-21 / 10-28）已经过去了。库里只把"提前多少周"当规则，
//   具体日期作为历史实例存着并标年份——**每年 8 月必须重新核一次**，核完更新 instances 并把 asOf 改掉。
//
// 来源级别：
//   'official'   = 亚马逊官方公告/帮助页原文
//   'documented' = 多方独立来源一致，含卖家论坛官方回复的转述
//   'consensus'  = 行业服务商普遍口径，缺官方原文
//   'config'     = 我们自己定的档位（资金门槛属于这一类，用户可改）

export const PLANNING_VERSION = '2026-12-01.1';
/**
 * 上次核对外部来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs），复核后必须改。
 * ⚠️ 这个文件的保质期最短：FBA 入仓截止每年 8 月重发，回款政策也会随站点调。
 *
 * 2026-12-01 复核：DD+7 / 14 天结算 / 2026 入仓截止均无变化；补了"每日提现（DoD）"这条可选路径，
 * 以及"AWD 截止各站点不同"的注记。2027 年的入仓截止尚未发布（通常次年 8 月前后），到时再换 instances。
 */
export const PLANNING_AS_OF = '2026-12-01';
// ───────────────────────── 一、回款周期（现金流地基） ─────────────────────────

/**
 * 从"卖出"到"钱到手"的完整链路。
 * 单位：天。
 */
export const CASH_CYCLE = Object.freeze({
  /** 送达后多少天资金才解冻（DD+7 政策：第 8 天进可用余额） */
  reserveDaysAfterDelivery: 7,
  /** 可用余额转银行的结算周期（多数专业卖家双周） */
  disbursementCycleDays: 14,
  /** 银行到账（工作日） */
  bankTransferDays: {min: 1, max: 5, typical: 3},
  /**
   * 可选路径：DD+7 解冻后不必等双周结算，可以每天手动提一次（Disburse on Demand）。
   * 2026-12-01 复核时补进来的——原来的表只写了"默认双周结算"，会把回款等最长达 7 天。
   */
  disburseOnDemand: {
    available: true,
    frequencyHours: 24,
    bankDays: {min: 3, max: 5},
    level: 'documented',
    note: 'DoD 免费、每 24 小时可提一次、到账 3–5 个工作日；DD+7 刚切换的账号要等 10–14 天才放开。',
  },
  /** 官方/论坛口径：从送达算起到手约 7–19 天（不含银行） */
  practicalRangeFromDelivery: {min: 7, max: 19},
  basis:
    'Amazon delivery-date reserve（DD+7）：送达后 7 天解冻、第 8 天进可用余额；' +
    '默认走 14 天双周自动结算，也可用 Disburse on Demand 每天提一次（到账 3–5 个工作日）；' +
    '银行 1–5 个工作日。multi-site 卖家论坛官方回复与多个独立来源一致。',
  level: 'documented',
  caveat:
    '新账号、绩效差、A-to-z 索赔期间可能触发**更长**的储备（账户级 reserve：账号<1 年或成交<100 单时整笔预留、' +
    '达标后降到滚动 28 天流水的 3%），本表不适用；旺季站点也会有临时政策。' +
    '真要算现金流，按 26 天上限留缓冲；愿意每天手动提现的走 DoD，第二段可从 0–14 天压到 0。',
});
/**
 * 现金流周期 = 备货周期 + 卖出去 + 回款。
 * 用于回答"这笔货从下单到回本要压多久钱"。
 *
 * @param {object} p
 * @param {number} p.productionDays  生产周期（天）
 * @param {number} p.transitDays     头程运输（天）
 * @param {number} [p.inboundDays=7] 清关+预约入仓+上架（天；亚马逊旺季前建议留 15–20 天）
 * @param {number} [p.sellThroughDays=30] 到货后卖完的估算天数（保守用 60）
 * @returns {object}
 */
export function cashCycleDays({productionDays = null, transitDays = null, inboundDays = 7, sellThroughDays = 30} = {}) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const p = num(productionDays);
  const t = num(transitDays);
  const i = num(inboundDays);
  const s = num(sellThroughDays);
  const missing = [];
  if (p === null) missing.push('productionDays');
  if (t === null) missing.push('transitDays');
  if (i === null) missing.push('inboundDays');
  if (s === null) missing.push('sellThroughDays');
  if (missing.length) return {ok: false, missing, note: '缺周期参数，算不出回本时间——不许按 0 天算'};

  const sourcing = p + t + i;
  // 回款按中位数：7 天解冻 + 平均 7 天结算对齐 + 3 天银行 ≈ 17 天
  const payout =
    CASH_CYCLE.reserveDaysAfterDelivery + CASH_CYCLE.disbursementCycleDays / 2 + CASH_CYCLE.bankTransferDays.typical;
  const payoutWorst =
    CASH_CYCLE.reserveDaysAfterDelivery + CASH_CYCLE.disbursementCycleDays + CASH_CYCLE.bankTransferDays.max;

  const typical = Math.round(sourcing + s + payout);
  const worst = Math.round(sourcing + s + payoutWorst);
  return {
    ok: true,
    sourcingDays: sourcing,
    payoutDays: Math.round(payout),
    payoutWorstDays: Math.round(payoutWorst),
    typicalDays: typical,
    worstDays: worst,
    note:
      `从下单到钱回到账上：常规约 ${typical} 天、最坏约 ${worst} 天。` +
      `其中备货 ${sourcing} 天、卖出 ${s} 天、回款 ${Math.round(payout)}–${Math.round(payoutWorst)} 天。`,
    caveat: CASH_CYCLE.caveat,
  };
}
// ───────────────────────── 二、FBA 入仓截止：规律（跨年有效） ─────────────────────────

/**
 * 每年都要重核的"规律层"。只写提前多少周，不写具体日期。
 * weeksBeforePeak 是从**大促开始那一周**倒推的周数（仓内要收到货的最后一天）。
 */
export const CUTOFF_RULES = Object.freeze({
  blackFridayCyberMonday: {
    id: 'bfcm',
    label: '黑五网一（Black Friday / Cyber Monday）',
    peakMonth: 11,
    weeksBeforePeak: {min: 5, max: 6},
    level: 'documented',
    basis:
      '2026 实例倒推：黑五 11-27，完整/最小分仓到仓 10-21（约 5.3 周前）、优化分仓 10-28（约 4.3 周前）；AWD 10-14（约 6.3 周前）。多家服务商口径一致。',
    caveat: '分仓方式不同，截止日差一周；选"优化分仓"能晚一周，但要多付分仓费。',
  },
  primeDay: {
    id: 'prime_day',
    label: 'Prime Day / Prime 会员日',
    peakMonth: 7,
    weeksBeforePeak: {min: 8, max: 10},
    level: 'consensus',
    basis: '行业服务商普遍按"Prime 活动前 8–10 周到仓"排产；**未核到亚马逊官方公告原文**',
    caveat: 'Prime Day 日期每年浮动（7 月中旬或 10 月），且分两场的情况存在，按 8 周排更保险。',
  },
  holidayGifting: {
    id: 'xmas',
    label: '年末礼品季（圣诞）',
    peakMonth: 12,
    weeksBeforePeak: {min: 4, max: 6},
    level: 'consensus',
    basis: '礼品类需在 12 月上旬前入仓；倒推约为 12-01 前 4–6 周',
    caveat: '12 月 15 日后到的货基本赶不上圣诞，只能吃节后返场。',
  },
});
/** 我们的备货提前期（从"旺季月"倒推多久开始规划/下单），来源是行业共识区间。 */
export const SEASON_PLANNING_LEAD = Object.freeze({
  q4: {
    label: 'Q4 圣诞档',
    planMonthsAhead: {min: 4, max: 6},
    orderMonthsAhead: {min: 2, max: 3},
    level: 'consensus',
    basis: '多个跨境服务商与 ERP 厂商口径一致：Q4 提前 4–6 个月规划、2–3 个月确认订单',
  },
  valentine: {
    label: '情人节档',
    planMonthsAhead: {min: 2, max: 3},
    orderMonthsAhead: {min: 1, max: 2},
    level: 'consensus',
    basis: '同上来源',
  },
  summer: {
    label: '夏季品类',
    planMonthsAhead: {min: 1, max: 2},
    orderMonthsAhead: {min: 0, max: 1},
    level: 'consensus',
    basis: '同上；夏季品窗口长、备货提前量比 Q4 小',
  },
  generic: {
    label: '常规全年款',
    planMonthsAhead: {min: 2, max: 3},
    orderMonthsAhead: {min: 1, max: 1.5},
    level: 'config',
    basis: '我们按"海运快船 15–23 天 + 生产 30 天 + 入仓 7 天 ≈ 2 个月"倒推的保守值',
  },
});
/**
 * 具体年份的入仓截止实例。**每年 8 月复核一次，过期就不要再引用。**
 * 2026 这一批是历史了（今天 2026-12-01，黑五网一已过）。
 *
 * 2026-12-01 复核：美站这批日期与官方公告一致（AWD 10-14 / 完整·最小分仓 10-21 / 优化分仓 10-28），数字不动。
 * 新增一条注记：**AWD 截止各站点不同**——欧站与日本站是 10-07，别拿美站的 10-14 跨站套。
 * 2027 年的截止日期通常次年 8 月前后才公布，截至今天未获取，不许先填一个。
 */
export const CUTOFF_INSTANCES = Object.freeze([
  {year: 2026, event: '秋季 Prime 活动', arriveBy: '2026-08-下旬', note: 'early-bird 促销提交截止 2026-09-05'},
  {
    year: 2026,
    event: '黑五网一 · AWD 入仓',
    arriveBy: '2026-10-14',
    note: '美站口径；欧站与日本站 AWD 是 10-07，不许跨站套同一个日期',
  },
  {year: 2026, event: '黑五网一 · FBA 完整/最小分仓', arriveBy: '2026-10-21'},
  {year: 2026, event: '黑五网一 · FBA 优化分仓', arriveBy: '2026-10-28'},
  {year: 2026, event: '黑五网一 · 日本站 AWD', arriveBy: '2026-10-07'},
  {year: 2026, event: '黑五网一 · 日本站 AWD→FBA 补货单', arriveBy: '2026-10-10'},
  {year: 2026, event: '黑五网一 · IXD 中转纳品', arriveBy: '2026-11-19'},
  {year: 2026, event: '黑五网一 · FBA 直送（最后节点）', arriveBy: '2026-11-23'},
]);
// ───────────────────────── 三、资金档位 ─────────────────────────

/**
 * 启动资金档位：能做什么、不能做什么。
 * 口径：参考公开结论整理（标 config 的是本仓库自己的归纳）。
 * **这些是建议线，不是平台规则**——用户可随时用参数改。
 */
export const CAPITAL_TIERS = Object.freeze([
  {
    id: 'trial',
    label: '试水（≤ 5 千元）',
    budgetCny: {min: 0, max: 5000},
    canDo: ['轻小件、不需要认证的品', '首批 50–100 件', '拿样 + 小批量测款'],
    cannotDo: ['开模定制', '认证类目（CPSIA/FDA/UL）', '需要备两个 SKU 以上的品'],
    note: '这个档位近似"交学费"——回款 14–20 天、头程 1–2 个月，第一轮基本是在验证流程。',
    level: 'config',
  },
  {
    id: 'bronze',
    label: '青铜（1–3 万元）',
    budgetCny: {min: 10000, max: 30000},
    canDo: ['轻小件、单价 10–25 美金', '首批 100–200 件', '单 SKU 单站点起步'],
    cannotDo: ['需要认证的品类', '大件（运费吃掉利润）', '多站点同时铺'],
    note: '判据文档里"青铜段位"的原话：只做轻小件、不碰需要认证的品类。',
    level: 'config',
  },
  {
    id: 'silver',
    label: '白银（3–10 万元）',
    budgetCny: {min: 30000, max: 100000},
    canDo: ['首批 200–500 件', '可承担一项认证（CPC 或 FDA 这类）', '一个主 SKU + 1–2 个变体'],
    cannotDo: ['开模（模具费通常就占掉大半预算）', '同时押两个旺季'],
    note: '到这个档位，现金流模型的误差比选品误差更致命——回本按 60–90 天算。',
    level: 'config',
  },
  {
    id: 'gold',
    label: '黄金（10 万元以上）',
    budgetCny: {min: 100000, max: null},
    canDo: ['开模定制', '多 SKU 变体矩阵', '同时押 Q4 + 次年上半年'],
    cannotDo: [],
    note: '档位越高，越该先算"全部滞销还能不能转得动"，而不是"能备多少"。',
    level: 'config',
  },
]);
/**
 * 按预算推档位，并给出"首批能做多少件"的量级参考。
 * 纪律：给的是**档位与建议**，不替人做投资决定。
 */
export function capitalTierFor({budgetCny = null} = {}) {
  const b = Number(budgetCny);
  if (!Number.isFinite(b) || b <= 0) {
    return {tier: null, note: '没给预算 → 不判档位（缺数据就写缺，不猜）'};
  }
  const tier = CAPITAL_TIERS.find((t) => b >= t.budgetCny.min && (t.budgetCny.max === null || b <= t.budgetCny.max));
  if (!tier) return {tier: null, note: `预算 ${b} 元落在档位之外`};
  return {
    tier: {id: tier.id, label: tier.label},
    canDo: tier.canDo,
    cannotDo: tier.cannotDo,
    note: tier.note,
    caveat: '档位线是我们归纳的建议线，不是平台规则；用户可用 --budget 直接给真实预算跳过档位判断。',
  };
}
// ───────────────────────── 四、核心判断：现在下单，赶得上旺季吗 ─────────────────────────

export const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
/** 英文月份名 → 月份数字（含三字母缩写） */
export const MONTH_WORDS = Object.freeze({
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
});
/**
 * 从类目接口给的旺季文本里解析月份。
 * 亚马逊返回的是人读文本（如 "November, December" / "Q4" / "July"），没有结构化月份。
 *
 * 纪律：**解析不出来就返回空数组**，不许瞎猜一个月份——
 * 猜错月份会让"赶不赶得上"整条判断错方向。
 *
 * @param {string|null} text
 * @returns {number[]} 月份数组（升序去重）
 */
export function parsePeakMonths(text) {
  const s = String(text ?? '').toLowerCase();
  if (!s.trim()) return [];
  const found = new Set();

  // ① 英文月份名 / 缩写（按词边界匹配，避免 "may" 命中 "mayonnaise" 这类）
  for (const [word, m] of Object.entries(MONTH_WORDS)) {
    const re = new RegExp(`\\b${word}\\b`);
    if (re.test(s)) found.add(m);
  }

  // ② 季度：Q1–Q4（只在没解析出具体月份时用，避免 "Q4 · November" 这种重复覆盖）
  if (found.size === 0) {
    const q = s.match(/\bq([1-4])\b/);
    if (q) {
      const qi = Number(q[1]);
      for (let m = (qi - 1) * 3 + 1; m <= qi * 3; m += 1) found.add(m);
    }
  }

  // ③ 中文/数字月份："11月" / "11-12月" / "11,12"（只认 1–12）
  for (const m of s.matchAll(/(\d{1,2})\s*月/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 12) found.add(n);
  }
  if (found.size === 0) {
    for (const m of s.matchAll(/\b(\d{1,2})\b/g)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 12) found.add(n);
    }
  }

  return [...found].sort((a, b) => a - b);
}

/**
 * 给一个旺季月份和当前日期，倒推"最晚什么时候必须下单"，并判来不来得及。
 *
 * 算法（全部可解释）：
 *   目标上架日 = 旺季月 1 号往前推 1 个月（留出预热广告与攒评价的时间）
 *   最晚到仓日 = 目标上架日 − 入仓缓冲（默认 7 天）
 *   最晚发货日 = 最晚到仓日 − 头程天数
 *   最晚下单日 = 最晚发货日 − 生产天数
 *   余量 = 最晚下单日 − 今天
 *
 * 判断：
 *   余量 ≥ 21 天 → 'ok'（来得及，还能挑供应商）
 *   余量 0–20 天 → 'tight'（紧，必须立刻下单且不能出岔子）
 *   余量 < 0    → 'late'（已来不及，只能压缩周期：换空运/换现货/放弃这一季）
 *
 * @param {object} p
 * @param {number} p.peakMonth        旺季月份（1–12）
 * @param {number} [p.productionDays=30]
 * @param {number} [p.transitDays=20] 头程（海运快船 15–23 天取中值）
 * @param {number} [p.inboundDays=7]
 * @param {string|Date} [p.today]
 * @param {number} [p.warmupMonths=1] 提前几个月到货（留给预热与评价）
 */
export function peakFeasibility({
  peakMonth = null,
  productionDays = 30,
  transitDays = 20,
  inboundDays = 7,
  today = new Date(),
  warmupMonths = 1,
} = {}) {
  const pm = Number(peakMonth);
  if (!Number.isInteger(pm) || pm < 1 || pm > 12) {
    return {ok: false, note: '没给合法的旺季月份（1–12），赶不赶得上判不了'};
  }
  const now = today instanceof Date ? today : new Date(today);
  if (Number.isNaN(now.getTime())) return {ok: false, note: `today 不是有效日期：${today}`};

  // 目标上架：旺季月 1 号 - warmupMonths
  const year = now.getFullYear();
  const peakYear = pm < now.getMonth() + 1 ? year + 1 : year; // 旺季月已过 → 算明年
  const targetOnShelf = new Date(peakYear, pm - 1 - warmupMonths, 1);
  const mustArrive = new Date(targetOnShelf.getTime() - inboundDays * 86400000);
  const mustShip = new Date(mustArrive.getTime() - transitDays * 86400000);
  const mustOrder = new Date(mustShip.getTime() - productionDays * 86400000);
  const slack = Math.round((mustOrder.getTime() - now.getTime()) / 86400000);

  const status = slack >= 21 ? 'ok' : slack >= 0 ? 'tight' : 'late';
  const fmt = (d) => `${d.getFullYear()}-${MONTHS[d.getMonth()]}-${String(d.getDate()).padStart(2, '0')}`;

  const notes =
    status === 'ok'
      ? `来得及：最晚 ${fmt(mustOrder)} 下单，还有 ${slack} 天余量，能挑供应商、能比价。`
      : status === 'tight'
        ? `很紧：最晚 ${fmt(mustOrder)} 下单，只剩 ${slack} 天。生产、头程、入仓任何一环出岔子就赶不上。`
        : `来不及了：最晚下单日 ${fmt(mustOrder)} 已经过去 ${-slack} 天。要么换空运/现货压周期，要么放弃这一季——硬上只会压一堆过季库存。`;

  return {
    ok: true,
    status,
    slackDays: slack,
    peakLabel: `${peakYear}-${MONTHS[pm - 1]}`,
    timeline: {
      mustOrder: fmt(mustOrder),
      mustShip: fmt(mustShip),
      mustArrive: fmt(mustArrive),
      targetOnShelf: fmt(targetOnShelf),
    },
    inputs: {productionDays, transitDays, inboundDays, warmupMonths},
    note: notes,
    caveats: [
      '算法按"旺季前 1 个月到货"留预热期；如果你打算靠广告硬打，预热期要拉到 1.5–2 个月，结论会更紧',
      '没算供应商排单等待——旺季前工厂爆单，实际生产周期可能比给的数多 2–4 周',
    ],
  };
}
/** 审计入口：测试用它保证区间不写反、每年复核提醒还在。 */
export function planningAudit() {
  const problems = [];
  for (const [k, r] of Object.entries(CUTOFF_RULES)) {
    if (!(r.weeksBeforePeak.min <= r.weeksBeforePeak.max)) problems.push(`${k}: weeksBeforePeak 写反了`);
    if (r.weeksBeforePeak.min <= 0) problems.push(`${k}: 提前周数必须 > 0`);
  }
  for (const [k, l] of Object.entries(SEASON_PLANNING_LEAD)) {
    if (!(l.planMonthsAhead.min <= l.planMonthsAhead.max)) problems.push(`${k}: planMonthsAhead 写反了`);
  }
  for (const t of CAPITAL_TIERS) {
    if (t.budgetCny.max !== null && !(t.budgetCny.min <= t.budgetCny.max)) problems.push(`${t.id}: 预算区间写反了`);
  }
  return {
    version: PLANNING_VERSION,
    cutoffRuleCount: Object.keys(CUTOFF_RULES).length,
    planningLeadCount: Object.keys(SEASON_PLANNING_LEAD).length,
    capitalTierCount: CAPITAL_TIERS.length,
    // 过期提醒：具体实例都标了年份，最新一年早于"当前年"时报告里必须提示复核
    latestInstanceYear: Math.max(...CUTOFF_INSTANCES.map((x) => x.year)),
    problems,
  };
}
