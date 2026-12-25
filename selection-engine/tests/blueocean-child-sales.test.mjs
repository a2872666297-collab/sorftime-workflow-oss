// tests/blueocean-child-sales.test.mjs — 蓝海主筛选的多子体月销（离线，不发接口）
//
// 2026-12-17 用户定调：蓝海默认 --max-variations=3；多子体候选先 product_variations 列子体，
// 再用具体子体 ASIN 查 variation_sales_trend（单候选最多 8 个，10 积分/次），
// 取子体里最高月销代表这个候选来判资格和算账；父体 ASIN、对不上的 ASIN、空月点都不放行；
// 全零月点按已知零需求（0）。
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanModuleFamily} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  MAX_CHILD_TREND_LOOKUPS,
  orderChildrenForLookup,
  parentBasisOf,
  selectRepresentativeChild,
  resolveBlueoceanChildSales,
} from '../programs/blueocean/child-sales.mjs';
import {gateProduct, salesBandReason} from '../programs/blueocean/rules.mjs';
import {fromProductVariations} from '../platforms/amazon/product.mjs';
import {isBudgetStopError} from '../platforms/core/budget.mjs';

const variantsOf = (rows) =>
  fromProductVariations(
    {
      data: rows.map((r, i) => ({
        asin: r.asin,
        property: r.property ?? `Color:C${i + 1}`,
        sales_volume: r.sales_volume ?? -1,
        item_index: i + 1,
        item_total: rows.length,
      })),
    },
    {asin: 'B0PARENT000'},
  );

const trend = (asin, salesByPeriod) => ({
  asin,
  points: Object.entries(salesByPeriod).map(([period, sales]) => ({period, sales})),
});

test('isBudgetStopError：调用上限 / 熔断 / 账号额度都算停机，普通接口错误不算', () => {
  const be = new Error('x');
  be.name = 'BudgetExceeded';
  const co = new Error('接口已连续失败 5 次');
  co.name = 'CircuitOpenError';
  const qe = new Error('账号额度用完了');
  qe.name = 'QuotaExceeded';
  assert.equal(isBudgetStopError(be), true);
  assert.equal(isBudgetStopError(co), true, 'CircuitOpenError 继承 BudgetExceeded，但 name 变了，不能漏');
  assert.equal(isBudgetStopError(qe), true, 'mcp / cli 的 QuotaExceeded 是账号额度停机');
  assert.equal(isBudgetStopError(new Error('接口超时')), false);
  assert.equal(isBudgetStopError(null), false);
});

test('父体确认：详情带 parentAsin 时，就算变体表把父体自己也列进来也不查、不放行', () => {
  const variants = variantsOf([
    {asin: 'B0PARENT000', property: ''},
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
  ]);
  const ord = orderChildrenForLookup(variants, {parentAsin: 'B0PARENT000'});
  assert.deepEqual(
    ord.picked.map((x) => x.asin),
    ['B0CHILD01', 'B0CHILD02'],
    '父体 ASIN 不列进要查趋势的子体',
  );
  assert.equal(ord.total, 2);
  const rep = selectRepresentativeChild({
    asin: 'B0PARENT000',
    parentAsin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0PARENT000', trend: trend('B0PARENT000', {'2026-11': 999})},
      {asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-11': 130})},
    ],
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.child.asin, 'B0CHILD01', '父体那条 999 不能当子体月销');
  assert.ok(rep.checked.some((c) => c.asin === 'B0PARENT000' && c.ok === false && /父体 ASIN/.test(c.reason)));
});

test('详情缺 parent_asin 的回退：变体表把父体也列进来且没属性 → 父体不查不放行；查询行带属性才按子体放行', () => {
  // ① 接口把父体自己也列进变体表（空 Property）+ 两个有规格的子体；详情确实没给 parent_asin。
  const withParentRow = variantsOf([
    {asin: 'B0PARENT000', property: ''},
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
  ]);
  assert.deepEqual(parentBasisOf({asin: 'B0PARENT000', variants: withParentRow}), {
    parentId: 'b0parent000',
    parentCheck: 'query_row_without_property',
  });
  const ord = orderChildrenForLookup(withParentRow);
  assert.deepEqual(
    ord.picked.map((x) => x.asin),
    ['B0CHILD01', 'B0CHILD02'],
    '空 Property 行不是具体子体（这里查询 ASIN 自己就是空 Property 的父体行）→ 跳过',
  );
  const rep = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants: withParentRow,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0PARENT000', trend: trend('B0PARENT000', {'2026-11': 999})},
      {asin: 'B0CHILD02', trend: trend('B0CHILD02', {'2026-11': 180})},
    ],
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.child.asin, 'B0CHILD02', '父体那条 999 不能当子体月销');
  assert.equal(rep.parentCheck, 'query_row_without_property');
  assert.match(rep.checked.find((c) => c.asin === 'B0PARENT000').reason, /父体 ASIN.*没有规格属性/);

  // ② 详情缺 parent_asin，但查询 ASIN 是具体子体（表里有它且带规格属性）→ 照常可放行，并标出依据。
  const queryIsChild = variantsOf([
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
  ]);
  assert.deepEqual(parentBasisOf({asin: 'B0CHILD01', variants: queryIsChild}), {
    parentId: null,
    parentCheck: 'query_row_has_property',
  });
  const rep2 = selectRepresentativeChild({
    asin: 'B0CHILD01',
    variants: queryIsChild,
    asOf: '2026-12-17',
    trends: [{asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-11': 140})}],
  });
  assert.equal(rep2.ok, true);
  assert.equal(rep2.parentCheck, 'query_row_has_property');
});

test('复评补：查询 ASIN 是带规格的子体、变体表同时列着父体空 Property 行 → 父体不查也不被选；裸数组也能校验通过', async () => {
  const variants = variantsOf([
    {asin: 'B0PARENT000', property: ''},
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
  ]);
  // ① 父体行即使被塞进趋势列表，也按“没有规格属性”拒绝，不靠 parentId（查询是子体时 parentId 为 null）。
  const rep = selectRepresentativeChild({
    asin: 'B0CHILD01',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0PARENT000', trend: trend('B0PARENT000', {'2026-11': 9999})},
      {asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-11': 140})},
      {asin: 'B0CHILD02', trend: trend('B0CHILD02', {'2026-11': 260})},
    ],
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.child.asin, 'B0CHILD02', '父体 9999 不能被选成代表子体');
  assert.equal(rep.parentCheck, 'query_row_has_property');
  const rejectedParent = rep.checked.find((c) => c.asin === 'B0PARENT000');
  assert.equal(rejectedParent.ok, false);
  assert.match(rejectedParent.reason, /没有规格属性|不是具体子体/);

  // ② resolve 只查两个子体，父体 ASIN 不进查询名单。
  const asked = [];
  const res = await resolveBlueoceanChildSales({
    asin: 'B0CHILD01',
    variants,
    asOf: '2026-12-17',
    fetchTrend: async (asin) => {
      asked.push(asin);
      if (asin === 'B0PARENT000') return trend(asin, {'2026-11': 9999});
      return trend(asin, {'2026-11': asin === 'B0CHILD02' ? 260 : 140});
    },
  });
  assert.deepEqual(asked, ['B0CHILD01', 'B0CHILD02'], '查询子体时也不能查变体表里的父体空 Property 行');
  assert.equal(res.ok, true);
  assert.equal(res.child.asin, 'B0CHILD02');
  assert.equal(res.monthlySales, 260);
  assert.equal(res.parentCheck, 'query_row_has_property');

  // ③ 裸数组形状也能过校验（之前 verifiedChildSalesTrend 只读 .variants，会恒拒）。
  const bare = selectRepresentativeChild({
    asin: 'B0CHILD01',
    variants: variants.variants,
    asOf: '2026-12-17',
    trends: [{asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-11': 140})}],
  });
  assert.equal(bare.ok, true, '裸数组应先归一成 {variants} 再校验');
  assert.equal(bare.monthlySales, 140);
});

test('resolveBlueoceanChildSales：缺 parent_asin 且父体在表里时只查子体，结果带 parentCheck 依据', async () => {
  const variants = variantsOf([
    {asin: 'B0PARENT000', property: ''},
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
  ]);
  const asked = [];
  const res = await resolveBlueoceanChildSales({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    fetchTrend: async (asin) => {
      asked.push(asin);
      return trend(asin, {'2026-11': asin === 'B0CHILD02' ? 260 : 90});
    },
  });
  assert.deepEqual(asked, ['B0CHILD01', 'B0CHILD02'], '父体 B0PARENT000 在变体表里也不查');
  assert.equal(res.ok, true);
  assert.equal(res.child.asin, 'B0CHILD02');
  assert.equal(res.parentCheck, 'query_row_without_property');
});

test('orderChildrenForLookup：去重、快照只用来决定先查谁（有值大的在前、-1 在后）、最多 8 个', () => {
  assert.equal(MAX_CHILD_TREND_LOOKUPS, 8);
  const variants = variantsOf([
    {asin: 'B0CHILD01', sales_volume: -1},
    {asin: 'B0CHILD02', sales_volume: 300},
    {asin: 'B0CHILD01', sales_volume: 300},
    {asin: 'B0CHILD03', sales_volume: 0},
    {asin: 'B0CHILD04', sales_volume: -1},
  ]);
  const out = orderChildrenForLookup(variants);
  assert.deepEqual(
    out.picked.map((x) => x.asin),
    ['B0CHILD02', 'B0CHILD03', 'B0CHILD01', 'B0CHILD04'],
    '去重后按快照降序，-1 归 null 排后面、同值保持接口顺序',
  );
  assert.equal(out.total, 4);
  assert.equal(out.omitted, 0);

  const ten = variantsOf(Array.from({length: 10}, (_, i) => ({asin: `B0TEN${String(i).padStart(4, '0')}`})));
  const capped = orderChildrenForLookup(ten, {max: 8});
  assert.equal(capped.total, 10);
  assert.equal(capped.picked.length, 8);
  assert.equal(capped.omitted, 2);
});

test('selectRepresentativeChild：取校验通过的子体里最高月销；父体/错 ASIN/空月点不放行', () => {
  const variants = variantsOf([{asin: 'B0CHILD01'}, {asin: 'B0CHILD02'}, {asin: 'B0CHILD03'}]);
  const rep = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-11': 120})},
      {asin: 'B0CHILD02', trend: trend('B0CHILD02', {'2026-10': 100, '2026-11': 200})},
      {asin: 'B0CHILD03', trend: trend('B0CHILD03', {'2026-11': 0})},
    ],
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.child.asin, 'B0CHILD02', '100/200 的近 3 个完整月均值 150，高于 120 和 0');
  assert.equal(rep.monthlySales, 150);
  assert.equal(rep.monthlySales, Math.max(...rep.checked.filter((c) => c.ok).map((c) => c.monthlySales)));

  const wrongAsin = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0CHILD01', trend: trend('B0OTHER999', {'2026-11': 999})},
      {asin: 'B0CHILD02', trend: trend('B0CHILD02', {'2026-11': 80})},
    ],
  });
  assert.equal(wrongAsin.ok, true);
  assert.equal(wrongAsin.child.asin, 'B0CHILD02', '回包 ASIN 对不上的趋势不能参与比较');
  const wrongOnly = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [{asin: 'B0CHILD01', trend: trend('B0OTHER999', {'2026-11': 999})}],
  });
  assert.equal(wrongOnly.ok, false);
  assert.match(wrongOnly.checked[0].reason, /对不上/);

  const parentOnly = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [{asin: 'B0PARENT000', trend: trend('B0PARENT000', {'2026-11': 500})}],
  });
  assert.equal(parentOnly.ok, false, '父体 ASIN 不是具体子体');
  assert.match(parentOnly.checked[0].reason, /父体 ASIN/);

  const empty = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0CHILD01', trend: {asin: 'B0CHILD01', points: []}},
      {asin: 'B0CHILD02', trend: {asin: 'B0CHILD02', points: [{period: '2026-11', sales: null}]}},
      {asin: 'B0CHILD03', trend: {asin: 'B0CHILD03', points: [{period: '2026-11', sales: ''}]}},
    ],
  });
  assert.equal(empty.ok, false, '空月点 / null / 空串都不放行，不当成 0');
  assert.equal(
    empty.checked.every((c) => c.ok === false),
    true,
  );
});

test('selectRepresentativeChild：全零月点按已知零需求（0）返回，不是缺数据', () => {
  const variants = variantsOf([{asin: 'B0CHILD01'}, {asin: 'B0CHILD02'}]);
  const rep = selectRepresentativeChild({
    asin: 'B0PARENT000',
    variants,
    asOf: '2026-12-17',
    trends: [
      {asin: 'B0CHILD01', trend: trend('B0CHILD01', {'2026-10': 0, '2026-11': 0})},
      {asin: 'B0CHILD02', trend: trend('B0CHILD02', {'2026-11': 0})},
    ],
  });
  assert.equal(rep.ok, true, '全零是合法月销序列，不只认正数');
  assert.equal(rep.monthlySales, 0);
  assert.equal(rep.child.zeroDemand, true);
});

test('收紧后的 Property 口径在蓝海侧同源生效：[] / 0 / {} / .0 / 0e0 行不查也不选', async () => {
  const variants = variantsOf([
    {asin: 'B0PARENT000', property: '[]'},
    {asin: 'B0PARENT001', property: '0'},
    {asin: 'B0PARENT002', property: '.0'},
    {asin: 'B0PARENT003', property: '0e0'},
    {asin: 'B0CHILD01', property: 'Color:Black'},
    {asin: 'B0CHILD02', property: 'Color:White'},
    {asin: 'B0CHILD03', property: '{}'},
  ]);
  const ord = orderChildrenForLookup(variants);
  assert.deepEqual(
    ord.picked.map((x) => x.asin),
    ['B0CHILD01', 'B0CHILD02'],
    '占位 Property 行不算规格属性，不列进查询',
  );
  assert.deepEqual(parentBasisOf({asin: 'B0PARENT000', variants}), {
    parentId: 'b0parent000',
    parentCheck: 'query_row_without_property',
  });
  const asked = [];
  const res = await resolveBlueoceanChildSales({
    asin: 'B0CHILD01',
    variants,
    asOf: '2026-12-17',
    fetchTrend: async (asin) => {
      asked.push(asin);
      return trend(asin, {'2026-11': asin === 'B0CHILD02' ? 250 : 100});
    },
  });
  assert.deepEqual(asked, ['B0CHILD01', 'B0CHILD02'], '只查带真规格属性的子体');
  assert.equal(res.ok, true);
  assert.equal(res.child.asin, 'B0CHILD02');
  assert.equal(res.monthlySales, 250);
});

test('resolveBlueoceanChildSales：单候选最多查 8 个子体；拿不到子体表不放行；预算停机必须往上抛', async () => {
  const ten = variantsOf(Array.from({length: 10}, (_, i) => ({asin: `B0CAP${String(i).padStart(4, '0')}`})));
  const called = [];
  const res = await resolveBlueoceanChildSales({
    asin: 'B0PARENT000',
    variants: ten,
    asOf: '2026-12-17',
    fetchTrend: async (asin) => {
      called.push(asin);
      return trend(asin, {'2026-11': 100});
    },
  });
  assert.equal(called.length, 8);
  assert.equal(res.ok, true);
  assert.equal(res.total, 10);
  assert.equal(res.checkedCount, 8);
  assert.equal(res.omitted, 2);
  assert.equal(res.childTrend.asin, res.child.asin, '代表子体已校验的月点随结果带出，供算账 dive 复用');
  assert.equal(res.childTrend.points.at(-1).sales, 100);

  const emptyList = await resolveBlueoceanChildSales({
    asin: 'B0PARENT000',
    variants: {variants: []},
    fetchTrend: async () => null,
  });
  assert.equal(emptyList.ok, false);
  assert.match(emptyList.reason, /没有子体 ASIN/);

  await assert.rejects(
    () =>
      resolveBlueoceanChildSales({
        asin: 'B0PARENT000',
        variants: variantsOf([{asin: 'B0CHILD01'}, {asin: 'B0CHILD02'}]),
        fetchTrend: async () => {
          const err = new Error('积分硬线到了');
          err.name = 'BudgetExceeded';
          throw err;
        },
      }),
    (err) => err.name === 'BudgetExceeded',
    '额度停机不能被吞成“这个子体没数据”',
  );

  for (const name of ['CircuitOpenError', 'QuotaExceeded']) {
    await assert.rejects(
      () =>
        resolveBlueoceanChildSales({
          asin: 'B0PARENT000',
          variants: variantsOf([{asin: 'B0CHILD01'}, {asin: 'B0CHILD02'}]),
          fetchTrend: async () => {
            const err = new Error('停机');
            err.name = name;
            throw err;
          },
        }),
      (err) => err.name === name,
      `${name} 也必须往上抛，不能吞成“这个子体没数据”`,
    );
  }

  const partial = await resolveBlueoceanChildSales({
    asin: 'B0PARENT000',
    variants: variantsOf([{asin: 'B0CHILD01'}, {asin: 'B0CHILD02'}]),
    asOf: '2026-12-17',
    fetchTrend: async (asin) => {
      if (asin === 'B0CHILD01') throw new Error('接口超时');
      return trend(asin, {'2026-11': 260});
    },
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.child.asin, 'B0CHILD02');
  assert.equal(partial.withTrend, 1);
  assert.match(partial.checked.find((c) => c.asin === 'B0CHILD01').reason, /查询失败/);
});

test('gateProduct 月销带可延后（多子体先查子体月销），salesBandReason 单独给出同一口径', () => {
  const base = {
    reviews: 30,
    star: 4.5,
    price: 25,
    brand: null,
    onlineDate: new Date().toISOString(),
    title: 'Plain steel hook',
  };
  assert.equal(gateProduct({...base, sales: 500}).pass, true);
  assert.equal(gateProduct({...base, sales: null}).pass, false, '不延时时缺月销照旧拦');
  assert.equal(gateProduct({...base, sales: 5000}).pass, false);
  assert.equal(
    gateProduct({...base, sales: 5000}, {deferSales: true}).pass,
    true,
    '榜单月销可能是父体合计（5000），多子体候选延后到子体月销再判',
  );
  assert.match(salesBandReason(50, {salesMin: 100, salesMax: 3000}), /< 100/);
  assert.match(salesBandReason(5000, {salesMin: 100, salesMax: 3000}), /> 3000/);
  assert.equal(salesBandReason(0, {salesMin: 100, salesMax: 3000}), '月销 0 < 100');
  assert.equal(salesBandReason(null, {salesMin: 100, salesMax: 3000}), '月销 缺 < 100');
  assert.equal(salesBandReason(150, {salesMin: 100, salesMax: 3000}), null);
});

test('接线：蓝海主筛选确实列子体查子体趋势并替换月销；算账按代表子体 ASIN 走；默认 6 个变体', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /--max-variations=6 最多变体数（默认 6/);
  assert.match(src, /resolveBlueoceanChildSales\(/);
  assert.match(src, /callCapability\(amazonAdapter, 'product\.variations', p\.asin/);
  assert.match(src, /callCapability\(amazonAdapter, 'product\.variationSalesTrend', childAsin/);
  assert.match(src, /deferSales: deferSalesBand/);
  assert.match(
    src,
    /const deferSalesBand = rowVarCount === null \|\| rowVarCount > 1;/,
    '榜单变体数未知也要延后月销带（不然详情前就被父体合计月销淘汰）',
  );
  assert.match(src, /const usedCredits = actualCredits\(\)/, '自定积分预算在入口候选循环也逐候选查（按实际余额差）');
  assert.match(src, /if \(usedCredits >= CREDIT_BUDGET\)/);
  assert.doesNotMatch(src, /stats\(\)\.creditUsed >= CREDIT_BUDGET/);
  assert.match(src, /parentAsin: detailParentAsin/, '详情带 parent_asin 时传给子体解析挡父体');
  assert.match(src, /salesChild: c\.salesChild \?\? null/, '候选快照 candidateData 保留月销来源');
  assert.match(src, /salesBandReason\(effectiveSales, \{salesMin: P_SALES_MIN, salesMax: P_SALES_MAX\}\)/);
  assert.match(src, /sales: effectiveSales,\s*salesChild,/);
  assert.match(src, /recordDrop\(p, m, '子体月销'/);
  assert.match(src, /marginBand\(effectiveSales, P_SALES_MIN, P_SALES_MAX\)/);

  const acct = await readBlueoceanModuleFamily('account.mjs');
  assert.match(acct, /const accountAsin = String\(pick\.salesChild\?\.asin \|\| pick\.asin\);/);
  assert.match(acct, /id: accountAsin,/);
  assert.match(acct, /childSalesTrend: pick\.salesChild\.trend/);
  assert.match(src, /trend: childRes\.childTrend \?\? null/);

  const diveCli = await readFile(new URL('../programs/blueocean-dive.mjs', import.meta.url), 'utf8');
  assert.match(
    diveCli,
    /const diveAsin = String\(p\.salesChild\?\.asin \|\| p\.asin\);/,
    '--dive=N 独立进程算账也要用代表子体 ASIN',
  );
  assert.match(diveCli, /--id=\$\{diveAsin\}/);
  assert.match(diveCli, /spawnSync\(\s*process\.execPath,/, '用当前 node 可执行文件，不依赖 PATH 上有 node');
  assert.doesNotMatch(diveCli, /spawnSync\(\s*'node',/);
  assert.match(src, /spawnSync\(\s*process\.execPath,/, '--dive=N 起 blueocean-dive.mjs 也用当前 node 可执行文件');
  assert.doesNotMatch(src, /spawnSync\(\s*'node',/);
  assert.match(
    diveCli,
    /const diveFile = latestDiveFile\(diveAsin\);/,
    '代表子体档案缺失时不能回退读父体/榜单 ASIN 的旧档案',
  );
  assert.doesNotMatch(diveCli, /latestDiveFile\(diveAsin\) \|\| latestDiveFile\(p\.asin\)/);
  assert.match(diveCli, /代表子体 \$\{r\.diveAsin\}/, '汇总表要标代表子体');
  assert.match(src, /parentCheck: childRes\.parentCheck \?\? null/);

  const {PROFILE_DEFAULTS, buildProfile} = await import('../programs/blueocean/profile.mjs');
  assert.equal(PROFILE_DEFAULTS.constraints.maxVariationCount, 6);
  const built = buildProfile({site: 'US'});
  assert.equal(built.policy.maxVariationCount, 6);
});
