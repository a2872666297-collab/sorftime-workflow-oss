// tests/blueocean-report.test.mjs — 报告里"谁干的、花多少"这几行（0 积分）
//
// 由头（2026-12-10）：本地模型明明跑了 6 次、1 万多 token，报告只写"看了 20 个标题"，
// 谁看的、花多少一概没有；结果口头结论把它说成"本地未启用"。这行从此必须带来源。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const {senseReportLine, modelLabel, decisionCardLines} = await import('../programs/blueocean/report.mjs');

test('本地模型跑过：写模型名、标题数、token', () => {
  const line = senseReportLine({
    judged: 52,
    veto: 0,
    check: 10,
    tokens: 10656,
    model: 'qwen4',
    transports: {local: 6},
  });
  assert.match(line, /🟢 本地 qwen4 看了 52 个标题（10656 tokens）/);
  assert.match(line, /判"别做" 0 个、"要核" 10 个/);
});

test('云端文件桥补做：明说"token 未计量"，不冒充本地', () => {
  const line = senseReportLine({judged: 20, veto: 1, check: 3, tokens: 0, transports: {'cloud-bridge': 2}});
  assert.match(line, /云端补做（文件桥，token 未计量）/);
  assert.match(line, /判"别做" 1 个、"要核" 3 个/);
  assert.equal(/本地/.test(line), false);
});

test('云端 API：标"云端 API"，token 有就写', () => {
  const line = senseReportLine({judged: 10, veto: 0, check: 0, tokens: 900, transports: {'cloud-api': 1}});
  assert.match(line, /云端 API 看了 10 个标题（900 tokens）/);
});

test('没记到来源也不装：写"没记到是谁答的"', () => {
  const line = senseReportLine({judged: 5, veto: 0, check: 0, tokens: 0});
  assert.match(line, /没记到是谁答的/);
});

test('模型名洗干净：去掉 :latest 和发布者前缀', () => {
  assert.equal(modelLabel('qwen4:latest'), 'qwen4');
  assert.equal(modelLabel('someone/qwen4-it-q4km:latest'), 'qwen4-it-q4km');
  assert.equal(modelLabel(''), '本地模型');
});

// 程序真的用上了这行（不是只写了个模块）
test('blueocean 报告用 senseReportLine，常识闸统计里记了 transport', async () => {
  const details = await readFile(new URL('../programs/blueocean/run-report-details.mjs', import.meta.url), 'utf8');
  const blue = (await readBlueoceanSource()) + details;
  assert.match(blue, /senseReportLine/);
  assert.equal(/本地模型看了 \$\{j\} 个标题/.test(blue), false, '旧的"不提来源"那行要删掉');
  const flow = await readFile(new URL('../programs/select/flow.mjs', import.meta.url), 'utf8');
  assert.match(flow, /stats\.transports/);
  assert.match(flow, /res\.transport/);
  assert.match(flow, /stats\.model/);
});

test('蓝海算账流水线：深挖主词优先用选品的专利货名，再退广告主词', async () => {
  const src = await readFile(new URL('../programs/blueocean-dive.mjs', import.meta.url), 'utf8');
  assert.match(src, /p\.patentKeyword \|\| p\.adKeyword \|\| p\.market/);
});

test('画像决策卡：逐候选写为什么适合、哪里不匹配、三情景', () => {
  const profile = {
    capabilities: {supplyChain: false, design: false, content: false, certification: false},
    constraints: {maxWeightKg: 1, moqMax: 200, noCertification: true},
    goals: {minMarginPct: 20},
    risk: 'conservative',
    taboos: [],
    preferences: {priceMin: 25},
    budget: {firstOrderCny: 100000, adCny: 20000},
  };
  const pick = {
    asin: 'B0TEST',
    title: 'Jewelry display stand',
    price: 30,
    weightKg: 0.3,
    dimWeightKg: 0.167,
    chargeableWeightKg: 0.3,
    dimsCm: [10, 10, 10],
    grossProfit: 9,
    grossMarginPct: 30,
    netAfterAd: 5,
    adCostPerOrder: 5,
    moq: 1,
    stock: 100,
    account: {
      level: 'ok',
      quote: {stock: 100, moq: 1},
      goods: {usd: 5},
      duty: {},
      freight: {},
      referral: {usd: 3},
      fulfillment: {},
      returns: {usd: 1},
      grossProfit: 9,
      grossMarginPct: 30,
      netAfterAd: 5,
      adCostPerOrder: 5,
    },
  };
  const lines = decisionCardLines({
    picks: [pick],
    profile,
    policy: {testUnits: 100, testDays: 21, stopSellThroughPct: 30},
    dropped: [],
  });
  const text = lines.join('\n');
  assert.match(text, /为什么适合你/);
  assert.match(text, /哪里不匹配/);
  assert.match(text, /保守/);
  assert.match(text, /乐观/);
  assert.match(text, /入口计费重：实重 0\.3kg \/ 体积重 0\.167kg \/ 计费重 0\.3kg（包装 10×10×10cm）/);

  const noAd = structuredClone(pick);
  noAd.account.adCostPerOrder = null;
  noAd.account.netAfterAd = null;
  noAd.adBill = {level: 'unknown'};
  noAd.adEstimate = {estimated: false, adCostPerOrderUsd: null};
  const noAdText = decisionCardLines({
    picks: [noAd],
    profile,
    policy: {testUnits: 100, testDays: 21, stopSellThroughPct: 30},
    dropped: [],
  }).join('\n');
  assert.match(noAdText, /每单广告费和扣广告后利润算不出（完整广告账缺数据，主词也估不出）/);
  assert.doesNotMatch(noAdText, /占售价 0%/);

  const adOkButProfitMissing = structuredClone(pick);
  adOkButProfitMissing.account.netAfterAd = null;
  adOkButProfitMissing.adBill = {level: 'ok'};
  const adOkText = decisionCardLines({
    picks: [adOkButProfitMissing],
    profile,
    policy: {testUnits: 100, testDays: 21, stopSellThroughPct: 30},
    dropped: [],
  }).join('\n');
  assert.doesNotMatch(adOkText, /完整广告账缺数据/);
  assert.match(adOkText, /扣广告后利润算不出（毛利或成本缺项）/);
});
