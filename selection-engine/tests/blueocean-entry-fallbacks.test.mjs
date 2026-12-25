// blueocean-entry-fallbacks.test.mjs — 入口单点数据兜底（2026-12-20，离线，0 积分）
// 1) 重量：product_detail weight_g 缺（-1）时，用 listing 属性 Item Weight 兜底（resolveWeightFallback / extractWeightKg）
// 2) 广告占比：反查词算不出时，换 keyword_detail 的 cpc + 购买转化率（resolveAdShareFallback），最多 2 个词
// 3) 专利：货名 5 词检索无数据时，换核心词（adKeyword / 货名前 2 实词）重查，并记 patentKeywordFallback
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createKeywordPatentScreen} from '../programs/blueocean/run-keyword-patent.mjs';
import {hitsFromResponse} from '../compliance/ip-check.mjs';
import {extractWeightKg} from '../economics/supply-join/attrs.mjs';
import {headWords} from '../audit/same-style.mjs';
import {
  resolveWeightFallback,
  resolveAdShareFallback,
  AD_SHARE_FALLBACK_WORDS,
} from '../programs/blueocean/entry-fallbacks.mjs';
import {
  keywordPatentNoRelevantReason,
  patentLegalVerdict,
  buildPatentRelevanceInput,
  patentRelevanceMap,
  summarizePatentRelevance,
} from '../programs/blueocean/screening.mjs';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

test('重量兜底：extractWeightKg 把 listing 属性 Item Weight 解析成单件 kg（÷ 件数）', () => {
  const raw = {
    data: {
      product_info: JSON.stringify(['Number of Items', '2', 'Brand Name', 'X']),
      property: JSON.stringify(['Item Weight', '12.8 ounces']),
    },
  };
  const ex = extractWeightKg(raw);
  assert.ok(ex.weightKgPerUnit > 0.18 && ex.weightKgPerUnit < 0.19, '12.8oz ÷ 2 件 ≈ 0.181kg');
  assert.equal(ex.itemCount, 2);
  assert.match(ex.rawText, /Item Weight/);
  assert.match(ex.basis, /÷ 2 件/);
});

test('resolveWeightFallback：缺失时调 product_content 拿属性重量；没有 Item Weight 返回 null；额度错误上抛', async () => {
  const calls = [];
  const wb = await resolveWeightFallback({
    site: 'US',
    asin: 'B0TEST0001',
    guardedCall: async (tool, args) => {
      calls.push({tool, args});
      return {
        data: {
          product_info: JSON.stringify(['Number of Items', '1']),
          property: JSON.stringify(['Item Weight', '1.01 pounds']),
        },
      };
    },
  });
  assert.equal(calls[0].tool, 'product_content');
  assert.deepEqual(calls[0].args, {asin: 'B0TEST0001', amz_site: 'US'});
  assert.ok(wb.weightKgPerUnit > 0.45 && wb.weightKgPerUnit < 0.46);
  assert.match(wb.rawText, /1.01 pounds/);
  assert.equal(
    wb.productFacts?.attributes?.some((x) => x.name === 'Number of Items' && x.value === '1'),
    true,
  );
  const none = await resolveWeightFallback({
    asin: 'B0TEST0002',
    guardedCall: async () => ({data: {product_info: '[]', property: '[]'}}),
  });
  assert.equal(none, null);
  await assert.rejects(
    () =>
      resolveWeightFallback({
        asin: 'B0X',
        guardedCall: async () => {
          const e = new Error('积分硬线');
          e.name = 'BudgetExceeded';
          throw e;
        },
      }),
    /积分硬线/,
  );
});

test('resolveAdShareFallback：按非品牌词/有出价/点击占比排序，换 keyword.detail 的 cpc+购买转化率算，最多试 2 个词', async () => {
  assert.equal(AD_SHARE_FALLBACK_WORDS, 2);
  const seen = [];
  const fb = await resolveAdShareFallback({
    callCapability: async (adapter, name, kw) => {
      seen.push({name, kw});
      if (kw === 'word a') return {keywords: {cpc: 0.64, purchaseCvr: 10.9}};
      if (kw === 'word b') return {keywords: {cpc: 1.07, purchaseCvr: 10.7}};
      throw new Error('no data');
    },
    amazonAdapter: {},
    site: 'US',
    price: 29.99,
    num,
    terms: [
      {keyword: 'brand word', keywordCategory: '品牌词', recommendedBid: 2, shareClickRate: 99},
      {keyword: 'word c no bid', recommendedBid: 0, shareClickRate: 50, monthlySearchVolume: 9999},
      {keyword: 'word b', recommendedBid: 1.07, shareClickRate: 30, monthlySearchVolume: 100},
      {keyword: 'word a', recommendedBid: 0.64, shareClickRate: 40, monthlySearchVolume: 200},
    ],
  });
  assert.equal(seen.length, 1, '第一个可用词就算出来，不再多花第二次调用');
  assert.equal(seen[0].name, 'keyword.detail');
  assert.equal(seen[0].kw, 'word a');
  assert.equal(fb.keyword, 'word a');
  assert.ok(fb.pct > 19 && fb.pct < 20, '0.64 ÷ 10.9% ÷ 29.99 ≈ 19.58%');
  assert.equal(fb.source, 'keyword_detail');

  const tried = [];
  const none = await resolveAdShareFallback({
    callCapability: async (a, n, kw) => {
      tried.push(kw);
      return {keywords: {cpc: 1, purchaseCvr: null}};
    },
    amazonAdapter: {},
    price: 29.99,
    num,
    terms: [
      {keyword: 'w1', recommendedBid: 1, shareClickRate: 50},
      {keyword: 'w2', recommendedBid: 1, shareClickRate: 40},
      {keyword: 'w3', recommendedBid: 1, shareClickRate: 30},
    ],
  });
  assert.equal(none, null);
  assert.deepEqual(tried, ['w1', 'w2'], '最多试 2 个词');
  await assert.rejects(
    () =>
      resolveAdShareFallback({
        callCapability: async () => {
          const e = new Error('积分硬线');
          e.name = 'BudgetExceeded';
          throw e;
        },
        amazonAdapter: {},
        price: 10,
        num,
        terms: [{keyword: 'x', recommendedBid: 1, shareClickRate: 1}],
      }),
    /积分硬线/,
  );
});

test('resolveAdShareFallback：keyword_detail 的 purchaseCvr 是百分数（<1% 不能当小数算小 100 倍）', async () => {
  const mk = (cvr) =>
    resolveAdShareFallback({
      callCapability: async () => ({keywords: {cpc: 1, purchaseCvr: cvr}}),
      amazonAdapter: {},
      price: 30,
      num,
      terms: [{keyword: 'k', recommendedBid: 1, shareClickRate: 10}],
    });
  const tiny = await mk(0.5); // 0.5% → 1 ÷ 0.005 ÷ 30 × 100 ≈ 666.7%
  assert.ok(tiny.pct > 600 && tiny.pct < 700, '0.5% 按百分数算应为 666.7%，不是读成 50% 得 6.7%');
  const normal = await mk(5); // 5% → 66.7%
  assert.ok(normal.pct > 60 && normal.pct < 70);
});

test('resolveAdShareFallback：配额错误（err.quota=true 非标准 name）也上抛', async () => {
  await assert.rejects(
    () =>
      resolveAdShareFallback({
        callCapability: async () => {
          const e = new Error('quota exceeded');
          e.quota = true;
          throw e;
        },
        amazonAdapter: {},
        price: 10,
        num,
        terms: [{keyword: 'x', recommendedBid: 1, shareClickRate: 1}],
      }),
    /quota exceeded/,
  );
});
test('兜底接线：入口候选调 resolveWeightFallback / resolveAdShareFallback，不再直连平台模块', async () => {
  const src = await readBlueoceanSourceSync();
  const weightHelper = read('../programs/blueocean/run-entry-weight.mjs');
  assert.match(src, /import \{[^}]*\bresolveAdShareFallback\b[^}]*\} from '\.\/entry-fallbacks\.mjs';/);
  assert.match(weightHelper, /import \{[^}]*\bresolveWeightFallback\b[^}]*\} from '\.\/entry-fallbacks\.mjs';/);
  // 重量门在入口候选里按计费重判（实现在 run-entry-weight），调用点必须还在。
  assert.match(read('../programs/blueocean/run-entry-helpers.mjs'), /await applyEntryWeightGate\(/);
  assert.match(weightHelper, /export async function applyEntryWeightGate/);
  const fb = weightHelper.indexOf('await resolveWeightFallback({guardedCall, site, asin: p.asin})');
  const pending = weightHelper.indexOf("recordEarlyPending(p, m, 'weight'", fb);
  assert.ok(fb >= 0 && pending > fb, '重量缺失先试属性兜底，补不到才挂待核');
  assert.match(weightHelper, /if \(detailSig\) detailSig\.weightKg = fb\.weightKgPerUnit;/);
  const ad = /await resolveAdShareFallback\(\{[\s\S]{0,240}terms: trafficTerms[\s\S]{0,120}isBudgetStop,?\s*\}\)/.test(
    src,
  );
  assert.ok(ad, '广告占比主口径算不出时调换源兜底');
  assert.match(src, /p\.adShareSource = \{source: fb\.source/);
  assert.match(read('../programs/blueocean/entry-fallbacks.mjs'), /callCapability\(amazonAdapter, 'keyword\.detail'/);
  assert.doesNotMatch(read('../programs/blueocean/run-entry-helpers.mjs'), /platforms\/amazon\/keyword\.mjs/);
});

function makePatentScreen({calls, fallbackHits, realVerdict = false, throwOnKeyword = null, legalLookups = 3}) {
  const ctx = {
    SITE: 'US',
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 50,
    PATENT_LEGAL_LOOKUPS: legalLookups,
    FUNNEL: {patentKeywordChecked: 0, keywordBlocked: 0},
    UTILITY_REVIEW: null,
    log: () => {},
    headWords,
    guardedCall: async (tool, args) => {
      calls.push({tool, args});
      if (tool !== 'patent_search_from_keyword') throw new Error('不该再调 ' + tool);
      if (throwOnKeyword && args.keyword === throwOnKeyword) {
        const e = new Error('积分硬线');
        e.name = 'BudgetExceeded';
        throw e;
      }
      if (args.keyword === 'bamboo yarn holder drawer crocheting')
        return {data: typeof fallbackHits === 'string' ? fallbackHits : []};
      return {data: fallbackHits};
    },
    recordEvidence: () => {},
    CREDIT_PER_TOOL: {patent_search_from_keyword: 60, patent_request: 150},
    stats: () => ({runId: 'test-run'}),
    hitsFromResponse,
    runLocalTask: async (name, input) => ({
      ok: true,
      model: 'stub',
      value: {items: input.hits.map((h, i) => ({id: h.id, verdict: i < 1 ? 'same' : 'unrelated', reason: 'test'}))},
    }),
    buildPatentRelevanceInput,
    patentRelevanceMap,
    summarizePatentRelevance,
    patentLegalVerdict: realVerdict
      ? patentLegalVerdict
      : async () => ({
          riskLevel: 'low',
          blocked: false,
          strongPending: 0,
          weakHits: 0,
          strongBlockingDesign: 0,
          strongBlockingUtility: 0,
          lookedUp: [],
          hits: 3,
          verified: 3,
          failures: 0,
          reason: 'ok',
        }),
    claimsFromPdf: async () => ({ok: false, reason: 'n/a'}),
    evidenceDir: () => 'out/test',
    splitClaims: () => [],
    featureOverlap: () => ({overlap: 0}),
    workflowStatusOf: () => 'pending',
    keywordPatentNoRelevantReason,
    patentCountriesFor: () => ['US'],
    isBudgetStopError: (e) => e?.name === 'BudgetExceeded' || /积分硬线/.test(String(e?.message ?? '')),
    canSpend: () => ({ok: true}),
  };
  const {keywordPatentScreen} = createKeywordPatentScreen(ctx);
  return {keywordPatentScreen};
}

test('专利短词兜底：原词 0 命中时改查主词 adKeyword，并如实记 patentKeywordFallback', async () => {
  const calls = [];
  const hits = [
    {publication_no: 'US10829337B2', title: 'Yarn holder, knitting station, and kit', publication_date: '2020-11-10'},
    {publication_no: 'US9999999B2', title: 'Other', publication_date: '2021-01-01'},
  ];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: hits});
  const p = {
    asin: 'B0TESTYYYY',
    title: 'SPEENSUN Bamboo Yarn Holder with Drawers for Crocheting and Knitting',
    brand: 'SPEENSUN',
    patentKeyword: 'bamboo yarn holder drawer crocheting',
    adKeyword: 'magnetic yarn holder',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  const searches = calls.filter((c) => c.tool === 'patent_search_from_keyword');
  assert.equal(searches.length, 2, '先查原词，再换短词一次');
  assert.equal(searches[0].args.keyword, 'bamboo yarn holder drawer crocheting');
  assert.equal(searches[1].args.keyword, 'magnetic yarn holder');
  assert.equal(p.patentKeywordFallback.original, 'bamboo yarn holder drawer crocheting');
  assert.equal(p.patentKeywordFallback.used, 'magnetic yarn holder');
  assert.equal(
    p.patentKeywordFallback.reason,
    '原词「bamboo yarn holder drawer crocheting」检索无数据，改查「magnetic yarn holder」',
  );
  assert.deepEqual(
    p.patentKeywordFallback.attempts.map((a) => a.keyword),
    ['bamboo yarn holder drawer crocheting', 'magnetic yarn holder'],
  );
  assert.equal(p.patentHits, 2);
  assert.equal(res.status, 'pass');
});

test('专利短词兜底：全无数据也写 patentKeywordFallback（含 attempts）且不判干净', async () => {
  const calls = [];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: 'No data available.', realVerdict: true});
  const p = {
    asin: 'B0NODATA1',
    title: 'SPEENSUN Bamboo Yarn Holder with Drawers for Crocheting and Knitting',
    brand: 'SPEENSUN',
    patentKeyword: 'bamboo yarn holder drawer crocheting',
    adKeyword: 'magnetic yarn holder',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'manual', '全无数据不能判 pass/干净');
  assert.ok(p.patentKeywordFallback, '全失败也要记 patentKeywordFallback');
  assert.equal(p.patentKeywordFallback.used, null);
  assert.deepEqual(
    p.patentKeywordFallback.attempts.map((a) => a.keyword),
    ['bamboo yarn holder drawer crocheting', 'magnetic yarn holder', 'bamboo yarn'],
  );
  assert.match(p.patentKeywordFallback.reason, /无数据/);
});

test('专利短词兜底：没有 adKeyword 时用货名前 2 个实词，并把 patentKeyword 更新为实际查询词', async () => {
  const calls = [];
  const hits = [
    {publication_no: 'US10829337B2', title: 'Yarn holder, knitting station, and kit', publication_date: '2020-11-10'},
  ];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: hits});
  const p = {
    asin: 'B0TWOWORD1',
    title: 'SPEENSUN Bamboo Yarn Holder with Drawers',
    brand: 'SPEENSUN',
    patentKeyword: 'bamboo yarn holder drawer crocheting',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass');
  assert.equal(p.patentKeywordFallback.used, 'bamboo yarn');
  assert.equal(p.patentKeyword, 'bamboo yarn', '换词后 patentKeyword 要等于实际查询词，深挖/FTO 才同口径');
  assert.deepEqual(
    calls.map((c) => c.args.keyword),
    ['bamboo yarn holder drawer crocheting', 'bamboo yarn'],
  );
});

test('专利短词兜底：兜底检索额度错误上抛→unchecked（不吞成无数据）', async () => {
  const calls = [];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: [], throwOnKeyword: 'magnetic yarn holder'});
  const p = {
    asin: 'B0BUDGET01',
    title: 'SPEENSUN Bamboo Yarn Holder',
    brand: 'SPEENSUN',
    patentKeyword: 'bamboo yarn holder drawer crocheting',
    adKeyword: 'magnetic yarn holder',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'unchecked');
  assert.match(res.reason, /积分硬线/);
});

test('专利闸：--patent-legal-lookups=0 只初筛时保持原口径（有命中不卡在 manual）', async () => {
  const calls = [];
  const hits = [{publication_no: 'US10829337B2', title: 'Yarn holder', publication_date: '2020-11-10'}];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: hits, legalLookups: 0});
  const p = {
    asin: 'B0LOOKUP00',
    title: 'Yarn Holder With Drawers',
    brand: 'SPEENSUN',
    patentKeyword: 'yarn holder drawers',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(res.status, 'pass', 'lookups=0 是用户关闭状态核实：只初筛，不因 risk=null 判 manual');
  assert.equal(p.patentRisk, null);
});

test('专利闸：数据可用但 0 命中（空数组）保持原口径 pass + 未知缺口，不判 manual', async () => {
  const calls = [];
  const {keywordPatentScreen} = makePatentScreen({calls, fallbackHits: [], realVerdict: true});
  const p = {
    asin: 'B0ZEROHIT1',
    title: 'Yarn Holder With Drawers',
    brand: 'SPEENSUN',
    patentKeyword: 'yarn holder drawers',
    patentCountries: ['US'],
  };
  const res = await keywordPatentScreen(p, {});
  assert.equal(p.patentHits, 0);
  assert.equal(res.status, 'pass', '0 命中不是无数据：保持 pass + unknown 缺口（FTO/定级处理）');
  assert.equal(p.patentKeywordLevel, 'unknown');
});
