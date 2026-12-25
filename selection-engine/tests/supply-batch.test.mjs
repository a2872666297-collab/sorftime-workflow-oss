// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// batch-supply 测试：广告可投性三类边界、毛利率分桶、分布汇总、单品失败隔离。
//
// 纪律（对应 task-7 的三条坑）：
//   1) 缺数据不许当 0：广告费或毛利率任一为 null → 只进「不可判定」，不塞进三类凑比例；
//   2) 边界写死并在此钉住：
//        广告有空间  impliedAcos <  margin
//        勉强         margin <= impliedAcos < margin + 5pt
//        打不正       impliedAcos >= margin + 5pt
//   3) 单品失败不中断整批、也不悄悄丢：失败原因必须进 failures 与 markdown。
//
// 本文件不发任何真实请求：join 由测试注入；所有样本都是构造的。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  AD_SPACE_GAP_PT,
  chooseMaxOffers,
  classifyAdViability,
  marginBucket,
  purchaseScaleSensitivity,
  summarize,
  runBatch,
} from '../analyzers/supply-batch.mjs';
import {BudgetExceeded} from '../platforms/core/budget.mjs';

/** 构造一个"跑通"的行；缺字段显式传 null（不是省略），确保 null 分支被覆盖 */
const okRow = (asin, over = {}) => ({
  asin,
  title: `title-${asin}`,
  status: 'ok',
  priceUsd: 20,
  ...over,
});

test('三类判定边界：<margin 有空间；margin≤acos<margin+5 勉强；acos≥margin+5 打不正', () => {
  assert.equal(AD_SPACE_GAP_PT, 5, '缓冲带固定 5pt，改它必须先改任务口径');

  // 广告有空间：严格小于
  assert.equal(classifyAdViability({marginPct: 20, impliedAcosPct: 19.99}).key, 'adSpace');
  // 边界 1：acos == margin 属于「勉强」，不属于「有空间」
  assert.equal(classifyAdViability({marginPct: 20, impliedAcosPct: 20}).key, 'marginal');
  // 缓冲带内部
  assert.equal(classifyAdViability({marginPct: 20, impliedAcosPct: 24.99}).key, 'marginal');
  // 边界 2：acos == margin + 5 属于「打不正」
  assert.equal(classifyAdViability({marginPct: 20, impliedAcosPct: 25}).key, 'unprofitable');
  // 负毛利：广告费为 0 也打不正（缺口已经超过 5pt）
  assert.equal(classifyAdViability({marginPct: -10, impliedAcosPct: 0}).key, 'unprofitable');
  // 零毛利：0 ≤ acos < 5 是勉强，acos ≥ 5 是打不正
  assert.equal(classifyAdViability({marginPct: 0, impliedAcosPct: 4.999}).key, 'marginal');
  assert.equal(classifyAdViability({marginPct: 0, impliedAcosPct: 5}).key, 'unprofitable');
});

test('边界标签与缺口符号：gap = 毛利率 − 隐含 ACOS，正数才有投放空间', () => {
  const ok = classifyAdViability({marginPct: 30, impliedAcosPct: 10});
  assert.equal(ok.label, '广告有空间');
  assert.equal(ok.gapPt, 20);
  const marginal = classifyAdViability({marginPct: 30, impliedAcosPct: 32});
  assert.equal(marginal.label, '勉强');
  assert.equal(marginal.gapPt, -2);
  const bad = classifyAdViability({marginPct: 30, impliedAcosPct: 50});
  assert.equal(bad.label, '打不正');
  assert.equal(bad.gapPt, -20);
});

test('缺数据不许当 0：缺毛利率或广告费一律「不可判定」，不参与三类', () => {
  const cases = [
    {marginPct: null, impliedAcosPct: 30, expect: /缺毛利率/},
    {marginPct: 30, impliedAcosPct: null, expect: /缺广告费/},
    {marginPct: null, impliedAcosPct: null, expect: /都缺|缺毛利率与广告费/},
    {marginPct: undefined, impliedAcosPct: 30, expect: /缺毛利率/},
    {marginPct: NaN, impliedAcosPct: 30, expect: /缺毛利率/},
    {marginPct: 30, impliedAcosPct: Infinity, expect: /缺广告费/},
  ];
  for (const c of cases) {
    const r = classifyAdViability({marginPct: c.marginPct, impliedAcosPct: c.impliedAcosPct});
    assert.equal(r.key, 'undetermined', `margin=${c.marginPct} acos=${c.impliedAcosPct} 应不可判定`);
    assert.equal(r.label, '不可判定');
    assert.equal(r.gapPt, null);
    assert.match(r.reason, c.expect);
  }
});

test('毛利率分桶：左闭右开，40% 归最后一档（表里写 ≥40%）', () => {
  assert.equal(marginBucket(-0.01).id, 'lt0');
  assert.equal(marginBucket(0).id, '0-15');
  assert.equal(marginBucket(14.99).id, '0-15');
  assert.equal(marginBucket(15).id, '15-25');
  assert.equal(marginBucket(24.99).id, '15-25');
  assert.equal(marginBucket(25).id, '25-40');
  assert.equal(marginBucket(39.99).id, '25-40');
  assert.equal(marginBucket(40).id, 'gt40');
  assert.equal(marginBucket(null).id, 'unknown', '缺毛利率不能算进任何真实桶');
});

test('分布汇总：失败不进三类，不可判定单列，四栏合计 = 有效样本', () => {
  const rows = [
    okRow('B0AAA', {marginPct: 30, impliedAcosPct: 10}), // 有空间
    okRow('B0BBB', {marginPct: 30, impliedAcosPct: 30}), // 勉强（acos == margin 的边界）
    okRow('B0CCC', {marginPct: 10, impliedAcosPct: 16}), // 打不正
    okRow('B0DDD', {marginPct: null, impliedAcosPct: 20}), // 不可判定
    {asin: 'B0EEE', title: 'title-B0EEE', status: 'failed', error: 'MCP HTTP 500'},
  ];
  const s = summarize(rows);

  assert.equal(s.requested, 5);
  assert.equal(s.covered, 4, '跑通 4 个');
  assert.equal(s.failed, 1);
  assert.equal(s.determinable, 3, '三类合计 3 个');
  assert.equal(s.undetermined, 1);
  assert.deepEqual(s.distribution.adSpace.asins, ['B0AAA']);
  assert.deepEqual(s.distribution.marginal.asins, ['B0BBB']);
  assert.deepEqual(s.distribution.unprofitable.asins, ['B0CCC']);
  assert.deepEqual(s.distribution.undetermined.asins, ['B0DDD']);
  // 关键：不可判定没有被塞进任何一类
  assert.ok(!s.distribution.unprofitable.asins.includes('B0DDD'));
  // 分母：表内占比按有效样本（4），打不正占比按可判定（3）
  assert.equal(s.distribution.unprofitable.pctOfCovered, 25);
  assert.equal(s.badShareOfDeterminable, 33.3);
  assert.equal(
    s.distribution.adSpace.count +
      s.distribution.marginal.count +
      s.distribution.unprofitable.count +
      s.distribution.undetermined.count,
    s.covered,
    '四栏合计必须等于有效样本，缺数据不能凭空消失',
  );
  // 失败品要留档，不能悄悄丢
  assert.equal(s.failures.length, 1);
  assert.equal(s.failures[0].asin, 'B0EEE');
  assert.match(s.failures[0].error, /500/);
});

test('全部不可判定时不给假比例（分母为 0 时百分比是 null，不是 0%）', () => {
  const rows = [
    okRow('B0X', {marginPct: null, impliedAcosPct: null}),
    okRow('B0Y', {marginPct: 20, impliedAcosPct: null}),
  ];
  const s = summarize(rows);
  assert.equal(s.determinable, 0);
  assert.equal(s.distribution.adSpace.count, 0);
  assert.equal(s.distribution.unprofitable.count, 0);
  assert.equal(s.distribution.unprofitable.pctOfCovered, 0);
  assert.equal(s.badShareOfDeterminable, null, '分母为 0 时不能编一个百分比出来');
  assert.equal('headline' in s, false, '结论句已随独立报告一起删除，汇总只出结构化数据');
});

test('单品失败隔离：B 抛错不中断整批，A/C 照跑，失败原因留档', async () => {
  const products = [
    {id: 'B0A', price: 10},
    {id: 'B0B', price: 20},
    {id: 'B0C', price: 30},
  ];
  const seen = [];
  const res = await runBatch({
    products,
    qty: 60,
    join: async (payload) => {
      seen.push(payload);
      if (payload.asin === 'B0B') throw new Error('MCP HTTP 500 Internal Server Error');
      return {asin: payload.asin, economics: {values: {grossMarginPct: 20, impliedAcosPct: 10}}};
    },
  });

  assert.equal(seen.length, 3, '失败品之后必须继续跑');
  assert.deepEqual(
    seen.map((p) => p.quantity),
    [60, 60, 60],
    '采购量必须传给 joinSupply',
  );
  assert.deepEqual(
    res.rows.map((r) => r.status),
    ['ok', 'failed', 'ok'],
  );
  assert.match(res.rows[1].error, /500/);
  assert.equal(res.failures.length, 1);
  assert.equal(res.failures[0].asin, 'B0B');
  assert.equal(res.stoppedBy, null);
});

test('额度耗尽：立即停，剩余标 skipped（不是 failed），不再发请求', async () => {
  const products = [{id: 'B0A'}, {id: 'B0B'}, {id: 'B0C'}, {id: 'B0D'}];
  let calls = 0;
  const res = await runBatch({
    products,
    join: async ({asin}) => {
      calls++;
      if (asin === 'B0B') throw new BudgetExceeded('本次运行已达调用上限 70');
      return {asin, economics: {values: {grossMarginPct: 20, impliedAcosPct: 30}}};
    },
  });

  assert.equal(calls, 2, '额度耗尽后不许再发请求');
  assert.deepEqual(
    res.rows.map((r) => r.status),
    ['ok', 'skipped', 'skipped', 'skipped'],
  );
  assert.equal(res.stoppedBy, 'budget');
  assert.equal(res.rows[1].error, undefined, 'skipped 不是失败，不许写成 error');
  assert.match(res.rows[1].reason, /上限/);
});

test('预算自适应：剩多少额度决定每品取几个 1688 候选（3 次/品为底线）', () => {
  assert.equal(chooseMaxOffers({remainingCalls: 70, remainingProducts: 20, preferred: 2}), 2);
  assert.equal(chooseMaxOffers({remainingCalls: 69, remainingProducts: 20, preferred: 2}), 1);
  assert.equal(chooseMaxOffers({remainingCalls: 59, remainingProducts: 20, preferred: 2}), 0);
  assert.equal(chooseMaxOffers({remainingCalls: null, remainingProducts: 20, preferred: 2}), 2, '没接额度统计时不降级');
  assert.equal(chooseMaxOffers({remainingCalls: 100, remainingProducts: 0, preferred: 2}), 0);
});

test('采购量敏感性：qty=60 对 64 件套只折合 1 整包，放到 10 整包后毛利率改善但分类未必翻转', () => {
  const row = {
    asin: 'B0TEST',
    status: 'ok',
    priceUsd: 15.98,
    itemsPerPackage: 64,
    cogsCny: 0.04,
    weightKg: 0.53,
    freightUsd: 48.6111,
    freightPctOfPrice: 304.2,
    marginPct: -274.63,
    netRevenueUsd: 15.04,
    impliedAcosPct: 79.13,
  };
  const s = purchaseScaleSensitivity(row, {qty: 60, packages: 10, returnRatePct: 5.9});
  assert.ok(s, '数据齐时应能算');
  assert.equal(s.packagesAtQty60, 1);
  assert.ok(s.marginAtPackages > row.marginPct, `10 整包后毛利应变好：${s.marginAtPackages} vs ${row.marginPct}`);
  // 关键业务事实：头程修正后 ACOS 仍远高于毛利，所以「打不正」不是头程口径造成的假象
  assert.equal(s.classificationAtPackages.key, 'unprofitable');
  assert.equal(s.classificationAtQty60.key, 'unprofitable');
  // 缺重量/退货率一律 null，不猜
  assert.equal(purchaseScaleSensitivity({...row, weightKg: null}, {returnRatePct: 5.9}), null);
  assert.equal(purchaseScaleSensitivity(row, {returnRatePct: null}), null);
  // qty=60 本来就 ≥10 整包的品，不做放大测算（放大只会让头程更贵）
  assert.equal(purchaseScaleSensitivity({...row, itemsPerPackage: 1}, {returnRatePct: 5.9}), null);
});

test('汇总结果能序列化（选品程序把它写进报告 JSON），失败原因留档', () => {
  const rows = [
    okRow('B0AAA', {marginPct: 30, impliedAcosPct: 10}),
    okRow('B0DDD', {marginPct: null, impliedAcosPct: 20, missing: ['1688 报价']}),
    {asin: 'B0EEE', title: 'title-B0EEE', status: 'failed', error: 'MCP HTTP 500'},
  ];
  const s = summarize(rows);
  const round = JSON.parse(JSON.stringify(s));
  assert.equal(round.failures[0].error, 'MCP HTTP 500');
  assert.deepEqual(round.distribution.adSpace.asins, ['B0AAA']);
});

test('给了盈亏平衡 ACOS（毛利÷售价）就用它当上限：和隐含 ACOS 同分母，不拿毛利率（毛利÷净收入）硬比', () => {
  // 售价 100、退货 10%：毛利 27（售价口径）= 净收入 30%。隐含 ACOS 28%（售价口径）
  const byMargin = classifyAdViability({marginPct: 30, impliedAcosPct: 28});
  const byBreakEven = classifyAdViability({marginPct: 30, breakEvenAcosPct: 27, impliedAcosPct: 28});
  assert.equal(byMargin.key, 'adSpace', '拿毛利率比会高估：30 > 28 以为有空间');
  assert.equal(byBreakEven.key, 'marginal', '同分母一比：28 ≥ 27，其实已经打不正');
  assert.match(byBreakEven.reason, /盈亏平衡 ACOS/);
});

test('退货率透传：给了才传，且带来源说明；不给就不传（不替用户编默认值）', async () => {
  const seen = [];
  const join = async (payload) => {
    seen.push(payload);
    return {asin: payload.asin, economics: {values: {grossMarginPct: 20, impliedAcosPct: 10}}};
  };
  await runBatch({products: [{id: 'A1', title: 't', returnRate: 12, returnRateSource: '卖家经验'}], join, qty: 60});
  assert.equal(seen[0].returnRate, 12);
  assert.equal(seen[0].returnRateSource, '卖家经验');
  seen.length = 0;
  await runBatch({products: [{id: 'A2', title: 't'}], join, qty: 60});
  assert.equal('returnRate' in seen[0], false, '没给退货率就不许传一个默认值进去');
});
