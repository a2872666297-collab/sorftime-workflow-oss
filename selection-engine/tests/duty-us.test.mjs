// duty-us.test.mjs — 关税分层：基础 + 301 + 对华附加，缺税号不算 0。
import test from 'node:test';
import assert from 'node:assert/strict';

import {dutyAmountCny, dutyLayersUS, normalizeHts, suggestHtsFor} from '../economics/duty-us.mjs';

test('布艺收纳篮 6307.90.98：7% + 7.5% + 12.5% = 27%', () => {
  const r = dutyLayersUS({hts: '6307.90.98', origin: 'CN', date: '2026-11-26'});
  assert.equal(r.ok, true);
  assert.equal(r.totalPct, 27);
  assert.deepEqual(
    r.layers.map((l) => l.ratePct),
    [7, 7.5, 12.5],
  );
  assert.equal(r.layers[1].list, undefined);
  assert.match(r.layers[1].label, /List 4A/);
  assert.match(r.layers[2].label, /对华附加/);
});

test('对华 12.5% 2026-07-24 才生效：之前是 14.5%', () => {
  const before = dutyLayersUS({hts: '63079098', date: '2026-07-23'});
  assert.equal(before.totalPct, 14.5);
  const after = dutyLayersUS({hts: '63079098', date: '2026-07-24'});
  assert.equal(after.totalPct, 27);
});

test('10 位税号 6307.90.9891 同样命中 301 List 4A', () => {
  const r = dutyLayersUS({hts: '6307.90.9891', date: '2026-11-26'});
  assert.equal(r.totalPct, 27);
  assert.match(r.layers[1].source, /9903\.88\.15/);
});

test('若归成包袋 4202.92：17.6% + 25% + 12.5% = 55.1%（归类后果差异）', () => {
  const r = dutyLayersUS({hts: '4202.92.98', date: '2026-11-26'});
  assert.equal(r.totalPct, 55.1);
});

test('非中国原产不套 301/对华附加', () => {
  const r = dutyLayersUS({hts: '6307.90.98', origin: 'VN', date: '2026-11-26'});
  assert.equal(r.totalPct, 7);
  assert.equal(r.layers.length, 1);
  assert.ok(r.warnings.some((w) => /301/.test(w)));
});

test('缺税号/未知税号：totalPct null + missing，不能按 0 算', () => {
  const none = dutyLayersUS({});
  assert.equal(none.ok, false);
  assert.equal(none.totalPct, null);
  assert.ok(none.missing.includes('hts'));

  const unknown = dutyLayersUS({hts: '9999.99.99', date: '2026-11-26'});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.totalPct, null);
  assert.ok(unknown.missing.includes('hts-base-rate'));
  assert.ok(unknown.warnings.some((w) => /不能用 0 代替/.test(w)));
});

test('报关行给了确定基础税率时覆盖内置值', () => {
  const r = dutyLayersUS({hts: '6307.90.98', baseRatePct: 6.5, date: '2026-11-26'});
  assert.equal(r.totalPct, 26.5);
  assert.equal(r.layers[0].source, '调用方/报关行');
});

test('名称只给候选税号，不是归类结论', () => {
  const s = suggestHtsFor({title: 'Quilted Fabric Storage Basket with Rope Handles'});
  assert.equal(s.candidates[0].hts, '6307.90.98');
  assert.ok(s.candidates.every((c) => c.confidence === 'candidate'));
  assert.match(s.note, /不是归类结论/);
});

test('关税额与税号归一化', () => {
  assert.equal(normalizeHts('6307.90.98'), '63079098');
  assert.equal(dutyAmountCny({unitPriceCny: 34, duty: {totalPct: 27}}), 9.18);
  assert.equal(dutyAmountCny({unitPriceCny: 34, duty: {totalPct: null}}), null);
});

test('基础税率复合/缺失：totalPct=null，但 knownPct 给出已知层（301+对华），不把缺失当 0', () => {
  const r = dutyLayersUS({
    hts: '8206.00.00',
    origin: 'CN',
    live: {ok: true, checkedAt: '2026-12-11', base: null, section301: {authority: '9903.88.03', ratePct: 25}},
  });
  assert.equal(r.totalPct, null);
  assert.equal(r.knownPct, 37.5);
  assert.ok(r.missing.includes('hts-base-rate'));
});

test('木质/陶瓷餐厨具（F-016）：4419.90.91 = 3.2+7.5+12.5=23.2%；6911.10.80 = 20.8+7.5+12.5=40.8%', () => {
  const wood = dutyLayersUS({hts: '4419.90.91', origin: 'CN', date: '2026-12-18'});
  assert.equal(wood.totalPct, 23.2);
  assert.equal(wood.ok, true);
  const ceramic = dutyLayersUS({hts: '6911.10.80', origin: 'CN', date: '2026-12-18'});
  assert.equal(ceramic.totalPct, 40.8);
  assert.equal(ceramic.ok, true);
  assert.equal(wood.layers.find((l) => l.kind === '301')?.authority, '9903.88.15');
  assert.equal(ceramic.layers.find((l) => l.kind === '301')?.authority, '9903.88.15');
});

test('厨房剪刀 8213.00.90：3% 从价 + 3¢/件从量（按货值折算）+ 12.5% 对华附加，不能只算 3% 或当没找到', () => {
  const r = dutyLayersUS({hts: '8213.00.90', origin: 'CN', date: '2026-12-21', unitValueUsd: 3.58});
  assert.equal(r.ok, true);
  assert.equal(r.totalPct, 16.34);
  assert.equal(r.layers.find((l) => l.kind === 'MFN').ratePct, 3);
  assert.equal(r.layers.find((l) => l.kind === 'specific-duty').specificUsdPerUnit, 0.03);
  assert.equal(r.layers.find((l) => l.kind === 'china-surcharge').ratePct, 12.5);
  assert.equal(
    r.layers.some((l) => l.kind === '301'),
    false,
  );
  assert.match(r.layers.find((l) => l.kind === 'specific-duty').label, /3¢|\$0\.03/);
  const missingValue = dutyLayersUS({hts: '8213.00.90', origin: 'CN', date: '2026-12-21'});
  assert.equal(missingValue.totalPct, null);
  assert.ok(missingValue.missing.includes('hts-specific-duty'));
  assert.match(missingValue.warnings.join('；'), /不能只算从价部分/);
});

test('名称候选：厨房剪刀归 8213.00.90，不归刀具 8211', () => {
  const s = suggestHtsFor({title: 'TONMA Kitchen Scissors All Purpose, Made in Japan, Stainless Steel, TK-2'});
  assert.equal(s.candidates.length, 1);
  assert.equal(s.candidates[0].hts, '8213.00.90');
  assert.match(s.candidates[0].label, /8213/);
});

test('名称候选：木质杯垫给 4419.90.91 而不是陶瓷；材质没写清的杯垫必须提示“先确认材质”', () => {
  const wood = suggestHtsFor({title: '实木书籍造型杯垫餐垫 隔热防滑家用酒杯垫'});
  assert.ok(wood.candidates.some((c) => c.hts === '4419.90.91'));
  assert.ok(!wood.candidates.some((c) => c.hts === '6911.10.80'));
  const vague = suggestHtsFor({title: 'Drink Coasters Set of 4'});
  assert.match(vague.note, /材质未确认/);
  assert.match(vague.note, /不要直接套陶瓷/);
  const ceramic = suggestHtsFor({title: 'Ceramic Coasters Set of 4'});
  assert.ok(ceramic.candidates.some((c) => c.hts === '6911.10.80'));
});

test('排除词不受词序影响：Silicone Dish Mat / Dish Drying Rack / Dish Soap 不提示材质未确认（复核修）', () => {
  for (const title of [
    'Silicone Dish Mat',
    'Silicone Dish Drying Mat for Kitchen Counter',
    'Dish Drying Rack',
    'Dish Soap Dispenser',
  ]) {
    const r = suggestHtsFor({title});
    assert.doesNotMatch(r.note, /材质未确认/, `${title} → ${r.note}`);
  }
  // 真正的餐厨具仍按材质给候选/提示
  assert.match(suggestHtsFor({title: 'Silicone Coaster Set of 6'}).note, /材质未确认/);
  assert.ok(suggestHtsFor({title: 'Wooden Coaster Set'}).candidates.some((c) => c.hts === '4419.90.91'));
});
