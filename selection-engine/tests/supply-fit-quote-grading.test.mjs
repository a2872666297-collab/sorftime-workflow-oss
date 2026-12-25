// supply-fit 测试（续）：2026-12-18 起因“详情拿不到 / 异常文本 / 过筛同类挂牌价”引出的报价分级与 B 级中位价口径。
// 离线：joinSupply 的 MCP 端点由 _offline.mjs 的假 fetch 顶上，不发真实请求。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';
import {TEST_FX, clearFxSnapshot, setFxSnapshot} from './_fx.mjs';

offlineEnv();
const {joinSupply} = await import('../economics/supply-join.mjs');

test('joinSupply（2026-12-18 修）：中文搜词没拿到就不拿英文标题硬搜 1688；过筛同类查详情全回“暂无相关数据”时如实写原因、不写成“全判不同款”，同一个 offer 只查一次详情', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/coaster-1.jpg', 'https://example.test/coaster-2.jpg'],
          product_info: '["Item Weight","0.3 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      throw new Error('本地模型没给出中文搜词时，不许拿英文标题去搜 1688');
    }
    if (tool === 'ali1688_product_search_from_image') {
      return {
        data: [
          {
            product_id: 'same-1',
            title: '书本造型实木杯垫木制隔热垫',
            price: 0,
            sales_of_30d: 20,
            min_order_quantity: 1,
          },
          {product_id: 'same-2', title: '复古书籍造型实木杯垫', price: 0, sales_of_30d: 5, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });

  const runLocal = async (name, input) => {
    if (name === 'supply-query') {
      return {ok: false, errors: ['queries 必须包含 1 到 2 个中文搜词']};
    }
    if (name === 'supply-screen') {
      return {
        ok: true,
        value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '木质书籍造型杯垫，匹配'}))},
      };
    }
    throw new Error(`unexpected local task: ${name}`);
  };

  const res = await joinSupply({
    id: 'B0GFYFTX88',
    platform: 'amazon',
    product: {title: 'The Coaster Library', price: 34.99},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });

  assert.equal(
    calls.some((c) => c.tool === 'ali1688_similar_product'),
    false,
    '英文标题搜 1688 只搜出无关货，不应浪费这次调用',
  );
  const detailIds = calls.filter((c) => c.tool === 'ali1688_product_request').map((c) => c.args.product_id);
  assert.deepEqual(detailIds, ['same-1', 'same-2'], '两张图搜回同一批 offer：每个 productId 只查一次详情');
  assert.equal(res.quote, null);
  assert.equal(res.supplyMatch, null, '筛出过同类但详情没数据，不能写成“全判不同款”（same:false）');
  assert.ok(res.missing.includes('1688 报价'));
  assert.ok(
    res.caveats.some((c) =>
      /同款初筛留了 2 条同类，但查详情没拿到报价（2 条回"暂无相关数据"）：是详情接口没正常返回（链接失效或接口报错），不是没同款、不是没货/.test(
        c,
      ),
    ),
    '原因必须写清：同类过了筛，是详情接口没正常返回',
  );
  assert.equal(
    res.caveats.some((c) => /均被本地模型判为不同款|自动找货被拒收/.test(c)),
    false,
    '不能把接口没返回写成模型判不同款',
  );
  assert.ok(res.log.some((x) => x.step === 'ali1688.keyword_skipped' && x.skipped === true));
  assert.equal(
    res.log.some((x) => String(x.step ?? '').startsWith('ali1688.keyword_search')),
    false,
    '跳过搜词的日志不能以 ali1688.keyword_search 开头，否则 account 的 keywordSearchUsed 会把“跳过”当成“跑过”',
  );
});

test('joinSupply（2026-12-18 修）：同类与不同款混在一起且详情回“暂无相关数据”时，不能判成“全判不同款”（事故同型）', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/coaster.jpg'],
          product_info: '["Item Weight","0.3 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {
            product_id: 'same-1',
            title: '书本造型实木杯垫木制隔热垫',
            price: 0,
            sales_of_30d: 20,
            min_order_quantity: 1,
          },
          {product_id: 'wrong-1', title: '陶瓷马克杯', price: 3, sales_of_30d: 99, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });
  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['书籍造型杯垫'], reason: '木质书籍造型杯垫'}};
    if (name === 'supply-screen') {
      return {
        ok: true,
        value: {
          items: input.offers.map((o) =>
            /杯垫/.test(o.title)
              ? {id: o.id, same: true, reason: '木质书籍造型杯垫，匹配'}
              : {id: o.id, same: false, reason: '陶瓷马克杯，品类不符'},
          ),
        },
      };
    }
    throw new Error(`unexpected local task: ${name}`);
  };

  const res = await joinSupply({
    id: 'B0GFYFTX88',
    platform: 'amazon',
    product: {title: 'The Coaster Library', price: 34.99},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });

  assert.ok(calls.some((c) => c.tool === 'ali1688_similar_product' && c.args.search_name === '书籍造型杯垫'));
  assert.equal(res.quote, null);
  assert.equal(
    res.supplyMatch,
    null,
    '有同类（1 条）也有被拒（1 条）时，旧代码会因 rejectedCount>0 误判 same:false；这里必须为 null',
  );
  assert.equal(
    res.caveats.some((c) => /均被本地模型判为不同款|自动找货被拒收/.test(c)),
    false,
    '不能因为同时有被拒的候选，就写成“全判不同款”',
  );
  assert.ok(
    res.caveats.some((c) =>
      /同款初筛留了 1 条同类，但查详情没拿到报价（1 条回"暂无相关数据"）：是详情接口没正常返回（链接失效或接口报错），不是没同款、不是没货/.test(
        c,
      ),
    ),
  );
});

test('joinSupply（2026-12-18 修）：详情回的不是“暂无相关数据”而是别的字符串时，如实写异常文本，不冒充实测到“暂无相关数据”', async () => {
  fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {data: {main_image: ['https://example.test/x.jpg'], product_info: '["Item Weight","0.3 kg"]'}};
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [{product_id: 'same-1', title: '木质书本造型杯垫', price: 0, sales_of_30d: 3, min_order_quantity: 1}],
      };
    }
    if (tool === 'ali1688_product_request') return '接口繁忙，请稍后再试';
    return undefined;
  });
  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['杯垫'], reason: '杯垫'}};
    if (name === 'supply-screen') {
      return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '木质杯垫，匹配'}))}};
    }
    throw new Error(`unexpected local task: ${name}`);
  };
  const res = await joinSupply({
    id: 'B0TEST00010',
    platform: 'amazon',
    product: {title: 'Book Coasters', price: 29.99},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });
  assert.equal(res.quote, null);
  assert.equal(res.supplyMatch, null);
  const note = res.caveats.find((c) => /同款初筛留了 1 条同类/.test(c)) ?? '';
  assert.match(note, /1 条返回异常文本/);
  assert.doesNotMatch(note, /暂无相关数据/);
});

test('joinSupply（2026-12-18 用户口径）：详情拿不到但过筛同类有挂牌价 → 取中位数作为 B 级采购报价进成本；低于售价 2% 的可疑 C 级低价剔除', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/coaster.jpg'],
          product_info: '["Item Weight","0.5 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {product_id: 'b-20', title: '书本造型实木杯垫', price: 20, sales_of_30d: 10, min_order_quantity: 10},
          {product_id: 'b-30', title: '复古书籍造型实木杯垫', price: 30, sales_of_30d: 8, min_order_quantity: 10},
          {product_id: 'b-40', title: '木质书籍造型杯垫', price: 40, sales_of_30d: 5, min_order_quantity: 10},
          {product_id: 'c-2', title: '杯垫单件配件', price: 2, sales_of_30d: 99, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });
  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['杯垫'], reason: '书籍造型杯垫'}};
    if (name === 'supply-screen') {
      return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '木制杯垫，匹配'}))}};
    }
    throw new Error(`unexpected local task: ${name}`);
  };
  const res = await joinSupply({
    id: 'B0TEST00011',
    platform: 'amazon',
    product: {title: 'Book Coasters', price: 30},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });
  assert.ok(calls.some((c) => c.tool === 'ali1688_product_request'));
  assert.equal(res.quote?.priceBasis, 'similar-listing', 'B 级报价口径要标成相似商品挂牌价，不冒充 own-offer 详情价');
  assert.equal(res.quote?.unitPriceCny, 30, '过筛同类挂牌价 [20,30,40] 的中位数（2 元低于售价 2% 按 C 级剔除）');
  assert.equal(res.quote?.stockCount, null, 'B 级挂牌价拿不到库存，不许编库存');
  assert.match(res.quote?.matchReason ?? '', /B 级相似商品挂牌价/);
  assert.equal(res.supplyMatch?.same, true);
  assert.match(res.supplyMatch?.why ?? '', /B 级相似商品挂牌价/);
  assert.ok(
    res.caveats.some((c) =>
      /1688 报价为 B 级（相似商品挂牌价参考）：3 条过筛同类挂牌价中位 ¥30（最低 ¥20 \/ 最高 ¥40，已剔除 1 条疑似单件\/配件的 C 级低价）；按口径直接当采购报价算账/.test(
        c,
      ),
    ),
    '报告必须写清 B 级来源、区间与剔除的 C 级低价',
  );
  assert.equal(res.economics?.inputs?.cogs?.source, 'derived');
  assert.match(res.economics?.inputs?.cogs?.basis ?? '', /B 级相似商品挂牌价参考：3 条过筛同类挂牌价中位 ¥30/);
});

test('joinSupply（2026-12-18 用户口径）：过筛同类的挂牌价全低于售价 2% → 按 C 级全部剔除，不生成 B 级报价', async () => {
  fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {data: {main_image: ['https://example.test/cheap.jpg'], product_info: '["Item Weight","0.5 kg"]'}};
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {product_id: 'c-1', title: '杯垫单件小配件', price: 1, sales_of_30d: 50, min_order_quantity: 1},
          {product_id: 'c-2', title: '杯垫配件', price: 2, sales_of_30d: 50, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });
  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['杯垫'], reason: '杯垫'}};
    if (name === 'supply-screen') {
      return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '杯垫配件'}))}};
    }
    throw new Error(`unexpected local task: ${name}`);
  };
  const res = await joinSupply({
    id: 'B0TEST00012',
    platform: 'amazon',
    product: {title: 'Book Coasters', price: 100},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });
  assert.equal(res.quote, null, 'C 级价格不能当采购报价');
  assert.equal(res.supplyMatch, null);
  assert.equal(
    res.caveats.some((c) => /1688 报价为 B 级/.test(c)),
    false,
  );
  assert.ok(res.log.some((x) => x.step === 'ali1688.b_grade_quote' && x.ok === false && x.cDropped === 2));
});

test('joinSupply（B级）：非美元站用 priceUsd 折 USD 做 2% 过滤；缺汇率时不生成 B 级报价（不静默跳过 C 级过滤）', async () => {
  const mk = () => {
    fakeMcp((tool) => {
      if (tool === 'product_content') {
        return {data: {main_image: ['https://example.test/coaster.jpg'], product_info: '["Item Weight","0.5 kg"]'}};
      }
      if (tool === 'ali1688_similar_product') {
        return {
          data: [
            {product_id: 'b-20', title: '木质书本杯垫', price: 20, sales_of_30d: 10, min_order_quantity: 10},
            {product_id: 'b-30', title: '木质书本杯垫', price: 30, sales_of_30d: 8, min_order_quantity: 10},
            {product_id: 'b-40', title: '木质书本杯垫', price: 40, sales_of_30d: 5, min_order_quantity: 10},
            {product_id: 'c-2', title: '杯垫配件', price: 2, sales_of_30d: 99, min_order_quantity: 1},
          ],
        };
      }
      if (tool === 'ali1688_product_request') return '暂无相关数据';
      return undefined;
    });
    return async (name, input) => {
      if (name === 'supply-query') return {ok: true, value: {queries: ['杯垫'], reason: '杯垫'}};
      if (name === 'supply-screen') {
        return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '木质杯垫'}))}};
      }
      throw new Error(`unexpected local task: ${name}`);
    };
  };
  const base = {
    id: 'B0TEST00013',
    platform: 'amazon',
    product: {title: 'Book Coasters', price: 999, priceUsd: 30, currency: 'MYR'},
    marketRec: {name: 'Bar Coasters', currency: 'MYR'},
    quantity: 100,
    useLocal: true,
  };
  const ok = await joinSupply({...base, runLocal: mk()});
  assert.equal(ok.quote?.unitPriceCny, 30, 'priceUsd=30 折 USD×7.2=216，2%=4.32，2 元仍按 C 级剔除');

  clearFxSnapshot();
  try {
    const noFx = await joinSupply({...base, runLocal: mk()});
    assert.equal(noFx.quote, null, '缺汇率就剔不了 C 级：不生成 B 级报价');
    assert.ok(noFx.caveats.some((c) => /缺有效零售价或可用汇率，无法按 2% 剔除 C 级低价，未生成 B 级采购报价/.test(c)));
    assert.ok(noFx.log.some((x) => x.step === 'ali1688.b_grade_quote' && x.ok === false));
  } finally {
    setFxSnapshot(TEST_FX);
  }
});

test('joinSupply（B级）：详情已判材质不符的 offer 挂牌价不得混进 B 级中位数（多轮搜索重叠也不许被加回）', async () => {
  const data = [
    {product_id: 'bad-mat', title: '玻璃书本杯垫 5件装', price: 500, sales_of_30d: 99, min_order_quantity: 1},
    {product_id: 'ok-20', title: '木质书本杯垫 5件装', price: 20, sales_of_30d: 10, min_order_quantity: 10},
    {product_id: 'ok-30', title: '木质书本杯垫 5件装', price: 30, sales_of_30d: 8, min_order_quantity: 10},
    {product_id: 'ok-40', title: '木质书本杯垫 5件装', price: 40, sales_of_30d: 5, min_order_quantity: 10},
  ];
  fakeMcp((tool, args) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/coaster-a.jpg', 'https://example.test/coaster-b.jpg'],
          product_info: '["Item Weight","0.5 kg"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product' || tool === 'ali1688_product_search_from_image') {
      return {data};
    }
    if (tool === 'ali1688_product_request') {
      if (args.product_id === 'bad-mat') return {data: {title: '玻璃书本杯垫 5件装'}};
      return '暂无相关数据';
    }
    return undefined;
  });
  const runLocal = async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['杯垫'], reason: '杯垫'}};
    if (name === 'supply-screen') {
      return {ok: true, value: {items: input.offers.map((o) => ({id: o.id, same: true, reason: '杯垫'}))}};
    }
    throw new Error(`unexpected local task: ${name}`);
  };
  const res = await joinSupply({
    id: 'B0TEST00014',
    platform: 'amazon',
    product: {title: 'Wooden Book Coasters 5 Pack', price: 30},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
    useLocal: true,
    runLocal,
  });
  assert.equal(res.quote?.unitPriceCny, 30, '材质不符的 500 元报价被剔除，中位仍是 30');
  assert.match(res.quote?.matchReason ?? '', /3 条过筛同类/);
});

test('joinSupply（2026-12-18 复核修）：详情全零占位链路——带 placeholder/D 级 unknown 下去、missing 列 1688 报价、不按 0 元算到岸成本或毛利', async () => {
  const calls = fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://example.test/placeholder.jpg'],
          product_info: '["Item Weight","0.3 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') {
      return {
        data: [{product_id: 'zero-1', title: '木质杯垫', price: 0, sales_of_30d: 0, min_order_quantity: 0}],
      };
    }
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          title: '木质杯垫',
          price: 0,
          stock_count: 0,
          sales_of_30d: 0,
          min_order_quantity: 0,
          wholesale_price_range: [],
        },
      };
    }
    if (tool === 'ali1688_product_search_from_image') return {data: []};
    return undefined;
  });

  const res = await joinSupply({
    id: 'B0TEST00015',
    platform: 'amazon',
    product: {title: 'Wooden Coasters Set', price: 30},
    marketRec: {name: 'Bar Coasters'},
    quantity: 100,
  });

  assert.ok(
    calls.some((c) => c.tool === 'ali1688_product_request'),
    '应真的查了 1688 详情',
  );
  assert.equal(res.quote?.placeholder, true);
  assert.equal(res.quote?.unitPriceCny, null);
  assert.equal(res.quote?.grade, 'D');
  assert.match(res.quote?.placeholderReason ?? '', /全零占位/);
  assert.equal(res.economics, null, '占位报价不得进成本表算假毛利');
  assert.equal(res.landed, null, '占位报价不得按 0 元算到岸成本');
  assert.ok(res.missing.includes('1688 报价'));
  assert.ok(
    res.caveats.some((c) => /全零占位/.test(c) && /不是 0 元\/没货/.test(c)),
    JSON.stringify(res.caveats),
  );
  assert.ok(res.log.some((x) => x.step === 'ali1688.quote_grade' && x.grade === 'D' && x.ok === true));
});
