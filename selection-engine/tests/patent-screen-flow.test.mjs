// patent-screen-flow.test.mjs — 专利初筛流程接线、全流程与 CLI 开关的离线测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {blocked503, jsonResponse, showerCaddy, sourceResponse, tmp} from './_patent-screen-helpers.mjs';

const {startRun} = await import('../platforms/core/budget.mjs');
const {PATENT_SCREEN_CONCURRENCY, runFlow, screenCandidatesPatents} = await import('../programs/select/flow.mjs');
const {NARROW} = await import('../programs/select/rules.mjs');
const {patentScreenFlags} = await import('../programs/select.mjs');

// ─────────────────────────────────────────────────────────────────────────────
// 6. 流程接线：并发上限 / 同一主词只查一次 / 源不可用只记一条
// ─────────────────────────────────────────────────────────────────────────────

const screenCandidate = (id, keyword = `widget ${id}`) => ({id, mainKeyword: keyword});

test('并发上限 4：10 个不同主词同时最多 4 个请求在飞', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 10));
    inFlight -= 1;
    return sourceResponse(2, [{patent: {title: 'x', publication_number: `USD${calls}S1`, grant_date: '2025-01-01'}}]);
  };
  const candidates = Array.from({length: 10}, (_, i) => screenCandidate(`P${i + 1}`));
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentScreenFetch: fetchImpl, patentScreenLimit: 20, patentScreenTimeoutMs: 500},
  });

  assert.equal(calls, 10);
  assert.equal(maxInFlight, PATENT_SCREEN_CONCURRENCY);
  assert.ok(maxInFlight <= 4, '并发不许超过 4');
  assert.equal(summary.attempted, 10);
  assert.equal(summary.failed, 0);
  assert.equal(summary.screened, 10);
  assert.deepEqual(summary.riskCounts, {none: 0, low: 10, medium: 0});
  assert.ok(candidates.every((c) => c.patentScreen?.ok === true));
});

test('同一个主词只查一次：6 个候选共用主词 → 1 次请求，结果逐品挂上', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(showerCaddy);
  };
  const candidates = Array.from({length: 6}, (_, i) => screenCandidate(`P${i + 1}`, 'shower caddy'));
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentScreenFetch: fetchImpl, patentScreenLimit: 20, patentScreenTimeoutMs: 500},
  });
  assert.equal(calls, 1, '同一主词重复请求会被源 503，必须去重');
  assert.equal(summary.keywords, 1);
  assert.equal(summary.attempted, 1);
  assert.equal(summary.screened, 6);
  for (const c of candidates) {
    assert.equal(c.patentScreen.ok, true);
    assert.equal(c.patentScreen.riskLevel, 'medium');
    assert.ok(c.patentScreen.items.length <= 3, 'items 只留前 3 条');
  }
});

test('源不可用：第一批全失败就停，整轮只记一条 note，剩下的候选标没查', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(blocked503, {status: 503, headers: {'content-type': 'text/html'}});
  };
  const logs = [];
  const candidates = Array.from({length: 10}, (_, i) => screenCandidate(`P${i + 1}`));
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentScreenFetch: fetchImpl, patentScreenLimit: 20, patentScreenTimeoutMs: 500},
    log: (line) => logs.push(line),
  });

  assert.equal(calls, 4, '第一批 4 个全失败就停，不再轰剩下的 6 个');
  assert.equal(summary.ok, false);
  assert.equal(summary.source, 'unavailable');
  assert.equal(summary.attempted, 4);
  assert.equal(summary.failed, 4);
  assert.equal(summary.screened, 0);
  assert.equal(summary.unscreened, 6);
  assert.match(summary.note, /专利初筛源不可用/);
  assert.equal((summary.note.match(/专利初筛源不可用/g) ?? []).length, 1, '整轮只记一次');
  assert.equal(logs.filter((x) => x.includes('专利初筛源不可用')).length, 1, '日志也只记一条');
  assert.equal(candidates.filter((c) => c.patentScreen).length, 4);
  assert.ok(
    candidates.slice(4).every((c) => !('patentScreen' in c)),
    '提前中止的候选不写假结果',
  );
});

test('源不可用不会拖垮整轮：异常被兜住，返回摘要而不是抛', async () => {
  const summary = await screenCandidatesPatents([screenCandidate('P1')], {
    settings: {
      patentScreenFetch: async () => {
        throw new Error('boom');
      },
      patentScreenTimeoutMs: 500,
    },
  });
  assert.equal(summary.ok, false);
  assert.match(summary.note, /patent-screen 测试不许发真实请求|boom|请求失败/);
});

test('初筛只截前 patentScreenLimit 个候选，items 不塞整包', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(showerCaddy);
  };
  const candidates = Array.from({length: 8}, (_, i) => screenCandidate(`P${i + 1}`));
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentScreenFetch: fetchImpl, patentScreenLimit: 3, patentScreenTimeoutMs: 500},
  });
  assert.equal(summary.considered, 3);
  assert.equal(summary.assigned, 3);
  assert.equal(calls, 3);
  assert.ok(candidates.slice(3).every((c) => !('patentScreen' in c)));
  for (const c of candidates.slice(0, 3)) assert.ok(c.patentScreen.items.length <= 3);
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. 全流程（假适配器、零网络）：命中只标重点，不改 decision
// ─────────────────────────────────────────────────────────────────────────────

const NOW = new Date('2026-11-30T00:00:00Z');
const P = (id, over = {}) => ({
  id,
  title: `${id} title`,
  price: 19.99,
  salesMonthly: 500,
  reviewCount: 120,
  star: 4.5,
  onlineDate: '2026-03-01',
  ...over,
});
const marketRecord = (id, name) => ({
  platform: 'fake',
  kind: 'category',
  id,
  name,
  currency: 'USD',
  locale: 'XX',
  demand: {avgPrice: 20, monthlySalesVolume: 8000},
  competition: {
    top3BrandShare: 20,
    top3ProductShare: 15,
    amazonOwnedShare: 1,
    chinaSellerShare: 40,
    avgReviewCount: 300,
    newProduct3mShare: 12,
  },
  quality: {returnRate: 3},
  economics: {},
  growth: {},
  keywords: null,
  raw: null,
  provenance: null,
  notes: null,
});

/** 假适配器：只认 flow 用到的契约，数据全在内存里（写法同 select-flow.test.mjs） */
function fakeAdapter({rows = [P('P1'), P('P2'), P('P3'), P('P4'), P('P5'), P('P6')]} = {}) {
  const record = marketRecord('77', 'Desk Organizers');
  return {
    calls: [],
    platform: 'fake',
    site: 'XX',
    currency: 'USD',
    labels: {id: 'ASIN', product: 'P', fulfillment: 'F', currency: '$'},
    boardNote: '假适配器：名次口径说明',
    rankNote: '假适配器：类目口径说明',
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: false,
      keywordCpc: false,
      adData: false,
      fulfillmentShare: false,
      chinaSeller: false,
      ownedShare: false,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
    },
    async findMarkets({word}) {
      this.calls.push(['findMarkets', word]);
      return [{...record, direction: word}];
    },
    async getMarket(rec) {
      this.calls.push(['getMarket', String(rec.id)]);
      return record;
    },
    async listBestSellers({nodeId, page}) {
      this.calls.push(['listBestSellers', String(nodeId), page]);
      if (page > 1) return {products: [], pageCount: 1};
      return {
        products: rows.map((p) => ({...p, subCategories: [{name: record.name, nodeId: String(nodeId)}]})),
        pageCount: 1,
      };
    },
    async getDetail(id) {
      this.calls.push(['getDetail', String(id)]);
      return {
        id: String(id),
        platformFulfilled: true,
        fulfillmentFee: 8,
        weightKg: 0.5,
        dimsCm: [10, 10, 10],
        sellerName: null,
      };
    },
  };
}

const flowSettings = (over = {}) => ({
  preset: 'test',
  platform: 'fake',
  site: 'XX',
  directions: ['desk organizer'],
  markets: 1,
  namesPerMarket: 1,
  pagesPerName: 1,
  perMarket: 6,
  maxPerType: 3,
  source: 'sales',
  salesFloor: 100,
  salesCeiling: 3000,
  salesPages: 1,
  salesPageStart: 1,
  adShareMax: 0.5,
  showRows: 20,
  deep: 6,
  qty: 150,
  maxOffers: 2,
  hts: null,
  origin: 'CN',
  seed: 'patent-screen-flow-test',
  directionsPerRun: null,
  directionsFrom: null,
  ledgerFile: null,
  historyFile: null,
  product: {...NARROW.product},
  market: {...NARROW.market},
  detailLookup: null,
  ...over,
});
const outDir = () => mkdtempSync(join(tmp, 'out-'));

test('全流程：候选逐品挂 patentScreen（items ≤3），报告出这一节，6 个候选共用主词只查 1 次', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(showerCaddy);
  };
  const adapter = fakeAdapter();
  startRun({label: 'patent-screen-flow', maxCalls: 5});
  const dir = outDir();
  const r = await runFlow(dir, {
    now: NOW,
    useLocal: false,
    settings: flowSettings({patentScreen: true, patentScreenFetch: fetchImpl, patentScreenTimeoutMs: 500}),
    adapter,
  });

  assert.equal(r.candidates.length, 6);
  assert.equal(calls, 1, '6 个候选共用主词 → 只查一次');
  assert.equal(r.patentScreen.enabled, true);
  assert.equal(r.patentScreen.ok, true);
  assert.equal(r.patentScreen.keywords, 1);
  assert.equal(r.patentScreen.screened, 6);
  assert.equal(r.patentScreen.withHits, 6);
  assert.deepEqual(r.patentScreen.riskCounts, {none: 0, low: 0, medium: 6});
  for (const c of r.candidates) {
    assert.equal(c.patentScreen.ok, true);
    assert.equal(c.patentScreen.riskLevel, 'medium');
    assert.ok(c.patentScreen.items.length <= 3);
  }

  const md = readFileSync(join(dir, 'select.md'), 'utf8');
  assert.match(md, /## 专利初筛（关键词级）/);
  assert.match(md, /关键词级初筛，覆盖 6 个品/);
  assert.ok(md.indexOf('## 分层清单') < md.indexOf('## 专利初筛（关键词级）'));
  assert.ok(md.indexOf('## 专利初筛（关键词级）') < md.indexOf('## 本周动作'));
  assert.ok(!md.includes('undefined'));
});

test('命中不改变 decision：有无初筛两次跑，候选的 decision/stage/layer/action 完全一致', async () => {
  const fetchImpl = async () => jsonResponse(showerCaddy);
  startRun({label: 'patent-screen-baseline', maxCalls: 5});
  const baseline = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: flowSettings(),
    adapter: fakeAdapter(),
  });

  startRun({label: 'patent-screen-with-hits', maxCalls: 5});
  const screened = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: flowSettings({patentScreen: true, patentScreenFetch: fetchImpl, patentScreenTimeoutMs: 500}),
    adapter: fakeAdapter(),
  });

  const key = (c) => ({
    id: c.id,
    decision: c.decision,
    stage: c.stage,
    layer: c.layer,
    action: c.action,
    exitRules: c.exitRules,
  });
  assert.equal(screened.candidates.length, baseline.candidates.length);
  assert.deepEqual(screened.candidates.map(key), baseline.candidates.map(key), '初筛只加字段，不许改任何判定');
  assert.equal(screened.patentScreen.withHits, 6);
  assert.ok(
    baseline.candidates.every((c) => !('patentScreen' in c)),
    '没开初筛的轮次不写这个字段',
  );
  // 关键词命中是 medium，不是 high：complianceFlag 不该因为初筛被点亮（signal 只认 patent/patentImage 的 high）
  assert.ok(screened.candidates.every((c) => c.patentScreen.riskLevel !== 'high'));
});

test('没开初筛（默认）→ 不发任何专利请求，report.patentScreen 为 null', async () => {
  let calls = 0;
  const adapter = fakeAdapter();
  startRun({label: 'patent-screen-off', maxCalls: 5});
  const r = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: flowSettings({
      patentScreenFetch: async () => {
        calls += 1;
        return jsonResponse(showerCaddy);
      },
    }),
    adapter,
  });
  assert.equal(calls, 0);
  assert.equal(r.patentScreen, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. CLI 开关：默认开、--no-patent-screen 关、非 amazon 跳过并给原因
// ─────────────────────────────────────────────────────────────────────────────

test('CLI 开关：amazon 默认开、可关；其他平台一律跳过并给"只接了美国源"的原因', () => {
  const amazon = patentScreenFlags({platform: 'amazon', args: {}});
  assert.equal(amazon.patentScreen, true);
  assert.equal(amazon.patentScreenLimit, 20);
  assert.equal(amazon.patentScreenSkipReason, null);

  assert.equal(patentScreenFlags({platform: 'amazon', args: {'no-patent-screen': true}}).patentScreen, false);
  assert.match(
    patentScreenFlags({platform: 'amazon', args: {'no-patent-screen': true}}).patentScreenSkipReason,
    /显式 --no-patent-screen/,
    '显式关闭也要在报告里说明，别让"没查"被读成"没问题"',
  );
  assert.equal(patentScreenFlags({platform: 'amazon', args: {'patent-screen': true}}).patentScreen, true);
  assert.equal(patentScreenFlags({platform: 'amazon', args: {'patent-screen-limit': '5'}}).patentScreenLimit, 5);

  for (const platform of ['shopee', 'walmart', 'temu', 'tiktok', 'ali1688']) {
    const f = patentScreenFlags({platform, args: {}});
    assert.equal(f.patentScreen, false, `${platform} 不该发美国专利请求`);
    assert.match(f.patentScreenSkipReason, /专利初筛只接了美国源/);
  }
});

test('select.mjs 的开关会同时写进 settings：默认开，失败原因进报告限制', async () => {
  // 直接跑 runFlow 验证 skipReason 会进报告 limitations（CLI 里 settings 就是这么拼的）
  startRun({label: 'patent-screen-skip', maxCalls: 5});
  const r = await runFlow(outDir(), {
    now: NOW,
    useLocal: false,
    settings: flowSettings({
      patentScreen: false,
      patentScreenSkipReason: patentScreenFlags({platform: 'shopee'}).patentScreenSkipReason,
    }),
    adapter: fakeAdapter(),
  });
  assert.ok(
    r.limitations.some((x) => x.includes('专利初筛只接了美国源')),
    '跳过的原因必须进报告',
  );
});
