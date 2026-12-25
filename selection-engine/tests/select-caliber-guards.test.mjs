// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// select-caliber-guards.test.mjs — 跨平台口径三处硬闸（2026-12-01）
//
// 这一批全是"数算错却不像错"的坑，单元测试盯死：
//   1. 一页结论版的币种：以前写死 USD，VND/THB 会被印成 $（Shopee/TikTok 非美站）；
//   2. capitalOf 不传币种：以前 fail-open 当美元算净利，少一个参数就出一个像真的数；
//   3. Walmart 重量：product_detail.weight 接口没写单位（实测全 0），不许直接当 kg；
//      带单位的重量在 listing 内容属性里（"3.65 lb"），要换算；
//   4. 分档为空的原因必须分开写：撞上限（可重跑）vs 币种/重量（重跑也一样）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOnePage} from '../programs/select/one-page.mjs';
import {completionOf} from '../programs/select/completion.mjs';
import {capitalOf} from '../programs/select/flow.mjs';
import {weightKgFromContent} from '../programs/select/adapters/walmart.mjs';
import {validateAdapter} from '../programs/select/adapter.mjs';

const cand = (id, extra = {}) => ({
  id,
  market: 'Tumblers',
  title: 'x',
  price: 250000,
  salesMonthly: 1200,
  weightKg: null,
  econ: {gapPt: null, marginPct: null, status: 'no-cost'},
  ...extra,
});

const baseReport = (over = {}) => ({
  meta: {currency: 'VND'},
  summary: {markets: 6, rows: 120, byVerdict: {可做: 2}, validUntil: '2026-12-29', ops: {}},
  trialPlan: {main: [], trial: [], watch: [cand('S1')], shortfall: 15},
  candidates: [cand('S1')],
  // 分档为空时一页版退回"可做"清单，价格就印在这里
  picklist: [{...cand('S1'), verdict: '可做'}],
  ...over,
});

test('一页版：币种从报告里读，VND 不许印成 $', () => {
  const md = buildOnePage({report: baseReport(), day: '2026-12-01'});
  assert.match(md, /币种：本站以 VND 计价/);
  assert.ok(md.includes('₫250000'), '价格要带越南盾符号');
  assert.ok(!md.includes('$250000'), '不许把 VND 印成美元');
});

test('一页版：没币种就不印符号，不许默认美元', () => {
  const md = buildOnePage({report: baseReport({meta: {}}), day: '2026-12-01'});
  assert.ok(!md.includes('$250000'), '币种未知时默认美元 = 造一个错单位');
  assert.ok(md.includes('250000'));
});

test('一页版：分档算不出来的仓位原因要单独顶在最前面', () => {
  const report = baseReport({
    meta: {
      currency: 'VND',
      completion: {status: 'complete', reasons: [], blocked: ['站点币种是 VND、不是美元：分不到档']},
    },
  });
  const md = buildOnePage({report, day: '2026-12-01'});
  assert.match(md, /⛔ \*\*分档算不出来/);
  assert.match(md, /不是没算，也不是没好品/);
  // 一句话里也不许写"深挖没跑完"——那是"重跑就有"的暗示，跟仓位限制正好相反
  assert.match(md, /这个平台算不出分档/);
  assert.ok(!/深挖没跑完，分档还没出来/.test(md.split('\n')[2] ?? ''), '一句话不能说成深挖没跑完');
});

test('净利：不传币种不许当美元算（以前 fail-open）', () => {
  let got = null;
  const cycle = (input) => {
    got = input;
    return {};
  };
  const c = {
    econ: {landedCost: 5, grossProfit: 10, adCostPerOrder: 4},
    price: 25,
    salesMonthly: 500,
    itemsPerPackage: 1,
    packagesWanted: 30,
  };
  capitalOf(c, {settings: {qty: 30, platform: 'amazon'}, cycle});
  assert.equal(got.netProfitPerUnit, null, '币种没传 = 不知道是不是美元，不给净利');
  capitalOf(c, {settings: {qty: 30, platform: 'amazon'}, cycle, currency: 'USD'});
  assert.equal(got.netProfitPerUnit, 6);
});

test('Walmart 重量：只认带单位的属性值，换算成 kg；没单位一律 null', () => {
  const content = (pairs) => ({data: {attribute: pairs}});
  const near = (a, b, eps = 0.001) => Math.abs(a - b) < eps;
  const lb = weightKgFromContent(content(['Weight', '3.65 lb']));
  assert.ok(near(lb.unitWeightKg, 1.6556, 0.001), `3.65 lb → ${lb.unitWeightKg} kg`);
  assert.equal(lb.rawText, '3.65 lb');
  const oz = weightKgFromContent(content(['Weight', '16 ounces']));
  assert.ok(near(oz.unitWeightKg, 0.4536, 0.001));
  const g = weightKgFromContent(content(['Weight', '500 g']));
  assert.ok(near(g.unitWeightKg, 0.5, 0.0001));
  // 没单位：不猜。product_detail.weight 就是这种（实测全是 0）
  assert.equal(weightKgFromContent(content(['Weight', '1.85'])).unitWeightKg, null);
  // 没有重量属性
  assert.equal(weightKgFromContent(content(['Color', 'Black'])).unitWeightKg, null);
  assert.equal(weightKgFromContent(null).unitWeightKg, null);
  // 扁平数组是 [名字, 值, 名字, 值…]，实测夹具里 Weight 排在中间也要取到
  const mid = weightKgFromContent(content(['Size', '17.98"L*9"W*9.21"H', 'Weight', '3.65 lb', 'Brand', 'livhil']));
  assert.ok(near(mid.unitWeightKg, 1.6556, 0.001));
  // 适配器里 getListingContent 已经把扁平数组解析成 [{name, value}]，两种形状都要认
  const parsed = weightKgFromContent({attributes: [{name: 'Weight', value: '3.65 lb'}]});
  assert.ok(near(parsed.unitWeightKg, 1.6556, 0.001));
});

test('适配器契约：没声明币种直接报错（利润全按美元口径，缺币种会把 VND 当美元）', () => {
  const a = {
    findMarkets() {},
    getMarket() {},
    getDetail() {},
    platform: 'shopee',
    site: 'VN',
    pageSize: 20,
    caps: {},
    labels: {id: '商品 ID', product: '商品', fulfillment: '平台履约', currency: '₫'},
    cacheRoot: 'x',
    day: '2026-12-01',
    boardNote: 'x',
  };
  const bad = validateAdapter(a);
  assert.equal(bad.ok, false);
  assert.ok(
    bad.errors.some((e) => /currency/.test(e)),
    bad.errors.join('；'),
  );
  const good = validateAdapter({...a, currency: 'VND'});
  assert.ok(!good.errors.some((e) => /currency/.test(e)));
});

test('完成度：币种不在汇率表里 → 算不出来是仓位限制，不是"没跑完"', () => {
  const c = completionOf({
    settings: {spread: true},
    report: baseReport({meta: {currency: 'XYZ'}}),
    adapter: {currency: 'XYZ'},
    calls: 40,
    maxCalls: 220,
  });
  assert.equal(c.status, 'complete', '跑完了就是跑完了，不许标成 partial 骗人重跑');
  assert.equal(c.reasons.length, 0);
  assert.match(c.blocked[0], /汇率表里没有它/);
  assert.match(c.blocked[0], /重跑也一样/);
});

test('完成度：VND 这类已进汇率表的币种，不许再拿"币种"当借口', () => {
  const c = completionOf({
    settings: {spread: true},
    report: baseReport({meta: {currency: 'VND'}}),
    adapter: {currency: 'VND'},
    calls: 40,
    maxCalls: 220,
  });
  assert.equal(c.status, 'complete');
  assert.ok(!/汇率表里没有它/.test(c.blocked[0] ?? ''), '能折成美元就不该说"算不出"');
  assert.match(c.blocked[0], /拿不到重量|一个都没算出来/);
});

test('完成度：拿不到重量 → 说清断在哪，别写成"深挖没跑完"', () => {
  const c = completionOf({
    settings: {spread: true},
    report: baseReport(),
    adapter: {currency: 'USD'},
    calls: 40,
    maxCalls: 220,
  });
  assert.equal(c.status, 'complete');
  assert.match(c.blocked[0], /拿不到重量/);
  assert.match(c.blocked[0], /头程运费→到岸成本→毛利/);
});

test('完成度：有重量还是没进档 → 那是余量不够（真结论），不是没算', () => {
  const report = baseReport({
    candidates: [
      cand('A1', {weightKg: 0.4, econ: {gapPt: 3.2, marginPct: 22}}),
      cand('A2', {weightKg: 0.5, econ: {gapPt: 1.1, marginPct: 18}}),
    ],
  });
  const c = completionOf({settings: {spread: true}, report, adapter: {currency: 'USD'}, calls: 10, maxCalls: 220});
  assert.equal(c.status, 'complete');
  assert.match(c.blocked[0], /余量不够/);
});

test('完成度：毛利根本没算出来 ≠ 余量不够（沃尔玛首轮就是这种）', () => {
  const report = baseReport({
    candidates: [
      cand('W1', {
        weightKg: 1.04,
        econ: {status: 'ok', gapPt: null, marginPct: null, missing: ['fulfillmentFee', 'cpc', 'purchaseCvrPct']},
      }),
      cand('W2', {
        weightKg: 1.5,
        econ: {status: 'ok', gapPt: null, marginPct: null, missing: ['fulfillmentFee', 'cpc']},
      }),
    ],
  });
  const c = completionOf({settings: {spread: true}, report, adapter: {currency: 'USD'}, calls: 10, maxCalls: 220});
  assert.equal(c.status, 'complete');
  assert.match(c.blocked[0], /一个都没算出来/);
  assert.ok(!/余量不够/.test(c.blocked[0]), '"没算出来"不许写成"算出来但不够格"');
  assert.match(c.blocked[0], /平台履约费/);
  assert.match(c.blocked[0], /关键词 CPC/);
});

test('完成度：撞到调用上限才是 partial（可重跑解决）', () => {
  const c = completionOf({
    settings: {spread: true},
    report: {trialPlan: {}},
    adapter: {currency: 'USD'},
    calls: 220,
    maxCalls: 220,
  });
  assert.equal(c.status, 'partial');
  assert.match(c.reasons[0], /撞到调用上限/);
  assert.equal(c.blocked.length, 0, '撞上限不该混进仓位限制');
});
