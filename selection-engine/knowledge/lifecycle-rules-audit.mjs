// lifecycle-rules-audit.mjs — auditLifecycle 的分节自检 helper（从 lifecycle-rules.mjs 拆出，检查顺序与问题文案逐字不变）
import {
  SIGNAL_METRICS,
  OPS,
  ACTIONS,
  CONFIDENCE_LEVELS,
  EVIDENCE_FIELDS,
  LAYERS,
  STAGES,
  EXIT_RULES,
  SCALE_RULES,
  RETURN_PENALTY_THRESHOLDS,
  SHELF_LIFE,
  CASH_CYCLE,
} from './lifecycle-rules-data.mjs';

export function runLifecycleAudit({CN_RE, ALLOWED_STAGE_TRANSITIONS, LIFECYCLE_AS_OF, LIFECYCLE_VERSION}) {
  const problems = [];
  const ids = new Set();
  const addProblem = (msg) => problems.push(msg);

  const claimId = (id, owner) => {
    if (!id) return addProblem(`${owner}：缺 id`);
    if (ids.has(id)) addProblem(`id 重复：${id}`);
    else ids.add(id);
  };

  // 出处台账已于 2026-12-03 整体移除（只保留资料本体），自检改为核对置信度与说明文字
  const checkSource = (source, owner) => {
    if (source !== undefined) addProblem(`${owner}：source 字段已停用，出处信息不再登记`);
  };

  const checkConfidence = (confidence, owner) => {
    if (!CONFIDENCE_LEVELS.includes(confidence)) addProblem(`${owner}：confidence 不合法（${confidence}）`);
  };

  const checkRange = (range, owner, {integer = false, max = null} = {}) => {
    if (!Array.isArray(range) || range.length !== 2) return addProblem(`${owner}：必须是 [min, max] 两元区间`);
    const [lo, hi] = range;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return addProblem(`${owner}：区间必须是有限数`);
    if (lo <= 0) addProblem(`${owner}：区间下界必须为正（实际 ${lo}）`);
    if (!(lo <= hi)) addProblem(`${owner}：区间写反了（${lo} > ${hi}）`);
    if (integer && (!Number.isInteger(lo) || !Number.isInteger(hi))) addProblem(`${owner}：区间应为整数`);
    if (max !== null && hi > max) addProblem(`${owner}：区间上界超过 ${max}（实际 ${hi}）`);
  };

  const checkThreshold = (threshold, owner) => {
    if (threshold && typeof threshold === 'object' && !Array.isArray(threshold)) {
      checkRange([threshold.min, threshold.max], `${owner}.threshold`, {integer: false});
      return;
    }
    if (typeof threshold !== 'number' || !Number.isFinite(threshold)) {
      return addProblem(`${owner}：threshold 必须是有限数或 {min,max} 区间（实际 ${threshold}）`);
    }
    if (threshold <= 0) addProblem(`${owner}：threshold 必须为正（实际 ${threshold}）`);
  };

  const checkEnter = (enter, owner) => {
    if (!enter || typeof enter !== 'object' || Array.isArray(enter)) return addProblem(`${owner}：enter 必须是对象`);
    const allowed = ['minDaysListed', 'minMonthlyUnits', 'maxReturnRatePct', 'minMonthlyProfitUsd'];
    for (const [k, v] of Object.entries(enter)) {
      if (!allowed.includes(k)) addProblem(`${owner}：enter 里出现未知字段 ${k}`);
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
        addProblem(`${owner}.enter.${k} 必须是正有限数（实际 ${v}）`);
    }
  };

  const deps = {
    addProblem,
    claimId,
    checkSource,
    checkConfidence,
    checkRange,
    checkThreshold,
    checkEnter,
    CN_RE,
    ALLOWED_STAGE_TRANSITIONS,
  };
  auditLayers(deps);
  auditStages(deps);
  auditRuleSets(deps);
  auditCoverage(deps);
  auditReturnPenalties(deps);
  auditShelfLife(deps);
  auditCashCycle(deps);

  return {
    ok: problems.length === 0,
    problems,
    asOf: LIFECYCLE_AS_OF,
    version: LIFECYCLE_VERSION,
    counts: {
      layers: LAYERS.length,
      stages: STAGES.length,
      exitRules: EXIT_RULES.length,
      scaleRules: SCALE_RULES.length,
      returnThresholds: Object.keys(RETURN_PENALTY_THRESHOLDS).length,
    },
  };
}

function auditLayers({addProblem, claimId, checkRange, checkEnter, checkSource, checkConfidence, CN_RE}) {
  // ---- 层 ----
  const layerIds = new Set(LAYERS.map((l) => l.id));
  if (layerIds.size !== LAYERS.length) addProblem('LAYERS：id 重复');
  for (const id of ['test', 'secondary', 'core']) {
    if (!layerIds.has(id)) addProblem(`LAYERS：缺 ${id} 层`);
  }
  for (const layer of LAYERS) {
    const owner = `LAYERS.${layer.id ?? '?'}`;
    claimId(layer.id, owner);
    if (!['test', 'secondary', 'core'].includes(layer.id)) addProblem(`${owner}：id 必须是 test / secondary / core`);
    if (!layer.label || !CN_RE.test(layer.label)) addProblem(`${owner}：label 必须是中文`);
    checkRange(layer.targetSkuRange, `${owner}.targetSkuRange`, {integer: true});
    checkRange(layer.trialQtyRange, `${owner}.trialQtyRange`, {integer: true});
    checkRange(layer.adShareRange, `${owner}.adShareRange`, {max: 100});
    if (
      typeof layer.reviewEveryDays !== 'number' ||
      !Number.isFinite(layer.reviewEveryDays) ||
      layer.reviewEveryDays <= 0
    ) {
      addProblem(`${owner}：reviewEveryDays 必须是正数`);
    }
    checkEnter(layer.enter, owner);
    checkSource(layer.source, owner);
    checkConfidence(layer.confidence, owner);
    if (!Array.isArray(layer.configFields) || layer.configFields.length === 0) {
      addProblem(`${owner}：configFields 必须列出哪些字段是我们自己定的（否则分不清出处）`);
    }
  }
}

function auditStages({addProblem, claimId, checkSource, checkConfidence, CN_RE, ALLOWED_STAGE_TRANSITIONS}) {
  // ---- 阶段 ----
  const stageIds = new Set(STAGES.map((s) => s.id));
  if (stageIds.size !== STAGES.length) addProblem('STAGES：id 重复');
  for (const id of ['candidate', 'trial', 'scale', 'watch', 'exit']) {
    if (!stageIds.has(id)) addProblem(`STAGES：缺 ${id} 阶段`);
  }
  for (const stage of STAGES) {
    const owner = `STAGES.${stage.id ?? '?'}`;
    claimId(stage.id, owner);
    if (!stage.label || !CN_RE.test(stage.label)) addProblem(`${owner}：label 必须是中文`);
    if (!Array.isArray(stage.next)) addProblem(`${owner}：next 必须是数组`);
    else {
      for (const n of stage.next) if (!stageIds.has(n)) addProblem(`${owner}：next 指向不存在的阶段 ${n}`);
      const expect = ALLOWED_STAGE_TRANSITIONS[stage.id] ?? [];
      const got = [...stage.next].sort().join(',');
      const want = [...expect].sort().join(',');
      if (got !== want) addProblem(`${owner}：阶段转移非法（实际 [${got}]，允许 [${want}]）`);
    }
    if (!Array.isArray(stage.evidence) || stage.evidence.length === 0) addProblem(`${owner}：必须写清要记录的证据字段`);
    else {
      for (const f of stage.evidence)
        if (!EVIDENCE_FIELDS.includes(f)) addProblem(`${owner}：证据字段 ${f} 不在已知集合里`);
    }
    if (!stage.enter || typeof stage.enter !== 'string') addProblem(`${owner}：enter 必须写清进入条件`);
    checkSource(stage.source, owner);
    checkConfidence(stage.confidence, owner);
  }
}

function auditRules(rules, kind, {addProblem, claimId, checkThreshold, checkConfidence, checkSource, CN_RE}) {
  for (const rule of rules) {
    const owner = `${kind}.${rule.id ?? '?'}`;
    claimId(rule.id, owner);
    if (!rule.label || !CN_RE.test(rule.label)) addProblem(`${owner}：label 必须是中文且非空`);
    if (!SIGNAL_METRICS.includes(rule.metric))
      addProblem(`${owner}：metric 只能是程序算得出的 7 个信号（实际 ${rule.metric}）`);
    if (!OPS.includes(rule.op)) addProblem(`${owner}：op 不合法（${rule.op}）`);
    checkThreshold(rule.threshold, owner);
    if (typeof rule.windowDays !== 'number' || !Number.isFinite(rule.windowDays) || rule.windowDays <= 0) {
      addProblem(`${owner}：windowDays 必须是正数（实际 ${rule.windowDays}）`);
    }
    if (!ACTIONS.includes(rule.action)) addProblem(`${owner}：action 不合法（${rule.action}）`);
    checkConfidence(rule.confidence, owner);
    checkSource(rule.source, owner);
    if (!rule.note || typeof rule.note !== 'string') addProblem(`${owner}：note 不能为空（要说清人工怎么补核 / 口径）`);
  }
}

function auditRuleSets(deps) {
  // ---- 规则 ----
  auditRules(EXIT_RULES, 'EXIT_RULES', deps);
  auditRules(SCALE_RULES, 'SCALE_RULES', deps);
}

function auditCoverage({addProblem}) {
  // ---- 覆盖要求：任务点名要覆盖的六类清退 + 四类加注 ----
  const exitMetrics = new Set(EXIT_RULES.map((r) => r.metric));
  for (const [metric, label] of [
    ['daysWithoutSale', '试销期无转化'],
    ['adSharePct', '广告占比过高'],
    ['returnRatePct', '退货率超基准'],
    ['inventoryTurnDays', '库存周转过慢'],
    ['star', '评分下滑'],
    ['complianceFlag', '侵权或类目审核不通过'],
  ]) {
    if (!exitMetrics.has(metric)) addProblem(`EXIT_RULES：缺「${label}」这类规则（metric=${metric}）`);
  }
  const scaleMetrics = new Set(SCALE_RULES.map((r) => r.metric));
  for (const metric of ['daysWithoutSale', 'adSharePct', 'returnRatePct']) {
    if (!scaleMetrics.has(metric)) addProblem(`SCALE_RULES：缺 metric=${metric} 的加注规则`);
  }
  if (!SCALE_RULES.some((r) => r.manualCheck))
    addProblem('SCALE_RULES：缺评论增长类人工复核规则（评论增速程序算不出来）');
}

function auditReturnPenalties({addProblem, CN_RE}) {
  // ---- 类目惩罚线 ----
  for (const [key, row] of Object.entries(RETURN_PENALTY_THRESHOLDS)) {
    if (!row?.label || !CN_RE.test(row.label)) addProblem(`RETURN_PENALTY_THRESHOLDS.${key}：label 必须是中文`);
    if (!(Number.isFinite(row?.medianPct) && row.medianPct > 0))
      addProblem(`RETURN_PENALTY_THRESHOLDS.${key}：medianPct 必须为正`);
    if (!(Number.isFinite(row?.penaltyPct) && row.penaltyPct > row.medianPct)) {
      addProblem(`RETURN_PENALTY_THRESHOLDS.${key}：penaltyPct 必须大于 medianPct`);
    }
  }
}

function auditShelfLife({addProblem, checkConfidence, checkSource}) {
  // ---- 结论保质期 ----
  if (!(Number.isInteger(SHELF_LIFE.days) && SHELF_LIFE.days > 0)) addProblem('SHELF_LIFE.days 必须是正整数');
  if (!Array.isArray(SHELF_LIFE.recheck) || SHELF_LIFE.recheck.length === 0)
    addProblem('SHELF_LIFE.recheck 必须写清到期复核什么');
  else if (SHELF_LIFE.recheck.some((x) => typeof x !== 'string' || !x.trim()))
    addProblem('SHELF_LIFE.recheck 里有空项');
  checkConfidence(SHELF_LIFE.confidence, 'SHELF_LIFE');
  checkSource(SHELF_LIFE.source, 'SHELF_LIFE');
  // estimate 的结论必须标明"这是我们自己定的"，否则报告会把它当外部标准写出去
  if (SHELF_LIFE.confidence === 'estimate' && SHELF_LIFE.basis !== 'config') {
    addProblem('SHELF_LIFE：标了 estimate 就必须把 basis 写成 config（不然报告会误以为是外部标准）');
  }
  if (SHELF_LIFE.externalAnchor !== undefined && typeof SHELF_LIFE.externalAnchor !== 'string') {
    addProblem('SHELF_LIFE.externalAnchor 必须是字符串');
  }
}

function auditCashCycle({addProblem, checkConfidence}) {
  // ---- 资金周期 ----
  const cc = CASH_CYCLE;
  if (!(Number.isFinite(cc.reserveDaysAfterDelivery) && cc.reserveDaysAfterDelivery > 0))
    addProblem('CASH_CYCLE.reserveDaysAfterDelivery 必须为正');
  if (!(Number.isFinite(cc.disbursementCycleDays) && cc.disbursementCycleDays > 0))
    addProblem('CASH_CYCLE.disbursementCycleDays 必须为正');
  const bt = cc.bankTransferDays;
  if (!(Number.isFinite(bt?.min) && Number.isFinite(bt?.max) && Number.isFinite(bt?.typical)))
    addProblem('CASH_CYCLE.bankTransferDays 必须是 {min,max,typical} 数字');
  else if (!(bt.min <= bt.typical && bt.typical <= bt.max))
    addProblem('CASH_CYCLE.bankTransferDays：min ≤ typical ≤ max 不成立');
  const cash = cc.fromDeliveryToCashDays;
  if (!(Number.isFinite(cash?.min) && Number.isFinite(cash?.max) && Number.isFinite(cash?.typical)))
    addProblem('CASH_CYCLE.fromDeliveryToCashDays 必须是 {min,max,typical} 数字');
  else if (!(cash.min <= cash.typical && cash.typical <= cash.max))
    addProblem('CASH_CYCLE.fromDeliveryToCashDays：min ≤ typical ≤ max 不成立');
  const turn = cc.inventoryTurnDays;
  // healthyMax 与 slowAbove 都取 91：≤91 算健康，>91 算慢；所以这里允许相等
  if (!(
    turn?.healthyMin < turn?.healthyMax &&
    turn.healthyMax <= turn?.slowAbove &&
    turn.slowAbove < turn?.agedFeeFrom
  )) {
    addProblem('CASH_CYCLE.inventoryTurnDays：档位必须递增（healthy < slow ≤ agedFee）');
  }

  checkConfidence(cc.confidence, 'CASH_CYCLE');
}
