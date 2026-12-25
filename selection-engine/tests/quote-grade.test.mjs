// tests/quote-grade.test.mjs — 1688 报价 A/B/C/D 分级（离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteGradeOf, QUOTE_GRADE_LABELS} from '../economics/quote-grade.mjs';

test('A=详情价+同类判断+库存有货；B=库存未核/参考挂牌价；C=低价或规格不符；D=无价', () => {
  const a = quoteGradeOf(
    {
      unitPriceCny: 30,
      tierCount: 2,
      detailPriceCny: 30,
      stockCount: 100,
      matchReason: '木质书本杯垫，匹配',
      priceBasis: 'own-offer',
    },
    {retailUnitCny: 234},
  );
  assert.equal(a.grade, 'A');
  assert.match(a.label, /同款实价/);

  const b1 = quoteGradeOf(
    {
      unitPriceCny: 30,
      tierCount: 2,
      detailPriceCny: 30,
      stockCount: null,
      matchReason: '木质书本杯垫，匹配',
      priceBasis: 'own-offer',
    },
    {retailUnitCny: 234},
  );
  assert.equal(b1.grade, 'B');

  const b2 = quoteGradeOf(
    {unitPriceCny: 37, priceBasis: 'similar-listing', matchReason: 'B 级相似商品挂牌价', stockCount: null},
    {retailUnitCny: 234},
  );
  assert.equal(b2.grade, 'B');
  assert.match(b2.reasons.join('；'), /过筛同类挂牌价中位/);

  const c1 = quoteGradeOf(
    {unitPriceCny: 1, tierCount: 1, detailPriceCny: 1, stockCount: 100, matchReason: '匹配', priceBasis: 'own-offer'},
    {retailUnitCny: 234, itemsPerPackage: 1},
  );
  assert.equal(c1.grade, 'C');
  assert.match(c1.reasons.join('；'), /2% 以下/);

  const c2 = quoteGradeOf(null, {cDropped: 3});
  assert.equal(c2.grade, 'C');

  const d = quoteGradeOf(null);
  assert.equal(d.grade, 'D');
  assert.match(QUOTE_GRADE_LABELS.D, /没有可用价格/);
});

test('全零占位（F-014）：标 placeholder、D 级原因写“全零占位/unknown”，不是 0 元报价', () => {
  const q = quoteGradeOf({placeholder: true, unitPriceCny: null});
  assert.equal(q.grade, 'D');
  assert.match(q.reasons.join('；'), /全零占位/);
  assert.match(q.reasons.join('；'), /unknown/);
  assert.notEqual(q.grade, 'A');
});

test('accountFromDive：全零占位报价带 placeholder / supplyGaps，不当成找到货源（复核修）', async () => {
  const {accountFromDive} = await import('../programs/blueocean/account.mjs');
  const a = accountFromDive({
    dossier: {},
    supply: {quote: {placeholder: true, placeholderReason: '全零占位', priceBasis: 'own-offer'}},
  });
  assert.equal(a.quote.placeholder, true);
  assert.equal(a.quote.cny, null);
  assert.equal(a.sourceFound, false);
  assert.ok(
    a.supplyGaps.some((x) => /全零占位/.test(x)),
    JSON.stringify(a.supplyGaps),
  );
  const graded = quoteGradeOf({placeholder: true, unitPriceCny: null});
  assert.equal(graded.grade, 'D');
});
