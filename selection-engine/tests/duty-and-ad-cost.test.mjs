// tests/duty-and-ad-cost.test.mjs — 运动器材税号；深挖算账里的"每单广告费 / 扣广告后"（不花积分）
//
// 2026-12-02 用户问："我们的工作流查不到关税和广告吗"。当时：
//   关税——程序只登记过收纳篮、包袋两个税号，运动弹力带（9506.91.00）没登记，给了税号也算不出；
//   广告——深挖档案里"每单广告费"写死 null，而主词的点击价与转化率其实早取到了；
//   另外 netProfitAfterAd 在广告费为 null 时等于毛利（24.73 − null = 24.73），看起来像"扣过广告"。
import test from 'node:test';
import assert from 'node:assert/strict';
import {dutyLayersUS, suggestHtsFor} from '../economics/duty-us.mjs';
import {buildDossier, renderDossierMarkdown} from '../economics/cost-stack.mjs';

test('关税：运动弹力带 9506.91.00 = 4.6% 基础 + 7.5% 301 List 4A + 12.5% 对华附加 = 24.6%（2026-12-02 官方核实）', () => {
  for (const hts of ['9506.91.00', '9506.91.00.30', '9506910030', '9506 91 00']) {
    const r = dutyLayersUS({hts, origin: 'CN', date: '2026-12-02'});
    assert.equal(r.ok, true, hts);
    assert.equal(r.totalPct, 24.6, hts);
    assert.deepEqual(
      r.layers.map((l) => l.ratePct),
      [4.6, 7.5, 12.5],
      hts,
    );
    assert.equal(r.missing.length, 0, hts);
  }
  // 生效日之前不加 12.5%
  assert.equal(dutyLayersUS({hts: '9506.91.00', origin: 'CN', date: '2026-07-23'}).totalPct, 12.1);
  // 没登记的税号照旧返回 null，不按 0 算
  assert.equal(dutyLayersUS({hts: '1234.56.78'}).totalPct, null);
});

test('关税：按名称给归类候选——弹力带标题能给出 9506.91.00，且写明只是候选', () => {
  const r = suggestHtsFor({title: 'Battle Bunker Pull Up Assistance Bands, Heavy Duty Resistance Bands, 3 Pack'});
  assert.deepEqual(
    r.candidates.map((c) => c.hts),
    ['9506.91.00'],
  );
  assert.equal(r.candidates[0].confidence, 'candidate');
  assert.match(r.note, /不是归类结论/);
  assert.equal(
    suggestHtsFor({title: 'Quilted Storage Basket'}).candidates.some((c) => c.hts === '9506.91.00'),
    false,
    '收纳篮不会被误配到运动器材',
  );
});

const product = {id: 'B0F3V5BCQS', title: 'Pull Up Assistance Bands 3 Pack', price: 39, currency: 'USD'};
const lines = {
  goods: {usd: 0.5, source: 'mcp', basis: '1688 报价'},
  freight: {usd: 1.82, source: 'config', basis: '海运'},
  referral: {pct: 15, source: 'detail', basis: 'platformFee'},
  fulfillment: {usd: 6.1, source: 'official', basis: 'FBA'},
};
const adBasis =
  '主词「resistance bands for working out」建议点击价 $1.3 ÷ 购买转化率 15.49%（90 天口径）；假设每一单都靠广告带来，自然单不花这笔钱';

test('没算出广告费：待核里挂着"广告费未提供"，"扣广告后"是空，不能拿毛利顶替', () => {
  const d = buildDossier({product, lines});
  assert.equal(d.totals.grossProfit, 24.73);
  assert.equal(d.totals.netProfitAfterAd, null, '以前这里是 24.73（null 被当成 0）');
  assert.ok(d.unknowns.includes('广告费（每单）未提供'));
  const md = renderDossierMarkdown(d);
  assert.doesNotMatch(md, /扣广告后/);
});

test('算了广告费：不进"合计/毛利"，单列"扣广告后一件剩多少"，待核里不再挂它', () => {
  const d = buildDossier({
    product,
    lines: {...lines, duty: {usd: 0, source: 'official', basis: '测试夹具：本项只测广告费'}},
    ads: {adCostPerOrderUsd: 8.39, basis: adBasis},
  });
  assert.equal(d.totals.totalCost, 14.27, '广告费不进合计');
  assert.equal(d.totals.grossProfit, 24.73);
  assert.equal(d.totals.netProfitAfterAd, 16.34);
  assert.equal(d.unknowns.includes('广告费（每单）未提供'), false);
  const md = renderDossierMarkdown(d);
  assert.match(
    md,
    /\*\*扣广告后一件剩 \$16\.34\*\*（占售价 41\.9%）= 毛利 \$24\.73 − 每单广告费 \$8\.39（占售价 21\.5%）/,
  );
  assert.match(md, /广告费怎么算的：主词「resistance bands for working out」建议点击价 \$1\.3/);
  assert.match(md, /退货预提没进这张表/);
});

test('调用方自己把广告费放进成本行（lines.ad）：照旧进合计，"扣广告后"等于毛利本身', () => {
  const d = buildDossier({
    product,
    lines: {
      ...lines,
      duty: {usd: 0, source: 'official', basis: '测试夹具：本项只测广告费'},
      ad: {usd: 8, source: 'manual', basis: '手工'},
    },
    ads: {adCostPerOrderUsd: 8, basis: '手工'},
  });
  assert.equal(d.totals.totalCost, 22.27);
  assert.equal(d.totals.grossProfit, 16.73);
  assert.equal(d.totals.netProfitAfterAd, 16.73, '毛利已扣过广告，不再减一次');
  assert.equal(d.unknowns.includes('广告费（每单）未提供'), false);
  assert.doesNotMatch(renderDossierMarkdown(d), /扣广告后一件剩/);
});
