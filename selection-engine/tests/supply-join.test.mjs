// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// 供应链串联测试：Amazon 实测重量 × 1688 实测阶梯价 → 到岸成本 → 单件经济
// 断言值全部来自 2026-11-24 真实响应夹具，不是手写期望。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadFixture} from '../platforms/core/capture.mjs';
import {
  parseAttrPairs,
  parseWeightKg,
  extractWeightKg,
  pickCandidateOffers,
  purchasePackages,
} from '../economics/supply-join.mjs';
import {parseWholesaleTiers, unitPriceAtQty} from '../platforms/ali1688/price-tiers.mjs';
import {estimateLandedCost} from '../platforms/ali1688/cost.mjs';

test('product_info 是字符串化 JSON 数组，必须先 parse 再两两配对', () => {
  const content = loadFixture('amazon.product_content.B0BC8VSWC7');
  const raw = content.data.product_info;
  assert.equal(typeof raw, 'string', '实测该字段是字符串，不是数组');
  const pairs = parseAttrPairs(raw);
  assert.ok(pairs.length >= 20, `应解析出多组属性，实际 ${pairs.length}`);
  const weight = pairs.find((p) => p.name === 'Item Weight');
  assert.ok(weight, '必须有 Item Weight');
  assert.equal(weight.value, '3.21 kg');
  // 传脏值不许抛错
  assert.deepEqual(parseAttrPairs('not json'), []);
  assert.deepEqual(parseAttrPairs(null), []);
});

test('重量单位换算：kg / g / lb / oz', () => {
  assert.equal(parseWeightKg('3.21 kg'), 3.21);
  assert.equal(parseWeightKg('3210 g'), 3.21);
  assert.ok(Math.abs(parseWeightKg('1 lb') - 0.45359237) < 1e-8);
  assert.ok(Math.abs(parseWeightKg('16 ounces') - 0.45359237) < 1e-6);
  assert.equal(parseWeightKg('no weight here'), null);
  assert.equal(parseWeightKg(''), null);
});

test('整包重量必须除以件数，否则单件成本会低估 6 倍', () => {
  const content = loadFixture('amazon.product_content.B0BC8VSWC7');
  const w = extractWeightKg(content);
  assert.equal(w.packageWeightKg, 3.21);
  assert.equal(w.itemCount, 6);
  assert.equal(w.weightKgPerUnit, 0.535, '3.21kg ÷ 6 件 = 0.535kg/件');
  assert.match(w.basis, /÷ 6/);
  // 没有件数字段时，整包重即单件重
  const single = extractWeightKg({data: {product_info: '["Item Weight","0.8 kg"]'}});
  assert.equal(single.weightKgPerUnit, 0.8);
});

test('1688 图搜候选：优先销量高的，price=0 不算免费', () => {
  const raw = loadFixture('ali1688.image_search.storage-containers');
  const cands = pickCandidateOffers(raw, {limit: 5});
  assert.ok(cands.length > 0, '真实图搜夹具应有候选');
  assert.ok(cands.length <= 5);
  for (const c of cands) assert.ok(c.productId, '候选必须有 product_id');
  // 按 30 天销量降序
  for (let i = 1; i < cands.length; i++) {
    assert.ok((cands[i - 1].monthlySales ?? 0) >= (cands[i].monthlySales ?? 0));
  }
  assert.deepEqual(pickCandidateOffers(null), []);
});

test('1688 阶梯价字段是对象数组，不是字符串（传错会得到 [object Object]）', () => {
  const d = loadFixture('ali1688.product_request.586139926809').data;
  assert.ok(Array.isArray(d.wholesale_price_range), '实测是数组');
  assert.equal(typeof d.wholesale_price_range[0], 'object');
  const tiers = parseWholesaleTiers(d.wholesale_price_range, {fallbackMoq: d.min_order_quantity});
  assert.equal(tiers.tierCount, 1);
  assert.equal(tiers.minOrderQty, 1);
  const atQty = unitPriceAtQty(tiers, 1);
  assert.equal(atQty.unitPriceCny, 77);
});

test('到岸成本：整包口径 + 头程随采购量摊薄（真实数字）', () => {
  // 真实链路：1688 单件 1.4 元 × 6 件/包 = 8.4 元/包；整包 3.21kg；海运拼箱
  const one = estimateLandedCost({unitPriceCny: 8.4, moq: 1, weightKg: 3.21, quantity: 1, shippingMethod: 'sea-lcl'});
  const ten = estimateLandedCost({unitPriceCny: 8.4, moq: 1, weightKg: 3.21, quantity: 10, shippingMethod: 'sea-lcl'});
  const fifty = estimateLandedCost({
    unitPriceCny: 8.4,
    moq: 1,
    weightKg: 3.21,
    quantity: 50,
    shippingMethod: 'sea-lcl',
  });

  for (const r of [one, ten, fifty]) {
    assert.equal(r.ok, true);
    assert.deepEqual(r.missing, []);
    assert.ok(r.landedCostPerUnit.lowUsd > 0);
  }
  // 关键业务事实：1 包发运被整票最低收费（350 元）吃满，单包到岸比 10 包贵近一个数量级
  assert.ok(
    one.landedCostPerUnit.lowUsd > ten.landedCostPerUnit.lowUsd * 5,
    `1 包到岸 ${one.landedCostPerUnit.lowUsd} 应远高于 10 包 ${ten.landedCostPerUnit.lowUsd}`,
  );
  assert.ok(ten.landedCostPerUnit.lowUsd >= fifty.landedCostPerUnit.lowUsd, '量大只会更便宜');
  // 采购货值占比能看出发运成本主导
  assert.ok(ten.freight.perUnitUsd > 0);
});

test('采购组数：150 散件 ÷ 31 件一组只折 4 组，必须能用 --packages 显式给（2026-12-03 误判亏本）', () => {
  // 钩针套装实测：一组 31 件、整包 0.399kg。旧口径把 --qty=150 折成 4 组，
  // ¥470 整票最低运费全压在 4 组上 → 单件头程 $16.32，把一个毛利 +36% 的品判成 -35%。
  assert.deepEqual(purchasePackages({quantity: 150, itemsPerPackage: 31}), {
    packages: 4,
    basis: 'qty ÷ 每包件数',
    quoteQty: null,
    itemsPerPackage: 31,
  });
  const explicit = purchasePackages({quantity: 150, packages: 150, itemsPerPackage: 31});
  assert.equal(explicit.packages, 150, '显式组数优先');
  assert.equal(explicit.quoteQty, 4650, '阶梯价按 组数 × 每包件数 换算成散件');
  // 组数给了就必须压过 --qty 折算；0/空值不许当"买 0 组"，退回折算
  assert.equal(purchasePackages({quantity: 150, packages: 0, itemsPerPackage: 31}).packages, 4);
  assert.equal(purchasePackages({quantity: null, packages: null, itemsPerPackage: 1}).packages, 1);
  // 单件商品：散件数就是组数，行为不变
  assert.equal(purchasePackages({quantity: 150, itemsPerPackage: 1}).packages, 150);
});

test('到岸成本：同样 0.399kg 的货，4 组和 50 组的单件头程差一个数量级（这是误判的根）', () => {
  const base = {unitPriceCny: 19.53, moq: 1, weightKg: 0.399, channel: '海运普船'};
  const four = estimateLandedCost({...base, quantity: 4});
  const fifty = estimateLandedCost({...base, quantity: 50});
  assert.ok(four.freight.perUnitUsd / fifty.freight.perUnitUsd > 5, '4 组摊到的单件头程应远高于 50 组');
  assert.match(four.freight.note, /摊到 4 件/, '口径必须写明按几组分摊，不能只写"摊到单件"');
});

test('到岸成本缺重量必须报 missing，不许按 0 重量算成免费运输', () => {
  const r = estimateLandedCost({unitPriceCny: 8.4, moq: 1, weightKg: null, quantity: 10});
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes('weightKg'));
});
