// compliance-ip.test.mjs — 上线前 IP 闸的回归测试
//
// 被审查的硬要求：**无命中 ≠ 安全**。检索没打到任何专利时，必须返回 riskLevel:'unknown'，
// 绝不允许返回 'low'（更不存在 'safe'）。这条如果挂了，一道"看起来过了"的闸比没有闸更危险。
//
// 另外钉死：命中过期专利才降级为 low；有效/审中 → high；命中但法律状态核实不了 → medium，不是 low。
//
// 夹具来源（见 fixtures/README.md）：
//   patent.search_from_image.shelving.json      2026-11-24 真实图搜（100 条，最高相似度 82.68，响应里没有法律状态字段）
//   patent.search_from_keyword.historical.json  demo_raw.jsonl 真实关键词检索（30 条）
//   patent.request.error-unavailable.json       2026-11-24 真实 patent_request 失败响应（两种公开号格式都失败）
import test from 'node:test';
import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  IP_RISK_LEVELS,
  PATENT_TOOL_CREDITS,
  classifyLegalStatus,
  detectPatentType,
  hitsFromResponse,
  judgeRisk,
  screenIpRisk,
} from '../compliance/ip-check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fx = (name) => JSON.parse(readFileSync(join(here, '../compliance/fixtures', `${name}.json`), 'utf8'));

const imageSearch = fx('patent.search_from_image.shelving');
const keywordSearch = fx('patent.search_from_keyword.historical');
const requestError = fx('patent.request.error-unavailable');

// 构造命中用的最小对象：测试只关心法律状态与类型，不伪造真实专利号
const hit = (publicationNo, legalStatus, extra = {}) => ({
  publication_no: publicationNo,
  title: 'synthetic fixture — 仅用于状态分级测试',
  legal_status: legalStatus,
  ...extra,
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. 硬要求：无命中必须是 unknown
// ─────────────────────────────────────────────────────────────────────────────

test('无命中 → unknown（绝不是 low/safe）', () => {
  const r = judgeRisk([], {dataAvailable: true});
  assert.equal(r.riskLevel, 'unknown');
  assert.notEqual(r.riskLevel, 'low');
  assert.ok(!IP_RISK_LEVELS.includes('safe'), 'safe 不是合法等级');
  assert.match(r.reason, /无命中/);
  assert.match(r.reason, /不(等于|代表|能)/); // 必须写明"不等于安全"
  assert.equal(r.needsManualReview, true);
});

test('检索调用失败（响应是错误字符串）→ unknown，不当成"没查到专利"', () => {
  const {hits, dataAvailable, error} = hitsFromResponse(requestError, {tool: 'patent_search_from_image'});
  assert.equal(dataAvailable, false);
  assert.equal(hits.length, 0);
  assert.match(error, /error|失败|不可用/i);

  const r = judgeRisk(hits, {dataAvailable: false});
  assert.equal(r.riskLevel, 'unknown');
  assert.equal(r.needsManualReview, true);
});

test('screenIpRisk 无命中走真实调用路径：unknown + 说明为什么不能放行', async () => {
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    country: ['US'],
    query: async () => ({doc: {}, data: []}),
    statusOf: async () => null,
  });
  assert.equal(r.riskLevel, 'unknown');
  assert.equal(r.hits.length, 0);
  assert.equal(r.dataAvailable, true);
  assert.match(r.reason, /无命中/);
  assert.equal(r.provenance[0].tool, 'patent_search_from_image');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. 命中分级：有效/审中 → high；仅过期 → low
// ─────────────────────────────────────────────────────────────────────────────

test('仅命中过期专利 → low（唯一可以降级的路径）', () => {
  const hits = hitsFromResponse(
    {doc: {}, data: [hit('USD436239S', 'Expired'), hit('USD997342S1', 1)]},
    {tool: 'patent_search_from_image'},
  ).hits;
  const r = judgeRisk(hits, {dataAvailable: true});
  assert.equal(r.riskLevel, 'low');
  assert.equal(r.expiredCount, 2);
  assert.equal(r.blockingCount, 0);
  assert.match(r.reason, /过期/);
});

test('命中有效外观专利 → high', () => {
  const hits = hitsFromResponse(
    {doc: {}, data: [hit('USD1050655S', 'Active')]},
    {tool: 'patent_search_from_image'},
  ).hits;
  const r = judgeRisk(hits, {dataAvailable: true});
  assert.equal(r.riskLevel, 'high');
  assert.equal(r.blockingCount, 1);
  assert.match(r.reason, /有效|审中/);
});

test('命中审中（pending / PCT pending）→ high', () => {
  for (const status of ['Pending', 3, 'PCT Pending', 5]) {
    const hits = hitsFromResponse(
      {doc: {}, data: [hit('US20250018271A1', status)]},
      {tool: 'patent_search_from_keyword'},
    ).hits;
    assert.equal(judgeRisk(hits, {dataAvailable: true}).riskLevel, 'high', String(status));
  }
});

test('有效 + 过期混合 → high（有阻断项就不看其他）', () => {
  const hits = hitsFromResponse(
    {doc: {}, data: [hit('USD436239S', 1), hit('USD1050655S', 'active')]},
    {tool: 'patent_search_from_image'},
  ).hits;
  const r = judgeRisk(hits, {dataAvailable: true});
  assert.equal(r.riskLevel, 'high');
  assert.equal(r.blockingCount, 1);
  assert.equal(r.expiredCount, 1);
});

test('命中但法律状态核实不了 → medium，绝不能是 low', () => {
  const hits = hitsFromResponse({doc: {}, data: [hit('USD1050655S', null)]}, {tool: 'patent_search_from_image'}).hits;
  const r = judgeRisk(hits, {dataAvailable: true});
  assert.equal(r.riskLevel, 'medium');
  assert.equal(r.undeterminedCount, 1);
  assert.equal(r.needsManualReview, true);
  assert.match(r.reason, /(核实|未知|未定)/);
});

test('法律状态归一化：文字/编码/百分比脏值都认，认不出算未定', () => {
  const cases = [
    ['Active', 'blocking'],
    [2, 'blocking'],
    ['有效', 'blocking'],
    ['Pending', 'blocking'],
    ['PCT Pending', 'blocking'],
    ['Expired', 'expired'],
    [1, 'expired'],
    ['失效', 'expired'],
    ['PCT Expiry', 'expired'],
    ['Unconfirmed', 'undetermined'],
    [6, 'undetermined'],
    [null, 'undetermined'],
    ['', 'undetermined'],
    [-1, 'undetermined'],
  ];
  for (const [raw, bucket] of cases) {
    assert.equal(classifyLegalStatus(raw).bucket, bucket, JSON.stringify(raw));
  }
});

test('专利类型：US 外观设计（D + S）识别为 design，其余标 unknown/utility 不冒充外观', () => {
  assert.equal(detectPatentType('USD1050655S'), 'design');
  assert.equal(detectPatentType('USD1050655S1'), 'design');
  assert.equal(detectPatentType('CN308683395S'), 'design');
  assert.equal(detectPatentType('US8966666B2'), 'utility');
  assert.equal(detectPatentType('US20250018271A1'), 'utility');
  assert.equal(detectPatentType(''), 'unknown');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. 真实响应归一化
// ─────────────────────────────────────────────────────────────────────────────

test('真实图搜夹具：100 条命中、最高相似度 82.68、响应里没有法律状态字段', () => {
  const {hits, dataAvailable} = hitsFromResponse(imageSearch, {tool: 'patent_search_from_image'});
  assert.equal(dataAvailable, true);
  assert.equal(hits.length, 100);
  assert.equal(hits[0].publicationNo, 'USD1050655S');
  assert.equal(hits[0].similarity, 82.68);
  assert.equal(hits[0].patentType, 'design');
  assert.equal(hits[0].legalStatus.bucket, 'undetermined'); // 响应确实不带 status
  assert.ok(hits.every((h) => h.legalStatus.bucket === 'undetermined'));
});

test('真实关键词夹具：30 条命中，工具名与参数进 provenance', () => {
  const {hits} = hitsFromResponse(keywordSearch, {tool: 'patent_search_from_keyword'});
  assert.equal(hits.length, 30);
  const r = judgeRisk(hits, {dataAvailable: true});
  assert.equal(r.riskLevel, 'medium'); // 有命中但状态不可核 → 不是 low
  assert.match(r.reason, /30/);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. 端到端：真实图搜 + 状态核实
// ─────────────────────────────────────────────────────────────────────────────

test('端到端：真实 100 条同类设计逐件核实为过期 → low（low 要求全部命中都已核实）', async () => {
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    country: ['US'],
    query: async () => imageSearch,
    statusOf: async () => ({data: {legal_status: 'Expired'}}),
    maxStatusLookups: 100,
  });
  assert.equal(r.riskLevel, 'low');
  assert.equal(r.statusLookup.requested, 100);
  assert.equal(r.statusLookup.resolved, 100);
  assert.equal(r.counts.undeterminedCount, 0);
  assert.equal(r.creditEstimate.breakdown.patent_request, 100 * PATENT_TOOL_CREDITS.patent_request);
  assert.ok(r.creditEstimate.total > PATENT_TOOL_CREDITS.patent_search_from_image);
});

test('端到端：只核实 3 件且都过期 → medium（部分核实不能判安全）', async () => {
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    country: ['US'],
    query: async () => imageSearch,
    statusOf: async () => ({data: {legal_status: 'Expired'}}),
    maxStatusLookups: 3,
  });
  assert.equal(r.riskLevel, 'medium');
  assert.equal(r.statusLookup.resolved, 3);
  assert.equal(r.statusLookup.skipped, 97);
  assert.equal(r.counts.expiredCount, 3);
  assert.equal(r.counts.undeterminedCount, 97);
  assert.equal(r.needsManualReview, true);
});

test('端到端：只核**最新**的 3 件（老专利排在前、核它们只会得到"已过期"）；其中 1 条有效 → high，并指出是哪一件', async () => {
  // 5 件，日期从老到新 P1→P5；最新的 3 件是 P3/P4/P5
  const rows = [1, 2, 3, 4, 5].map((i) => hit(`USDP${i}`, null, {publication_date: `200${i}-01-01`}));
  const r = await screenIpRisk({
    keyword: 'squeegee',
    country: ['US'],
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => ({data: {legal_status: publicationNo === 'USDP5' ? 'Active' : 'Expired'}}),
    maxStatusLookups: 3,
  });
  assert.equal(r.riskLevel, 'high');
  assert.deepEqual(r.statusLookup.requested, 3);
  const blocking = r.hits.filter((h) => h.legalStatus.bucket === 'blocking');
  assert.deepEqual(
    blocking.map((h) => h.publicationNo),
    ['USDP5'],
    '最新那件才是有威胁的',
  );
  assert.match(r.reason, /USDP5/);
});

test('端到端：图搜优先核最相似的，不是最新公告的（2026-12-11 修）', async () => {
  // 最新公告是 S1（2026-06），但最像的是 S2（90）；必须核 S2，不能只看日期
  const rows = [
    hit('USDS1', null, {publication_date: '2026-06-01', similarity: 30}),
    hit('USDS2', null, {publication_date: '2026-01-01', similarity: 90}),
    hit('USDS3', null, {publication_date: '2026-03-01', similarity: 60}),
  ];
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => ({data: {legal_status: publicationNo === 'USDS2' ? 'Active' : 'Expired'}}),
    maxStatusLookups: 1,
  });
  assert.equal(r.statusLookup.requested, 1);
  assert.equal(r.hits.find((h) => h.legalStatus.bucket === 'blocking')?.publicationNo, 'USDS2', '最像的那件必须先核');
});

test('端到端：图搜有商品标题时，标题重合优先于相似度（货架相似度高但不同类）', async () => {
  const rows = [
    hit('USDSHELF', null, {
      title: 'Multifunctional six shelf organizer',
      publication_date: '2026-06-01',
      similarity: 95,
    }),
    hit('USDBAG', null, {title: 'Hanging storage bag', publication_date: '2026-01-01', similarity: 60}),
  ];
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    productTitle: 'Yarn Storage Organizer Hanging',
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => ({data: {legal_status: publicationNo === 'USDBAG' ? 'Active' : 'Expired'}}),
    maxStatusLookups: 1,
  });
  assert.equal(r.hits.find((h) => h.legalStatus.bucket === 'blocking')?.publicationNo, 'USDBAG', '标题对得上的先核');
});

test('端到端：patent_request 不可用（真实失败响应）→ 状态核实记失败，结论 medium 不冒充 low', async () => {
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    country: ['US'],
    query: async () => imageSearch,
    statusOf: async () => requestError,
    maxStatusLookups: 5,
  });
  assert.equal(r.riskLevel, 'medium');
  assert.equal(r.statusLookup.resolved, 0);
  assert.ok(r.statusLookup.failures >= 1);
  assert.equal(r.needsManualReview, true);
  assert.ok(r.caveats.some((c) => /patent_request|状态/.test(c)));
});

test('状态核实次数受限：不会对 100 条命中逐条烧额度', async () => {
  let calls = 0;
  const r = await screenIpRisk({
    imageUrl: 'https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg',
    country: ['US'],
    query: async () => imageSearch,
    statusOf: async () => {
      calls += 1;
      return {data: {legal_status: 'Expired'}};
    },
    maxStatusLookups: 2,
  });
  assert.equal(calls, 2);
  assert.equal(r.statusLookup.requested, 2);
});

test('既没图也没关键词：直接报错，不允许空参数跑出"安全"', async () => {
  await assert.rejects(() => screenIpRisk({country: ['US'], query: async () => ({data: []})}), /imageUrl|keyword/);
});

test('关键词模式：先按标题相关性筛相关命中，只核相关专利、无关的不核也不计入风险（杯垫复现）', async () => {
  const rows = [
    hit('US12561660B2', null, {title: 'Digital-twin-enabled robot fleet management', publication_date: '2026-02-24'}),
    hit('US12572150B2', null, {
      title: 'Robot fleet management for value chain networks',
      publication_date: '2026-03-10',
    }),
    hit('US12810273B2', null, {
      title: 'Job parsing in robot fleet resource configuration',
      publication_date: '2026-11-24',
    }),
    hit('US5823334A', null, {title: 'Compact disc high friction bottom coaster', publication_date: '1998-10-20'}),
    hit('US8983088B2', null, {title: 'Set of interactive coasters', publication_date: '2015-03-17'}),
  ];
  const byNo = {
    US12561660B2: {verdict: 'unrelated', reason: '机器人车队管理'},
    US12572150B2: {verdict: 'unrelated', reason: '机器人车队管理'},
    US12810273B2: {verdict: 'unrelated', reason: '机器人车队管理'},
    US5823334A: {verdict: 'related', reason: '杯垫类'},
    US8983088B2: {verdict: 'related', reason: '杯垫类'},
  };
  const checked = [];
  const r = await screenIpRisk({
    keyword: 'coaster library',
    productTitle: 'The Coaster Library',
    country: ['US'],
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => {
      checked.push(publicationNo);
      return {data: {legal_status: 'Expired'}};
    },
    relevanceOf: async () => ({applied: true, byNo}),
    maxStatusLookups: 3,
  });
  assert.deepEqual(checked.sort(), ['US5823334A', 'US8983088B2'], '只核相关的 2 件，3 件无关的最新专利不核');
  assert.equal(r.riskLevel, 'low');
  assert.equal(r.counts.blockingCount, 0);
  assert.equal(r.counts.expiredCount, 2);
  assert.equal(r.counts.unrelatedCount, 3);
  assert.equal(r.counts.hitsTotal, 5);
  assert.equal(r.relevanceFilter.appliedBy, 'ai');
  assert.equal(r.relevanceFilter.unrelated, 3);
  assert.match(r.reason, /关键词命中 5 条，按标题相关性筛出相关 2 条/);
});

test('关键词模式：AI 相关性没跑成时退回标题实词口径，不核无关的最新专利', async () => {
  const rows = [
    hit('US12561660B2', null, {title: 'Digital-twin-enabled robot fleet management', publication_date: '2026-02-24'}),
    hit('US12810273B2', null, {
      title: 'Job parsing in robot fleet resource configuration',
      publication_date: '2026-11-24',
    }),
    hit('US5823334A', null, {title: 'Compact disc high friction bottom coaster', publication_date: '1998-10-20'}),
  ];
  const checked = [];
  const r = await screenIpRisk({
    keyword: 'coaster library',
    productTitle: 'The Coaster Library',
    country: ['US'],
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => {
      checked.push(publicationNo);
      return {data: {legal_status: 'Expired'}};
    },
    relevanceOf: async () => {
      throw new Error('本地模型不可用');
    },
    maxStatusLookups: 3,
  });
  assert.deepEqual(checked, ['US5823334A']);
  assert.equal(r.riskLevel, 'low');
  assert.equal(r.relevanceFilter.appliedBy, 'title_words');
  assert.equal(r.counts.unrelatedCount, 2);
  assert.ok(r.caveats.some((c) => /退回标题实词口径/.test(c)));
});

test('关键词模式：AI 判全部无关时一条状态也不核、不烧 150/件的额度', async () => {
  const rows = [
    hit('US12561660B2', null, {title: 'Digital-twin-enabled robot fleet management', publication_date: '2026-02-24'}),
    hit('US12572150B2', null, {
      title: 'Robot fleet management for value chain networks',
      publication_date: '2026-03-10',
    }),
  ];
  let calls = 0;
  const r = await screenIpRisk({
    keyword: 'coaster library',
    productTitle: 'The Coaster Library',
    country: ['US'],
    query: async () => ({data: rows}),
    statusOf: async () => {
      calls += 1;
      return {data: {legal_status: 'Active'}};
    },
    relevanceOf: async () => ({
      applied: true,
      byNo: {
        US12561660B2: {verdict: 'unrelated', reason: '机器人车队管理'},
        US12572150B2: {verdict: 'unrelated', reason: '机器人车队管理'},
      },
    }),
    maxStatusLookups: 3,
  });
  assert.equal(calls, 0);
  assert.equal(r.statusLookup.requested, 0);
  assert.equal(r.riskLevel, 'unknown');
  assert.equal(r.counts.unrelatedCount, 2);
  assert.match(r.reason, /筛出相关 0 条/);
  assert.match(r.reason, /全部 2 条均未判为相关/);
  assert.doesNotMatch(r.reason, /检索无命中/);
  assert.match(r.reason, /不等于安全/);
});

test('关键词模式：0 命中 + 传入 relevanceOf 时不调相关性回调、不误报 AI 失败', async () => {
  let relCalls = 0;
  const r = await screenIpRisk({
    keyword: 'coaster library',
    productTitle: 'The Coaster Library',
    country: ['US'],
    query: async () => ({data: []}),
    statusOf: async () => ({data: {legal_status: 'Expired'}}),
    relevanceOf: async () => {
      relCalls += 1;
      return {applied: true, byNo: {}};
    },
    maxStatusLookups: 3,
  });
  assert.equal(relCalls, 0);
  assert.equal(r.riskLevel, 'unknown');
  assert.equal(r.relevanceFilter, undefined);
  assert.ok(!r.caveats.some((c) => /AI 标题相关性复核没跑成/.test(c)));
});

test('关键词模式：AI 只判了部分命中时，未判到的按标题实词兜底并写 caveat', async () => {
  const rows = [
    hit('US5823334A', null, {title: 'Compact disc high friction bottom coaster', publication_date: '1998-10-20'}),
    hit('US12561660B2', null, {title: 'Digital-twin-enabled robot fleet management', publication_date: '2026-02-24'}),
    hit('US9990001A', null, {title: 'Metal coaster holder', publication_date: '2015-03-17'}),
  ];
  const checked = [];
  const r = await screenIpRisk({
    keyword: 'coaster library',
    productTitle: 'The Coaster Library',
    country: ['US'],
    query: async () => ({data: rows}),
    statusOf: async (publicationNo) => {
      checked.push(publicationNo);
      return {data: {legal_status: 'Expired'}};
    },
    relevanceOf: async () => ({
      applied: true,
      byNo: {
        US5823334A: {verdict: 'related', reason: '杯垫'},
        US12561660B2: {verdict: 'unrelated', reason: '机器人'},
      },
    }),
    maxStatusLookups: 3,
  });
  assert.equal(r.relevanceFilter.fallbackHits, 1);
  assert.ok(r.caveats.some((c) => /只判了 2\/3 条.*1 条按标题实词口径筛/.test(c)));
  assert.deepEqual(checked.sort(), ['US5823334A', 'US9990001A'], '已判无关的不核；未判到且标题词重合的留下');
});
