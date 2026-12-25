// lifecycle.mjs — 运营循环的纯函数：判分层、推动作、算有效期。
//
// 规则数据来自 knowledge/lifecycle-rules.mjs（每条带出处）；这里只负责"怎么用规则"，
// 自己不带任何阈值——规则没注入就降级为观察，绝不凭默认值下结论。
// 数据缺失时不清退：宁可漏砍，不可误砍（契约见 docs/ops-loop-contract.md）。

import {normalizeStage} from './selected-ledger.mjs';
import {SIGNAL_METRICS} from '../../knowledge/lifecycle-rules.mjs';
export {SIGNAL_METRICS};

/** 程序只会算这七个信号；规则里的 metric 只能取其中之一 */

/** 阶段顺序：只能往前走，回退要靠清退或重新入选 */
export const STAGE_FLOW = Object.freeze(['candidate', 'trial', 'scale', 'exit']);

const DAY_MS = 24 * 60 * 60 * 1000;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** 'YYYY-MM-DD' + 天数 → 'YYYY-MM-DD'（UTC 计算，避开本地时区抖动） */
export function addDays(day, days) {
  const t = Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t + Math.round(Number(days) || 0) * DAY_MS).toISOString().slice(0, 10);
}

/** b - a，单位天；任一边解析不了返回 null */
export function daysBetween(a, b) {
  const ta = Date.parse(`${String(a ?? '').slice(0, 10)}T00:00:00Z`);
  const tb = Date.parse(`${String(b ?? '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round((tb - ta) / DAY_MS);
}

/** 结论有效期：跑批日 + 规则给的保质期；缺保质期返回 null，报告写"待核" */
export function validUntil(day, shelfLifeDays) {
  if (!isNum(Number(shelfLifeDays)) || Number(shelfLifeDays) <= 0) return null;
  return addDays(day, Number(shelfLifeDays));
}

/**
 * 把原始信号洗成只含已知 metric 的数值表。
 * 认不出的键直接丢掉（防止规则里写错 metric 还悄悄生效），无效值记进 missing。
 * @returns {{values: Record<string, number|boolean>, missing: string[]}}
 */
export function normalizeSignals(raw) {
  const values = {};
  const missing = [];
  for (const key of SIGNAL_METRICS) {
    const v = raw?.[key];
    if (key === 'complianceFlag') {
      if (typeof v === 'boolean') values[key] = v;
      else missing.push(key);
      continue;
    }
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (isNum(n)) values[key] = n;
    else missing.push(key);
  }
  return {values, missing};
}

function compare(op, value, threshold) {
  switch (op) {
    case '>':
      return value > threshold;
    case '>=':
      return value >= threshold;
    case '<':
      return value < threshold;
    case '<=':
      return value <= threshold;
    default:
      return false;
  }
}

function thresholdOf(rule) {
  const t = rule?.threshold;
  return typeof t === 'number' ? t : isNum(t?.min) || isNum(t?.max) ? t : null;
}

/** 单条规则是否命中；compare 指向 min/max 时按区间判 */
export function ruleHit(rule, values) {
  const v = values?.[rule?.metric];
  if (v === undefined || v === null) return {known: false, hit: false};
  if (typeof v === 'boolean') {
    // 合规类指标：true = 有问题，直接命中（阈值只用于记录，不参与比较）
    return {known: true, hit: v === true};
  }
  const t = thresholdOf(rule);
  if (typeof t === 'number') return {known: true, hit: compare(rule.op, v, t)};
  if (t && isNum(t.min) && isNum(t.max)) {
    // 区间型：低于下限或高于上限都算命中
    return {known: true, hit: v < t.min || v > t.max};
  }
  return {known: true, hit: false};
}

/**
 * 按规则表判一组规则，返回每条的结果与是否命中。
 * @returns {{hits: object[], known: object[], missing: string[]}}
 */
export function evaluateRules(ruleList, values) {
  const hits = [];
  const known = [];
  const missing = [];
  for (const rule of ruleList ?? []) {
    const r = ruleHit(rule, values);
    const row = {...rule, value: values?.[rule?.metric] ?? null, hit: r.hit, known: r.known};
    known.push(row);
    if (r.hit) hits.push(row);
    if (!r.known) missing.push(rule?.id ?? rule?.metric ?? '未命名规则');
  }
  return {hits, known, missing};
}

/**
 * 分层：从高到低匹配 LAYERS 的 enter 条件，第一个全满足的层就是它。
 * 缺数据不满足（不猜），返回 null 表示"还判不了"。
 */
export function layerFor(signals, rules) {
  // 分层用到的 daysListed / monthlyUnits / monthlyProfitUsd 不在七信号里，
  // 它们是分层专用输入：只用于判层，不参与清退比较。
  const s = signals ?? {};
  const layers = [...(rules?.LAYERS ?? [])].sort((a, b) => layerRank(b) - layerRank(a));
  let fallback = null;
  for (const layer of layers) {
    const enter = layer?.enter ?? {};
    const checks = [];
    if (isNum(enter.minDaysListed)) checks.push(isNum(s.daysListed) && s.daysListed >= enter.minDaysListed);
    if (isNum(enter.minMonthlyUnits)) checks.push(isNum(s.monthlyUnits) && s.monthlyUnits >= enter.minMonthlyUnits);
    if (isNum(enter.maxReturnRatePct)) checks.push(isNum(s.returnRatePct) && s.returnRatePct <= enter.maxReturnRatePct);
    if (isNum(enter.minMonthlyProfitUsd))
      checks.push(isNum(s.monthlyProfitUsd) && s.monthlyProfitUsd >= enter.minMonthlyProfitUsd);
    // 没有任何 enter 条件的层是"兜底层"（测试层）：不是判定，只接住上面没匹配上的品。
    // 没兜底层时缺数据的品保持 null（报告归"待核"），不硬塞进任何一层。
    if (!checks.length) {
      fallback = layer;
      continue;
    }
    if (checks.every(Boolean)) return layer;
  }
  return fallback;
}

const LAYER_RANK = {test: 0, secondary: 1, core: 2};
function layerRank(layer) {
  return LAYER_RANK[layer?.id] ?? -1;
}

/**
 * 给一个品定阶段与动作。
 * 判定顺序（写死，不随调用方变）：
 *   1. 新候选（台账里没有）→ 候选 / 上新
 *   2. 合规命中 → 清退 / 砍掉
 *   3. 清退线命中 → 清退 / 砍掉
 *   4. 清退线数据缺 → 观察 / 观察（缺数据不砍）
 *   5. 加注线全部满足 → 加注 / 加注
 *   6. 其余 → 保持原阶段 / 持有
 * @param {{entry?: object, signals?: object, rules?: object, today: string}} p
 */
export function planAction({entry, signals, rules, today} = {}) {
  const {values, missing: missingSignals} = normalizeSignals(signals ?? {});
  const exit = evaluateRules(rules?.EXIT_RULES, values);
  const scale = evaluateRules(rules?.SCALE_RULES, values);
  const layer = layerFor(signals ?? {}, rules);
  const vu = validUntil(today, rules?.SHELF_LIFE?.days);
  // 只把"现在判得了"的规则写进报告：没数据的规则是假设，不是这个品的退出线。
  // 一条都判不了时退回"清退级"规则，让读者至少看到会触发什么（报告会同时标缺数据）。
  const knownExit = exit.known.filter((r) => r.known);
  const shownExit = knownExit.length ? knownExit : exit.known.filter((r) => r.action === 'cut');
  const base = {
    stage: 'candidate',
    action: {kind: 'new', reason: '台账里没有这个品：本轮新入选'},
    // 台账里已记过层次的优先：层是卖家定过的，不该每轮被规则改来改去；
    // 没记过才用规则算（兜底测试层）。both 都没有就是 null（报告归"待核"）。
    layer: entry?.layer ?? layer?.id ?? null,
    exitRules: shownExit,
    hits: exit.hits,
    missing: [...new Set([...missingSignals, ...exit.missing, ...scale.missing])],
    validUntil: vu,
    nextReview: layer?.reviewEveryDays ? addDays(today, layer.reviewEveryDays) : null,
  };
  if (!entry) return base;
  const stage = normalizeStage(entry.stage);

  if (values.complianceFlag === true) {
    return {...base, stage: 'exit', action: {kind: 'cut', reason: '合规命中：侵权或类目审核不通过'}};
  }
  // 命中要按规则自己的动作分：清退线才砍；"观察"级（如评分跌破 4.3）只观察。
  // 2026-11-30 实际跑出来一批 4.2 分的品被误砍成 exit，就是因为这里把所有命中的规则都当清退。
  const cutHits = exit.hits.filter((h) => h.action === 'cut');
  const watchHits = exit.hits.filter((h) => h.action !== 'cut');
  if (cutHits.length) {
    return {...base, stage: 'exit', action: {kind: 'cut', reason: cutHits.map((h) => h.label).join('；')}};
  }
  if (watchHits.length) {
    return {...base, stage: 'watch', action: {kind: 'watch', reason: watchHits.map((h) => h.label).join('；')}};
  }
  // 还是候选的品，本轮跑选的结论就是"进试销池"：动作是上新，不是观察。
  if (stage === 'candidate') {
    return {...base, stage: 'candidate', action: {kind: 'new', reason: '候选池里再次入选，本轮作为新试水品'}};
  }
  // 退出线有指标没数据 → 不砍也不加注，先观察。只认"清退级"规则：观察级规则缺数据不值得停住。
  // 库存周转不上架就没有、侵权复检是入围后才有：候选/试销阶段不拿这两项当拦路虎，
  // 只有已经加注（进过货、做过复检）的品才要求它们有数。
  const PRE_LAUNCH_METRICS = new Set(['inventoryTurnDays', 'complianceFlag']);
  const risk = exit.known.filter(
    (r) => !r.known && r.action === 'cut' && !(PRE_LAUNCH_METRICS.has(r.metric) && stage !== 'scale'),
  );
  if (risk.length)
    return {
      ...base,
      stage: 'watch',
      action: {kind: 'watch', reason: `退出线缺数据：${risk.map((r) => r.label).join('、')}，未判`},
    };
  const scaleKnown = scale.known.filter((r) => r.known);
  if (scaleKnown.length && scaleKnown.length === scale.known.length && scaleKnown.every((r) => r.hit)) {
    return {...base, stage: 'scale', action: {kind: 'scale', reason: scaleKnown.map((r) => r.label).join('、')}};
  }
  if (scale.known.some((r) => r.known && !r.hit)) {
    return {...base, stage, action: {kind: 'hold', reason: '加注线未满足，维持现状'}};
  }
  return {...base, stage, action: {kind: 'hold', reason: '没有新证据，维持现状'}};
}

/**
 * 组合视图：对台账里每个还在组合里的品算一次动作。
 * @param {{entries: object[], rules: object, today: string, signalsById?: Record<string, object>}} p
 */
export function portfolioActions({entries, rules, today, signalsById = {}} = {}) {
  const latest = new Map();
  for (const e of entries ?? []) {
    const id = String(e?.id ?? e?.asin ?? '').toUpperCase();
    if (id) latest.set(id, {...e, id});
  }
  const out = [];
  for (const entry of latest.values()) {
    if (entry.stage === 'exit') continue;
    const plan = planAction({entry, signals: signalsById[entry.id] ?? {}, rules, today});
    out.push({id: entry.id, title: entry.title ?? null, layer: entry.layer ?? plan.layer, ...plan});
  }
  return out;
}
