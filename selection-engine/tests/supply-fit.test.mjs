// supply-fit 测试：起订量（MOQ）对试水件数的四档判定 + 占用资金 + 链路透传。
//
// 纪律（对应 task-8，失败即口径被改坏）：
//   1) moq 缺 ≠ 1 件起订：缺就是 null → unknown，绝不默认；
//   2) 边界写死并在此钉住：moq ≤ qty = fits；qty < moq ≤ 3×qty = negotiate；moq > 3×qty = bulk-only；
//      判定用原始比值，不看四舍五入后的 multiple；
//   3) 资金只认到岸成本（USD/单位）：缺成本两栏 null 但 verdict 照判；售价不参与，本函数不另算汇率；
//   4) rowFromSupply 把 quote.moq 原样带进算账行，null 也带（null 是信息，不是缺字段）。
// 2026-12-18 起的报价分级 / 无数据口径 / B 级中位价用例拆到同目录 supply-fit-quote-grading.test.mjs。
//
// 本文件不发任何真实请求：joinSupply 的 MCP 端点由 _offline.mjs 的假 fetch 顶上；
// 必须先建离线环境再 import 走 guardedCall 的模块，否则调用台账会写进真实 out/audit。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';

offlineEnv();
const {assessSupplyFit, NEGOTIATE_MAX_MULTIPLE} = await import('../economics/supply-fit.mjs');
const {runBatch} = await import('../analyzers/supply-batch.mjs');
const {joinSupply} = await import('../economics/supply-join.mjs');

test('判定线写死 3 倍；返回对象形状固定为 9 个字段', () => {
  assert.equal(NEGOTIATE_MAX_MULTIPLE, 3, '改边界必须先改任务口径，改完要让这条失败再改测试');

  const r = assessSupplyFit({moq: 500, qty: 150, unitCostPerPackage: 2.5});
  assert.deepEqual(
    Object.keys(r).sort(),
    ['actionable', 'moq', 'moqCapitalUsd', 'multiple', 'note', 'ok', 'qty', 'qtyCapitalUsd', 'verdict'],
    '返回契约多一个少一个字段都算改了口径',
  );
  assert.equal(typeof r.ok, 'boolean');
  assert.equal(typeof r.note, 'string');
  assert.equal(typeof r.actionable, 'string');
  assert.ok(r.note.length > 0 && r.actionable.length > 0, 'note / actionable 不许为空');
});

test('起订量 ≤ 试水件数 → fits（边界：正好等于也是 fits）', () => {
  const equal = assessSupplyFit({moq: 150, qty: 150, unitCostPerPackage: 2.5});
  assert.equal(equal.verdict, 'fits');
  assert.equal(equal.ok, true, 'ok 只回答"能不能按试水件数直接下单"');
  assert.equal(equal.moq, 150);
  assert.equal(equal.qty, 150);
  assert.equal(equal.multiple, 1);
  assert.equal(equal.moqCapitalUsd, 375, '150 件 × 2.5 美元/件');
  assert.equal(equal.qtyCapitalUsd, 375);
  assert.equal(equal.note, '可以按试水件数下单');

  // 起订量比试水还小（0.3 倍）：一样 fits，供应商能做更小的单不构成障碍
  const smaller = assessSupplyFit({moq: 50, qty: 150});
  assert.equal(smaller.verdict, 'fits');
  assert.equal(smaller.multiple, 0.3);
});

test('试水 +1 件 → negotiate（刚越过 fits 边界就要谈，不再算"能做"）', () => {
  const r = assessSupplyFit({moq: 151, qty: 150, unitCostPerPackage: 2});
  assert.equal(r.verdict, 'negotiate');
  assert.equal(r.ok, false);
  assert.equal(r.multiple, 1, '151÷150=1.0067 → 保留一位小数是 1.0');
  assert.equal(r.moqCapitalUsd, 302);
  assert.equal(r.qtyCapitalUsd, 300);
  assert.match(r.note, /谈小单或把试水提到 151 件/);
});

test('3× 是 negotiate 上界，3×+1 就 bulk-only；判定不看四舍五入后的倍数', () => {
  const upper = assessSupplyFit({moq: 450, qty: 150, unitCostPerPackage: 1.5});
  assert.equal(upper.verdict, 'negotiate', '正好 3 倍：还能谈，不判整批');
  assert.equal(upper.moqCapitalUsd, 675);
  assert.equal(upper.qtyCapitalUsd, 225);
  assert.match(upper.note, /谈小单|把试水提到 450 件/);

  const over = assessSupplyFit({moq: 451, qty: 150, unitCostPerPackage: 1.5});
  assert.equal(over.verdict, 'bulk-only', '451 > 3×150，原始比值超线就是 bulk-only');
  assert.equal(over.multiple, 3, '451÷150=3.0067 → 展示成 3.0；倍数只用于展示，不参与判定');
  assert.equal(over.ok, false);
  assert.match(over.note, /整批压货/);
  assert.match(over.note, /换供应商/);
});

test('起订量缺失 → unknown，绝不默认 1 件（0 / -1 / 认不出都算缺失）', () => {
  const base = {qty: 150, unitCostPerPackage: 2.5};
  const r = assessSupplyFit({...base, moq: null});
  assert.equal(r.verdict, 'unknown');
  assert.equal(r.ok, false);
  assert.equal(r.moq, null);
  assert.equal(r.multiple, null);
  assert.equal(r.moqCapitalUsd, null, '起订量都不知道，占用资金算不出');
  assert.equal(r.qtyCapitalUsd, 375, '试水件数占用与起订量无关，能算就算');
  assert.equal(r.note, '报价没给起订量，下单前必须问');

  for (const moq of [undefined, '', 0, -1, '面议', NaN, Infinity]) {
    assert.equal(assessSupplyFit({...base, moq}).verdict, 'unknown', `moq=${String(moq)} 应判 unknown`);
  }
});

test('试水件数缺失或为 0 → unknown（0 不是"任意量都能做"），起订量占用照算', () => {
  for (const qty of [null, undefined, 0, -1, '', NaN]) {
    const r = assessSupplyFit({moq: 500, qty, unitCostPerPackage: 1});
    assert.equal(r.verdict, 'unknown', `qty=${String(qty)} 判不了能不能小单`);
    assert.equal(r.ok, false);
    assert.equal(r.moq, 500);
    assert.equal(r.qty, null);
    assert.equal(r.multiple, null);
    assert.equal(r.moqCapitalUsd, 500, '起订量占用资金不依赖试水件数');
    assert.equal(r.qtyCapitalUsd, null);
    assert.match(r.note, /试水件数/);
  }
});

test('起订量是字符串 "500" 也按数字判；带千分位的写法同样认', () => {
  const fromString = assessSupplyFit({moq: '500', qty: 200, unitCostPerPackage: 0.5});
  const fromNumber = assessSupplyFit({moq: 500, qty: 200, unitCostPerPackage: 0.5});
  assert.deepEqual(fromString, fromNumber, '字符串与数字必须同结论');
  assert.equal(fromString.verdict, 'negotiate');
  assert.equal(fromString.moq, 500);
  assert.equal(typeof fromString.moq, 'number');
  assert.equal(fromString.multiple, 2.5);

  const big = assessSupplyFit({moq: '1,000', qty: '300'});
  assert.equal(big.moq, 1000);
  assert.equal(big.qty, 300);
  assert.equal(big.multiple, 3.3);
  assert.equal(big.verdict, 'bulk-only');
});

test('缺到岸单价 → 资金两栏 null，verdict 照判；售价不参与资金（不拿零售价冒充成本）', () => {
  const noCost = assessSupplyFit({moq: 500, qty: 150, unitCostPerPackage: null, price: 25});
  assert.equal(noCost.verdict, 'bulk-only', '判"能不能小单"不依赖成本');
  assert.equal(noCost.multiple, 3.3);
  assert.equal(noCost.moqCapitalUsd, null);
  assert.equal(noCost.qtyCapitalUsd, null);

  // 同一 moq/qty/到岸成本，售价不同必须同结果：资金只乘成本
  const a = assessSupplyFit({moq: 500, qty: 150, unitCostPerPackage: 2, price: 25});
  const b = assessSupplyFit({moq: 500, qty: 150, unitCostPerPackage: 2});
  assert.deepEqual(a, b);
  assert.equal(a.moqCapitalUsd, 1000);
  assert.equal(a.qtyCapitalUsd, 300);
});

test('rowFromSupply 透传起订量：quote.moq → row.moq，null 就 null（旧形状 minOrderQty 兜底）', async () => {
  const products = [{id: 'B0AAAAAAA1'}, {id: 'B0AAAAAAA2'}, {id: 'B0AAAAAAA3'}, {id: 'B0AAAAAAA4'}];
  const quotes = {
    B0AAAAAAA1: {productId: 'offer-1', moq: 500},
    B0AAAAAAA2: {productId: 'offer-2', moq: null},
    B0AAAAAAA3: {productId: 'offer-3', minOrderQty: 300},
    B0AAAAAAA4: {productId: 'offer-4'},
  };
  const res = await runBatch({
    products,
    join: async ({asin}) => ({
      asin,
      quote: quotes[asin],
      economics: {values: {grossMarginPct: 20, impliedAcosPct: 10}},
    }),
  });

  assert.equal(res.rows[0].moq, 500);
  assert.equal(res.rows[1].moq, null, '报价给了但 moq 是 null → 行上也必须是 null');
  assert.equal(res.rows[2].moq, 300, '旧形状只有 quote.minOrderQty 也不许丢');
  assert.equal(res.rows[3].moq, null, 'quote 里没有起订量 → null，绝不默认 1');
  for (const row of res.rows) assert.ok('moq' in row, '算账行必须带 moq 字段（null 也算带）');
});

test('joinSupply：1688 原始字段 min_order_quantity 接到 quote.moq（离线假端点）', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/main.jpg'],
          product_info: '["Item Weight","0.535 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [{product_id: 'offer-1', title: 'test offer', price: 8.4, sales_of_30d: 10, min_order_quantity: 500}],
      };
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          product_id: 'offer-1',
          title: 'test offer detail',
          store_name: 'store',
          url: 'https://detail.1688.com/offer/offer-1.html',
          wholesale_price_range: [{price: '8.4', purchase_quantity: '≥500'}],
          min_order_quantity: 500,
        },
      };
    }
    return undefined;
  });

  const res = await joinSupply({
    id: 'B0TEST00001',
    platform: 'amazon',
    product: {title: 'test product'},
    quantity: 500,
  });
  assert.ok(
    calls.some((c) => c.tool === 'ali1688_product_request'),
    '应查过 1688 详情',
  );
  assert.ok(res.quote, '采购量满足起订量，应拿到报价');
  assert.equal(res.quote.moq, 500, 'min_order_quantity=500 必须出现在 quote.moq');
  assert.equal(res.quote.minOrderQty, 500, '老的解析名同值，不能改口径');
});

test('joinSupply（2026-12-08 修）：调用方已经取过 Listing 内容就不再取第二遍；没给才自己取', async () => {
  const stub = (tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/main.jpg'],
          product_info: '["Item Weight","0.535 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [{product_id: 'offer-1', title: 'test offer', price: 8.4, sales_of_30d: 10, min_order_quantity: 1}],
      };
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          product_id: 'offer-1',
          title: 'test offer detail',
          store_name: 'store',
          url: 'https://detail.1688.com/offer/offer-1.html',
          wholesale_price_range: [{price: '8.4', purchase_quantity: '≥1'}],
          min_order_quantity: 1,
        },
      };
    }
    return undefined;
  };
  // 没给内容：自己取一次
  let calls = fakeMcp(stub);
  const fresh = await joinSupply({
    id: 'B0TEST00009',
    platform: 'amazon',
    product: {title: 'test product'},
    quantity: 150,
  });
  assert.equal(calls.filter((c) => c.tool === 'product_content').length, 1);
  assert.ok(fresh.quote, '有阶梯价就该出报价');
  // 给了深挖档案里那一份（映射后的记录：统一字段 + 原始字段）：一次都不取，重量 / 件数照旧从属性里读出来
  // （2026-12-08 真跑：同一次深挖里 product_content 取了两遍，每遍都花调用）
  const {fromProductContent} = await import('../platforms/amazon/product.mjs');
  const content = fromProductContent(stub('product_content'));
  calls = fakeMcp(stub);
  const reuse = await joinSupply({
    id: 'B0TEST00009',
    platform: 'amazon',
    product: {title: 'test product'},
    quantity: 150,
    content,
  });
  assert.equal(calls.filter((c) => c.tool === 'product_content').length, 0, '同一份内容不许取第二遍');
  assert.ok(reuse.quote);
  assert.equal(
    reuse.unitBasis.packageWeightKg,
    fresh.unitBasis.packageWeightKg,
    '重量从传进来的属性里读，和现取的一致',
  );
  assert.equal(reuse.unitBasis.itemsPerPackage, fresh.unitBasis.itemsPerPackage);
  // 给的是原始回包（带 data）也认
  calls = fakeMcp(stub);
  const rawPass = await joinSupply({
    id: 'B0TEST00009',
    platform: 'amazon',
    product: {title: 'test product'},
    quantity: 150,
    content: stub('product_content'),
  });
  assert.equal(calls.filter((c) => c.tool === 'product_content').length, 0);
  assert.equal(rawPass.unitBasis.packageWeightKg, fresh.unitBasis.packageWeightKg);
});

test('joinSupply：detail 没给起订量时 quote.moq 是 null，不默认 1 件', async () => {
  fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {data: {main_image: null, product_info: '["Item Weight","0.535 kg","Number of Items","1"]'}};
    }
    if (tool === 'ali1688_similar_product') {
      return {data: [{product_id: 'offer-2', title: 'test offer 2', price: 8.4, sales_of_30d: 5}]};
    }
    if (tool === 'ali1688_product_request') {
      return {data: {product_id: 'offer-2', title: 'no moq offer', wholesale_price_range: [{price: '8.4'}]}};
    }
    return undefined;
  });

  const res = await joinSupply({id: 'B0TEST00002', platform: 'amazon', product: {title: 'test product'}, quantity: 10});
  assert.ok(res.quote, '有阶梯价就该出报价');
  assert.equal(res.quote.moq, null);
  assert.equal(res.quote.minOrderQty, null);
});

test('joinSupply：采购量低于起订量时直接不给报价，这种场景 moq 带不出来（本次不动的算账逻辑）', async () => {
  fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {data: {main_image: null, product_info: '["Item Weight","0.535 kg","Number of Items","1"]'}};
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [{product_id: 'offer-3', title: 'bulk offer', price: 8.4, sales_of_30d: 99, min_order_quantity: 500}],
      };
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          product_id: 'offer-3',
          title: 'bulk offer detail',
          wholesale_price_range: [{price: '8.4', purchase_quantity: '≥500'}],
          min_order_quantity: 500,
        },
      };
    }
    return undefined;
  });

  const res = await joinSupply({
    id: 'B0TEST00003',
    platform: 'amazon',
    product: {title: 'test product'},
    quantity: 150,
  });
  assert.equal(res.quote, null, 'price-tiers 判 below-moq：不拿第一层价冒充 150 件能拿到的价');
  assert.ok(res.missing.includes('1688 报价'));
});

test('joinSupply（2026-12-03 修）：开启本地模型后先转中文搜 1688，查报价前踢掉 0.5 元塑料猫食盆，只采真木质毛线碗并把标题写进成本依据', async () => {
  const calls = fakeMcp((tool, args) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/cat-bowl.jpg'],
          product_info: '["Item Weight","0.449 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {
            product_id: 'fake-pet-bowl',
            title: '家用猫碗塑料碗猫咪幼猫食盆宠物碗',
            price: 0.5,
            sales_of_30d: 9999,
            min_order_quantity: 1,
          },
          {
            product_id: 'real-wood-bowl',
            title: '精美圆形毛线木碗 木质毛线碗日式编织毛线碗',
            price: 23,
            sales_of_30d: 2475,
            min_order_quantity: 1,
          },
        ],
      };
    }
    if (tool === 'ali1688_product_request') {
      if (args.product_id === 'fake-pet-bowl') throw new Error('塑料猫食盆已被初筛踢掉，绝不该花额度查它报价');
      return {
        data: {
          product_id: 'real-wood-bowl',
          title: '精美圆形毛线木碗 木质毛线碗日式编织毛线碗',
          store_name: '曹县木制品厂',
          url: 'https://detail.1688.com/offer/real-wood-bowl.html',
          wholesale_price_range: [{price: '23', purchase_quantity: '≥1'}],
          min_order_quantity: 1,
        },
      };
    }
    return undefined;
  });

  const runLocal = async (name, input) => {
    if (name === 'supply-query') {
      return {ok: true, value: {queries: ['木质毛线碗', '猫咪木质毛线碗'], reason: '提取核心材质与品类'}};
    }
    if (name === 'supply-screen') {
      return {
        ok: true,
        value: {
          items: input.offers.map((o) => ({
            id: o.id,
            same: /毛线木碗|木质毛线碗/.test(o.title),
            reason: /毛线木碗|木质毛线碗/.test(o.title) ? '同为木质毛线碗' : '塑料宠物食盆不符',
          })),
        },
      };
    }
    throw new Error(`unexpected local task: ${name}`);
  };

  const res = await joinSupply({
    id: 'B0F8NQP59J',
    platform: 'amazon',
    product: {title: 'Wooden Cat Yarn Bowl, Large Polished Crochet Bowl', price: 32.99},
    marketRec: {name: 'Yarn Storage', quality: {returnRate: 3.56}},
    quantity: 150,
    useLocal: true,
    runLocal,
  });

  const searchCall = calls.find((c) => c.tool === 'ali1688_similar_product');
  assert.equal(searchCall.args.search_name, '木质毛线碗', '应优先用本地模型生成的中文采购词搜 1688');
  assert.equal(
    calls.some((c) => c.tool === 'ali1688_product_request' && c.args.product_id === 'fake-pet-bowl'),
    false,
    '假低价塑料猫盆不许查详情',
  );
  assert.equal(res.quote?.productId, 'real-wood-bowl');
  assert.equal(res.quote?.unitPriceCny, 23);
  assert.equal(res.supplyMatch?.same, true);
  assert.equal(res.supplyMatch?.rejectedCount, 1);
  assert.match(res.economics?.inputs?.cogs?.basis ?? '', /精美圆形毛线木碗/, '成本依据必须展示 1688 货源标题，防黑箱');
  assert.match(res.economics?.inputs?.cogs?.basis ?? '', /本地模型判同款/);
});

test('joinSupply（2026-12-03 修）：1688 所有候选均被判不同款时宁缺毋假——不查假价、不算假毛利、标明拒收原因', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/cat-bowl.jpg'],
          product_info: '["Item Weight","0.449 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product' || tool === 'ali1688_product_search_from_image') {
      return {
        data: [
          {
            product_id: 'wrong-1',
            title: '家用猫碗塑料碗猫咪幼猫食盆',
            price: 0.5,
            sales_of_30d: 8000,
            min_order_quantity: 1,
          },
          {product_id: 'wrong-2', title: '全实木猫爬架猫窝一体', price: 258, sales_of_30d: 100, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') {
      throw new Error('全判不同款时绝不该查 ali1688_product_request');
    }
    return undefined;
  });

  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['木质毛线碗'], reason: '木质毛线碗'}};
    if (name === 'supply-screen') {
      return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: false, reason: '品类或材质均不符'}))}};
    }
    throw new Error(`unexpected local task: ${name}`);
  };

  const res = await joinSupply({
    id: 'B0F8NQP59J',
    platform: 'amazon',
    product: {title: 'Wooden Cat Yarn Bowl, Large Polished Crochet Bowl', price: 32.99},
    marketRec: {name: 'Yarn Storage', quality: {returnRate: 3.56}},
    quantity: 150,
    useLocal: true,
    runLocal,
  });

  assert.equal(
    calls.some((c) => c.tool === 'ali1688_product_request'),
    false,
  );
  assert.equal(res.quote, null, '全不符时拒绝采用假低价');
  assert.equal(res.economics, null, '没有真实货价不算假毛利');
  assert.equal(res.supplyMatch?.same, false);
  assert.ok(res.missing.includes('1688 报价'));
  assert.ok(res.caveats.some((c) => /1688 自动找货被拒收/.test(c)));
});
