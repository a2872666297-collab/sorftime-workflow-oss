// knowledge-ad-strategy.test.mjs — 广告策略的回归测试（2026-11-27 建）
//
// 被审查的硬要求：
//   1. **先判死局再调参**：红海 + 没评价 + 不让降价，这时调广告是纯烧钱，顺序不能反。
//   2. **观点分歧必须两面都摆**：语料里"多开活动"和"别频繁动"都有真实案例，
//      只写一边就是把个人经验冒充成规则。
//   3. **不承诺效果幅度**：语料能给判断框架，给不了"能提升 X%"。
//   4. 这一层不参与选品否决，只出"怎么打 / 该不该打"。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AD_STRATEGY_VERSION,
  AD_DIAGNOSIS,
  AD_DEBATES,
  adStrategyAudit,
  diagnoseAds,
  renderAdNotes,
} from '../knowledge/ad-strategy.mjs';

test('每条诊断都要齐活：阶段、证据、可执行动作', () => {
  assert.ok(AD_STRATEGY_VERSION);
  const audit = adStrategyAudit();
  assert.deepEqual(audit.problems, [], `数据有问题：${audit.problems.join('；')}`);

  assert.ok(AD_DIAGNOSIS.length >= 5);
  const ids = new Set();
  for (const x of AD_DIAGNOSIS) {
    assert.ok(!ids.has(x.id), `id 重复：${x.id}`);
    ids.add(x.id);
    assert.ok(x.action, `${x.id} 没给动作——诊断不给下一步等于没诊断`);
    assert.ok(x.evidence, `${x.id} 缺证据`);
    assert.ok(['stop', 'diagnose', 'tune'].includes(x.stage));
  }
});

test('死局那条必须在最前面，且证据是那条真实复盘', () => {
  const dead = AD_DIAGNOSIS.find((x) => x.id === 'dead_end');
  assert.ok(dead, '缺"先判死局"这条——这是最有价值的一条');
  assert.equal(dead.stage, 'stop', '它必须是"先停"阶段');
  assert.match(dead.evidence, /红海灯类|公司不让降价/, '证据要保留那条复盘的关键事实');
  assert.doesNotMatch(dead.evidence, /知无不言|\d+★/, '证据里不该再带论坛出处或点赞数');
  assert.match(dead.reading, /放大器/, '要讲清"广告是放大器不是发动机"');
});

test('观点分歧必须两面都写，且给出判断法', () => {
  assert.ok(AD_DEBATES.length >= 2);
  for (const d of AD_DEBATES) {
    assert.ok(d.sideA && d.sideB, `${d.id}: 两面都要写`);
    assert.ok(d.howToDecide, `${d.id}: 要给"什么时候适用哪一边"`);
    assert.notEqual(d.sideA, d.sideB);
  }
  // 这条分歧是最容易被写成单边的
  const more = AD_DEBATES.find((d) => d.id === 'more_campaigns');
  assert.ok(more, '缺"活动多少"这条分歧');
  assert.match(more.howToDecide, /缺量|转化/, '判断法要落到具体条件上');
});

test('不许承诺效果幅度（引用原帖数据不算）', () => {
  const text = JSON.stringify(AD_DIAGNOSIS);
  // 引用原帖的"点击率 0.7%"允许；"提升 30%"这种承诺不允许
  assert.doesNotMatch(text, /(提升|提高|增加|降低|下降)\s*\d{1,3}\s*%/, '不许出现效果承诺幅度');
});

test('诊断：红海+没评价+价格动不了 → 直接劝停', () => {
  const dead = diagnoseAds({cpc: 2.96, purchaseCvr: 4, price: 20, reviewCount: 8, star: 5, canChangePrice: false});
  assert.match(dead.verdict, /别调广告/, '三条同时成立时必须先劝停');
  assert.equal(dead.order[0].id, 'dead_end', '死局排第一');
  assert.ok(dead.reasons.some((r) => /动不了|三条同时成立/.test(r)));

  // 同样条件下如果价格能动，就不算死局
  const movable = diagnoseAds({cpc: 2.96, purchaseCvr: 4, price: 20, reviewCount: 8, star: 5, canChangePrice: true});
  assert.ok(!movable.order.some((x) => x.id === 'dead_end'), '价格能动就不该直接判死');
});

test('诊断：阶段顺序必须是 stop → diagnose → tune', () => {
  const r = diagnoseAds({cpc: 2.96, purchaseCvr: 4, price: 20, reviewCount: 8, star: 5, canChangePrice: false});
  const ranks = r.order.map((x) => ({stop: 0, diagnose: 1, tune: 2})[x.stage]);
  const sorted = [...ranks].sort((a, b) => a - b);
  assert.deepEqual(ranks, sorted, `顺序错了：${r.order.map((x) => `${x.id}(${x.stage})`).join(' → ')}`);
});

test('诊断：每单广告费占售价过半时要指向"查转化"而不是"改出价"', () => {
  const r = diagnoseAds({cpc: 2.0, purchaseCvr: 3, price: 12, reviewCount: 300, star: 4.5});
  const hit = r.order.find((x) => x.id === 'conversion_collapse');
  assert.ok(hit, '每单广告费 $66 占售价 12 的 550%，必须命中转化诊断');
  assert.match(hit.action, /查.*竞对|转化承载力/);
});

test('诊断：空输入与脏输入不许崩', () => {
  assert.doesNotThrow(() => diagnoseAds({}));
  assert.doesNotThrow(() => diagnoseAds());
  assert.doesNotThrow(() => diagnoseAds({cpc: 'x', purchaseCvr: NaN, price: null}));
  const empty = diagnoseAds({});
  assert.ok(empty.order.length > 0, '什么都没给也要给最基础的排查顺序');
  assert.match(empty.note, /不是效果承诺/);
});

test('渲染：不要空行、不要 undefined', () => {
  const r = diagnoseAds({cpc: 2.96, purchaseCvr: 4, price: 20, reviewCount: 8, star: 5, canChangePrice: false});
  const lines = renderAdNotes(r);
  assert.ok(lines.length >= 3);
  assert.ok(lines[0].includes('广告判断'));
  assert.doesNotMatch(lines.join('\n'), /undefined|null/, '渲染结果不许出现 undefined');

  assert.deepEqual(renderAdNotes({}), []);
  assert.doesNotThrow(() => renderAdNotes());
});

test('证据只留经验本体：不再带论坛出处，审计仍声明非实验数据', () => {
  const text = JSON.stringify(AD_DIAGNOSIS);
  assert.doesNotMatch(text, /知无不言|cases\.jsonl/, '出处已移除，不该再出现论坛名或语料路径');
  assert.doesNotThrow(() => adStrategyAudit());
});
