// tests/blueocean-ad-audit.test.mjs — 广告账进管线：判读、报告文字、入口接线（全离线，0 积分）
//
// 为什么盯（2026-12-11 用户定调）：之前口头说"蓝海"，广告只拿一个主词估了个占比，
// 每单广告费、TACOS、哪些词打一单亏一单都没查。现在这一步是管线的一环，
// 查不出要写"算不出"、没查要写"没查"——不许用"蓝海"盖过去。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import {readFileSync as readSourceSync} from 'node:fs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {adBillVerdict, buildAdBillModel, AD_BILL_LINES} from '../programs/blueocean/ad-audit.mjs';
import {adBillLabel, adBillReportLines} from '../programs/blueocean/report.mjs';
import {buildAdBillModel as buildFromCli} from '../audit/ad-bill.mjs';
import {adEstimateForUnknownBill} from '../programs/blueocean/verify-candidate.mjs';

// 一个能算的模型：词内广告占比 50% / 月搜 10000 / 点击份额 10% → 广告点击 500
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

test('管线用的模型和独立命令行的模型是同一份代码（不许各写一套）', () => {
  assert.equal(buildFromCli, buildAdBillModel);
});

test('判读：账算得平就写"还行"，并把关键数写进理由', () => {
  const m = buildAdBillModel({trafficRows: [traffic('a', 50, 10000, 10)], keywordRecs: [rec('a', 1, 5)], price: 40});
  // 每单广告费 $20；广告点击占比 50% → TACOS 25%
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'ok');
  assert.equal(v.numbers.blendedCostPerAdOrder, 20);
  assert.equal(v.numbers.tacosPct, 25);
  assert.match(v.reasons.join('；'), /每单广告费 \$20/);
});

test('判读：每单广告费 ≥ 售价 = 过不去（广告单自己就不赚钱）', () => {
  const m = buildAdBillModel({trafficRows: [traffic('a', 100, 10000, 10)], keywordRecs: [rec('a', 2, 2)], price: 40});
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'bad');
  assert.match(v.reasons.join('；'), /广告单本身就不赚钱/);
});

test('判读：估算 TACOS 超过广告线 = 过不去（和主词广告闸同一条线）', () => {
  const m = buildAdBillModel({trafficRows: [traffic('a', 90, 10000, 10)], keywordRecs: [rec('a', 1, 5)], price: 40});
  // 每单 $20、占售价 50%、广告点击占比 90% → TACOS 45% > 35%
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'bad');
  assert.match(v.reasons.join('；'), /广告线 35%/);
});

test('判读：广告点击占比过线 = 要注意（不是判死刑，但销量是买来的）', () => {
  const m = buildAdBillModel({trafficRows: [traffic('a', 80, 10000, 10)], keywordRecs: [rec('a', 1, 10)], price: 40});
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'watch');
  assert.match(v.reasons.join('；'), /点击来自广告/);
  assert.ok(AD_BILL_LINES.watchAdWordSharePct <= 80);
});

test('判读：单个词打一单亏一单，样本够才点名', () => {
  // 直接给模型字段：总账算得平（$8/单、TACOS 4%），但有一个词样本够、理论 ACOS 160%
  const m = {
    price: 40,
    words: [
      {keyword: 'a', adClicks: 500, costPerOrder: 8, acosDerived: 20},
      {keyword: 'bad', adClicks: 60, costPerOrder: 50, acosDerived: 160},
    ],
    pricedWordCount: 2,
    blendedCostPerAdOrder: 8,
    adWordSharePct: 20,
    allAdSharePct: 20,
    tacosPct: 4,
    totalAdClicks: 560,
  };
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'watch');
  assert.ok(v.riskyWords.some((w) => w.keyword === 'bad'));
  assert.match(v.reasons.join('；'), /打一单亏一单/);
});

test('判读：缺转化率 = 算不出，不编 0、不当作"广告打得动"', () => {
  const m = buildAdBillModel({trafficRows: [traffic('a', 50, 10000, 10)], keywordRecs: [rec('a', 1, null)], price: 40});
  const v = adBillVerdict(m, {price: 40, adShareMaxPct: 35});
  assert.equal(v.level, 'unknown');
  assert.equal(v.numbers.blendedCostPerAdOrder, null);
  assert.match(v.reasons.join('；'), /算不出/);
});

test('候选表里的判读文字：没查/没查完/算不出分得开', () => {
  assert.equal(adBillLabel(null), '没查');
  assert.equal(adBillLabel({level: 'bad'}), '过不去');
  assert.equal(adBillLabel({level: 'watch'}), '要注意');
  assert.equal(adBillLabel({level: 'ok'}), '还行');
  assert.equal(adBillLabel({level: 'unknown'}), '算不出');
  assert.equal(adBillLabel({level: 'unknown', partial: true}), '没查完');
});

test('报告：限成 0 就写"没查"，不假装查过', () => {
  const L = adBillReportLines({picks: [{asin: 'B0X'}], audited: 0, limit: 0, site: 'US'});
  assert.match(L.join('\n'), /广告账没查/);
});

test('报告：CLI 实时搜索页查了就写一行，没查到照实写', () => {
  const L = adBillReportLines({
    picks: [
      {
        asin: 'B0X',
        adBill: {
          level: 'ok',
          adWordSharePct: 10,
          blendedCostPerAdOrder: 5,
          allAdSharePct: 10,
          tacosPct: 1,
          pricedWordCount: 1,
          cliSerp: {keyword: 'kw', ok: true, asinFound: false},
        },
      },
    ],
    audited: 1,
    limit: 1,
    site: 'US',
  });
  assert.match(L.join('\n'), /CLI 实时搜索页（kw）：第一页没看到这个品/);
});

test('报告：非美国站写广告未验证、保持 pending，不套美国的口径', () => {
  const L = adBillReportLines({picks: [], audited: 0, limit: 3, site: 'DE', siteLabel: '德国站'});
  const text = L.join('\n');
  assert.match(text, /没有转化率/);
  assert.match(text, /不是"广告打得动"/);
});

test('报告：查过的写成表，过不去的单列并给理由', () => {
  const L = adBillReportLines({
    picks: [
      {
        asin: 'B0OK',
        adBill: {
          level: 'ok',
          adWordSharePct: 10,
          blendedCostPerAdOrder: 5,
          allAdSharePct: 12.5,
          tacosPct: 1.25,
          pricedWordCount: 2,
          words: [{keyword: 'kw', adClicks: 100, costPerOrder: 5, acosDerived: 12}],
        },
      },
    ],
    dropped: [{asin: 'B0BAD', title: '打不动的品', reasons: ['每单广告费 $45 ≥ 售价 $40']}],
    audited: 2,
    limit: 3,
    site: 'US',
  });
  const text = L.join('\n');
  assert.match(text, /\| 1 \| B0OK \|/);
  assert.match(text, /B0BAD/);
  assert.match(text, /每单广告费 \$45/);
  assert.doesNotMatch(text, /没轮到查/);
});

test('报告：没轮到的候选如实写"没查"，不混进查过的表', () => {
  const L = adBillReportLines({
    picks: [
      {
        asin: 'B0A',
        adBill: {
          level: 'ok',
          adWordSharePct: 10,
          blendedCostPerAdOrder: 5,
          allAdSharePct: 10,
          tacosPct: 1,
          pricedWordCount: 1,
        },
      },
      {asin: 'B0B'},
    ],
    audited: 1,
    limit: 1,
    site: 'US',
  });
  const text = L.join('\n');
  assert.match(text, /还有 1 个候选没轮到查/);
  assert.doesNotMatch(text, /\| 2 \| B0B/);
});

test('报告：一个候选都没有就写"没有广告账可查"，不空着标题', () => {
  const L = adBillReportLines({picks: [], dropped: [], audited: 0, limit: 3, site: 'US'});
  assert.match(L.join('\n'), /没有广告账可查/);
});

test('入口：--ad-audit 登记了、程序真的读、帮助里写了', async () => {
  const {PROGRAMS} = await import('../programs/catalog.mjs');
  assert.ok(PROGRAMS.blueocean.flags.includes('ad-audit'));
  assert.ok(PROGRAMS.blueocean.flags.includes('ad-audit-cli'));
  const src = await readBlueoceanSource();
  assert.match(src, /arg\('ad-audit'/);
  assert.match(src, /collectAdBill\(/);
  assert.match(src, /adBillVerdict\(/);
  const report = await readFile(new URL('../programs/blueocean/run-report-details.mjs', import.meta.url), 'utf8');
  assert.match(report, /adBillSectionLines\(/);
  assert.match(
    readSourceSync(new URL('../programs/blueocean/markdown-sections.mjs', import.meta.url), 'utf8'),
    /adBillReportLines\(/,
  );
  assert.match(src, /switchOn\(process\.argv, 'ad-audit-cli'\)/);
  assert.match(src, /withCli: AD_AUDIT_CLI/);
  // 2026-12-11 真跑抓到的未定义变量：AD_AUDIT_ON 从来没定义过，一跑就崩。
  // 广告账只有美国站能算，门槛是 AD_GATE_ON；测试盯住这个名字，别再写错。
  assert.doesNotMatch(src, /AD_AUDIT_ON/);
  assert.match(src, /if \(!AD_GATE_ON \|\| AD_AUDIT_N <= 0\)/);
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const entry = fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url));
  const help = execFileSync(process.execPath, [entry, '--help'], {encoding: 'utf8'});
  assert.match(help, /--ad-audit=100/);
});

test('流量词真实字段 click_conversion_rate_d90 能补上小样本的转化率，不再误报缺 CVR', () => {
  const row = {
    ...traffic('a', 50, 10000, 10),
    derivedCvr: 13.6,
    derivedCvrReliable: false,
    clickConversionRate90d: 13.6,
  };
  const m = buildAdBillModel({trafficRows: [row], keywordRecs: [], price: 40});
  assert.equal(m.words[0].cvrPct, 13.6);
  assert.equal(m.words[0].costPerOrder, 7.35);
  assert.equal(m.blendedCostPerAdOrder, 7.35);
});

test('完整广告账 unknown：有正数主词估算才叫 estimated；0 / null 一律写“主词也估不出”', () => {
  const ok = adEstimateForUnknownBill({
    account: {adCostPerOrder: 2.71},
    adBill: {reasons: ['缺转化率']},
  });
  assert.equal(ok.estimated, true);
  assert.equal(ok.adCostPerOrderUsd, 2.71);
  assert.equal(ok.source, 'keyword');
  assert.match(ok.note, /按主词广告估算继续/);

  for (const adCostPerOrder of [null, undefined, 0]) {
    const no = adEstimateForUnknownBill({
      account: {adCostPerOrder},
      adBill: {reasons: ['每单广告费算不出：缺转化率']},
    });
    assert.equal(no.estimated, false);
    assert.equal(no.adCostPerOrderUsd, null);
    assert.equal(no.source, null);
    assert.match(no.note, /主词也估不出/);
    assert.doesNotMatch(no.note, /按主词广告估算继续/);
  }
});
