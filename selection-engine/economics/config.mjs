// config.mjs — 单件经济模型里"我们自己配置的假设"的唯一来源。
//
// 纪律（docs/UPGRADE-SPEC.md §6.3）：
//   mcp      = 平台实测（由 platforms/ 适配器或 inputs.mjs 标注，绝不出现在本文件）
//   official = 官方公开费率/税则（platform-fee-schedules.mjs、amazon-fulfillment-2026.mjs、duty-us.mjs）
//   config   = 我们的假设（汇率、退货处理、兜底费率）—— 本文件
//   derived  = 本地计算（unit-economics.mjs 输出的每个数字）
//
// 每个假设都带 basis（凭什么）与 status：
//   '待核' = 没拿到官方费率/实测复核；'已核' = 本仓库有实测证据；'常量' = 数学/口径常数，不是假设。
// 改任何一个数都要改 CONFIG_VERSION —— 下游快照按版本号判断"口径变没变"。
//
// 2026-11-26 瘦身：平台佣金/履约费搬到 platform-fee-schedules.mjs（能核到官方的带出处，核不到的留空），
// 头程单价搬到 freight-rates.mjs（原来这里和 ali1688/config.mjs、chargeable-weight.mjs 各有一套，互相打架）。
// 这里只剩汇率、退货处理、兜底费率、月度口径和"不含哪些成本"。

// 2026-12-11 接实时汇率 + 用户定调"必须联网"：本文件里的 fx 数字**已停用**（只作历史资料）。
// 程序启动时 `await ensureFx()` 拿实时快照，所有换算走 fx-live.mjs；取不到就写"算不出"，
// 绝不拿 7.2 顶——拿旧假设硬算出来的毛利看着像真的，比空着更糟。
import {currentFx, liveUsdPer, cnyPerCurrency} from './fx-live.mjs';

export const CONFIG_VERSION = '2026-12-11.1';

/** 造一个假设叶子：source 恒为 'config'，不可被调用方误标成实测 */
function a(value, unit, basis, status = '待核') {
  return Object.freeze({value, unit, source: 'config', status, basis});
}

function deepFreeze(obj) {
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(obj);
}

/** 全部假设集中在这里。unit-economics / platform-fees 只读不写。 */
export const CONFIG = deepFreeze({
  version: CONFIG_VERSION,

  fx: {
    cnyPerUsd: a(
      7.2,
      'CNY/USD',
      '历史假设，2026-12-11 起不再参与折算：汇率必须联网取实时（economics/fx-live.mjs），取不到就写算不出',
      '待核',
    ),
    // 汇率必须带日期：只写一个"7.2"无法判断是哪天的、还能不能用。
    asOf: '2026-12-01',
    note: '只作历史资料保留：2026-12-11 用户定调"必须联网"，没有实时汇率的地方一律算不出，不拿它顶。',

    // 站点币种 → 美元（2026-12-01 中间价，来源见 usdPerBasis）。**2026-12-11 起不再参与折算**：
    // 站点币种折美元只认实时汇率（fx-live.mjs），取不到就写算不出。这张表留作历史资料。
    usdPer: {
      USD: 1,
      SGD: 0.7749,
      MYR: 0.2427,
      THB: 0.029547,
      VND: 0.00003848,
      IDR: 0.00005496,
      TWD: 0.030407,
      PHP: 0.015683,
      BRL: 0.19152,
      JPY: 0.006263,
      EUR: 1.0922,
      GBP: 1.3095,
    },
    usdPerBasis:
      '2026-12-01 中间价：USD/SGD 1.2904、USD/THB 33.845、USD/VND 25,988、MYR/USD 0.2427、USD/BRL 5.2214、' +
      'USD/PHP 63.764、USD/IDR 18,195、USD/TWD 32.887、USD/JPY 159.68、EUR/USD 1.0922；GBP 由 GBP/JPY 209.06 ÷ USD/JPY 交叉算出。' +
      '来源为公开行情页，未与银行成交价核对',
  },

  // 未显式传入时的兜底。
  defaults: {
    extraVariablePct: a(
      0,
      '%净收入',
      '未提供额外变动费率时按 0 计；它只表示"本模型不计优惠券/秒杀/站外推广"，不是"实测为 0"；有额外费率必须显式传入',
    ),
  },

  returns: {
    resellableRate: a(0.7, '0–1 比例', '退货后可二次销售的比例（塑料收纳类经验值）；未按类目核'),
    handlingPctOfPrice: a(10, '%售价', '退货处理成本（换标/清洁/折价）占售价；经验假设'),
  },

  plan: {
    daysPerMonth: a(30, '天', '月度折算口径（约定值，不是实测）', '常量'),
  },

  // 本模型不含的成本，列出来防止"净利"被误读成到手现金。
  excludedCosts: Object.freeze([
    '仓储费/长期仓储附加费',
    '清关杂费与进口环节增值税（进口关税在传了税号时会扣，见 duty-us.mjs）',
    '优惠券/秒杀/站外推广与达人坑位费（达人佣金按 extraVariablePct 传入才计）',
    '测评/样品/摄影与 listing 制作',
    '汇兑损失与提现手续费',
    '退货物流面单的逆向运费（只含处理与不可售损耗）',
  ]),
});

/**
 * 现在的 USD/CNY 口径：**只认实时汇率**（2026-12-11 用户定调"必须联网"）。
 * 取不到就返回 value:null —— 算不出。拿 7.2 硬算出来的毛利看着像真的，比空着更糟。
 * @param {number|null} [explicit] 调用方显式给的数（给了就以它为准，标 input）
 * @returns {{value:number|null, live:boolean, source:string, date:string|null, stale:boolean, basis:string, status:string}}
 */
export function cnyPerUsdNow(explicit = null) {
  const forced = Number(explicit);
  if (Number.isFinite(forced) && forced > 0) {
    return {
      value: forced,
      live: false,
      source: 'input',
      date: null,
      stale: false,
      basis: `调用方给的汇率 1 USD = ${forced} CNY`,
      status: '待核',
    };
  }
  const fx = currentFx();
  const live = cnyPerCurrency(fx, 'USD');
  if (live !== null) {
    return {
      value: Math.round(live * 10000) / 10000,
      live: true,
      source: fx.source,
      date: fx.date ?? null,
      stale: Boolean(fx.stale),
      basis: `实时汇率 1 USD = ${Math.round(live * 10000) / 10000} CNY（${fx.date}，${fx.source}${fx.stale ? '，旧缓存' : ''}）`,
      status: '已核',
    };
  }
  return {
    value: null,
    live: false,
    source: 'none',
    date: null,
    stale: false,
    basis: '没有实时汇率（没网 / 取不到）：这一项算不出，要联网重跑',
    status: '缺',
  };
}

/** 取"1 售价币种单位 = 多少采购币种"的汇率口径（CNY→USD 用倒数）。没有实时汇率时 value 为 null。 */
export function cnyToUsd() {
  const fx = cnyPerUsdNow();
  return a(
    fx.value === null ? null : 1 / fx.value,
    'USD/CNY',
    fx.value === null ? fx.basis : `由当前 USD/CNY（${fx.basis}）取倒数`,
    fx.status,
  );
}

/**
 * 站点币种金额 → 美元。**只认实时汇率**：没有这个币种的实时汇率就不换算（ok:false），
 * 不拿 1:1 顶替，也不拿 config 里那张 2026-12-01 的旧表顶替（2026-12-11 用户定调"必须联网"）。
 * @param {number|null} amount
 * @param {string|null} currency
 * @param {object|null} [fxOverride] 指定快照（默认读进程内单例）
 * @returns {{ok:boolean, usd:number|null, rate:number|null, asOf:string|null, basis:string, currency:string|null, live:boolean}}
 */
export function usdOf(amount, currency, fxOverride) {
  const cur = currency ? String(currency).toUpperCase() : null;
  const fx = fxOverride === undefined ? currentFx() : fxOverride;
  // 同一币种不折汇，也不需要网络
  const rate = cur === 'USD' ? 1 : liveUsdPer(fx, cur);
  const live = cur !== 'USD' && rate !== null;
  const asOf = live ? (fx?.date ?? null) : null;
  const v = amount === null || amount === undefined || amount === '' ? null : Number(amount);
  if (!cur || rate === null) {
    return {
      ok: false,
      usd: null,
      rate: null,
      asOf,
      basis: cur === 'USD' ? '同一币种：不换算' : `没有 ${cur ?? '空币种'} 的实时汇率：不折算，要联网重跑`,
      currency: cur,
      live: false,
    };
  }
  if (v === null || !Number.isFinite(v)) {
    return {ok: false, usd: null, rate, asOf, basis: '金额不是数：不换算', currency: cur, live};
  }
  const basis = live
    ? `按实时汇率 1 ${cur} = $${rate}（${fx?.source ?? '实时'}${fx?.date ? `，${fx.date}` : ''}${fx?.stale ? '，旧缓存' : ''}）`
    : `同一币种：1 ${cur} = $1`;
  return {ok: true, usd: Math.round(v * rate * 100) / 100, rate, asOf, basis, currency: cur, live};
}

/** 汇率多久没更新算过期（天）。自定线：一个月，够覆盖一个选品周期。 */
export const FX_STALE_DAYS = 30;

/**
 * 汇率新鲜度：只按实时快照的日期算；没有快照就是"缺"，不是"很久以前"。
 * 报告用它决定要不要提示"这个汇率可能过期"。
 */
export function fxFreshness(now = new Date()) {
  const fx = currentFx();
  const liveDate = fx?.ok ? fx.date : null;
  if (!liveDate) return {asOf: null, days: null, stale: true, limitDays: FX_STALE_DAYS, live: false, missing: true};
  const t = Date.parse(String(liveDate));
  const days = Number.isFinite(t) ? Math.floor((now.getTime() - t) / 86400000) : null;
  return {
    asOf: String(liveDate).slice(0, 40),
    days,
    stale: days === null ? true : days > FX_STALE_DAYS,
    limitDays: FX_STALE_DAYS,
    live: true,
    missing: false,
  };
}

/**
 * 审计入口：列出本文件所有假设。测试用它保证"没有一个假设被标成 mcp"。
 * 返回 [{path, value, unit, status, basis, source}]
 */
export function configAudit() {
  const entries = [];
  const walk = (node, path) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (node.source === 'config' && 'value' in node) {
      entries.push({
        path,
        value: node.value,
        unit: node.unit,
        status: node.status,
        basis: node.basis,
        source: node.source,
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k);
  };
  walk(CONFIG, '');
  return {version: CONFIG_VERSION, count: entries.length, entries};
}
