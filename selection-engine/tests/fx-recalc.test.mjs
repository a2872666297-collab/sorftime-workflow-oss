// fx-recalc.test.mjs — 老档案按今天的汇率重算（2026-12-11）
//
// 盯三件事：
//   ① 造档案时把人民币原值（cny）留在成本行上；没有原值的行不留这个字段；
//   ② refx 只重算有人民币原值的行，合计/毛利/判定跟着改，平台费与售价不动；
//   ③ 老档案没存 cny 时能从 landed / 报价把原值找回来，且"对不上就不猜"。
import test from 'node:test';
import assert from 'node:assert/strict';

import {buildDossier, refx, renderDossierMarkdown} from '../economics/cost-stack.mjs';
import {deriveCny, withCny} from '../audit/fx-recalc.mjs';

const build = () =>
  buildDossier({
    platform: 'amazon',
    product: {id: 'B0TEST', title: '测试品', price: 32.5, currency: 'USD'},
    unit: {itemsPerPackage: 1},
    lines: {
      goods: {usd: 5.83, cny: 42, source: 'mcp', basis: '1688 实测单件 42 元'},
      duty: {usd: 0, source: 'official', basis: '测试夹具：只测汇率重算'},
      freight: {usd: 1.5, cny: 10.8, source: 'config', basis: '海运 7.5 元/kg'},
      referral: {pct: 15, source: 'official'},
      fulfillment: {usd: 4, source: 'official'},
    },
    fx: {cnyPerUsd: 7.2, source: '测试快照', date: '2026-12-10', live: false},
  });

test('造档案：人民币原值留在成本行上，平台费那两行没有 cny', () => {
  const d = build();
  const byKey = Object.fromEntries(d.costLines.map((l) => [l.key, l]));
  assert.equal(byKey.goods.cny, 42);
  assert.equal(byKey.freight.cny, 10.8);
  assert.equal(byKey.referral.cny, undefined);
  assert.equal(byKey.fulfillment.cny, undefined);
  assert.equal(d.fx.cnyPerUsd, 7.2);
});

test('refx：只重算人民币成本行，合计与毛利跟着变，平台费与售价不动', () => {
  const d = build();
  const before = {
    goods: d.costLines.find((l) => l.key === 'goods').usd,
    referral: d.costLines.find((l) => l.key === 'referral').usd,
    fulfillment: d.costLines.find((l) => l.key === 'fulfillment').usd,
    total: d.totals.totalCost,
    profit: d.totals.grossProfit,
    margin: d.totals.grossMarginPct,
  };
  const r = refx(d, 6.72, {source: '测试', date: '2026-12-11'});
  const byKey = Object.fromEntries(r.costLines.map((l) => [l.key, l]));
  assert.equal(byKey.goods.usd, 6.25); // 42 ÷ 6.72
  assert.equal(byKey.freight.usd, 1.61); // 10.8 ÷ 6.72
  assert.equal(byKey.referral.usd, before.referral); // 售价×费率，跟汇率无关
  assert.equal(byKey.fulfillment.usd, before.fulfillment);
  assert.ok(r.totals.totalCost > before.total);
  assert.ok(r.totals.grossProfit < before.profit);
  assert.ok(r.totals.grossMarginPct < before.margin);
  assert.equal(r.fx.recalculated, true);
  assert.equal(r.fx.wasCnyPerUsd, 7.2);
  // 判定里带金额的两条跟着改，别的判定不动
  const marginCheck = r.checks.find((c) => c.id === 'margin');
  assert.match(marginCheck.detail, new RegExp(String(r.totals.grossProfit)));
  // 原对象不被改
  assert.equal(d.costLines.find((l) => l.key === 'goods').usd, before.goods);
  assert.equal(d.totals.grossProfit, before.profit);
});

test('refx：没有人民币原值的档案原样返回，只记一个"没重算"', () => {
  const d = buildDossier({
    platform: 'amazon',
    product: {id: 'B0PLAIN', title: '手工成本', price: 20, currency: 'USD'},
    lines: {
      goods: {usd: 6, source: 'manual'},
      referral: {pct: 15, source: 'official'},
      fulfillment: {usd: 3, source: 'official'},
    },
  });
  const r = refx(d, 6.72);
  assert.deepEqual(r.totals, d.totals);
  assert.equal(r.fx.recalculated, false);
});

test('渲染：给了今天的汇率就重算，并在头部印出用的是哪个汇率', () => {
  const d = build();
  const md = renderDossierMarkdown(d, {fxRate: 6.72, fxSource: '测试', fxDate: '2026-12-11'});
  assert.match(md, /汇率：1 USD = 6\.72 元（2026-12-11，人民币成本行按这个汇率重算过）/);
  assert.match(md, /\$6\.25/); // 重算后的货款
  assert.ok(!md.includes('$5.83'), '不该还印着旧汇率下的货款');
  // 不给汇率：用档案里记的那一份，并说明是哪个数
  const md2 = renderDossierMarkdown(d);
  assert.match(md2, /汇率：1 USD = 7\.2 元/);
  assert.match(md2, /\$5\.83/);
});

test('老档案找原值：单价 × 每包件数，区间对象取中值；对不上就不猜', () => {
  const dossier = {
    unit: {itemsPerPackage: 2},
    costLines: [
      {key: 'goods', usd: 7.22}, // 26 × 2 ÷ 7.2
      {key: 'freight', usd: 1.94},
    ],
    fx: null,
  };
  const supply = {
    landed: {landedCostPerPackage: {lowCny: 92.058, highCny: 143.708, midCny: 117.888}, exchangeRate: {usdCny: 7.2}},
    quote: {unitPriceCny: 26},
  };
  const derived = deriveCny(dossier, supply);
  assert.deepEqual(derived, [{key: 'goods', cny: 52}]);
  const attached = withCny(dossier, supply);
  assert.equal(attached.costLines.find((l) => l.key === 'goods').cny, 52);
  // 对不上（比如换了包装件数）就不挂，免得重算改错行
  const mismatch = {unit: {itemsPerPackage: 3}, costLines: [{key: 'goods', usd: 7.22}], fx: null};
  assert.deepEqual(deriveCny(mismatch, supply), []);
});
