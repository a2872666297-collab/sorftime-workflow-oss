// supply-compare.test.mjs — 多源 1688 比价：纯函数口径 + 取数封装的失败隔离
//
// 纪律（对应本轮任务，失败即口径被改坏）：
//   1) 有价 3 家 → 价格区间、中位数、离散度必须算对；离散度 = (最高-最低)÷中位×100；
//   2) 只有 1 家有价 → insufficient（比不出区间，不许拿它当成本锚）；0 家 → 同样 insufficient；
//   3) 价差 100% → volatile；60% 是 stable 上界（正好 60 仍算收敛）；
//   4) 缺 moq / 缺阶梯 / 阶梯价是区间 / 价格 0 / 没有编号 → 一律不崩，缺价如实记，不补 0；
//   5) 采购量低于起订量 → 单独算 below-moq，不进价格区间（那个价在试水件数上根本拿不到）；
//   6) 最便宜 / 阶梯最厚 / 最具代表性三者的选取要能被钉住（代表 = 中位 ±10% 带里阶梯最多）；
//   7) collectOffers 只查前 limit（≤3）家，单家失败跳过并计数，额度耗尽要炸出来；
//   8) 全程离线：MCP 端点由 _offline.mjs 的假 fetch 顶上，不发真实请求、不花额度、不污染真实留痕。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';

// 必须先建离线环境再动态 import：budget.mjs 的台账落点是模块加载时读环境变量定的
offlineEnv();
const {compareOffers, pickRepresentative, compareVerdict, collectOffers, MAX_OFFERS, MAX_SPREAD_PCT, NEAR_MEDIAN_PCT} =
  await import('../economics/supply-compare.mjs');

/** 造一条报价：默认字段齐，用例只覆盖自己关心的差异 */
function offer(over = {}) {
  return {
    productId: 'A',
    title: '甲',
    store: '店甲',
    unitPriceCny: 10,
    moq: 100,
    tierCount: 2,
    url: 'https://detail/a',
    ...over,
  };
}

test('口径常量写死：一次最多查 3 家、离散度红线 60%、中位带 ±10%', () => {
  assert.equal(MAX_OFFERS, 3, '改上限先改限流口径');
  assert.equal(MAX_SPREAD_PCT, 60);
  assert.equal(NEAR_MEDIAN_PCT, 10);
});

test('3 家有价：区间 / 中位 / 离散度算对，cheapest 与 mostTiered 各自独立', () => {
  const r = compareOffers(
    [
      offer({productId: 'A', store: '店甲', unitPriceCny: 10, moq: 100, tierCount: 2}),
      offer({productId: 'B', store: '店乙', unitPriceCny: 12, moq: 120, tierCount: 1}),
      offer({productId: 'C', store: '店丙', unitPriceCny: 15, moq: 150, tierCount: 3}),
    ],
    {qty: 150},
  );
  // 中位 12；(15-10)÷12×100 = 41.666… → 41.7
  assert.deepEqual(r.spread, {min: 10, max: 15, median: 12, pctDiff: 41.7});
  assert.deepEqual(r.counts, {total: 3, priced: 3, unpriced: 0, missingPrice: 0, belowMoq: 0, invalid: 0});
  assert.equal(r.cheapestId, 'A', '最便宜的是 A');
  assert.equal(r.mostTieredId, 'C', '阶梯最厚的是 C（3 层），不是最便宜的 A');
  assert.deepEqual(
    r.priced.map((o) => o.productId),
    ['A', 'B', 'C'],
    'priced 按单价升序',
  );
  assert.equal(r.priced[0].priceRank, 1);
  assert.equal(r.storeCount, 3, '三家不同店铺');
  assert.match(r.note, /3 家报价 10~15 元\/件/);
  assert.match(r.note, /离散度 41\.7%/);
});

test('同店多链接要点出来：两个链接来自同一店铺，不算两家货源', () => {
  const same = compareOffers([
    offer({productId: 'A', store: '惠州市东泰鑫家居有限公司', unitPriceCny: 76, tierCount: 1}),
    offer({productId: 'B', store: '惠州市东泰鑫家居有限公司', unitPriceCny: 77, tierCount: 3}),
  ]);
  assert.equal(same.storeCount, 1);
  assert.deepEqual(same.storeNames, ['惠州市东泰鑫家居有限公司']);
  assert.match(same.note, /只来自 1 个店铺/, '同店两个链接不算多源，必须写进结论');
  assert.match(same.note, /不算多家货源/);

  // 不同店铺：不加这条警告
  const diff = compareOffers([
    offer({productId: 'A', store: '店甲', unitPriceCny: 76, tierCount: 1}),
    offer({productId: 'B', store: '店乙', unitPriceCny: 77, tierCount: 3}),
  ]);
  assert.equal(diff.storeCount, 2);
  assert.doesNotMatch(diff.note, /个店铺/);

  // 店铺名全缺 → null（判不了有几家），不是"0 家"
  const noStore = compareOffers([
    offer({productId: 'A', store: null, unitPriceCny: 76}),
    offer({productId: 'B', store: null, unitPriceCny: 77}),
  ]);
  assert.equal(noStore.storeCount, null);
  assert.deepEqual(noStore.storeNames, []);
});

test('偶数家取中间两个的平均：2 家 → 中位 11、离散度 18.2%', () => {
  const r = compareOffers([offer({productId: 'A', unitPriceCny: 10}), offer({productId: 'B', unitPriceCny: 12})], {
    qty: 100,
  });
  assert.equal(r.spread.median, 11);
  assert.equal(r.spread.pctDiff, 18.2, '(12-10)÷11×100 = 18.18…');
  assert.equal(compareVerdict(r).verdict, 'stable');
});

test('只有 1 家有价 → insufficient；spread 退化成单点，代表仍可选它', () => {
  const r = compareOffers([offer({productId: 'A', unitPriceCny: 10, moq: 100, tierCount: 1})], {qty: 100});
  assert.deepEqual(r.spread, {min: 10, max: 10, median: 10, pctDiff: 0});
  const v = compareVerdict(r);
  assert.equal(v.verdict, 'insufficient');
  assert.equal(v.label, '证据不足');
  assert.match(v.note, /只有 1 家有价/);
  const rep = pickRepresentative(r);
  assert.equal(rep.productId, 'A', '单家时它就是唯一能当锚的，不代表它被验证过');
});

test('价差 100% → volatile；60% 正好是 stable 上界；阈值可调', () => {
  const wide = compareOffers([offer({productId: 'A', unitPriceCny: 10}), offer({productId: 'B', unitPriceCny: 30})]);
  assert.equal(wide.spread.median, 20);
  assert.equal(wide.spread.pctDiff, 100);
  const v = compareVerdict(wide);
  assert.equal(v.verdict, 'volatile');
  assert.equal(v.label, '货源差异大');
  assert.match(v.note, /别拿最低价当成本/);

  // 上界：10 / 25 / 25，中位 25，(25-10)÷25×100 = 60 → 仍算收敛（≤ 60）
  const boundary = compareOffers([
    offer({productId: 'A', unitPriceCny: 10}),
    offer({productId: 'B', unitPriceCny: 25}),
    offer({productId: 'C', unitPriceCny: 25}),
  ]);
  assert.equal(boundary.spread.pctDiff, 60);
  assert.equal(compareVerdict(boundary).verdict, 'stable');
  // 线是参数，不是焊死的：放宽到 120% 后同一组数据判 stable
  assert.equal(compareVerdict(wide, {maxSpreadPct: 120}).verdict, 'stable');
});

test('缺 moq / 缺阶梯 / 区间价 / 价格 0 / 没编号：不崩，缺价如实记且不补 0', () => {
  const r = compareOffers(
    [
      offer({productId: 'A', unitPriceCny: 8, moq: 500, tierCount: 2}), // qty 60 < 500 → below-moq
      offer({productId: 'B', unitPriceCny: 10, moq: null, tierCount: null}), // moq/阶梯都缺，但有价
      offer({
        productId: 'C',
        unitPriceCny: null,
        unitPriceRangeCny: {low: 2, high: 3},
        tierCount: 1,
        priceReason: 'tier-price-is-range',
      }),
      offer({productId: 'D', unitPriceCny: 0, tierCount: 0}), // 0 = 没采到，不是免费
      offer({productId: 'E', unitPriceCny: null, moq: 500, priceReason: 'below-moq'}), // 取数层已判量不够
      {title: '没有编号的一家'},
    ],
    {qty: 60},
  );
  assert.equal(r.counts.priced, 1);
  assert.equal(r.counts.belowMoq, 2, 'A 有价但量不够 + E 取数时就标了 below-moq');
  assert.equal(r.counts.missingPrice, 2, 'C 的区间价与 D 的价格 0 都算没拿到单值');
  assert.equal(r.counts.invalid, 1);
  assert.deepEqual(
    r.priced.map((o) => o.productId),
    ['B'],
  );
  assert.equal(r.unpriced.find((o) => o.productId === 'A').reason, 'below-moq');
  assert.equal(r.unpriced.find((o) => o.productId === 'C').reason, 'tier-price-is-range');
  assert.match(r.unpriced.find((o) => o.productId === 'C').note, /不取中间值/);
  assert.equal(r.spread.pctDiff, 0, '只有一家有价时没有离散度');
  assert.equal(compareVerdict(r).verdict, 'insufficient');

  // 空输入 / 非数组：返回空结构，不抛错
  const empty = compareOffers(null);
  assert.deepEqual(empty.spread, {min: null, max: null, median: null, pctDiff: null});
  assert.equal(empty.cheapestId, null);
  assert.equal(empty.mostTieredId, null);
  assert.match(empty.note, /没有可用报价/);
  assert.equal(compareVerdict(empty).verdict, 'insufficient');
  assert.equal(pickRepresentative(empty), null);
});

test('挑代表：中位 ±10% 带里阶梯最多的那家，不是最低价那家', () => {
  const r = compareOffers([
    offer({productId: 'A', unitPriceCny: 40, tierCount: 1}),
    offer({productId: 'B', unitPriceCny: 44, tierCount: 4}),
    offer({productId: 'C', unitPriceCny: 50, tierCount: 2}),
  ]);
  assert.equal(r.cheapestId, 'A');
  assert.equal(r.mostTieredId, 'B');
  assert.equal(r.spread.median, 44);

  const rep = pickRepresentative(r);
  assert.equal(rep.productId, 'B', 'B 既在中位附近，又阶梯最厚');
  assert.equal(rep.tierCount, 4);
  assert.equal(rep.distanceFromMedianPct, 0, '44 就是中位价');
  assert.match(rep.basis, /±10%/);

  // 全缺价 → null（没有报价就没有代表）
  assert.equal(pickRepresentative(compareOffers([{productId: 'A', unitPriceCny: null}])), null);
  assert.equal(pickRepresentative(null), null);
});

test('collectOffers（离线假端点）：只查 limit 家、优先有挂牌价的、失败跳过并计数', async () => {
  const title = 'garlic press stainless steel heavy duty kitchen tool';
  const calls = fakeMcp((tool, args) => {
    if (tool === 'ali1688_similar_product') {
      assert.equal(args.search_name, title, '标题前 8 词原样当搜索词');
      return {
        data: [
          {
            product_id: 'offer-1',
            title: '一',
            price: 9.5,
            sales_of_30d: 50,
            min_order_quantity: 100,
            store_name: '店一',
            url: 'https://detail/1',
          },
          {product_id: 'offer-2', title: '二', price: 12, sales_of_30d: 40, min_order_quantity: 100},
          {product_id: 'offer-3', title: '三', price: 0, sales_of_30d: 30, min_order_quantity: null},
          {product_id: 'offer-4', title: '四', price: 11, sales_of_30d: 20, min_order_quantity: 100},
        ],
      };
    }
    if (tool === 'ali1688_product_request') {
      const id = args.product_id;
      if (id === 'offer-1') {
        return {
          data: {
            title: '一',
            store_name: '店一',
            url: 'https://detail/1',
            wholesale_price_range: [{price: '9.5', purchase_quantity: '≥100'}],
            min_order_quantity: 100,
          },
        };
      }
      if (id === 'offer-2') return {data: 'MCP错误 ali1688_product_request: 详情接口超时'};
      return {
        data: {
          title: '四',
          store_name: '店四',
          wholesale_price_range: [
            {price: '11', purchase_quantity: '≥100'},
            {price: '10.2', purchase_quantity: '≥1000'},
          ],
          min_order_quantity: 100,
        },
      };
    }
    return undefined;
  });

  const r = await collectOffers({title, qty: 200, limit: 99}); // limit 传 99 也必须被压回 3
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['ali1688_similar_product', 'ali1688_product_request', 'ali1688_product_request', 'ali1688_product_request'],
    '1 次标题搜 + 3 次详情，不许超限',
  );
  assert.deepEqual(
    calls.slice(1).map((c) => c.args.product_id),
    ['offer-1', 'offer-2', 'offer-4'],
    'price=0 的死链排到最后，没被查',
  );
  assert.deepEqual(r.counts, {
    candidates: 4,
    attempted: 3,
    priced: 2,
    unpriced: 0,
    failed: 1,
    skipped: 1,
    searchCalls: 1,
    detailCalls: 3,
  });
  assert.equal(r.offers.length, 2, '失败的那家不产出 offer，但失败数被记下来');
  assert.equal(r.offers[0].unitPriceCny, 9.5);
  assert.equal(r.offers[0].quantity, 200);
  assert.equal(r.offers[0].quantityBasis, 'trial-qty');
  assert.equal(r.offers[0].moq, 100);
  assert.equal(r.offers[0].tierCount, 1);
  assert.equal(r.offers[0].store, '店一');
  assert.ok(
    r.log.some((l) => l.step === 'ali1688.product_request:offer-2' && l.ok === false),
    '失败要留痕',
  );

  // 接到比价层：2 家有价 → 能判区间
  const compared = compareOffers(r.offers, {qty: r.qty});
  assert.deepEqual(
    compared.priced.map((o) => o.unitPriceCny),
    [9.5, 11],
  );
  assert.equal(compareVerdict(compared).verdict, 'stable');
  assert.equal(
    r.notes.some((n) => /拿样对款/.test(n)),
    true,
    '结论必须带"相似品≠同款"的口径',
  );
});

test('collectOffers：标题搜不到价 → 图搜兜底；两家来源都记下来', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'ali1688_similar_product') return {data: []};
    if (tool === 'ali1688_product_search_from_image') {
      return {data: [{product_id: 'img-1', title: '图搜品', price: 7, sales_of_30d: 9, min_order_quantity: 50}]};
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          title: '图搜品',
          store_name: '店图',
          url: 'https://detail/img-1',
          wholesale_price_range: [{price: '7', purchase_quantity: '≥50'}],
          min_order_quantity: 50,
        },
      };
    }
    return undefined;
  });

  const r = await collectOffers({title: 'garlic press', imageUrl: 'https://example.test/main.jpg', qty: 50});
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['ali1688_similar_product', 'ali1688_product_search_from_image', 'ali1688_product_request'],
  );
  assert.equal(calls[1].args.image_url, 'https://example.test/main.jpg');
  assert.equal(r.counts.priced, 1);
  assert.equal(r.offers[0].source, 'image');
  assert.equal(r.offers[0].unitPriceCny, 7);
  assert.equal(r.sources.length, 2);
});

test('collectOffers：详情没有阶梯价 → 缺价如实记（不拿列表挂牌价冒充）', async () => {
  fakeMcp((tool) => {
    if (tool === 'ali1688_similar_product') {
      return {data: [{product_id: 'x1', title: '光板', price: 6.6, sales_of_30d: 1, min_order_quantity: 10}]};
    }
    if (tool === 'ali1688_product_request') {
      return {data: {title: '光板', wholesale_price_range: [], min_order_quantity: 10}};
    }
    return undefined;
  });
  const r = await collectOffers({title: 'no tier offer', qty: 100});
  assert.equal(r.offers.length, 1);
  assert.equal(r.offers[0].unitPriceCny, null, '列表挂牌价 6.6 不是报价，不许拿来当单价');
  assert.equal(r.offers[0].priceReason, 'no-tier');
  assert.equal(r.offers[0].tierCount, 0);
  assert.equal(r.counts.unpriced, 1);
  assert.equal(compareVerdict(compareOffers(r.offers, {qty: r.qty})).verdict, 'insufficient');
});

test('collectOffers：英文标题可传中文 keyword 覆盖；搜不到时字符串响应按失败留痕', async () => {
  const calls = fakeMcp((tool, args) => {
    if (tool === 'ali1688_similar_product') {
      assert.equal(args.search_name, '压蒜器 手动 蒜泥器', '中文 keyword 优先于英文标题');
      return '未找到相关类目'; // 2026-12-01 实测：1688 搜不到时返回字符串，不是空数组
    }
    return undefined;
  });
  const r = await collectOffers({title: 'garlic press', keyword: '压蒜器 手动 蒜泥器', qty: 60});
  assert.equal(calls.length, 1, '没有主图就不再发图搜');
  assert.equal(r.keyword, '压蒜器 手动 蒜泥器');
  assert.equal(r.counts.candidates, 0);
  assert.equal(r.counts.priced, 0);
  assert.ok(
    r.log.some((l) => l.ok === false && /未找到相关类目/.test(l.error)),
    '字符串错误必须留痕，不能当"没货"',
  );
  assert.equal(compareVerdict(compareOffers(r.offers, {qty: r.qty})).verdict, 'insufficient');
});

test('collectOffers：标题和图都没有 → 直接报错（不静默发空结果）', async () => {
  await assert.rejects(() => collectOffers({}), /需要 title \/ keyword \/ imageUrl/);
});

test('collectOffers：MCP 额度用尽要炸出来，不许读成"没货"', async () => {
  fakeMcp(() => '次数已达到上限，请升级您的套餐');
  await assert.rejects(() => collectOffers({title: 'quota test'}), /额度已用尽/);
});

test('collectOffers：额度守卫触发 BudgetExceeded 时向上抛（调用方要停）', async () => {
  const {startRun} = await import('../platforms/core/budget.mjs');
  fakeMcp((tool) => {
    if (tool === 'ali1688_similar_product') {
      return {data: [{product_id: 'b1', title: '额度品', price: 5, sales_of_30d: 1, min_order_quantity: 1}]};
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {title: '额度品', wholesale_price_range: [{price: '5', purchase_quantity: '≥1'}], min_order_quantity: 1},
      };
    }
    return undefined;
  });
  startRun({label: 'supply-compare.test', maxCalls: 1}); // 只够搜一次，详情必须被拦
  await assert.rejects(() => collectOffers({title: 'budget test'}), /调用上限/);
  startRun({label: 'reset', maxCalls: null}); // 恢复，别影响后面的测试
});
