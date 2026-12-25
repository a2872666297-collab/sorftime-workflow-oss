// tests/reference.test.mjs — 参考物清单：按打法给"照什么做"，没取到的必须写没取
//
// 起因（2026-12-02）：报告一直在给"候选池排序"，那是分析师的交付物。
// 运营要的是"按我这个打法，该照着什么做"——铺货照链接形态，精品照标杆链接。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildReferences, renderReferences, strategyOfPreset, formStats} from '../programs/select/reference.mjs';

const report = {
  meta: {preset: 'selection-white-label'},
  picklist: [
    {verdict: '可做', price: 16.99, salesMonthly: 222, reviewCount: 38, ageMonths: 39.2},
    {verdict: '擦线', price: 24.5, salesMonthly: 150, reviewCount: 90, ageMonths: 8},
    {verdict: '不做', price: 99, salesMonthly: 2, reviewCount: 900, ageMonths: 60},
  ],
  markets: [
    {
      name: 'Coasters',
      status: '候选',
      headroom: {sharePct: 19},
      sellerProfile: {chinaSellerShare: 70, amazonShare: 0, top3BrandShare: 24.3},
    },
  ],
  blacklisted: [{name: 'Power Strips'}],
};

test('预设 → 打法：铺货预设认成铺货', () => {
  assert.equal(strategyOfPreset('selection-white-label'), 'puhuo');
  assert.equal(strategyOfPreset('selection-brand'), 'jingpin');
  assert.equal(strategyOfPreset('没听过'), 'puhuo');
});

test('形态统计是纯统计，不在这一层筛判定（筛选交给调用方）', () => {
  assert.equal(formStats(report.picklist).n, 3);
  assert.equal(formStats([]).n, 0);
});

test('有可做/擦线时，形态只按它们算，不把"不做"混进参考', () => {
  const r = buildReferences(report);
  const form = r.blocks.find((b) => b.key === 'form');
  const price = form.items.find((i) => i.label === '价位');
  assert.match(price.value, /16\.99/);
  assert.equal(price.value.includes('99.00'), false, '"不做"的那条 $99 不许混进来');
});

test('铺货给四块参考物：形态 / 对手 / 词 / 不能碰', () => {
  const r = buildReferences(report);
  assert.equal(r.strategy, 'puhuo');
  assert.deepEqual(
    r.blocks.map((b) => b.key),
    ['form', 'rivals', 'words', 'avoid'],
  );
});

test('每一条都写清"照什么 + 拿到什么数 + 怎么读"', () => {
  const md = renderReferences(buildReferences(report), {strategyName: '铺货'}).join('\n');
  assert.match(md, /参考物清单（打法：铺货）/);
  assert.match(md, /照着做的链接形态/);
  assert.match(md, /怎么读|｜/);
});

test('没取到的数据写"没取到"，不编数字', () => {
  const thin = {meta: {preset: 'selection-white-label'}, picklist: [], markets: [], blacklisted: []};
  const md = renderReferences(buildReferences(thin)).join('\n');
  assert.match(md, /没取到|没有过筛/);
});

test('精品打法看标杆，不看铺货那套形态', () => {
  const r = buildReferences({...report, meta: {preset: 'selection-brand'}});
  assert.equal(r.strategy, 'jingpin');
  assert.equal(r.blocks[0].key, 'benchmark');
});
