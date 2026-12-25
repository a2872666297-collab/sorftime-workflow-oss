// lifecycle.test.mjs — 运营循环纯函数：台账取最新、清退优先于加注、缺数据不砍。
// 全离线，规则用固定夹具，不依赖 knowledge/lifecycle-rules.mjs 的真实数字。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  activeProducts,
  appendLedger,
  latestByProduct,
  normalizeStage,
  parseLedger,
  readLedger,
  stageCounts,
} from '../programs/select/selected-ledger.mjs';
import {
  addDays,
  daysBetween,
  evaluateRules,
  layerFor,
  normalizeSignals,
  planAction,
  portfolioActions,
  ruleHit,
  validUntil,
} from '../programs/select/lifecycle.mjs';

const RULES = Object.freeze({
  LAYERS: [
    {id: 'test', label: '测试层', reviewEveryDays: 7, enter: {}},
    {
      id: 'secondary',
      label: '次要层',
      reviewEveryDays: 14,
      enter: {minDaysListed: 30, minMonthlyUnits: 100, maxReturnRatePct: 15},
    },
    {
      id: 'core',
      label: '核心层',
      reviewEveryDays: 30,
      enter: {minDaysListed: 90, minMonthlyUnits: 300, minMonthlyProfitUsd: 500, maxReturnRatePct: 10},
    },
  ],
  EXIT_RULES: [
    {
      id: 'no-sale',
      label: '14 天无出单',
      metric: 'daysWithoutSale',
      op: '>=',
      threshold: 14,
      windowDays: 14,
      action: 'cut',
    },
    {
      id: 'return-high',
      label: '退货率超 15%',
      metric: 'returnRatePct',
      op: '>',
      threshold: 15,
      windowDays: 30,
      action: 'cut',
    },
    {
      id: 'star-watch',
      label: '评分跌到 4.3 以下（观察）',
      metric: 'star',
      op: '<',
      threshold: 4.3,
      windowDays: 7,
      action: 'watch',
    },
  ],
  SCALE_RULES: [
    {
      id: 'steady',
      label: '销量未掉超 10%',
      metric: 'salesDropPct',
      op: '>',
      threshold: -10,
      windowDays: 14,
      action: 'scale',
    },
  ],
  SHELF_LIFE: {days: 30},
});

const TODAY = '2026-11-30';

test('台账：老记录没有 stage 按候选读，不认识的阶段不当清退', () => {
  assert.equal(normalizeStage(undefined), 'candidate');
  assert.equal(normalizeStage('bogus'), 'candidate');
  assert.equal(normalizeStage('exit'), 'exit');
  const {entries, bad} = parseLedger(['{"day":"2026-11-01","id":"B001","verdict":"可做"}', '坏行', ''].join('\n'));
  assert.equal(bad, 1);
  assert.equal(entries.length, 1);
  assert.equal(normalizeStage(entries[0].stage), 'candidate');
});

test('台账：同 id 后写的覆盖先写的，大小写不敏感', () => {
  const {entries} = parseLedger(
    [
      '{"id":"b001","stage":"candidate","day":"2026-11-01"}',
      '{"id":"B001","stage":"trial","day":"2026-11-05"}',
      '{"id":"B002","stage":"exit","source":"portfolio","day":"2026-11-06"}',
      '{"id":"B003","stage":"exit","day":"2026-11-06"}',
    ].join('\n'),
  );
  const latest = latestByProduct(entries);
  assert.equal(latest.get('B001').stage, 'trial');
  assert.equal(latest.size, 3);
  assert.deepEqual(
    activeProducts(entries)
      .map((e) => e.id)
      .sort(),
    ['B001', 'B003'],
    '只有组合视图判的清退才算砍；选品轮写的旧 exit 不把品永久踢出组合',
  );
  assert.equal(stageCounts(entries).exit, 2);
  assert.equal(stageCounts(entries).trial, 1);
});

test('台账：读写往返不丢字段', () => {
  const file = 'out/test-ledger/lifecycle-test.jsonl';
  assert.equal(appendLedger(file, [{id: 'B9', stage: 'watch', action: {kind: 'watch', reason: '缺数据'}}]), 1);
  const back = readLedger(file);
  assert.equal(back.entries.at(-1).id, 'B9');
  assert.equal(normalizeStage(back.entries.at(-1).stage), 'watch');
});

test('日期：加天数跨月、反方向为负', () => {
  assert.equal(addDays('2026-11-30', 30), '2026-12-30');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-11-01', '2026-11-30'), 29);
  assert.equal(daysBetween('2026-11-30', '2026-11-01'), -29);
  assert.equal(validUntil(TODAY, 30), '2026-12-30');
  assert.equal(validUntil(TODAY, null), null, '没有保质期就不编一个');
});

test('信号：只认七个指标，认不出的键丢掉并记 missing', () => {
  const {values, missing} = normalizeSignals({daysWithoutSale: 3, adSharePct: '12.5', invented: 99, star: Number.NaN});
  assert.equal(values.daysWithoutSale, 3);
  assert.equal(values.adSharePct, 12.5);
  assert.equal('invented' in values, false);
  assert.ok(missing.includes('star'));
});

test('规则比较：阈值方向正确，缺值算未判', () => {
  assert.equal(ruleHit({metric: 'returnRatePct', op: '>', threshold: 15}, {returnRatePct: 16}).hit, true);
  assert.equal(ruleHit({metric: 'returnRatePct', op: '>', threshold: 15}, {returnRatePct: 15}).hit, false);
  assert.equal(ruleHit({metric: 'daysWithoutSale', op: '>=', threshold: 14}, {daysWithoutSale: 14}).hit, true);
  const unknown = ruleHit({metric: 'star', op: '<', threshold: 4}, {});
  assert.equal(unknown.known, false);
  assert.equal(unknown.hit, false, '没数据不能当命中');
  const range = ruleHit({metric: 'star', op: '>', threshold: {min: 4, max: 4.3}}, {star: 4.6});
  assert.equal(range.hit, true, '区间外的也要命中');
});

test('规则表：逐条给出结果，缺数据的进 missing', () => {
  const r = evaluateRules(RULES.EXIT_RULES, {daysWithoutSale: 20});
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].id, 'no-sale');
  assert.deepEqual(r.missing, ['return-high', 'star-watch']);
});

test('动作：台账里没有的品是候选，动作只能是上新', () => {
  const p = planAction({signals: {daysWithoutSale: 100}, rules: RULES, today: TODAY});
  assert.equal(p.stage, 'candidate');
  assert.equal(p.action.kind, 'new');
  assert.equal(p.validUntil, '2026-12-30');
});

test('动作：命中清退线就砍，理由写规则名', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'trial'},
    signals: {daysWithoutSale: 20, returnRatePct: 8},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(p.stage, 'exit');
  assert.equal(p.action.kind, 'cut');
  assert.match(p.action.reason, /14 天无出单/);
});

test('动作：退出线缺数据时只观察，绝不砍', () => {
  const p = planAction({entry: {id: 'B1', stage: 'trial'}, signals: {returnRatePct: 5}, rules: RULES, today: TODAY});
  assert.equal(p.stage, 'watch');
  assert.equal(p.action.kind, 'watch');
  assert.match(p.action.reason, /缺数据/);
});

test('动作：清退优先于加注——两条都命中时砍', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'trial'},
    signals: {daysWithoutSale: 30, returnRatePct: 8, salesDropPct: 5},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(p.stage, 'exit');
  assert.equal(p.action.kind, 'cut');
});

test('动作：还在候选的品，本轮结论就是上新；库存数据不拦候选', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'candidate'},
    signals: {star: 4.5, returnRatePct: 8, daysWithoutSale: 2},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(p.stage, 'candidate');
  assert.equal(p.action.kind, 'new');
  assert.equal(p.action.reason.includes('库存'), false);
});

test('动作：命中"观察"级规则只观察，不砍', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'trial'},
    signals: {daysWithoutSale: 2, returnRatePct: 8, star: 4.2, salesDropPct: -2},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(p.stage, 'watch', '评分 4.2 低于 4.3 是观察线');
  assert.equal(p.action.kind, 'watch');
  assert.match(p.action.reason, /评分/);
});

test('退出线只写"现在判得了"的规则，没数据的不冒充这个品的退出线', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'trial'},
    signals: {daysWithoutSale: 2, returnRatePct: 8, star: 4.5},
    rules: RULES,
    today: TODAY,
  });
  assert.deepEqual(p.exitRules.map((r) => r.id).sort(), ['no-sale', 'return-high', 'star-watch']);
  assert.equal(
    p.exitRules.every((r) => r.known),
    true,
  );
});

test('动作：加注线全满足才加注，只满足一半维持现状', () => {
  const go = planAction({
    entry: {id: 'B1', stage: 'trial'},
    signals: {daysWithoutSale: 3, returnRatePct: 8, salesDropPct: -5},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(go.stage, 'scale');
  assert.equal(go.action.kind, 'scale');
  const hold = planAction({
    entry: {id: 'B2', stage: 'trial'},
    signals: {daysWithoutSale: 3, returnRatePct: 8, salesDropPct: -40},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(hold.stage, 'trial');
  assert.equal(hold.action.kind, 'hold');
});

test('动作：合规命中直接清退', () => {
  const p = planAction({
    entry: {id: 'B1', stage: 'scale'},
    signals: {complianceFlag: true},
    rules: RULES,
    today: TODAY,
  });
  assert.equal(p.stage, 'exit');
  assert.match(p.action.reason, /合规/);
});

test('分层：从高到低匹配，缺条件不算达标，兜底层只接没匹配上的', () => {
  assert.equal(
    layerFor({daysListed: 120, monthlyUnits: 400, monthlyProfitUsd: 800, returnRatePct: 5}, RULES).id,
    'core',
  );
  assert.equal(layerFor({daysListed: 45, monthlyUnits: 150, returnRatePct: 12}, RULES).id, 'secondary');
  assert.equal(layerFor({daysListed: 45, monthlyUnits: 150}, RULES).id, 'test', '退货率没数据不能判高层，落兜底测试层');
  assert.equal(
    layerFor({daysListed: 120, monthlyUnits: 400, monthlyProfitUsd: 800, returnRatePct: 30}, RULES).id,
    'test',
    '退货率超线不能判核心，落兜底',
  );
  assert.equal(
    layerFor({}, {LAYERS: [{id: 'secondary', enter: {minMonthlyUnits: 100}}]}),
    null,
    '没有兜底层就保持未判，不硬塞',
  );
});

test('组合视图：跳过已清退，其余按台账最新状态算动作与复核日', () => {
  const {entries} = parseLedger(
    [
      '{"id":"B1","stage":"trial","title":"淋浴架","day":"2026-11-20"}',
      '{"id":"B2","stage":"exit","title":"已砍","day":"2026-11-20"}',
      '{"id":"B3","stage":"scale","title":"杯垫","day":"2026-11-20"}',
    ].join('\n'),
  );
  const out = portfolioActions({
    entries,
    rules: RULES,
    today: TODAY,
    signalsById: {
      B1: {daysWithoutSale: 20, returnRatePct: 8},
      B3: {
        daysWithoutSale: 3,
        returnRatePct: 8,
        salesDropPct: -2,
        daysListed: 120,
        monthlyUnits: 400,
        monthlyProfitUsd: 800,
      },
    },
  });
  assert.deepEqual(
    out.map((x) => x.id),
    ['B1', 'B3'],
  );
  assert.equal(out[0].stage, 'exit');
  assert.equal(out[1].stage, 'scale');
  assert.equal(out[1].nextReview, '2026-12-30', '核心层 30 天复核');
});
