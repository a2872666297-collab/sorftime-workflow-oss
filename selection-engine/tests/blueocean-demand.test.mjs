// tests/blueocean-demand.test.mjs — 阶段 4：搜索需求趋势与候选级汇总（离线）
import test from 'node:test';
import {readBlueoceanSource, readBlueoceanModuleFamily, readBlueoceanVerifierSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseKeywordTrend} from '../platforms/amazon/keyword.mjs';
import {
  trendRecordFromParsed,
  summarizeMovement,
  analyzeDemand,
  refreshDemandForPicks,
} from '../programs/blueocean/demand-analysis.mjs';

const points = (values) => values.map((value, i) => ({period: `20260${i + 1}`, value}));

test('keyword_trend 的搜索量/排名/CPC 走势被原样落入记录，不再读不存在的字段', () => {
  const raw = {
    data: {
      keyword: 'drawer organizer',
      search_volume_trend: ['202601', '1000', '202602', '1200'],
      rank_trend: ['202601', '50', '202602', '40'],
      cpc_trend: ['202601', '1.2', '202602', '1.4'],
    },
  };
  const rec = trendRecordFromParsed('drawer organizer', parseKeywordTrend(raw, {keyword: 'drawer organizer'}));
  assert.equal(rec.keyword, 'drawer organizer');
  assert.deepEqual(rec.searchVolumeTrend, points([1000, 1200]));
  assert.deepEqual(rec.rankTrend, points([50, 40]));
  assert.deepEqual(rec.cpcTrend, points([1.2, 1.4]));
});

test('需求走势、波动率有数才判，缺数写 unknown 不补 0', () => {
  const up = summarizeMovement(points([100, 110, 130]));
  assert.equal(up.direction, 'up');
  assert.equal(up.changePct, 30);
  assert.ok(up.volatilityPct > 0);
  assert.equal(summarizeMovement(points([100, 100, 100])).direction, 'flat');
  assert.equal(summarizeMovement([]).direction, 'unknown');
  assert.equal(summarizeMovement([]).changePct, null);
});

test('候选级需求分析汇总主词、搜索量走势、集中度和单品销量走势', () => {
  const candidate = {
    adBill: {
      words: [
        {keyword: 'drawer organizer', monthlySearchVolume: 8000, exposureWeight: 60},
        {keyword: 'drawer dividers', monthlySearchVolume: 4000, exposureWeight: 40},
      ],
      trends: [
        {
          keyword: 'drawer organizer',
          searchVolumeTrend: points([1000, 1100, 1300]),
          rankTrend: points([50, 45, 40]),
          cpcTrend: points([1, 1.1, 1.2]),
        },
      ],
    },
    trend: {basis: 'yoy', value: 12, declining: false},
  };
  const d = analyzeDemand(candidate);
  assert.equal(d.status, 'partial');
  assert.equal(d.topKeywords[0].keyword, 'drawer organizer');
  assert.equal(d.topKeywordSharePct, 60);
  assert.equal(d.searchTrend.direction, 'up');
  assert.equal(d.searchTrend.changePct, 30);
  assert.equal(d.salesTrend.value, 12);
  assert.match(d.summary, /drawer organizer/);
  assert.match(d.summary, /上升|增长/);
});

test('需求数据全缺时返回 missing，不编需求结论', () => {
  const d = analyzeDemand({});
  assert.equal(d.status, 'missing');
  assert.deepEqual(d.topKeywords, []);
  assert.equal(d.searchTrend, null);
  assert.match(d.summary, /缺|没取到/);
});

test('买家原声有摘要时进入需求总结；平台明确说没有汇总时如实写没拿到', () => {
  const candidate = {
    adBill: {
      words: [{keyword: 'drawer organizer', exposureWeight: 100}],
      trends: [],
    },
    buyerVoice: {summary: '用户反复提到抽屉太浅、拉手容易断', totals: {reviews: 50}},
  };
  const d = analyzeDemand(candidate);
  assert.equal(d.buyerVoice.has, true);
  assert.match(d.buyerVoice.summary, /抽屉太浅/);
  assert.match(d.summary, /买家原声.*抽屉太浅/);

  const none = analyzeDemand({
    adBill: {words: []},
    buyerVoice: {none: true, reason: '评论太少，平台不给汇总'},
  });
  assert.equal(none.buyerVoice.has, false);
  assert.equal(none.buyerVoice.unavailable, true);
  assert.match(none.summary, /买家原声没拿到.*评论太少/);
});

test('买家原声抓取后重算需求，并同步 candidateData，供 evidence-index 使用', () => {
  const pick = {
    asin: 'B0VOICE',
    adBill: {
      words: [{keyword: 'drawer organizer', exposureWeight: 100}],
      trends: [],
    },
    trend: {basis: 'yoy', value: 8, declining: false},
  };
  const oldDemand = analyzeDemand(pick);
  assert.equal(oldDemand.buyerVoice, null);
  const candidateData = [{asin: 'B0VOICE', demand: oldDemand}];
  pick.buyerVoice = {summary: '买家说抽屉太浅'};
  refreshDemandForPicks([pick], candidateData);
  assert.equal(pick.demand.buyerVoice.has, true);
  assert.match(pick.demand.summary, /买家说抽屉太浅/);
  assert.equal(candidateData[0].demand, pick.demand, '快照必须指向重算后的需求，不能留旧对象');
  assert.equal(candidateData[0].buyerVoice.summary, '买家说抽屉太浅');
});

test('主流程真的取关键词走势、接入需求分析并落盘', async () => {
  const ad = await readBlueoceanModuleFamily('ad-audit.mjs');
  assert.match(ad, /trendRecordFromParsed/);
  assert.doesNotMatch(ad, /cpcFirst\s*:/);
  const demand = await readFile(new URL('../programs/blueocean/demand-analysis.mjs', import.meta.url), 'utf8');
  assert.match(demand, /searchVolumeTrend:/);
  const main = await readBlueoceanSource();
  assert.match(main, /trendWords:\s*2/);
  assert.match(main, /analyzeDemand\(/);
  assert.match(main, /demand: c\.demand \?\? null/);
  assert.match(main, /p\.demand = analyzeDemand\(p\)/);
  const readAt = main.indexOf('product.customersSay');
  const refreshAt = main.indexOf('refreshDemandForPicks(picks, candidateData)');
  const indexAt = main.indexOf('const evidenceIndex = buildEvidenceIndex');
  assert.ok(readAt > 0 && refreshAt > readAt, '原声取回之后必须重算需求');
  assert.ok(indexAt > refreshAt, '重算之后才生成证据索引');
});

test('verifyCandidate 的 analyzeDemand 直接导入，不从 runtime 解构（2026-12-18 smoke 修复）', async () => {
  const verifier = readBlueoceanVerifierSourceSync();
  assert.match(verifier, /import\s*\{[^}]*\banalyzeDemand\b[^}]*\}\s*from\s*['"]\.\/demand-analysis\.mjs['"]/);
  assert.doesNotMatch(verifier, /const\s*\{[^}]*\banalyzeDemand\b[^}]*\}\s*=\s*runtime/);
});
