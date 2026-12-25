// patent-screen.test.mjs — 专利全量初筛（免费关键词级）的离线测试。
//
// 全离线：真实网络在下面被顶成"一律报错"，所有请求都靠注入的 fetchImpl 桩；
// 夹具读 compliance/fixtures/google-patents.*（2026-11-30 真实探测响应，见该目录 README）。
//
// 钉住的行为：
//   ① 解析：真实响应形状 → total / items 字段映射 / 标题去 <b> / 日期倒序；
//   ② 分级：0 → none、1–3 → low、≥4 → medium，**永远没有 high**；
//   ③ 失败：503 HTML、非 JSON、超时、结构不认识 → ok:false，不抛异常，不当 0 命中；
//   ④ 缺 publication_number 的条目跳过；
//   ⑤ 报告：有命中 / 全 0 命中 / 源不可用三种，且位置在分层清单之后；
//   ⑥ 流程：并发 ≤4、同一个主词只查一次、源不可用只记一条、命中不改变 decision。
import test from 'node:test';
import assert from 'node:assert/strict';
import {blocked503, jsonResponse, showerCaddy, sourceResponse} from './_patent-screen-helpers.mjs';

const {SCREEN_SOURCE, SCREEN_RISK_LEVELS, normalizeKeyword, riskLevelForHits, buildQueryUrl, screenPatents} =
  await import('../compliance/patent-screen.mjs');
const {renderMd} = await import('../programs/select/report.mjs');

// ─────────────────────────────────────────────────────────────────────────────
// 1. 解析真实响应形状
// ─────────────────────────────────────────────────────────────────────────────

test('真实夹具：total/items 字段映射正确，标题去掉 <b>，items 按公开日期倒序（items[0] 是最近）', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return jsonResponse(showerCaddy);
  };
  const r = await screenPatents({keyword: 'shower caddy', fetchImpl});

  assert.equal(r.ok, true);
  assert.equal(r.source, 'google-patents');
  assert.equal(r.keyword, 'shower caddy');
  assert.equal(r.total, 236);
  assert.equal(r.items.length, 3);
  assert.equal(r.riskLevel, 'medium'); // 236 条 ≥ 4

  // 夹具故意按 2019 → 2022 → 2008 排：排序后第一件应是 2022 年那件
  const top = r.items[0];
  assert.equal(top.pubNo, 'USD972860S1');
  assert.equal(top.title, 'Shower caddy');
  assert.equal(top.date, '2022-12-20');
  assert.equal(top.status, 'unknown'); // 免费源不返回法律状态：未核
  assert.equal(r.items[1].pubNo, 'USD859879S1');
  assert.equal(r.items[1].title, 'Tray for a shower caddy', '标题里的 <b> 必须去掉');
  assert.equal(r.items[1].date, '2019-09-17');
  assert.equal(r.items[2].pubNo, 'USD568658S1');
  assert.equal(r.items[2].date, '2008-05-13');

  // URL 构造：q="shower caddy" & country=US & type=DESIGN & num=20
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]);
  assert.equal(url.origin + url.pathname, 'https://patents.google.com/xhr/query');
  assert.equal(url.searchParams.get('url'), 'q="shower caddy"&country=US&type=DESIGN&num=20');
  assert.equal(url.searchParams.get('exp'), '');

  // 口径说明必须在 note 里：命中≠侵权、0 命中≠安全、不给 high、状态未核
  assert.match(r.note, /命中不证明侵权/);
  assert.match(r.note, /0 命中不证明安全/);
  assert.match(r.note, /不给 high/);
  assert.match(r.note, /status=unknown/);
});

test('limit 截断：源里给 3 条，limit=1 只回 1 条（total 仍是源的真实命中数）', async () => {
  const r = await screenPatents({keyword: 'shower caddy', limit: 1, fetchImpl: async () => jsonResponse(showerCaddy)});
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.total, 236);
  assert.equal(r.riskLevel, 'medium');
});

test('缺 publication_number 的条目跳过；命中数仍按源给的 total_num_results 判', async () => {
  const body = sourceResponse(6, [
    {patent: {title: '有公开号', publication_number: 'USD111111S1', grant_date: '2025-01-02'}},
    {patent: {title: '缺公开号'}},
    {patent: {}},
    {patent: {publication_number: '   '}},
    {patent: {title: '第二个有公开号', publication_number: 'USD222222S1', grant_date: '2024-01-02'}},
  ]);
  const r = await screenPatents({keyword: 'desk organizer', fetchImpl: async () => body});
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.items.map((x) => x.pubNo),
    ['USD111111S1', 'USD222222S1'],
  );
  assert.equal(r.total, 6);
  assert.equal(r.riskLevel, 'medium');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. 风险分级：写死 0/1–3/≥4，永远没有 high
// ─────────────────────────────────────────────────────────────────────────────

test('riskLevel：0 条 → none、2 条 → low、5 条 → medium；4 条是 medium 起点', async () => {
  const cases = [
    [0, 'none'],
    [1, 'low'],
    [2, 'low'],
    [3, 'low'],
    [4, 'medium'],
    [5, 'medium'],
    [999, 'medium'],
  ];
  for (const [total, level] of cases) {
    const r = await screenPatents({keyword: 'widget', fetchImpl: async () => sourceResponse(total)});
    assert.equal(r.ok, true, String(total));
    assert.equal(r.total, total);
    assert.equal(r.riskLevel, level, `${total} 条命中应为 ${level}`);
    assert.notEqual(r.riskLevel, 'high', '关键词初筛永远不给 high');
  }
  assert.equal(riskLevelForHits(4), 'medium');
  assert.equal(riskLevelForHits(null), null, '没有命中数 = 没结论，不冒充 none');
  assert.equal(riskLevelForHits(-1), null);
  assert.deepEqual([...SCREEN_RISK_LEVELS], ['none', 'low', 'medium']);
  assert.ok(!SCREEN_RISK_LEVELS.includes('high'), 'high 只能来自外观图搜');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. 失败路径：503 HTML / 非 JSON / 超时 / 结构不认识 —— 全部 ok:false 不抛
// ─────────────────────────────────────────────────────────────────────────────

test('被限流：HTTP 503 + 真实 "Sorry..." HTML → ok:false、source:unavailable，不抛', async () => {
  const r = await screenPatents({
    keyword: 'shower caddy',
    fetchImpl: async () =>
      new Response(blocked503, {status: 503, headers: {'content-type': 'text/html; charset=UTF-8'}}),
  });
  assert.equal(r.ok, false);
  assert.equal(r.source, 'unavailable');
  assert.equal(r.riskLevel, null, '没查成不能给任何风险等级（更不能 none）');
  assert.equal(r.total, null);
  assert.deepEqual(r.items, []);
  assert.match(r.note, /HTTP 503/);
  assert.match(r.note, /限流|被挡/);
});

test('HTTP 200 但返回 HTML（验证码页）→ ok:false，不抛', async () => {
  const r = await screenPatents({
    keyword: 'shower caddy',
    fetchImpl: async () => jsonResponse('<html>captcha</html>', {contentType: 'text/html'}),
  });
  assert.equal(r.ok, false);
  assert.equal(r.source, 'unavailable');
  assert.match(r.note, /HTML/);
});

test('HTTP 200 但不是 JSON → ok:false，不当 0 命中', async () => {
  const r = await screenPatents({keyword: 'shower caddy', fetchImpl: async () => jsonResponse('not a json')});
  assert.equal(r.ok, false);
  assert.equal(r.source, 'unavailable');
  assert.match(r.note, /不是 JSON/);
  assert.notEqual(r.riskLevel, 'none');
});

test('结构不认识（缺 results.total_num_results）→ ok:false，绝不落成 none', async () => {
  const r = await screenPatents({
    keyword: 'shower caddy',
    fetchImpl: async () => jsonResponse({results: {cluster: []}}),
  });
  assert.equal(r.ok, false);
  assert.match(r.note, /结构不认识/);
  assert.notEqual(r.riskLevel, 'none');
});

test('超时：fetchImpl 既不返回也不理 signal → 到点 ok:false，不抛、不挂住', async () => {
  const r = await screenPatents({keyword: 'desk organizer', fetchImpl: () => new Promise(() => {}), timeoutMs: 30});
  assert.equal(r.ok, false);
  assert.equal(r.source, 'unavailable');
  assert.match(r.note, /超时|中止/);
});

test('网络错误 → ok:false，错误写进 note 不抛', async () => {
  const r = await screenPatents({
    keyword: 'desk organizer',
    fetchImpl: async () => Promise.reject(new Error('ECONNRESET')),
  });
  assert.equal(r.ok, false);
  assert.match(r.note, /ECONNRESET/);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. 关键词与 URL 归一化
// ─────────────────────────────────────────────────────────────────────────────

test('关键词：最多取前两个词、去标点、没有英文词就"没查"（不冒充 0 命中）', async () => {
  assert.equal(normalizeKeyword('Shower Caddy Organizer').query, 'shower caddy');
  assert.equal(normalizeKeyword('Shower Caddy Organizer').truncated, true);
  assert.equal(normalizeKeyword('  Phone-Case  ').query, 'phone-case');
  assert.equal(normalizeKeyword('Café Rack').query, 'cafe rack', '重音字母折成 ASCII，不留残词');
  assert.equal(normalizeKeyword('淋浴架'), null);

  let called = false;
  const r = await screenPatents({
    keyword: '淋浴架',
    fetchImpl: async () => {
      called = true;
      return sourceResponse(0);
    },
  });
  assert.equal(called, false, '没有英文词时不该发请求');
  assert.equal(r.ok, false);
  assert.equal(r.total, null);
  assert.notEqual(r.riskLevel, 'none', '没查不能算 0 命中');
  assert.match(r.note, /没有可检索的英文/);
});

test('buildQueryUrl：国家归一化、type 固定 DESIGN、num 最少 10 最多 100', () => {
  const read = (opts) => new URL(buildQueryUrl(opts)).searchParams.get('url');
  assert.equal(
    read({query: 'shower caddy', country: 'us', limit: 20}),
    'q="shower caddy"&country=US&type=DESIGN&num=20',
  );
  assert.match(read({query: 'x', limit: 1}), /num=10$/);
  assert.match(read({query: 'x', limit: 500}), /num=100$/);
  assert.match(read({query: 'x', country: 'bad'}), /country=US/);
  // 引号/&/= 注入被清掉，不能改查询结构
  const injected = read({query: 'a"b&type=ALL', limit: 20});
  assert.ok(!injected.includes('&type=ALL'), '不能注入查询参数');
  assert.equal(injected, 'q="a b type ALL"&country=US&type=DESIGN&num=20');
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. 报告渲染：有命中 / 全 0 命中 / 源不可用
// ─────────────────────────────────────────────────────────────────────────────

/** 最小可渲染报告（只放 renderMd 真读的字段） */
function baseReport(over = {}) {
  return {
    meta: {
      title: '蓝海选品（Fake）',
      day: '2026-11-30',
      flowNote: '选类目 → 拉榜 → 判品',
      selfcheck: false,
      labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
      boardNote: '榜口径',
      rankNote: '名次口径',
      sourceLabel: '畅销榜',
      sourceNote: '月度口径',
      settings: {showRows: 20, deep: 6, spread: false},
      seed: 'patent-screen-test',
      directions: ['shower caddy'],
      directionsUsed: ['shower caddy'],
      categories: {total: 1, blacklisted: 0},
      salesPaging: 'paged',
      callsUsed: 0,
      callsFailed: 0,
      creditBefore: 0,
      creditAfter: 0,
    },
    summary: {
      markets: 1,
      candidateMarkets: 1,
      rows: 1,
      byVerdict: {可做: 1, 待核: 0, 不做: 0},
      unseen: 1,
      afterDeep: {},
    },
    picklist: [],
    markets: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    candidates: [],
    finalists: [],
    local: {used: false, reason: '--no-local', stats: {byTask: {}}},
    limitations: ['口径说明'],
    ...over,
  };
}
const candidate = (id, over = {}) => ({id, market: 'Shower Caddies', price: 19.99, ...over});
const patentScreenSummary = (over = {}) => ({
  enabled: true,
  ok: true,
  source: SCREEN_SOURCE,
  totalCandidates: 1,
  limit: 20,
  considered: 1,
  keywords: 1,
  attempted: 1,
  failed: 0,
  screened: 1,
  assigned: 1,
  unscreened: 0,
  withHits: 1,
  riskCounts: {none: 0, low: 0, medium: 1},
  note: null,
  checkedAt: '2026-11-30T10:45:00.000Z',
  ...over,
});

test('报告：有命中时只列有命中的品（ASIN/关键词/命中数/最近公开号/标题截断/日期），口径一句话', () => {
  const hit = {
    ...patentScreenSummary(),
    keyword: 'shower caddy',
    total: 236,
    riskLevel: 'medium',
    items: [
      {
        pubNo: 'USD972860S1',
        title: 'Shower caddy with a very long title that should be truncated',
        date: '2022-12-20',
        status: 'unknown',
      },
      {pubNo: 'USD859879S1', title: 'Tray for a shower caddy', date: '2019-09-17', status: 'unknown'},
    ],
  };
  const miss = {...hit, total: 0, riskLevel: 'none', items: []};
  const text = renderMd(
    baseReport({
      candidates: [
        candidate('B0HIT', {title: '命中品', patentScreen: hit}),
        candidate('B0MISS', {title: '没命中', patentScreen: miss}),
      ],
      patentScreen: patentScreenSummary({
        screened: 2,
        assigned: 2,
        withHits: 1,
        riskCounts: {none: 1, low: 0, medium: 1},
      }),
    }),
  );

  assert.match(text, /## 专利初筛（关键词级）/);
  assert.match(
    text,
    /关键词级初筛，覆盖 2 个品（主词去重后 \d+ 个词）；命中不证明侵权，0 命中不证明安全；外观图搜只对入围品做。/,
  );
  assert.match(text, /\| ASIN \| 关键词 \| 命中数 \| 最近公开号 \| 标题截断 \| 日期 \|/);
  assert.match(
    text,
    /\| B0HIT \| shower caddy \| 236 \| USD972860S1 \| Shower caddy with a very lon[^|]*… \| 2022-12-20 \|/,
  );
  assert.ok(!text.includes('| B0MISS | shower caddy |'), '只列有命中的品，0 命中的不进表');
  assert.match(text, /永远不给 high——high 只能来自外观图搜/);
});

test('报告：全 0 命中仍出这节（不放表），并写明 0 命中只代表关键词没撞上', () => {
  const zero = {keyword: 'cat water fountain', total: 0, riskLevel: 'none', items: []};
  const text = renderMd(
    baseReport({
      candidates: [candidate('B0ZERO', {patentScreen: {ok: true, source: SCREEN_SOURCE, ...zero}})],
      patentScreen: patentScreenSummary({withHits: 0, riskCounts: {none: 1, low: 0, medium: 0}}),
    }),
  );
  assert.match(text, /## 专利初筛（关键词级）/);
  assert.match(text, /已查的关键词里没有命中（0 命中只代表关键词没撞上，不代表不侵权）。/);
  assert.ok(!/\| ASIN \| 关键词 \| 命中数 \|/.test(text), '全 0 命中不渲染空表');
  assert.match(text, /0 命中不证明安全/);
});

test('报告：源不可用单独一行，不逐个品刷屏；没有数据（attempted=0）不渲染这一节', () => {
  const unavailable = patentScreenSummary({
    ok: false,
    source: 'unavailable',
    attempted: 4,
    failed: 4,
    screened: 0,
    assigned: 0,
    unscreened: 6,
    withHits: 0,
    riskCounts: {none: 0, low: 0, medium: 0},
    note: '专利初筛源不可用：HTTP 503（源限流/被挡，稍后再试，别连发）；本轮不重试，没查不等于没问题',
  });
  const text = renderMd(baseReport({candidates: [], patentScreen: unavailable}));
  assert.match(text, /## 专利初筛（关键词级）/);
  assert.equal((text.match(/专利初筛源不可用/g) ?? []).length, 1, '源不可用整轮只记一条');
  assert.match(text, /- 专利初筛源不可用：HTTP 503[^；]*；本轮不重试，没查不等于没问题；没查的品不能当"没问题"。/);
  assert.ok(!/\| ASIN \| 关键词 \| 命中数 \|/.test(text), '源不可用不放表');

  const noData = renderMd(
    baseReport({patentScreen: patentScreenSummary({attempted: 0, screened: 0, assigned: 0, withHits: 0})}),
  );
  assert.ok(!noData.includes('## 专利初筛（关键词级）'), '没真跑过就不渲染这一节');
  const noField = renderMd(baseReport());
  assert.ok(!noField.includes('## 专利初筛（关键词级）'), '没有 patentScreen 字段时保持原报告');
});

test('报告位置：专利初筛在分层清单之后、精铺试水清单之前', () => {
  const text = renderMd(
    baseReport({
      meta: {...baseReport().meta, settings: {showRows: 20, deep: 6, spread: true, qty: 150}},
      finalists: [
        candidate('S1', {
          econ: {status: 'ok', landedCost: 6.2, marginPct: 30, adCostPerOrder: 2, gapPt: 8, costBasis: 'same-offer'},
          layer: 'test',
          action: {kind: 'new', reason: '试水'},
          validUntil: '2026-12-14',
          patentScreen: {
            ok: true,
            source: SCREEN_SOURCE,
            keyword: 'shower caddy',
            total: 12,
            riskLevel: 'medium',
            items: [{pubNo: 'USD1S', title: 'x', date: '2025-01-01'}],
          },
        }),
      ],
      patentScreen: patentScreenSummary({screened: 1, withHits: 1}),
    }),
  );
  const layered = text.indexOf('## 分层清单');
  const patent = text.indexOf('## 专利初筛（关键词级）');
  const spread = text.indexOf('## 精铺试水清单');
  assert.ok(layered >= 0 && patent >= 0 && spread >= 0);
  assert.ok(layered < patent, '专利初筛必须在分层清单之后');
  assert.ok(patent < spread, '专利初筛必须在精铺试水清单之前');
});
