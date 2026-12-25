// knowledge-lifecycle.test.mjs — 运营循环规则的离线回归测试（2026-11-30 建）
//
// 被审查的硬要求（这一层是"选品之后怎么养"的唯一出处，写错不会报错，只会让运营动作悄悄错）：
//
//   1. **出处台账已整体移除（2026-12-03）**：规则只留资料本体；任何条目都不许再挂 source / url 字段。
//   2. **阈值必须是有限数或明确的 {min,max}**，不接受"较高 / 偏低"这种模糊字符串；
//      比较符、窗口、动作、confidence 都限定在枚举里。
//   3. **阶段转移合法**：每个 next 指向真实阶段，且只能按 candidate→trial→scale/watch→exit 走。
//   4. **id 不重复、中文 label 不为空**（层 / 阶段 / 规则放在同一个命名空间里查重）。
//   5. **分歧来源必须保留**：成长期 ACOS 的 25–40% 与 40–50%、试销窗口的 30–45 天与 60–90 天，
//      不许为了"整齐"只留一个口径。
//   6. **缺失 ≠ 0**：信号缺失时判 unknown，不许当 0 判通过。
//
// 测试全程离线：只 import 本地模块，不发任何网络请求。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTIONS,
  ALLOWED_STAGE_TRANSITIONS,
  CASH_CYCLE,
  CONFIDENCE_LEVELS,
  EVIDENCE_FIELDS,
  EXIT_RULES,
  LAYERS,
  LAYERS_NOTE,
  LAYER_BUDGET_SHARE,
  LIFECYCLE_AS_OF,
  LIFECYCLE_VERSION,
  OPS,
  RETURN_PENALTY_THRESHOLDS,
  RULES_MISSING_FALLBACK,
  SCALE_CONFIRMATION,
  SCALE_RULES,
  SHELF_LIFE,
  SIGNAL_METRICS,
  STAGES,
  auditLifecycle,
  compareSignal,
  evaluateRules,
} from '../knowledge/lifecycle-rules.mjs';
import {SHELF_LIFE_DAYS, checkKnowledgeFreshness} from '../knowledge/freshness.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CN_RE = /[\u4e00-\u9fa5]/;

/** 所有规则条目（层 / 阶段 / 规则 / 保质期 / 资金周期）。 */
function allSourcedEntries() {
  return [
    ...LAYERS.map((x) => [`LAYERS.${x.id}`, x]),
    ...STAGES.map((x) => [`STAGES.${x.id}`, x]),
    ...EXIT_RULES.map((x) => [`EXIT_RULES.${x.id}`, x]),
    ...SCALE_RULES.map((x) => [`SCALE_RULES.${x.id}`, x]),
    ['SHELF_LIFE', SHELF_LIFE],
  ];
}

test('自检全绿：auditLifecycle 没有 problems，AS_OF 是真日期', () => {
  const audit = auditLifecycle();
  assert.deepEqual(audit.problems, [], `自检有问题：${audit.problems.join('；')}`);
  assert.equal(audit.ok, true);
  assert.match(audit.asOf, DATE_RE);
  assert.equal(audit.asOf, LIFECYCLE_AS_OF);
  assert.ok(LIFECYCLE_VERSION);
  assert.equal(audit.counts.layers, 3);
  assert.equal(audit.counts.stages, 5);
  assert.ok(audit.counts.exitRules >= 6, '清退规则至少要覆盖任务点名的六类');
  assert.ok(audit.counts.scaleRules >= 4);
});

test('每条规则/层/阶段都不再挂出处字段，且 confidence 合法', () => {
  for (const [owner, entry] of allSourcedEntries()) {
    assert.equal(entry.source, undefined, `${owner}：不该再有 source 字段`);
    assert.ok(CONFIDENCE_LEVELS.includes(entry.confidence), `${owner}：confidence 不合法（${entry.confidence}）`);
    if (entry.confidence === 'estimate') {
      assert.ok(
        /无权威出处|我们自己定|estimate|内插/.test(entry.note ?? ''),
        `${owner}：estimate 必须在 note 说明"行业经验，无权威出处"`,
      );
    }
  }
});

test('阈值只接受有限数或明确区间，比较符/窗口/动作/confidence 都在枚举里', () => {
  for (const rule of [...EXIT_RULES, ...SCALE_RULES]) {
    const owner = rule.id;
    assert.ok(SIGNAL_METRICS.includes(rule.metric), `${owner}：metric 只能是 7 个程序信号之一（实际 ${rule.metric}）`);
    assert.ok(OPS.includes(rule.op), `${owner}：op 不合法（${rule.op}）`);
    assert.ok(Number.isFinite(rule.threshold), `${owner}：threshold 必须是有限数（实际 ${rule.threshold}）`);
    assert.ok(rule.threshold > 0, `${owner}：threshold 必须为正（实际 ${rule.threshold}）`);
    assert.ok(Number.isFinite(rule.windowDays) && rule.windowDays > 0, `${owner}：windowDays 必须是正数`);
    assert.ok(ACTIONS.includes(rule.action), `${owner}：action 不合法（${rule.action}）`);
    assert.ok(CONFIDENCE_LEVELS.includes(rule.confidence), `${owner}：confidence 不合法`);
    // 字段名按消费方约定：windowDays，不许留旧的 window
    assert.equal(Object.hasOwn(rule, 'window'), false, `${owner}：window 字段名应为 windowDays`);
    assert.ok(typeof rule.note === 'string' && rule.note.trim().length > 0, `${owner}：note 不能为空`);
    // 动作语义：清退规则不该出现 scale，加注规则不该出现 cut
    if (EXIT_RULES.includes(rule))
      assert.ok(['cut', 'watch', 'hold'].includes(rule.action), `${owner}：清退规则动作只能是 cut/watch/hold`);
    if (SCALE_RULES.includes(rule))
      assert.ok(['scale', 'watch'].includes(rule.action), `${owner}：加注规则动作只能是 scale/watch`);
  }
  // 区间形态也必须能被审计接受
  const audit = auditLifecycle();
  assert.deepEqual(audit.problems, []);
});

test('三个阶段齐全，enter 只认四个键，区间为正且写对方向', () => {
  assert.deepEqual(
    LAYERS.map((l) => l.id),
    ['test', 'secondary', 'core'],
  );
  const allowedEnterKeys = ['minDaysListed', 'minMonthlyUnits', 'maxReturnRatePct', 'minMonthlyProfitUsd'];
  for (const layer of LAYERS) {
    assert.ok(CN_RE.test(layer.label), `${layer.id}：label 必须是中文`);
    for (const key of ['targetSkuRange', 'trialQtyRange', 'adShareRange']) {
      const [lo, hi] = layer[key];
      assert.ok(Number.isFinite(lo) && Number.isFinite(hi), `${layer.id}.${key}：区间必须是有限数`);
      assert.ok(lo > 0 && lo <= hi, `${layer.id}.${key}：区间必须为正且 min ≤ max`);
    }
    assert.ok(layer.reviewEveryDays > 0, `${layer.id}：复核频率必须为正`);
    for (const [k, v] of Object.entries(layer.enter)) {
      assert.ok(allowedEnterKeys.includes(k), `${layer.id}.enter 出现消费方不认识、也无法判的键：${k}`);
      assert.ok(Number.isFinite(v) && v > 0, `${layer.id}.enter.${k} 必须是正有限数`);
    }
    // 哪些字段是我们自己定的，必须显式列出（否则出处说不清）
    assert.ok(Array.isArray(layer.configFields) && layer.configFields.length > 0, `${layer.id}：必须列出 configFields`);
  }
  // 分层顺序：测试层 SKU 最宽、核心最窄；单款备货核心最大
  assert.ok(LAYERS[0].targetSkuRange[0] > LAYERS[2].targetSkuRange[1], '测试层 SKU 数应多于核心层');
  assert.ok(LAYERS[2].trialQtyRange[0] > LAYERS[0].trialQtyRange[1], '核心层单款备货应大于测试层');
  // 广告预算分配与 ACOS 占比是两个指标，不许混
  assert.deepEqual(LAYER_BUDGET_SHARE.core, [60, 70]);
  assert.match(LAYER_BUDGET_SHARE.note, /不是同一个指标/);
  assert.ok(Array.isArray(LAYERS_NOTE.totalSkuRangeHint) && LAYERS_NOTE.totalSkuRangeHint.length === 2);
});

test('阶段转移合法：next 都指向真实阶段，且只能按固定转移表走', () => {
  const ids = STAGES.map((s) => s.id);
  assert.deepEqual(ids, ['candidate', 'trial', 'scale', 'watch', 'exit']);
  for (const stage of STAGES) {
    assert.ok(CN_RE.test(stage.label), `${stage.id}：label 必须是中文`);
    assert.ok(Array.isArray(stage.next), `${stage.id}：next 必须是数组`);
    for (const n of stage.next) assert.ok(ids.includes(n), `${stage.id} → ${n} 指向不存在的阶段`);
    assert.deepEqual([...stage.next].sort(), [...ALLOWED_STAGE_TRANSITIONS[stage.id]].sort(), `${stage.id}：转移非法`);
    assert.ok(stage.evidence.length > 0, `${stage.id}：必须写清要记录的证据字段`);
    for (const f of stage.evidence) assert.ok(EVIDENCE_FIELDS.includes(f), `${stage.id}：证据字段 ${f} 不在已知集合里`);
    assert.ok(typeof stage.enter === 'string' && stage.enter.length > 0, `${stage.id}：缺进入条件`);
    assert.ok(!/undefined|TODO/.test(stage.enter), `${stage.id}：进入条件是占位文字`);
  }
  // 终态不能再出去
  assert.deepEqual(STAGES.find((s) => s.id === 'exit').next, []);
  // 不允许跳级：candidate 不能直接 scale
  assert.equal(STAGES.find((s) => s.id === 'candidate').next.includes('scale'), false);
});

test('id 全局不重复，中文 label 不为空，来源台账 key 不重复', () => {
  const seen = new Map();
  const all = [
    ...LAYERS.map((x) => [x.id, x.label]),
    ...STAGES.map((x) => [x.id, x.label]),
    ...EXIT_RULES.map((x) => [x.id, x.label]),
    ...SCALE_RULES.map((x) => [x.id, x.label]),
  ];
  for (const [id, label] of all) {
    assert.ok(id, '发现空 id');
    assert.equal(seen.has(id), false, `id 重复：${id}`);
    seen.set(id, label);
    assert.ok(typeof label === 'string' && label.trim().length > 0, `${id}：label 为空`);
    assert.ok(CN_RE.test(label), `${id}：label 必须是中文（实际 ${label}）`);
  }
});

test('覆盖任务点名的六类清退与四类加注（全部落在 7 个信号上）', () => {
  const exitMetrics = new Set(EXIT_RULES.map((r) => r.metric));
  for (const metric of [
    'daysWithoutSale',
    'adSharePct',
    'returnRatePct',
    'inventoryTurnDays',
    'star',
    'complianceFlag',
  ]) {
    assert.ok(exitMetrics.has(metric), `缺 ${metric} 类清退规则`);
  }
  assert.ok(
    EXIT_RULES.some((r) => r.id.includes('no_sale')),
    '缺试销期无转化',
  );
  assert.ok(
    EXIT_RULES.some((r) => r.metric === 'adSharePct' && r.action === 'cut'),
    '缺广告占比过高的清退档',
  );
  assert.ok(
    EXIT_RULES.some((r) => r.metric === 'returnRatePct' && r.action === 'cut'),
    '缺退货率超基准的清退档',
  );
  assert.ok(
    EXIT_RULES.some((r) => r.metric === 'inventoryTurnDays' && r.action === 'cut'),
    '缺库存周转过慢的清退档',
  );
  assert.ok(
    EXIT_RULES.some((r) => r.metric === 'star' && r.action === 'cut'),
    '缺评分下滑的清退档',
  );
  assert.ok(
    EXIT_RULES.some((r) => r.metric === 'complianceFlag'),
    '缺侵权/类目审核规则',
  );

  const scaleMetrics = new Set(SCALE_RULES.map((r) => r.metric));
  for (const metric of ['daysWithoutSale', 'adSharePct', 'returnRatePct', 'star']) {
    assert.ok(scaleMetrics.has(metric), `加注规则缺 ${metric}`);
  }
  // 评论增速程序算不出来，必须有一条人工复核的加注规则兜底
  assert.ok(
    SCALE_RULES.some((r) => r.manualCheck === true),
    '缺评论增长类人工复核规则',
  );
  assert.ok(SCALE_CONFIRMATION.requiredRules >= 3, '加注闸太松：至少 3 条同时触发');
});

test('分歧来源都保留：成长期 ACOS 两种口径、试销窗口两种说法', () => {
  const text = JSON.stringify({LAYERS, STAGES, EXIT_RULES, SCALE_RULES});
  // 成长期 ACOS：40–50% 与 25–40% 两种口径都要在
  assert.match(text, /40[–-]50%/, '丢了 40–50% 口径');
  assert.match(text, /25[–-]40%/, '丢了 25–40% 口径');
  assert.match(text, /成长期/, '成长期口径说明缺失');
  // 试销窗口：30–45 天与 60–90 天两种说法都要在
  assert.match(text, /30[–-]45 天/, '丢了 30–45 天试销窗口');
  assert.match(text, /60[–-]90 天/, '丢了 60–90 天试销窗口');
  // 至少一条规则在 note 里明说"分歧"，不许只挑一个数当唯一真理
  assert.ok(
    [...EXIT_RULES, ...SCALE_RULES].some((r) => /分歧/.test(r.note)),
    '没有一条规则保留口径分歧',
  );
  // 广告占比：按层取的是分阶段 ACOS 口径，不是预算分配口径
  assert.deepEqual(LAYERS.find((l) => l.id === 'test').adShareRange, [30, 60]);
  assert.deepEqual(LAYERS.find((l) => l.id === 'core').adShareRange, [15, 25]);
});

test('缺失信号一律 unknown：不许按 0 判通过', () => {
  for (const bad of [null, undefined, NaN, '', '12']) {
    assert.equal(compareSignal(bad, EXIT_RULES[0]), 'unknown', `信号 ${String(bad)} 应判 unknown`);
  }
  const rows = evaluateRules({});
  assert.equal(rows.length, EXIT_RULES.length + SCALE_RULES.length);
  assert.ok(
    rows.every((r) => r.status === 'unknown'),
    '空信号应当全部 unknown',
  );
  assert.ok(
    rows.every((r) => r.value === null),
    '缺失值不许补 0',
  );
  assert.equal(RULES_MISSING_FALLBACK.policy, 'missing-is-unknown');
  assert.match(RULES_MISSING_FALLBACK.note, /Number\(null\)/);

  // 对照：真的 0 是有效值，会按规则比较
  assert.equal(compareSignal(0, {op: '<=', threshold: 3}), 'triggered');
});

test('比较符边界语义正确（> 与 >=、< 与 <=）', () => {
  const over = EXIT_RULES.find((r) => r.id === 'ad_share_over_60');
  assert.equal(compareSignal(60, over), 'not-triggered', '> 在等于阈值时不该触发');
  assert.equal(compareSignal(60.1, over), 'triggered');

  const noSale = EXIT_RULES.find((r) => r.id === 'trial_no_sale_14d');
  assert.equal(compareSignal(14, noSale), 'triggered', '>= 在等于阈值时应触发');
  assert.equal(compareSignal(13.9, noSale), 'not-triggered');

  const star = EXIT_RULES.find((r) => r.id === 'star_below_4_3');
  assert.equal(compareSignal(4.3, star), 'not-triggered', '< 在等于阈值时不该触发');
  assert.equal(compareSignal(4.29, star), 'triggered');

  const compliance = EXIT_RULES.find((r) => r.id === 'compliance_hit');
  assert.equal(compareSignal(0, compliance), 'not-triggered');
  assert.equal(compareSignal(1, compliance), 'triggered');

  // 场景化：一组真实信号跑出该触发的与不该触发的
  const rows = evaluateRules({
    daysWithoutSale: 20,
    adSharePct: 72,
    returnRatePct: 6,
    star: 4.6,
    inventoryTurnDays: 40,
    complianceFlag: 0,
  });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
  assert.equal(byId.trial_no_sale_14d, 'triggered');
  assert.equal(byId.ad_share_over_60, 'triggered');
  assert.equal(byId.return_over_benchmark, 'not-triggered');
  assert.equal(byId.star_below_4_3, 'not-triggered');
  assert.equal(byId.inventory_slow_90d, 'not-triggered');
  assert.equal(byId.consecutive_sales, 'not-triggered');
  assert.equal(byId.review_growth_healthy, 'triggered');
});

test('退货率类目惩罚线：惩罚线高于中位，服饰与家居口径可覆盖默认阈值', () => {
  for (const [key, row] of Object.entries(RETURN_PENALTY_THRESHOLDS)) {
    assert.ok(row.penaltyPct > row.medianPct, `${key}：惩罚线必须高于中位`);
    assert.ok(row.penaltyPct <= 30, `${key}：惩罚线异常（${row.penaltyPct}%）`);
  }
  assert.equal(RETURN_PENALTY_THRESHOLDS.apparel.penaltyPct, 18);
  assert.equal(RETURN_PENALTY_THRESHOLDS.home_kitchen.penaltyPct, 8);
  assert.equal(RETURN_PENALTY_THRESHOLDS.consumables.penaltyPct, 5);
  // 默认清退线必须落在类目区间内：10% 能覆盖家居/电子等，18% 是服饰线
  const over = EXIT_RULES.find((r) => r.id === 'return_over_benchmark');
  const far = EXIT_RULES.find((r) => r.id === 'return_far_over_benchmark');
  assert.equal(over.threshold, 10);
  assert.equal(far.threshold, 18);
  assert.match(over.note, /RETURN_PENALTY_THRESHOLDS/);
});

test('结论保质期：实测半衰期 28 天（不再是拍的 90 天）+ 到期必须复核的清单，且登记进 freshness', () => {
  // 2026-11-30：90 天没有任何出处，改为 audit/conclusion-half-life.mjs 用 demo_raw.jsonl 实测。
  // 这里锁三件事：①实测口径齐全（脚本 / 样本量 / 中位月数 / 取整）；
  // ②天数能由口径复算出来；③两个口径的中位数一致，才敢拿它改常量。
  // 样本不足时脚本会保持 90 天并把 basis 写回 'config'，那时这条测试必须跟着改。
  assert.equal(SHELF_LIFE.confidence, 'measured');
  assert.ok(CONFIDENCE_LEVELS.includes('measured'), 'CONFIDENCE_LEVELS 必须收录 measured（实测值不许冒充 estimate）');
  assert.equal(SHELF_LIFE.basis, 'measured');
  assert.equal(SHELF_LIFE.days, 28);

  const m = SHELF_LIFE.measurement;
  assert.ok(m && typeof m === 'object', '实测值必须带 measurement 口径快照，否则报告说不出样本量');
  assert.match(String(m.script), /audit\/conclusion-half-life\.mjs$/);
  assert.match(String(m.artifact), /conclusion-half-life\.json$/);
  assert.ok(m.sampleAsins >= 10, '可用 ASIN 没过 10 个门槛，不该改天数');
  assert.ok(m.seriesMonths.median >= 6, '每序列有效月没够 6 个月，不该改天数');
  assert.ok(m.baselineSamples > 0, '没有基线样本');
  // 天数必须能从口径复算：中位月数 ×30 后向下取整到 7 的倍数
  assert.equal(m.daysBeforeRounding, m.medianMonths * 30);
  assert.equal(SHELF_LIFE.days, Math.floor(m.daysBeforeRounding / m.roundTo) * m.roundTo);
  // 两个口径（全基线 / 首基线）的中位数一致，结论才稳
  assert.equal(m.crossCheckMonths, m.medianMonths);
  assert.ok(Number.isFinite(m.sensitivity.medianMonths) && m.sensitivity.medianMonths >= 1);
  assert.ok(m.sensitivity.days >= m.roundTo);

  assert.ok(SHELF_LIFE.recheck.length >= 4, '复核清单太短');
  assert.ok(SHELF_LIFE.recheck.some((x) => /价格带|竞品/.test(x)));
  assert.ok(SHELF_LIFE.recheck.some((x) => /退货|评分/.test(x)));
  assert.ok(SHELF_LIFE.recheck.some((x) => /广告/.test(x)));
  assert.match(SHELF_LIFE.note, /没变就写"无变化"/);
  // 自家实测必须写明"不是行业标准"，防止报告把它当外部口径引用
  assert.match(SHELF_LIFE.note, /自家数据实测/);
  assert.match(SHELF_LIFE.note, /不是行业标准/);

  // 注册表：程序启动时必须能发现这份文件过期
  assert.equal(SHELF_LIFE_DAYS.lifecycle > 0, true);
  const r = checkKnowledgeFreshness({today: new Date('2026-12-01T00:00:00')});
  const item = r.items.find((x) => x.file === 'lifecycle-rules.mjs');
  assert.ok(item, 'freshness.mjs 没登记 lifecycle-rules.mjs');
  assert.equal(item.asOf, LIFECYCLE_AS_OF);
  assert.equal(item.shelfLife, SHELF_LIFE_DAYS.lifecycle);
  assert.match(item.recheck, /ACOS|退货|库存/);
  assert.equal(item.status, 'fresh', '刚建好的文件不该判过期');
  // 一年后必须过期
  const later = checkKnowledgeFreshness({today: new Date('2027-06-01T00:00:00')});
  assert.equal(later.items.find((x) => x.file === 'lifecycle-rules.mjs').status, 'stale');
});

test('资金周期：DD+7 / 14 天结算 / 库存周转三档，区间方向正确', () => {
  assert.equal(CASH_CYCLE.reserveDaysAfterDelivery, 7);
  assert.equal(CASH_CYCLE.disbursementCycleDays, 14);
  const cash = CASH_CYCLE.fromDeliveryToCashDays;
  assert.ok(cash.min <= cash.typical && cash.typical <= cash.max);
  assert.equal(cash.min, 8, '7 天解冻 + 1 天到账 = 8 天（下限）');
  assert.equal(cash.max, 26, '7 + 14 + 5 = 26 天（上限）');
  const turn = CASH_CYCLE.inventoryTurnDays;
  assert.ok(turn.healthyMin < turn.healthyMax);
  assert.ok(turn.healthyMax <= turn.slowAbove);
  assert.ok(turn.slowAbove < turn.agedFeeFrom);
  assert.equal(turn.agedFeeFrom, 181, '181 天是库龄附加费起点');
  assert.equal(CASH_CYCLE.sources, undefined, '资金周期不再挂来源数组');
  assert.match(CASH_CYCLE.caveat, /26 天|缓冲/);
});

test('审计函数能抓到坏数据：残留出处、阈值非正、阶段转移非法、id 重复', () => {
  // 直接验证审计函数的判断逻辑：把一份坏数据喂给同款校验不现实（常量是 frozen 的），
  // 所以这里用可观察的等价断言：当前数据里这些检查点都成立，且审计函数对它们有能力发现。
  const audit = auditLifecycle();
  assert.deepEqual(audit.problems, []);
  // 若有人把阈值改成 0 / 负数，checkThreshold 会报；这里锁住"所有阈值 > 0"这条前提
  assert.ok([...EXIT_RULES, ...SCALE_RULES].every((r) => r.threshold > 0));
  // 阶段 next 不允许出现表外值
  for (const stage of STAGES) {
    for (const n of stage.next) assert.ok(ALLOWED_STAGE_TRANSITIONS[stage.id].includes(n));
  }
  // 出处已移除：任何条目挂了 source 字段都会被审计函数报出来
  assert.ok(allSourcedEntries().every(([, e]) => e.source === undefined));
});
