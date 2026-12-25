// tests/ad-bill.test.mjs — 广告费折算算法（纯计算，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {actualCreditSpend, buildAdBillModel, creditReportLine} from '../audit/ad-bill.mjs';

// 词内广告占比 + 月搜 + 点击份额：全店广告份额靠 月搜×点击份额×词内广告占比 折
const traffic = (keyword, adRatio, volume, clickShare) => ({
  keyword,
  hasAd: adRatio > 0,
  adTrafficRatio: adRatio,
  organicTrafficRatio: 100 - adRatio,
  monthlySearchVolume: volume,
  shareClickRate: clickShare,
  recommendedBid: 1,
  derivedCvrReliable: false,
});
const rec = (name, cpc, cvr, extras = {}) => ({name, keywords: {cpc, purchaseCvr: cvr, ...extras}});

test('加权：按广告点击量加权，不是简单平均', () => {
  const m = buildAdBillModel({
    trafficRows: [traffic('a', 100, 1000, 10), traffic('b', 50, 1000, 10)],
    keywordRecs: [rec('a', 0.6, 6), rec('b', 0.6, 12)],
    price: 40,
  });
  // a: $10 × 10000 点击；b: $5 × 5000 点击 → 加权 $8.33
  assert.equal(m.blendedCostPerAdOrder, 8.33);
  assert.equal(m.totalAdClicks, 15000);
  // 全店广告份额 = 15000 / 20000 = 75%
  assert.equal(m.adWordSharePct, 75);
  assert.equal(m.allAdSharePct, 20.83);
  assert.equal(m.tacosPct, 15.62);
});

test('纯自然词进分母：广告份额被摊薄', () => {
  const m = buildAdBillModel({
    trafficRows: [traffic('a', 100, 1000, 10), traffic('z', 0, 1000, 10)],
    keywordRecs: [rec('a', 0.5, 5)],
    price: 25,
  });
  assert.equal(m.adWordSharePct, 50);
  assert.equal(m.blendedCostPerAdOrder, 10);
});

test('缺转化率：这个词的广告点击算进份额，但不进费用加权，并写提醒', () => {
  const m = buildAdBillModel({
    trafficRows: [traffic('a', 100, 1000, 10), traffic('b', 100, 1000, 10)],
    keywordRecs: [rec('a', 0.5, 5), rec('b', 0.5, null)],
    price: 20,
  });
  assert.equal(m.blendedCostPerAdOrder, 10, '只有 a 能算');
  assert.equal(m.adWordSharePct, 100);
  assert.ok(m.notes.some((n) => /缺转化率/.test(n)));
});

test('缺月搜或点击份额：折算不出全店份额，不编 0', () => {
  const m = buildAdBillModel({
    trafficRows: [traffic('a', 100, 0, 10), traffic('b', 100, 1000, null)],
    keywordRecs: [rec('a', 0.5, 5), rec('b', 0.5, 5)],
    price: 20,
  });
  assert.equal(m.adWordSharePct, null);
  assert.equal(m.tacosPct, null);
  assert.ok(m.notes.length >= 1);
});

test('结构里补的词：算每单广告费，但权重未知不进加权', () => {
  const m = buildAdBillModel({
    trafficRows: [traffic('a', 100, 1000, 10)],
    keywordRecs: [rec('a', 0.5, 10), rec('struct', 0.8, 8)],
    structure: {campaigns: [{adGroups: [{keywords: ['struct']}]}]},
    price: 20,
  });
  const s = m.words.find((w) => w.keyword === 'struct');
  assert.equal(s.costPerOrder, 10);
  assert.equal(m.blendedCostPerAdOrder, 5, '只有带权重的 a 参与');
  assert.equal(m.adWordSharePct, 100);
});

test('广告账积分：余额差才是实扣，内部估算不能冒充实扣', () => {
  assert.equal(actualCreditSpend(94400, 94280), 120);
  assert.equal(actualCreditSpend(94400, 94400), 0);
  assert.equal(actualCreditSpend(null, 94280), null);
  assert.equal(actualCreditSpend(94400, null), null, 'after=null 不能被 Number 吃成 0，否则会报实扣 94400');
  assert.equal(actualCreditSpend(94400, ''), null);
  assert.equal(actualCreditSpend(94280, 94400), null, '前后倒挂算不出');
  assert.equal(actualCreditSpend(-1, 100), null);
  const line = creditReportLine({
    callsUsed: 13,
    creditUsed: 78,
    creditBefore: 94400,
    creditAfter: 94280,
    creditActual: 120,
  });
  assert.match(line, /实扣 120 积分/);
  assert.match(line, /余额 94400 → 94280/);
  assert.match(line, /内部估算 78 积分/);
  assert.match(creditReportLine({callsUsed: 13, creditUsed: 78}), /实扣没取到/);
  const src = readFileSync(new URL('../audit/ad-bill.mjs', import.meta.url), 'utf8');
  assert.match(src, /creditBefore = \(await fetchCreditLeft\(\)\)\.creditLeft/);
  assert.match(src, /creditAfter = \(await fetchCreditLeft\(\)\)\.creditLeft/);
  assert.match(src, /out\.creditActual = actualCreditSpend\(creditBefore, creditAfter\)/);
  assert.match(src, /L\.push\(creditReportLine\(o\)\);/);
});
