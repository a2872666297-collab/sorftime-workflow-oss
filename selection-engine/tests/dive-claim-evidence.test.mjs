// dive-claim-evidence.test.mjs — 2026-12-16 补的三道防呆：
//   ① 多子体 ASIN 的月销不能当单 SKU 销量；② 标题/属性件数、材质冲突要亮出来；
//   ③ 评论原文 Both 的件数/材质线索进档案，不让“手工改了 --items 却继续套 2 件装 FBA”蒙混。
// 全离线：假 MCP 只回本次需要的数据，不花积分。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fromProductVariations,
  hasVariantProperty,
  packCountsFromText,
  skuSalesAttributionGuard,
  verifiedChildSalesTrend,
} from './_dive-claim-evidence-helpers.mjs';

test('packCountsFromText 认数字/英文数词/variant 的 4 PCS，不把 2 件装评论混成同一数量', () => {
  assert.deepEqual(packCountsFromText('URIZZD ... 4 Pack (Black-Black)'), [4]);
  assert.deepEqual(packCountsFromText('Color=Brown-Black-4 PCS'), [4]);
  assert.deepEqual(packCountsFromText('I got the set of 4'), [4]);
  assert.deepEqual(packCountsFromText('The four pack is a great deal!'), [4]);
  assert.deepEqual(packCountsFromText('a set of 2'), [2]);
});

test('fromProductVariations 现读 sales_volume：-1=超过7天没更新→null，0是销量0、正数保留', () => {
  const v = fromProductVariations(
    {
      data: [
        {
          asin: 'A',
          property: 'Color:Black-4 PCS',
          sales_volume: -1,
          sales_amount_date: '-1',
          item_index: 1,
          item_total: 2,
        },
        {
          asin: 'B',
          property: 'Color:White',
          sales_volume: 50,
          sales_amount_date: '48小时内',
          item_index: 2,
          item_total: 2,
        },
      ],
    },
    {asin: 'A'},
  );
  assert.equal(v.count, 2);
  assert.equal(v.variants[0].salesVolume, null, '-1 是超过 7 天没更新，不是销量 0');
  assert.equal(v.variants[0].salesVolumeDate, '-1');
  assert.equal(v.variants[1].salesVolume, 50);
  assert.equal(v.variants[1].salesVolumeDate, '48小时内');
  const zero = fromProductVariations(
    {data: [{asin: 'Z', sales_volume: 0, sales_amount_date: '24小时内'}]},
    {asin: 'Z'},
  );
  assert.equal(zero.variants[0].salesVolume, 0, '0 是销量 0，不能归一成 null');
});

test('skuSalesAttributionGuard：多子体+目标子体缺销量=blocked；单子体才可用 ASIN 月销', () => {
  const variants = fromProductVariations(
    {
      data: [
        {
          asin: 'B0TEST0001',
          property: 'Color:Black-4 PCS',
          sales_volume: -1,
          sales_amount_date: '-1',
          item_index: 1,
          item_total: 2,
        },
        {
          asin: 'B0OTHER001',
          property: 'Color:White',
          sales_volume: 500,
          sales_amount_date: '48小时内',
          item_index: 2,
          item_total: 2,
        },
      ],
    },
    {asin: 'B0TEST0001'},
  );
  const blocked = skuSalesAttributionGuard({
    asin: 'B0TEST0001',
    product: {variationCount: 2},
    variants,
    reportedMonthlySales: 328.3,
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason, /父体|变体/);
  assert.match(
    blocked.reason,
    /没拿到这个子体 ASIN 的有效 variation_sales_trend 月销（未取到、ASIN 对不上或空月点）/,
    '有规格属性但趋势未通过时，reason 要照实写未取到/对不上/空月点',
  );
  assert.equal(blocked.targetSalesVolume, null);
  assert.deepEqual(
    blocked.knownChildSales.map((x) => x.asin),
    ['B0OTHER001'],
  );
  const solo = skuSalesAttributionGuard({
    asin: 'SOLO',
    product: {variationCount: 1},
    variants: {count: 0, variants: []},
    reportedMonthlySales: 100,
  });
  assert.equal(solo.blocked, false);
});

test('skuSalesAttributionGuard：本子体 ASIN 的 variation_sales_trend 有月点时，不再被当父体聚合量 blocked', () => {
  const variants = fromProductVariations(
    {
      data: [
        {asin: 'B0TEST0001', property: 'Color:Black', sales_volume: -1, sales_amount_date: '-1', item_total: 2},
        {asin: 'B0OTHER001', property: 'Color:White', sales_volume: -1, sales_amount_date: '-1', item_total: 2},
      ],
    },
    {asin: 'B0TEST0001'},
  );
  const base = {
    asin: 'B0TEST0001',
    product: {variationCount: 2},
    variants,
    reportedMonthlySales: 100,
  };
  const trend = {asin: 'B0TEST0001', points: [{period: '2026-11', sales: 0}]};
  const ok = skuSalesAttributionGuard({...base, childSalesTrend: trend});
  assert.equal(ok.blocked, false, '子体月销可以从 variation_sales_trend 来，0 也是有效月销');
  assert.equal(ok.attribution, 'variation_sales_trend');
  assert.equal(ok.childSalesTrend.latest.sales, 0);
  const wrongAsin = skuSalesAttributionGuard({
    ...base,
    childSalesTrend: {...trend, asin: 'B0OTHER001'},
  });
  assert.equal(wrongAsin.blocked, true, '别的 ASIN 的趋势不能拿来给本子体月销背书');
  const empty = skuSalesAttributionGuard({...base, childSalesTrend: {asin: 'B0TEST0001', points: []}});
  assert.equal(empty.blocked, true, '没有月点就没有子体月销可算');
  const dirty = skuSalesAttributionGuard({
    ...base,
    childSalesTrend: {
      asin: 'B0TEST0001',
      points: [
        {period: '2026-10', sales: null},
        {period: '2026-10', sales: ''},
        {period: '2026-11', sales: false},
      ],
      latest: {period: '2026-11', sales: 999},
    },
  });
  assert.equal(dirty.blocked, true, 'null/空串/false 不能强转成销量 0 放行');
  const sanitized = skuSalesAttributionGuard({
    ...base,
    childSalesTrend: {
      asin: 'B0TEST0001',
      points: [{period: '2026-10', sales: 0}],
      latest: {period: '2026-11', sales: -999},
    },
  });
  assert.equal(sanitized.blocked, false);
  assert.equal(sanitized.childSalesTrend.latest.sales, 0, 'latest 只能取同一批已校验月点');
});

test('skuSalesAttributionGuard：父体 ASIN 或不在变体表里的目标不能用子体趋势放行', () => {
  const variants = fromProductVariations(
    {
      data: [
        {asin: 'B0CHILD0001', property: 'Color:Black', sales_volume: -1, item_total: 2},
        {asin: 'B0CHILD0002', property: 'Color:White', sales_volume: -1, item_total: 2},
      ],
    },
    {asin: 'B0CHILD0001'},
  );
  const trend = {asin: 'B0PARENT001', points: [{period: '2026-11', sales: 200}]};
  const parent = skuSalesAttributionGuard({
    asin: 'B0PARENT001',
    product: {variationCount: 2, parentId: 'B0PARENT001'},
    variants,
    reportedMonthlySales: 200,
    childSalesTrend: trend,
  });
  assert.equal(parent.blocked, true, '父体 ASIN 不是具体子体，不能按 variation_sales_trend 放行');
  const missingTarget = skuSalesAttributionGuard({
    asin: 'B0NOTINTABLE',
    product: {variationCount: 2},
    variants,
    reportedMonthlySales: 200,
    childSalesTrend: {...trend, asin: 'B0NOTINTABLE'},
  });
  assert.equal(missingTarget.blocked, true, '目标不在变体表里，不能证明它是具体子体');
  assert.match(
    parent.reason,
    /该 ASIN 是这一族的父体 ASIN（parentId 就是它自己），不是具体子体/,
    '父体自己（parentId === asin）走父体分支',
  );
  assert.match(parent.reason, /即便是这个 ASIN 自己的 variation_sales_trend 月销也不采用/);
  assert.doesNotMatch(parent.reason, /没拿到这个子体 ASIN 的有效 variation_sales_trend 月销/);
  assert.match(missingTarget.reason, /不在变体表里/);
  assert.match(missingTarget.reason, /没有采用这个 ASIN 的 variation_sales_trend 月销/);
  assert.match(missingTarget.reason, /（目标 ASIN 无快照）/);
});

test('skuSalesAttributionGuard：父体 ASIN 在变体表里且带非空 Property 时，reason 走父体分支（第四分支）', () => {
  const variants = fromProductVariations(
    {
      data: [
        {asin: 'B0PARENT000', property: 'Color:Black', item_total: 2},
        {asin: 'B0CHILD0001', property: 'Color:White', item_total: 2},
      ],
    },
    {asin: 'B0PARENT000'},
  );
  const blocked = skuSalesAttributionGuard({
    asin: 'B0PARENT000',
    product: {variationCount: 2, parentId: 'B0PARENT000'},
    variants,
    reportedMonthlySales: 500,
    childSalesTrend: {asin: 'B0PARENT000', points: [{period: '2026-11', sales: 500}]},
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason, /该 ASIN 是这一族的父体 ASIN（parentId 就是它自己），不是具体子体/);
  assert.match(blocked.reason, /即便是这个 ASIN 自己的 variation_sales_trend 月销也不采用/);
  assert.doesNotMatch(
    blocked.reason,
    /没拿到这个子体 ASIN 的有效 variation_sales_trend 月销/,
    '父体 ASIN 不是“趋势没拿到”，是它本身不是具体子体',
  );
  assert.doesNotMatch(blocked.reason, /没有可用的规格属性/);
  assert.match(blocked.reason, /（该 ASIN 无快照\/缺）/, '父体分支的快照句不能说成“本子体”');
  assert.doesNotMatch(blocked.reason, /本子体为 -1\/缺/);

  const blankAsin = skuSalesAttributionGuard({
    asin: '',
    product: {variationCount: 2, parentId: ''},
    variants,
    reportedMonthlySales: 500,
  });
  assert.equal(blankAsin.blocked, true);
  assert.doesNotMatch(
    blankAsin.reason,
    /父体 ASIN（parentId 就是它自己）/,
    '空 ASIN 不能被说成父体自己（id 为空不能和空 parentId 判等）',
  );
  assert.match(blankAsin.reason, /目标 ASIN 不在变体表里/);
});

test('skuSalesAttributionGuard：目标行 Property 为空/占位时 blocked reason 写清“没有可用的规格属性、按父体/非具体子体处理”', () => {
  for (const property of ['', '   ', '[]', '0']) {
    const variants = fromProductVariations(
      {
        data: [
          {asin: 'B0PARENT000', property, item_total: 2},
          {asin: 'B0CHILD0001', property: 'Color:Black', item_total: 2},
        ],
      },
      {asin: 'B0PARENT000'},
    );
    const blocked = skuSalesAttributionGuard({
      asin: 'B0PARENT000',
      product: {variationCount: 2},
      variants,
      reportedMonthlySales: 500,
      childSalesTrend: {asin: 'B0PARENT000', points: [{period: '2026-11', sales: 500}]},
    });
    assert.equal(blocked.blocked, true, `Property ${JSON.stringify(property)} 应 blocked`);
    assert.match(
      blocked.reason,
      /没有可用的规格属性（Property 为空或占位文本）/,
      'reason 要写明目标行没有可用规格属性',
    );
    assert.match(blocked.reason, /按父体\/非具体子体处理/);
    assert.match(blocked.reason, /没有采用这个 ASIN 的 variation_sales_trend 月销/);
    assert.doesNotMatch(
      blocked.reason,
      /没拿到这个子体 ASIN 的有效 variation_sales_trend 月销/,
      '空 Property 不是“没拿到趋势”，是目标行本身不是具体子体',
    );
  }
});

test('verifiedChildSalesTrend：共享校验器要求目标行带非空 Property（父体/无规格行不放行）', () => {
  const mixed = fromProductVariations(
    {
      data: [
        {asin: 'B0PARENT000', property: '', sales_volume: -1, item_total: 2},
        {asin: 'B0CHILD0001', property: 'Color:Black', sales_volume: -1, item_total: 2},
      ],
    },
    {asin: 'B0PARENT000'},
  );
  const trend = (asin) => ({asin, points: [{period: '2026-11', sales: 500}]});
  assert.equal(
    verifiedChildSalesTrend({
      asin: 'B0PARENT000',
      product: {variationCount: 2},
      variants: mixed,
      childSalesTrend: trend('B0PARENT000'),
    }),
    null,
    '父体空 Property 行即使被列进变体表、趋势 ASIN 对得上也不能放行',
  );
  const guard = skuSalesAttributionGuard({
    asin: 'B0PARENT000',
    product: {variationCount: 2},
    variants: mixed,
    reportedMonthlySales: 500,
    childSalesTrend: trend('B0PARENT000'),
  });
  assert.equal(guard.blocked, true);
  const blank = fromProductVariations(
    {
      data: [
        {asin: 'B0BLANK001', property: '   ', item_total: 2},
        {asin: 'B0CHILD0002', property: 'Size:L', item_total: 2},
      ],
    },
    {asin: 'B0BLANK001'},
  );
  assert.equal(
    verifiedChildSalesTrend({
      asin: 'B0BLANK001',
      product: {variationCount: 2},
      variants: blank,
      childSalesTrend: trend('B0BLANK001'),
    }),
    null,
    '纯空白 Property 同样不算规格属性',
  );
  const childOk = verifiedChildSalesTrend({
    asin: 'B0CHILD0001',
    product: {variationCount: 2},
    variants: mixed,
    childSalesTrend: trend('B0CHILD0001'),
  });
  assert.ok(childOk, '带规格属性的具体子体照旧通过');
  assert.equal(childOk.latest.sales, 500);
});

test('dive 的 product.parentId 来自 product_detail.parent_asin（父体确认在 dive 路径同样可用）', async () => {
  const {productFromDetail} = await import('../programs/select/adapters/amazon.mjs');
  const p = productFromDetail({
    data: {asin: 'B0CHILD0001', parent_asin: 'B0PARENT000', title: 'x', variation_count: 2, price: 25},
  });
  assert.equal(p.parentId, 'B0PARENT000');
  assert.equal(p.variationCount, 2);
});

test('hasVariantProperty：空容器/零值/占位文本判空，真规格照旧算有属性；共享校验器同步拒绝', () => {
  for (const p of [
    '',
    '   ',
    '[]',
    '  []  ',
    '[ ]',
    '{}',
    '{ }',
    '0',
    '0.0',
    '0.00',
    '0.',
    '.0',
    '.00',
    '0.e0',
    '00',
    '-0',
    '+0',
    '-.0',
    '+.0',
    '0e0',
    '0E0',
    '0e+0',
    '0e-0',
    '0.0e5',
    '0.0E+5',
    '.0e3',
    '.0E9',
    '00e00',
    ' 0. ',
    ' +0e0 ',
    'null',
    'NULL',
    'undefined',
    'None',
    'n/a',
    'N/A',
    'na',
    'nan',
    'true',
    'TRUE',
    'false',
    'False',
    '-',
    '--',
  ]) {
    assert.equal(hasVariantProperty({property: p}), false, `Property ${JSON.stringify(p)} 应按空属性处理`);
  }
  for (const p of [null, undefined, false, [], {}, '   \t\n']) {
    assert.equal(hasVariantProperty({property: p}), false, `Property ${JSON.stringify(p)} 应按空属性处理`);
  }
  assert.equal(hasVariantProperty({property: 0}), false, '数字 0 也算空属性');
  assert.equal(hasVariantProperty({property: true}), false, '布尔 true 不是规格文本');
  assert.equal(hasVariantProperty({}), false, '缺 property 字段算空属性');
  for (const p of [
    'Color:Black',
    'Size:L',
    'NumberOfItems:50',
    'Color:Black-4 PCS',
    'Color:0',
    'Size:10',
    'Color:[]',
    '0.1',
    '.5',
    '0.01',
    '0.5',
    '0.0001',
    '1e0',
    '1e-5',
    '10',
    '0001',
    '{"a":1}',
  ]) {
    assert.equal(hasVariantProperty({property: p}), true, `Property ${p} 是规格属性/非零值，不能误判为空`);
  }
  assert.equal(hasVariantProperty({property: 50}), true, '正数规格值不算空');

  const variantsWithPlaceholder = fromProductVariations(
    {
      data: [
        {asin: 'B0BRACKET01', property: '[]', item_total: 2},
        {asin: 'B0ZERO0001', property: '0', item_total: 2},
        {asin: 'B0DOTZERO1', property: '.0', item_total: 2},
        {asin: 'B0EXPZERO1', property: '0e0', item_total: 2},
        {asin: 'B0CHILD0009', property: 'Color:White', item_total: 2},
      ],
    },
    {asin: 'B0BRACKET01'},
  );
  const trend = (asin) => ({asin, points: [{period: '2026-11', sales: 500}]});
  for (const asin of ['B0BRACKET01', 'B0ZERO0001', 'B0DOTZERO1', 'B0EXPZERO1']) {
    assert.equal(
      verifiedChildSalesTrend({
        asin,
        product: {variationCount: 2},
        variants: variantsWithPlaceholder,
        childSalesTrend: trend(asin),
      }),
      null,
      `Property 是占位文本的行（${asin}）不能当具体子体放行`,
    );
    assert.equal(
      skuSalesAttributionGuard({
        asin,
        product: {variationCount: 2},
        variants: variantsWithPlaceholder,
        reportedMonthlySales: 500,
        childSalesTrend: trend(asin),
      }).blocked,
      true,
    );
  }
  const ok = verifiedChildSalesTrend({
    asin: 'B0CHILD0009',
    product: {variationCount: 2},
    variants: variantsWithPlaceholder,
    childSalesTrend: trend('B0CHILD0009'),
  });
  assert.ok(ok, '带真规格属性的子体照旧通过');
});
