// patent-legal.test.mjs — 专利法律状态核查询（compliance/patent-legal.mjs）的离线测试。
//
// 全离线：真实网络在下面被顶成"一律报错"；patent_request 的所有回包都靠注入的
// statusOf / lookup 桩，不花额度、不碰 demo_raw.jsonl（测试数据混进留痕就不能当证据了）。
//
// 钉住的行为：
//   ① 状态归一化：数字编码/中英文/对象都能认，认不出 → unknown（不猜）；
//   ② classifyHits：active / expired / unknown 三桶计数，缺字段不猜；
//   ③ summarizeLegal：有 active→blocked、只有 unknown→caution、全 expired→clear、无命中→unknown；
//   ④ topHits：相似度→公开日期排序、截断、去重、缺公开号跳过；
//   ⑤ legalStatusOf：字段映射、报错记 note、同公开号进程内缓存、默认走 guardedCall；
//   ⑥ screenLegal：只核前 N 条、未核的命中算 unknown（所以最多 caution）、返回可直接挂 c.patentLegal。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
// 本文件任何人碰真实网络都直接炸：所有请求必须走注入的桩。
globalThis.fetch = async () => {
  throw new Error('patent-legal 测试不许发真实请求');
};

const {
  LEGAL_BUCKETS,
  LEGAL_VERDICTS,
  DEFAULT_MAX_LOOKUPS,
  MAX_LOOKUPS_CAP,
  normalizeLegalStatus,
  classifyHits,
  summarizeLegal,
  topHits,
  legalStatusOf,
  screenLegal,
  clearLegalCache,
  legalCacheSize,
} = await import('../compliance/patent-legal.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');

// ─────────────────────────────────────────────────────────────────────────────
// 1. 状态归一化：认得出的才认，认不出的一律 unknown
// ─────────────────────────────────────────────────────────────────────────────

test('normalizeLegalStatus：数字编码/中英文/对象都认；认不出的一律 unknown，不猜', () => {
  const bucket = (v) => normalizeLegalStatus(v).bucket;

  // 有效未过期
  assert.equal(bucket(2), 'active');
  assert.equal(bucket('2'), 'active');
  assert.equal(bucket('有效'), 'active');
  assert.equal(bucket('授权'), 'active');
  assert.equal(bucket('Active'), 'active');

  // 已过期（1 过期 / 4 PCT 过期）
  assert.equal(bucket(1), 'expired');
  assert.equal(bucket(4), 'expired');
  assert.equal(bucket('已失效'), 'expired');
  assert.equal(bucket('expired'), 'expired');
  assert.equal(normalizeLegalStatus('4').normalized, 'pct-expired');

  // 状态未定：审中、未确认、空、认不出、未知编码
  assert.equal(bucket(3), 'unknown');
  assert.equal(normalizeLegalStatus(3).normalized, 'pending', '审中不是有效也不是过期，归 unknown');
  assert.equal(bucket(5), 'unknown');
  assert.equal(bucket(6), 'unknown');
  assert.equal(bucket(null), 'unknown');
  assert.equal(bucket(undefined), 'unknown');
  assert.equal(bucket(''), 'unknown');
  assert.equal(bucket('我们不认识的状态'), 'unknown');
  assert.equal(bucket(999), 'unknown');
  assert.equal(bucket('unknown'), 'unknown');

  // 回包把状态包成对象时取里层，但仍不猜
  assert.equal(bucket({code: 2}), 'active');
  assert.equal(bucket({label: '已过期'}), 'expired');
  assert.equal(bucket({foo: 'bar'}), 'unknown');

  assert.deepEqual([...LEGAL_BUCKETS], ['active', 'expired', 'unknown']);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. 三桶归类：计数正确，缺字段进 unknown
// ─────────────────────────────────────────────────────────────────────────────

test('classifyHits：active/expired/unknown 三桶计数；缺字段不猜；兼容 ip-check 桶名', () => {
  const hits = [
    {pubNo: 'A', legalStatus: 'active'},
    {pubNo: 'B', legalStatus: 2},
    {pubNo: 'C', legalStatus: {bucket: 'blocking', normalized: 'active'}}, // ip-check 的桶名
    {pubNo: 'D', legalStatus: 'expired'},
    {pubNo: 'E', legalStatus: 1},
    {pubNo: 'F', legalStatus: 'weird'},
    {pubNo: 'G'},
    {pubNo: 'H', legalStatus: {bucket: 'undetermined'}},
  ];
  const c = classifyHits(hits);
  assert.equal(c.active, 3);
  assert.equal(c.expired, 2);
  assert.equal(c.unknown, 3, '缺 legalStatus / 认不出的都进 unknown');
  assert.equal(c.total, 8);
  assert.deepEqual(
    c.buckets.active.map((x) => x.pubNo),
    ['A', 'B', 'C'],
  );
  assert.deepEqual(
    c.buckets.unknown.map((x) => x.pubNo),
    ['F', 'G', 'H'],
  );

  assert.equal(classifyHits(null).total, 0);
  assert.equal(classifyHits([null, 'x', []]).total, 0, '非对象条目不参与计数');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. 摘要判定：四条线写死
// ─────────────────────────────────────────────────────────────────────────────

test('summarizeLegal：有 active 命中 → blocked；权利人前 3、最近到期、最早优先权都对', () => {
  const s = summarizeLegal(
    [
      {pubNo: 'USD1', legalStatus: 'active', owner: 'Owner A', expiryDate: '2029-05-20', applicationDate: '2014-05-20'},
      {pubNo: 'USD2', legalStatus: 'active', owner: 'Owner B', expiryDate: '2028-01-01'},
      {pubNo: 'USD3', legalStatus: 'expired', owner: 'Owner C', expiryDate: '2020-01-01'},
      {pubNo: 'USD4', legalStatus: 'unknown'},
    ],
    {today: '2026-12-01'},
  );
  assert.equal(s.verdict, 'blocked');
  assert.equal(s.active, 2);
  assert.equal(s.expired, 1);
  assert.equal(s.unknown, 1);
  assert.equal(s.total, 4);
  assert.deepEqual(s.owners, ['Owner A', 'Owner B', 'Owner C'], '有效命中权利人优先，去重取前 3');
  assert.equal(s.nearestExpiry, '2028-01-01', '最近到期取 active 里未来最早的那件');
  assert.equal(s.oldestPriority, '2014-05-20');
  assert.ok(s.reasons.some((x) => x.includes('USD1')));
  assert.ok(s.reasons.some((x) => x.includes('最近一件到期日：2028-01-01')));
  assert.match(s.advice, /不能直接做/);
  assert.match(s.label, /不能直接做/);
});

test('summarizeLegal：只有 unknown → caution（先核再做，不是放行）', () => {
  const s = summarizeLegal([{pubNo: 'USD9', legalStatus: 'unknown', owner: 'X'}, {pubNo: 'USD10'}], {
    today: '2026-12-01',
  });
  assert.equal(s.verdict, 'caution');
  assert.equal(s.active, 0);
  assert.equal(s.expired, 0);
  assert.equal(s.unknown, 2);
  assert.equal(s.nearestExpiry, null);
  assert.deepEqual(s.owners, ['X']);
  assert.match(s.advice, /先别下单/);
  assert.ok(s.reasons.some((x) => x.includes('未核不等于没问题')));
});

test('summarizeLegal：全部 expired → clear（只代表本次检索范围）', () => {
  const s = summarizeLegal(
    [
      {
        pubNo: 'USD11',
        legalStatus: 'expired',
        owner: 'Old Co',
        expiryDate: '2019-01-01',
        applicationDate: '2009-01-01',
      },
      {pubNo: 'USD12', legalStatus: 1},
    ],
    {today: '2026-12-01'},
  );
  assert.equal(s.verdict, 'clear');
  assert.equal(s.active, 0);
  assert.equal(s.expired, 2);
  assert.equal(s.unknown, 0);
  assert.equal(s.nearestExpiry, null, '没有 active 命中就没有"最近到期"');
  assert.match(s.advice, /只在本次检索范围/);
  assert.ok(s.reasons.some((x) => x.includes('本次检索范围内没有在权命中')));
});

test('summarizeLegal：一条命中都没有 → unknown（没查到 ≠ 安全）', () => {
  for (const input of [[], null, undefined, 'not-an-array']) {
    const s = summarizeLegal(input, {today: '2026-12-01'});
    assert.equal(s.verdict, 'unknown', String(input));
    assert.equal(s.total, 0);
    assert.match(s.advice, /不能当"可以做"/);
    assert.ok(s.reasons.some((x) => x.includes('专利这一关没查')));
  }
});

test('summarizeLegal：缺字段不猜（权利人/到期日/优先权给 null）；状态与到期日矛盾要提示', () => {
  const s = summarizeLegal([{pubNo: 'USD1', legalStatus: 'active'}], {today: '2026-12-01'});
  assert.equal(s.verdict, 'blocked');
  assert.deepEqual(s.owners, [], '没有权利人字段就不编一个');
  assert.equal(s.nearestExpiry, null);
  assert.equal(s.oldestPriority, null);
  assert.ok(s.reasons.some((x) => x.includes('没取到预估到期日')));
  assert.ok(s.reasons.some((x) => x.includes('权利人没取到')));

  const stale = summarizeLegal([{pubNo: 'USD2', legalStatus: 'active', expiryDate: '2020-01-01'}], {
    today: '2026-12-01',
  });
  assert.equal(stale.verdict, 'blocked', '状态说有效就按有效判；不拿日期悄悄改桶');
  assert.equal(stale.nearestExpiry, null, '过去的到期日不能当"最近到期"');
  assert.ok(stale.reasons.some((x) => x.includes('自相矛盾')));
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. topHits：控制调用次数
// ─────────────────────────────────────────────────────────────────────────────

test('topHits：相似度→公开日期排序、按 N 截断、同公开号去重、缺公开号跳过', () => {
  const hits = [
    {pubNo: 'A', similarity: 10, date: '2020-01-01'},
    {pubNo: 'B', similarity: 90, date: '2019-01-01'},
    {pubNo: 'C', similarity: 90, date: '2021-01-01'},
    {pubNo: 'D'}, // 无相似度/日期：排最后，但仍是合法候选
    {pubNo: 'B', similarity: 99, date: '2025-01-01'}, // 重复公开号，只留第一条
    {similarity: 100, date: '2026-01-01'}, // 缺公开号，没法查，跳过
  ];
  assert.deepEqual(
    topHits(hits, 2).map((x) => x.pubNo),
    ['C', 'B'],
  );
  assert.deepEqual(
    topHits(hits).map((x) => x.pubNo),
    ['C', 'B', 'A', 'D'],
  );
  assert.deepEqual(topHits(hits, 0), []);
  assert.equal(DEFAULT_MAX_LOOKUPS, 5);
  assert.equal(MAX_LOOKUPS_CAP, 10);
  assert.equal(
    topHits(
      Array.from({length: 12}, (_, i) => ({pubNo: `P${i}`, similarity: i})),
      999,
    ).length,
    10,
    'N 有上限，防一次烧光额度',
  );
  assert.equal(topHits(null).length, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. legalStatusOf：字段映射 / 报错 / 缓存
// ─────────────────────────────────────────────────────────────────────────────

test('legalStatusOf：真实形状 {data:{...}} 的字段映射（类型/状态/权利人/三个日期/到期日）', async () => {
  const detail = {
    data: {
      patent_type: '4',
      legal_status: 2,
      applicant: 'NINGBO HAISHU SHARNDY BATHROOM FITTINGS CO., LTD.',
      application_date: '2014-05-20',
      publication_date: '2014-09-30',
      grant_date: '2014-09-30',
      estimated_expiration_date: '2028-05-20',
    },
  };
  const d = await legalStatusOf('USD714571S', {statusOf: async () => detail, cache: new Map()});
  assert.equal(d.ok, true);
  assert.equal(d.source, 'patent_request');
  assert.equal(d.publicationNo, 'USD714571S');
  assert.equal(d.patentType, 'design');
  assert.equal(d.legalStatus.bucket, 'active');
  assert.equal(d.legalStatus.normalized, 'active');
  assert.equal(d.owner, 'NINGBO HAISHU SHARNDY BATHROOM FITTINGS CO., LTD.');
  assert.equal(d.applicationDate, '2014-05-20');
  assert.equal(d.publicationDate, '2014-09-30');
  assert.equal(d.grantDate, '2014-09-30');
  assert.equal(d.expiryDate, '2028-05-20');
  assert.equal(d.cached, false);
  assert.equal(d.note, null);
});

test('legalStatusOf：兼容 data 数组 / camelCase 别名 / 中文状态；认不出的字段留 null', async () => {
  const d = await legalStatusOf('CN308683395S', {
    statusOf: async () => ({
      data: [
        {
          patentType: '外观设计',
          legalStatus: '已过期',
          assignee: ['Acme Design', 'Beta'],
          filingDate: '2020-01-02',
          expiryDate: '2025-01-02',
        },
      ],
    }),
    cache: new Map(),
  });
  assert.equal(d.ok, true);
  assert.equal(d.patentType, 'design');
  assert.equal(d.legalStatus.bucket, 'expired');
  assert.equal(d.owner, 'Acme Design');
  assert.equal(d.applicationDate, '2020-01-02');
  assert.equal(d.expiryDate, '2025-01-02');
  assert.equal(d.grantDate, null, '没给授权日就是 null，不猜');
});

test('legalStatusOf：工具报错/异常/空对象 → ok:false + note，不抛、不当有效', async () => {
  const errorString = await legalStatusOf('USD1', {
    statusOf: async () => "An error occurred invoking 'patent_request'.",
    cache: new Map(),
  });
  assert.equal(errorString.ok, false);
  assert.equal(errorString.legalStatus.bucket, 'unknown');
  assert.match(errorString.note, /patent_request 报错/);

  const thrown = await legalStatusOf('USD2', {
    statusOf: async () => {
      throw new Error('ECONNRESET');
    },
    cache: new Map(),
  });
  assert.equal(thrown.ok, false);
  assert.match(thrown.note, /ECONNRESET/);

  const empty = await legalStatusOf('USD3', {statusOf: async () => ({}), cache: new Map()});
  assert.equal(empty.ok, false);
  assert.match(empty.note, /没认出/);

  const noPub = await legalStatusOf('   ', {
    statusOf: async () => {
      throw new Error('缺公开号时不该发请求');
    },
    cache: new Map(),
  });
  assert.equal(noPub.ok, false);
  assert.match(noPub.note, /缺公开号/);
});

test('legalStatusOf：同一公开号进程内缓存，第二次不再请求；cached 标记正确', async () => {
  let calls = 0;
  const cache = new Map();
  const statusOf = async () => {
    calls += 1;
    return {data: {legal_status: 2, applicant: 'Cache Owner'}};
  };
  const first = await legalStatusOf('USDCACHE', {statusOf, cache});
  const second = await legalStatusOf('USDCACHE', {statusOf, cache});
  assert.equal(calls, 1, '同一公开号只发一次请求（150 额度/次）');
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.owner, 'Cache Owner');

  clearLegalCache();
  assert.equal(legalCacheSize(), 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. screenLegal：编排（只核前 N 条、未核算 unknown、返回可直接挂 c.patentLegal）
// ─────────────────────────────────────────────────────────────────────────────

const activeDetail = (pubNo) => ({
  ok: true,
  publicationNo: pubNo,
  patentType: 'design',
  legalStatus: {bucket: 'active', normalized: 'active', code: 2, raw: 2},
  owner: `Owner ${pubNo}`,
  applicationDate: '2020-01-01',
  priorityDate: null,
  publicationDate: '2021-01-01',
  grantDate: '2021-01-01',
  expiryDate: '2030-01-01',
  cached: false,
  note: null,
});
const expiredDetail = (pubNo) => ({
  ...activeDetail(pubNo),
  legalStatus: {bucket: 'expired', normalized: 'expired', code: 1, raw: 1},
  expiryDate: '2019-01-01',
});
const now = new Date('2026-12-01T00:00:00Z');

test('screenLegal：只核前 N 条；未核命中算 unknown；有 active → blocked；额度估算正确', async () => {
  const hits = Array.from({length: 7}, (_, i) => ({
    pubNo: `USD${i + 1}S`,
    title: `T${i + 1}`,
    similarity: 90 - i,
    date: '2024-01-01',
  }));
  const r = await screenLegal(hits, {
    maxLookups: 2,
    today: '2026-12-01',
    now,
    lookup: async (pubNo) => activeDetail(pubNo),
  });

  assert.equal(r.enabled, true);
  assert.equal(r.ok, true);
  assert.equal(r.totalHits, 7);
  assert.equal(r.attempted, 2);
  assert.equal(r.lookedUp, 2);
  assert.equal(r.unqueried, 5, '只核前 2 条，其余 5 条未核');
  assert.equal(r.failed, 0);
  assert.deepEqual(
    r.items.map((x) => x.pubNo),
    ['USD1S', 'USD2S'],
    '按相似度取最像的前 2 条',
  );
  assert.equal(r.items[0].owner, 'Owner USD1S');
  assert.equal(r.active, 2);
  assert.equal(r.unknown, 5);
  assert.equal(r.verdict, 'blocked');
  assert.equal(r.nearestExpiry, '2030-01-01');
  assert.equal(r.owners.length, 2);
  assert.equal(r.creditEstimate.total, 300, '2 次 × 150 额度');
  assert.equal(r.checkedAt, '2026-12-01T00:00:00.000Z');
  assert.match(r.note, /只核前 2 条/);
  assert.match(r.note, /未核不等于安全/);
});

test('screenLegal：命中多于 N 条时，已核的过期也不能给 clear（未核不许当没问题）', async () => {
  const hits = Array.from({length: 6}, (_, i) => ({pubNo: `USDE${i}`, similarity: 90 - i}));
  const r = await screenLegal(hits, {
    maxLookups: 2,
    today: '2026-12-01',
    now,
    lookup: async (pubNo) => expiredDetail(pubNo),
  });

  assert.equal(r.verdict, 'caution', '只核了 2 条，剩下 4 条未核 → 最多 caution');
  assert.equal(r.expired, 2);
  assert.equal(r.unknown, 4);
  assert.match(r.note, /未核/);

  // 全部命中都核到且都过期，才允许 clear
  const full = await screenLegal([{pubNo: 'A'}, {pubNo: 'B'}], {
    maxLookups: 2,
    today: '2026-12-01',
    now,
    lookup: async (pubNo) => expiredDetail(pubNo),
  });
  assert.equal(full.verdict, 'clear');
  assert.equal(full.unknown, 0);
  assert.equal(full.expired, 2);
});

test('screenLegal：只传前 3 条但 totalHits=100 时，剩下 97 条按状态未定算，不会误判 clear', async () => {
  const compact = [1, 2, 3].map((i) => ({pubNo: `USDC${i}`}));
  const r = await screenLegal(compact, {
    maxLookups: 3,
    totalHits: 100,
    today: '2026-12-01',
    now,
    lookup: async (pubNo) => expiredDetail(pubNo),
  });
  assert.equal(r.totalHits, 100, 'totalHits 要反映源里的真实命中数');
  assert.equal(r.expired, 3);
  assert.equal(r.unknown, 97);
  assert.equal(r.unqueried, 97);
  assert.equal(r.verdict, 'caution', '只带进来 3 条，不能拿这 3 条判 clear');
});

test('screenLegal：0 条命中 → unknown + ok:false + 0 额度；lookup 抛错 → 不崩、落 caution', async () => {
  const empty = await screenLegal([], {
    now,
    lookup: async () => {
      throw new Error('不该调用');
    },
  });
  assert.equal(empty.attempted, 0);
  assert.equal(empty.verdict, 'unknown');
  assert.equal(empty.ok, false);
  assert.match(empty.note, /没有命中可核/);
  assert.equal(empty.creditEstimate.total, 0);

  const failing = await screenLegal([{pubNo: 'USD714571S', similarity: 90}], {
    today: '2026-12-01',
    now,
    lookup: async () => {
      throw new Error('patent_request 不可用');
    },
  });
  assert.equal(failing.verdict, 'caution', '有命中但拿不到状态 → caution，绝不 clear');
  assert.equal(failing.failed, 1);
  assert.equal(failing.resolved, 0);
  assert.equal(failing.ok, false);
  assert.match(failing.items[0].note, /patent_request 不可用/);
  assert.equal(failing.items[0].patentType, 'design', '详情失败时按 USD 公开号兜底识别外观设计');
  assert.equal(failing.unknown, 1);
});

test('screenLegal：注入的 statusOf 会透传给 legalStatusOf；maxLookups=0 时一条都不核', async () => {
  const r = await screenLegal([{pubNo: 'USDPASS', similarity: 90}], {
    maxLookups: 1,
    today: '2026-12-01',
    now,
    statusOf: async () => ({data: {legal_status: 2, applicant: 'Passed Owner'}}),
    cache: new Map(),
  });
  assert.equal(r.attempted, 1);
  assert.equal(r.items[0].owner, 'Passed Owner');
  assert.equal(r.verdict, 'blocked');

  const zero = await screenLegal([{pubNo: 'USD0'}], {
    maxLookups: 0,
    today: '2026-12-01',
    now,
    lookup: async () => {
      throw new Error('maxLookups=0 时不该调用');
    },
  });
  assert.equal(zero.attempted, 0);
  assert.equal(zero.unknown, 1);
  assert.equal(zero.verdict, 'caution');
  assert.match(zero.note, /只核前 0 条/);
});

test('返回对象形状可直接挂 c.patentLegal：verdict/label/advice/owners/nearestExpiry/oldestPriority/reasons 齐全', async () => {
  assert.deepEqual([...LEGAL_VERDICTS], ['clear', 'caution', 'blocked', 'unknown']);
  const shape = await screenLegal([{pubNo: 'USD1'}], {maxLookups: 0, today: '2026-12-01', now});
  for (const key of [
    'enabled',
    'ok',
    'source',
    'tool',
    'maxLookups',
    'lookedUp',
    'attempted',
    'cached',
    'resolved',
    'failed',
    'unqueried',
    'totalHits',
    'items',
    'active',
    'expired',
    'unknown',
    'total',
    'owners',
    'nearestExpiry',
    'oldestPriority',
    'verdict',
    'label',
    'advice',
    'reasons',
    'creditEstimate',
    'note',
    'checkedAt',
  ]) {
    assert.ok(key in shape, `缺字段 ${key}`);
  }
  assert.equal(shape.verdict, 'caution');
  assert.ok(Array.isArray(shape.reasons) && shape.reasons.length > 0);
  assert.equal(shape.items.length, 0, '没核的命中不进 items，但进摘要');
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. 默认取数走 guardedCall（dry-run 证明接线，不发网络）
// ─────────────────────────────────────────────────────────────────────────────

test('legalStatusOf 默认路径走 guardedCall：dry-run 下不发请求，也不把演练当详情', async () => {
  startRun({label: 'patent-legal-smoke', maxCalls: 1, dryRun: true});
  const dry = await legalStatusOf('USDDRYRUN', {fresh: true});
  assert.equal(dry.ok, false);
  assert.equal(dry.legalStatus.bucket, 'unknown', 'dry-run 没真调用，不能当核到状态');
  assert.match(dry.note, /dry-run|演练/);
});

test('详情回包带 pdf_url 时保留（权利要求分析要用，不能在这一层丢）', async () => {
  const detail = {
    data: {patent_type: '2', legal_status: 2, publication_date: '2025-01-01', pdf_url: 'https://example.com/p.pdf'},
  };
  const d = await legalStatusOf('US12345678B2', {statusOf: async () => detail, cache: new Map()});
  assert.equal(d.ok, true);
  assert.equal(d.pdfUrl, 'https://example.com/p.pdf');
});
