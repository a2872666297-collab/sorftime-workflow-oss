// keyword-deep.test.mjs — 关键词侧深读：四个纯函数 + 合并 + 取数封装（全程离线）
//
// 纪律：
//   - offlineEnv() 必须在 import analyzers/keyword-deep.mjs **之前**跑：budget.mjs / mcp.mjs 在模块加载时
//     就读落点环境变量，先 import 会把假回包写进真实的 demo_raw.jsonl 和 call-ledger.jsonl（那两份是证据）；
//   - 联网部分用 fakeMcp 顶上假 fetch；keyword_detail 有 CLI 兜底，所以把 SORFTIME_CLI_ENTRY 指到不存在的
//     入口，保证"接口挂了"的用例也不会真的去调 sorftime-cli（测试不许发网络）；
//   - 期望值分两类：纯函数用合成数据（可手算），合并函数用真实夹具（2026-11 抓的快照），只断言口径与形状，
//     不把会随数据漂移的样本量写死。
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
process.env.SORFTIME_CLI_ENTRY = join(tmp, 'no-such-cli.mjs');

// 动态 import：见文件头的顺序要求
const kd = await import('../analyzers/keyword-deep.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');

/** 造月度点：period 从 202001 起连排 */
function months(values, start = '202001') {
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(4, 6));
  return values.map((value) => {
    const period = `${y}${String(m).padStart(2, '0')}`;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    return {period, value};
  });
}

// =====================================================================================
// cpcTrend
// =====================================================================================

test('cpcTrend：只有 3 个有效月点 → unknown，不给涨跌数字', () => {
  const r = kd.cpcTrend(months([0.5, 0.6, 0.7]));
  assert.equal(r.direction, 'unknown');
  assert.equal(r.months, 3);
  assert.equal(r.changePct, null);
  assert.equal(r.slope, null);
  assert.equal(r.first, 0.5);
  assert.equal(r.last, 0.7);
  assert.match(r.note, /不足 4 个月|不给涨跌/);
});

test('cpcTrend：-1 哨兵月点被剔除；剔除后不够 4 个月仍然判不了', () => {
  const r = kd.cpcTrend([
    {period: '202601', value: 0.5},
    {period: '202602', value: -1},
    {period: '202603', value: 0.6},
    {period: '202604', value: -1},
    {period: '202605', value: 0.7},
  ]);
  assert.equal(r.months, 3);
  assert.equal(r.direction, 'unknown');
  assert.equal(r.changePct, null);
});

test('cpcTrend：6 个月涨 40% → up，斜率同向为正', () => {
  const r = kd.cpcTrend(months([0.5, 0.52, 0.55, 0.6, 0.65, 0.7]));
  assert.equal(r.direction, 'up');
  assert.equal(r.changePct, 40);
  assert.equal(r.months, 6);
  assert.ok(r.slope > 0);
  assert.match(r.note, /在涨/);
});

test('cpcTrend：6 个月跌 31% → down', () => {
  const r = kd.cpcTrend(months([0.8, 0.75, 0.7, 0.65, 0.6, 0.55]));
  assert.equal(r.direction, 'down');
  assert.equal(r.changePct, -31.2);
  assert.ok(r.slope < 0);
});

test('cpcTrend：涨跌在 ±10% 以内算平，不当成"在跌"或"在涨"', () => {
  const r = kd.cpcTrend(months([0.5, 0.51, 0.49, 0.52, 0.5, 0.48]));
  assert.equal(r.direction, 'flat');
  assert.ok(Math.abs(r.changePct) < 10);
});

test('cpcTrend：给 24 个月只算最近 12 个月（早期高价不带偏走势）', () => {
  const points = months([...Array(12).fill(2.0), ...Array(12).fill(1.0)]);
  const r = kd.cpcTrend(points);
  assert.equal(r.months, 12);
  assert.equal(r.first, 1);
  assert.equal(r.last, 1);
  assert.equal(r.changePct, 0);
  assert.equal(r.direction, 'flat');
  assert.equal(r.periods.from, '202101');
  assert.equal(r.periods.to, '202112');
});

test('cpcTrend：windowMonths 可改（传 6 就只看 6 个月）', () => {
  const points = months([...Array(6).fill(1.0), ...Array(6).fill(1.5)]);
  const r = kd.cpcTrend(points, {windowMonths: 6});
  assert.equal(r.months, 6);
  assert.equal(r.first, 1.5);
  assert.equal(r.direction, 'flat');
});

test('cpcTrend：空数组 / null / 非数组都不抛，返回 unknown', () => {
  for (const bad of [[], null, undefined, 'nope', [{period: 'bad', value: 1}]]) {
    const r = kd.cpcTrend(bad);
    assert.equal(r.direction, 'unknown');
    assert.equal(r.months, 0);
    assert.equal(r.changePct, null);
  }
});

// =====================================================================================
// seasonality
// =====================================================================================

/** 造 n 年整年数据：peak 里给的月份放大倍数，其余 1000 */
function twoYearPattern({years = 2, peaks = {}, base = 1000} = {}) {
  const points = [];
  for (let y = 2024; y < 2024 + years; y++) {
    for (let m = 1; m <= 12; m++) {
      points.push({period: `${y}${String(m).padStart(2, '0')}`, value: peaks[m] ?? base});
    }
  }
  return points;
}

test('seasonality：两年里 7 月翻倍 → 旺季 [7]', () => {
  const r = kd.seasonality(twoYearPattern({peaks: {7: 2000}}));
  assert.deepEqual(r.peakMonths, [7]);
  assert.equal(r.peakToAvgRatio, 1.85);
  assert.equal(r.monthsWithData, 24);
  assert.match(r.note, /旺季 7 月/);
});

test('seasonality：两个峰按倍数从高到低排', () => {
  const r = kd.seasonality(twoYearPattern({peaks: {7: 2000, 12: 1600}}));
  assert.deepEqual(r.peakMonths, [7, 12]);
});

test('seasonality：峰多于 maxPeaks 时截断', () => {
  const r = kd.seasonality(twoYearPattern({peaks: {7: 2000, 12: 1600, 11: 1400}}), {maxPeaks: 2});
  assert.deepEqual(r.peakMonths, [7, 12]);
});

test('seasonality：全年平销 → peakMonths 空，ratio 记最高值', () => {
  const r = kd.seasonality(twoYearPattern());
  assert.deepEqual(r.peakMonths, []);
  assert.equal(r.peakToAvgRatio, 1);
  assert.match(r.note, /没有明显旺季/);
});

test('seasonality：不满一整年 → null（不足 12 个日历月）', () => {
  const r = kd.seasonality(months([...Array(8).fill(1000)]));
  assert.equal(r, null);
});

test('seasonality：只有 11 个有效点（月份覆盖 12）→ null', () => {
  const points = twoYearPattern().slice(0, 11);
  assert.equal(kd.seasonality(points), null);
});

test('seasonality：空输入 → null', () => {
  for (const bad of [[], null, undefined, 'nope']) assert.equal(kd.seasonality(bad), null);
});

// =====================================================================================
// longTail
// =====================================================================================

const extRow = (keyword, monthly_search_volume, recommended_cpc_bid = '0.5') => ({
  keyword,
  monthly_search_volume,
  recommended_cpc_bid,
});

test('longTail：搜索量区间含端点，499 和 20001 不算', () => {
  const r = kd.longTail([
    extRow('a', 500),
    extRow('b', 20000),
    extRow('c', 499),
    extRow('d', 20001),
    extRow('e', 1000),
  ]);
  assert.equal(r.inBand, 3);
  assert.equal(r.count, 3);
  assert.deepEqual(r.top.map((t) => t.keyword).sort(), ['a', 'b', 'e']);
});

test('longTail：出价高于本页中位数的词不算"竞争低"，top 按出价升序', () => {
  // 中位数 = (0.4+0.6)/2 = 0.5 → 只算 0.2/0.4
  const r = kd.longTail([
    extRow('cheap', 1000, '0.2'),
    extRow('mid', 1000, '0.4'),
    extRow('rich', 1000, '0.6'),
    extRow('rich2', 1000, '0.8'),
  ]);
  assert.equal(r.lowCpcBar, 0.5);
  assert.equal(r.count, 2);
  assert.deepEqual(
    r.top.map((t) => t.keyword),
    ['cheap', 'mid'],
  );
});

test('longTail：maxCpc 覆盖中位数规则', () => {
  const rows = [extRow('a', 1000, '0.2'), extRow('b', 1000, '0.25'), extRow('c', 1000, '0.4')];
  assert.equal(kd.longTail(rows, {maxCpc: 0.26}).count, 2);
});

test('longTail：top 最多 3 条', () => {
  const rows = ['0.1', '0.2', '0.3', '0.4', '0.5'].map((cpc, i) => extRow(`k${i}`, 1000, cpc));
  const r = kd.longTail(rows);
  assert.equal(r.top.length, 3);
  assert.equal(r.top[0].cpc, 0.1);
});

test('longTail：区间内的词都没有推荐出价 → judgeable false，不写成"没有长尾"', () => {
  const r = kd.longTail([{keyword: 'x', monthly_search_volume: 1000}]);
  assert.equal(r.judgeable, false);
  assert.equal(r.count, 0);
  assert.match(r.note, /出价/);
});

test('longTail：只有周搜索量的行不进区间（两种口径不混）', () => {
  const r = kd.longTail([{keyword: 'w', weekly_search_volume: 9999, recommended_cpc_bid: '0.3'}]);
  assert.equal(r.inBand, 0);
  assert.equal(r.judgeable, false);
  assert.match(r.note, /月度搜索量/);
});

test('longTail：同一关键词重复只算一次', () => {
  const r = kd.longTail([extRow('same', 1000, '0.3'), extRow('SAME', 1200, '0.2')]);
  assert.equal(r.scanned, 1);
  assert.equal(r.count, 1);
});

test('longTail：空输入不抛，judgeable false', () => {
  for (const bad of [[], null, undefined]) {
    const r = kd.longTail(bad);
    assert.equal(r.count, 0);
    assert.equal(r.judgeable, false);
    assert.ok(r.note.length > 0);
  }
});

// =====================================================================================
// adDensity
// =====================================================================================

const adRow = (asin, keyword, adGroup, campaign) => ({asin, keyword, ad_group_id: adGroup, campaign_id: campaign});

test('adDensity：活动/广告组/关键词都去重，重复词只算一个', () => {
  const r = kd.adDensity([adRow('A1', 'k1', 'g1', 'c1'), adRow('A2', 'k1', 'g1', 'c1'), adRow('A1', 'k2', 'g2', 'c1')]);
  assert.equal(r.campaigns, 1);
  assert.equal(r.adGroups, 2);
  assert.equal(r.keywords, 2);
  assert.equal(r.rows, 3);
  assert.equal(r.density, 'light');
  assert.equal(r.dataAvailable, true);
  assert.deepEqual(r.relatedAsins.sort(), ['A1', 'A2']);
});

test('adDensity：没有广告记录是有效信息（density none、dataAvailable true、不抛错）', () => {
  // 空数组 = 接口明确回了空行数组（no-records）；字符串 = 口径不明（no-data）
  const cases = [
    [[], 'no-records'],
    [{data: []}, 'no-records'],
    ['No relevant data.', 'no-data'],
    [{data: 'No relevant data.'}, 'no-data'],
  ];
  for (const [shape, coverage] of cases) {
    const r = kd.adDensity(shape);
    assert.equal(r.density, 'none');
    assert.equal(r.dataAvailable, true);
    assert.equal(r.coverage, coverage);
    assert.equal(r.campaigns, 0);
    assert.ok(r.note.length > 0);
  }
  // 口径不明的那个不能写成"没投"
  assert.match(kd.adDensity('No relevant data.').note, /可能/);
});

test('adDensity：没查 ≠ 没投广告（queried=false 与接口没返回都要 dataAvailable=false）', () => {
  const notAsked = kd.adDensity(null);
  assert.equal(notAsked.queried, false);
  assert.equal(notAsked.dataAvailable, false);
  assert.match(notAsked.note, /没查/);

  const failed = kd.adDensity(null, {queried: true});
  assert.equal(failed.queried, true);
  assert.equal(failed.dataAvailable, false);
  assert.match(failed.note, /没返回|没查到/);
});

test('adDensity：60 个词判 heavy；活动数多也会提档', () => {
  const manyKeywords = Array.from({length: 60}, (_, i) => adRow('A1', `k${i}`, 'g1', 'c1'));
  assert.equal(kd.adDensity(manyKeywords).density, 'heavy');
  const manyCampaigns = Array.from({length: 10}, (_, i) => adRow('A1', 'k1', `g${i}`, `c${i}`));
  assert.equal(kd.adDensity(manyCampaigns).density, 'heavy');
});

test('adDensity：有行但认不出活动号/关键词 → coverage unparsed，不冒充"没记录"', () => {
  const r = kd.adDensity([{asin: 'A1', something_else: 'x'}]);
  assert.equal(r.rows, 1);
  assert.equal(r.dataAvailable, true);
  assert.equal(r.coverage, 'unparsed');
  assert.match(r.note, /判不了/);
});

test('adDensity：summarizeAdStructure 的汇总形状也能读', () => {
  const summary = {
    campaigns: [
      {campaignId: 'c1', adGroupCount: 2, keywordCount: 5},
      {campaignId: 'c2', adGroupCount: 1, keywordCount: 3},
    ],
    adGroupCount: 3,
    keywordCount: 8,
    relatedAsins: ['A1'],
  };
  const r = kd.adDensity(summary);
  assert.equal(r.campaigns, 2);
  assert.equal(r.adGroups, 3);
  assert.equal(r.keywords, 8);
  assert.equal(r.dataAvailable, true);
});

// =====================================================================================
// keywordVerdict
// =====================================================================================

/** 四项都健康的底座，各用例只改一项 */
function goodParts() {
  return {
    cpcTrend: {months: 12, first: 0.5, last: 0.5, changePct: 0, slope: 0, direction: 'flat'},
    seasonality: {peakMonths: [1], peakToAvgRatio: 1.3},
    longTail: {judgeable: true, count: 5, lowCpcBar: 0.4, volumeBand: {min: 500, max: 20000}, top: []},
    adDensity: {dataAvailable: true, density: 'light', campaigns: 2, adGroups: 3, keywords: 8},
  };
}

test('keywordVerdict：CPC 平、长尾 5 个、广告不密、季节不极端 → good', () => {
  const v = kd.keywordVerdict(goodParts());
  assert.equal(v.level, 'good');
  assert.ok(v.reasons.length >= 4);
});

test('keywordVerdict：CPC 涨 12% → watch（涨价后要重算广告费）', () => {
  const parts = goodParts();
  parts.cpcTrend = {...parts.cpcTrend, direction: 'up', changePct: 12, last: 0.56};
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => /重算/.test(r)));
});

test('keywordVerdict：CPC 涨 30% 且便宜长尾只有 2 个 → bad', () => {
  const parts = goodParts();
  parts.cpcTrend = {...parts.cpcTrend, direction: 'up', changePct: 30, last: 0.65};
  parts.longTail = {...parts.longTail, count: 2};
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'bad');
  assert.ok(v.reasons.some((r) => /判坏/.test(r)));
});

test('keywordVerdict：CPC 涨 30% 且广告密集 → bad（长尾够也是一样）', () => {
  const parts = goodParts();
  parts.cpcTrend = {...parts.cpcTrend, direction: 'up', changePct: 30, last: 0.65};
  parts.adDensity = {dataAvailable: true, density: 'heavy', campaigns: 12, adGroups: 20, keywords: 60};
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'bad');
});

test('keywordVerdict：四项全缺 → unknown，理由里写清哪四项判不了', () => {
  const v = kd.keywordVerdict({});
  assert.equal(v.level, 'unknown');
  assert.ok(v.reasons.length >= 4);
  assert.ok(v.reasons.some((r) => /CPC 走势：判不了/.test(r)));
});

test('keywordVerdict：广告结构没查到 → watch，不把"没查"读成"没投广告"', () => {
  const parts = goodParts();
  parts.adDensity = {dataAvailable: false, density: 'none', campaigns: 0, adGroups: 0, keywords: 0};
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => /对手投多少不知道/.test(r)));
});

test('keywordVerdict："No relevant data." 口径不明 → watch；明确回了空行数组才算"没记录"', () => {
  const ambiguous = goodParts();
  ambiguous.adDensity = {
    dataAvailable: true,
    density: 'none',
    coverage: 'no-data',
    campaigns: 0,
    adGroups: 0,
    keywords: 0,
  };
  assert.equal(kd.keywordVerdict(ambiguous).level, 'watch');

  const clear = goodParts();
  clear.adDensity = {
    dataAvailable: true,
    density: 'none',
    coverage: 'no-records',
    campaigns: 0,
    adGroups: 0,
    keywords: 0,
  };
  assert.equal(kd.keywordVerdict(clear).level, 'good');
});

test('keywordVerdict：广告行认不出活动/词 → watch，不冒充"没投广告"', () => {
  const parts = goodParts();
  parts.adDensity = {
    dataAvailable: true,
    density: 'none',
    coverage: 'unparsed',
    campaigns: 0,
    adGroups: 0,
    keywords: 0,
  };
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => /密集度判不了/.test(r)));
});

test('keywordVerdict：峰值 2.5 倍 → watch（极端季节品）', () => {
  const parts = goodParts();
  parts.seasonality = {peakMonths: [11, 12], peakToAvgRatio: 2.5};
  const v = kd.keywordVerdict(parts);
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => /极端季节品/.test(r)));
});

// =====================================================================================
// analyzeKeywordDeep（真实夹具直喂，离线）
// =====================================================================================

test('analyzeKeywordDeep：真实夹具 → 12 个月 CPC 走势、旺季含 1 月、长尾剔除主词', () => {
  const res = kd.analyzeKeywordDeep({
    detail: fixture('amazon.keyword_detail.storage-organizer'),
    trend: fixture('amazon.keyword_trend.storage-organizer'),
    extends: fixture('amazon.keyword_extends.storage-organizer'),
  });
  assert.equal(res.ok, true);
  assert.equal(res.keyword, 'storage organizer');
  // keyword_trend 实测 57 个月（扁平二元组）：只取最近 12 个月
  assert.equal(res.cpcTrend.months, 12);
  assert.equal(res.cpcTrend.direction, 'flat');
  assert.equal(res.cpcTrend.periods.to, '202611');
  assert.equal(res.reference.cpc, 0.45);
  // 平台自报 1 月，本地按月均也算出 1 月 → note 里应写明一致
  assert.ok(res.seasonality.peakMonths.includes(1));
  assert.ok(res.notes.some((n) => /一致/.test(n)));
  // 主词自己不能算"长尾机会"
  assert.ok(res.longTail.judgeable);
  assert.ok(!res.longTail.top.some((t) => String(t.keyword).toLowerCase() === 'storage organizer'));
  // 没给 asin：广告结构是"没查"，不是"没投"
  assert.equal(res.adDensity.dataAvailable, false);
  assert.ok(['good', 'watch', 'bad', 'unknown'].includes(res.verdict.level));
  assert.ok(res.missing.includes('product_sp_ad_structure'));
});

test('analyzeKeywordDeep：喂竞品广告结构夹具 → 活动/广告组/词都有数', () => {
  const res = kd.analyzeKeywordDeep({adStructure: fixture('amazon.sp_ad_structure.B0F996DMN2'), attempts: {ads: true}});
  assert.equal(res.adDensity.dataAvailable, true);
  assert.ok(res.adDensity.campaigns > 0);
  assert.ok(res.adDensity.adGroups > 0);
  assert.ok(res.adDensity.keywords > 0);
  assert.ok(['light', 'medium', 'heavy'].includes(res.adDensity.density));
  assert.match(res.adDensity.note, /窗口|变体族/);
});

test('analyzeKeywordDeep：全空 → ok false、unknown、notes/missing 写清缺项', () => {
  const res = kd.analyzeKeywordDeep({});
  assert.equal(res.ok, false);
  assert.equal(res.verdict.level, 'unknown');
  assert.ok(res.notes.length > 0);
  assert.deepEqual(res.missing.sort(), [
    'keyword_detail',
    'keyword_extends',
    'keyword_trend',
    'product_sp_ad_structure',
  ]);
});

test('analyzeKeywordDeep：某块回包坏掉只记 note，其余照算', () => {
  const res = kd.analyzeKeywordDeep({
    detail: 'An error occurred invoking keyword_detail.',
    trend: {data: {}},
    extends: {data: [{keyword: 'garlic press long handle', monthly_search_volume: 1000, recommended_cpc_bid: '0.3'}]},
  });
  assert.equal(res.keyword, null);
  assert.equal(res.cpcTrend.direction, 'unknown');
  assert.equal(res.seasonality, null);
  assert.equal(res.longTail.judgeable, true);
  assert.equal(res.longTail.count, 1);
  assert.ok(res.notes.some((n) => /keyword_detail 回包用不了/.test(n)));
  assert.ok(res.notes.some((n) => /趋势是空的/.test(n)));
});

// =====================================================================================
// keywordDeep（取数封装：假 MCP，不发网络）
// =====================================================================================

const fixtures = {
  keyword_detail: () => fixture('amazon.keyword_detail.storage-organizer'),
  keyword_trend: () => fixture('amazon.keyword_trend.storage-organizer'),
  keyword_extends: () => fixture('amazon.keyword_extends.storage-organizer'),
  product_sp_ad_structure: () => fixture('amazon.sp_ad_structure.B0F996DMN2'),
};

test('keywordDeep：给 asin 时四个接口各调一次，参数与文档一致', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 10});
  const calls = fakeMcp((tool) => fixtures[tool]?.());
  const res = await kd.keywordDeep({keyword: 'storage organizer', asin: 'B0F996DMN2'});
  assert.equal(res.callCount, 4);
  assert.deepEqual(calls, [
    {tool: 'keyword_detail', args: {keyword: 'storage organizer', keyword_support_site: 'US'}},
    {tool: 'keyword_trend', args: {keyword: 'storage organizer', keyword_support_site: 'US', type: 2}},
    {tool: 'keyword_extends', args: {keyword: 'storage organizer', keyword_support_site: 'US', page: 1}},
    {tool: 'product_sp_ad_structure', args: {asin: 'B0F996DMN2', site: 'US', page: 1}},
  ]);
  assert.equal(res.adDensity.dataAvailable, true);
  assert.equal(res.verdict.level === 'unknown', false);
});

test('keywordDeep：没给 asin 只调 3 次，广告结构写"没查"而不是"没投"', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 10});
  const calls = fakeMcp((tool) => fixtures[tool]?.());
  const res = await kd.keywordDeep({keyword: 'storage organizer'});
  assert.equal(res.callCount, 3);
  assert.ok(!calls.some((c) => c.tool === 'product_sp_ad_structure'));
  assert.equal(res.adDensity.queried, false);
  assert.equal(res.adDensity.dataAvailable, false);
  assert.ok(res.notes.some((n) => /没查竞品广告结构/.test(n)));
});

test('keywordDeep：一个接口抛错不拖垮其余，错误进 runErrors 与 notes', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 10});
  fakeMcp((tool) => {
    if (tool === 'keyword_trend') throw new Error('boom');
    return fixtures[tool]?.();
  });
  const res = await kd.keywordDeep({keyword: 'storage organizer'});
  assert.equal(res.cpcTrend.direction, 'unknown');
  assert.equal(res.reference.cpc, 0.45);
  assert.equal(res.runErrors.keyword_trend, 'boom');
  assert.ok(res.notes.some((n) => /keyword_trend 调用失败/.test(n)));
  // 其余三项照常
  assert.ok(res.seasonality === null);
  assert.ok(res.longTail.judgeable);
  assert.ok(res.verdict.reasons.length > 0);
});

test('keywordDeep：额度用尽要炸出去，不许吞成"没数据"', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 10});
  fakeMcp((tool) => (tool === 'keyword_detail' ? '次数已达到上限，请升级您的套餐' : fixtures[tool]?.()));
  await assert.rejects(() => kd.keywordDeep({keyword: 'storage organizer'}), /额度已用尽/);
});

test('keywordDeep：达到调用上限（BudgetExceeded）也要炸出去', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 0});
  fakeMcp((tool) => fixtures[tool]?.());
  await assert.rejects(() => kd.keywordDeep({keyword: 'storage organizer'}), /调用上限/);
});

test('keywordDeep：没给 keyword 直接报错，不发请求', async () => {
  startRun({label: 'keyword-deep-test', maxCalls: 10});
  const calls = fakeMcp((tool) => fixtures[tool]?.());
  await assert.rejects(() => kd.keywordDeep({}), /需要 keyword/);
  assert.equal(calls.length, 0);
});
