// discovery-checkpoint.test.mjs — 蓝海发现阶段落盘断点：文件读写、坏行容错、写盘失败降级、续跑放行与次数限制、runDiscovery 接缓存不多花调用
import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  clearDiscoveryCheckpoint,
  createDiscoveryCheckpoint,
  discoveryCheckpointPath,
  discoveryResumeInfo,
  loadDiscoveryCheckpoint,
  openDiscoveryCheckpoint,
  potentialProductKey,
  categoryReportKey,
  categoryTrendKey,
} from '../programs/blueocean/discovery-checkpoint.mjs';
import {runDiscovery} from '../programs/blueocean/run-discovery.mjs';
import {trailingStartedCount} from '../runtime/progress-ledger.mjs';

const KEY = 'a'.repeat(64);
const KEY2 = 'b'.repeat(64);

test('断点路径按方案指纹隔离；写入后立刻可读，坏行/半行/空回包跳过，清理后不存在', () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-cp-'));
  try {
    const file = discoveryCheckpointPath(root, KEY);
    assert.match(file.replace(/\\/g, '/'), /out\/blueocean\/\.checkpoints\/aaaaaaaaaaaaaaaa/);
    assert.equal(loadDiscoveryCheckpoint(file).size, 0);
    const cp = createDiscoveryCheckpoint(file);
    assert.equal(cp.has('k1'), false);
    assert.deepEqual(cp.set('k1', {ok: true, rows: [1]}, {tool: 'potential_product'}), {ok: true, rows: [1]});
    cp.set('k2', {ok: true}, {tool: 'category_trend'});
    assert.equal(cp.set('k3', null, {tool: 'potential_product'}), null);
    assert.equal(cp.size, 2);
    assert.deepEqual(cp.get('k1'), {ok: true, rows: [1]});
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    appendFileSync(file, '{"v":1,"key":"null-resp","response":null}\n{"v":1,"key":"half');
    assert.equal(loadDiscoveryCheckpoint(file).size, 2);
    assert.deepEqual([...loadDiscoveryCheckpoint(file).keys()], ['k1', 'k2']);
    assert.equal(clearDiscoveryCheckpoint(root, KEY), true);
    assert.equal(existsSync(file), false);
    assert.equal(clearDiscoveryCheckpoint(root, KEY), true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('断点 key 稳定：同参数同 key，参数顺序不影响；站点/节点/类目名/翻页/价格带拆开', () => {
  const a = potentialProductKey({amz_site: 'US', search_name: 'cat bed', page: 1});
  const b = potentialProductKey({page: 1, search_name: 'cat bed', amz_site: 'US'});
  assert.equal(a, b);
  assert.notEqual(a, potentialProductKey({amz_site: 'US', search_name: 'cat bed', page: 2}));
  assert.notEqual(a, potentialProductKey({amz_site: 'US', search_name: 'cat bed', page: 1, price_min: 10}));
  assert.notEqual(a, potentialProductKey({amz_site: 'GB', search_name: 'cat bed', page: 1}));
  assert.equal(categoryReportKey('US', 101, 'Cat Beds'), 'category_report|US|101|Cat Beds');
  assert.notEqual(categoryReportKey('US', 101, 'Cat Beds'), categoryReportKey('US', 101, 'Other Name'));
  assert.notEqual(categoryReportKey('US', 101, 'Cat Beds'), categoryReportKey('GB', 101, 'Cat Beds'));
  assert.equal(categoryTrendKey('US', 101), 'category_trend|US|101');
  assert.notEqual(categoryReportKey('US', 101, 'Cat Beds'), categoryTrendKey('US', 101));
});

test('续跑放行：仅上一轮 started、断点有有效回包、且首次重跑（连续 started ≤1）才允许；completed=0 或带 new-evidence 不放行', () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-resume-'));
  try {
    const file = discoveryCheckpointPath(root, KEY);
    const started = {state: 'started', runId: 'run_x'};
    const completed = {state: 'completed', progressed: false, runId: 'run_y'};
    assert.equal(discoveryResumeInfo({blocker: null, REPO: root, experimentKey: KEY}).count, 0);
    assert.equal(discoveryResumeInfo({blocker: started, REPO: root, experimentKey: KEY}).count, 0);
    createDiscoveryCheckpoint(file).set(potentialProductKey({amz_site: 'US', search_name: 'cat', page: 1}), {ok: true});
    assert.equal(
      discoveryResumeInfo({blocker: started, REPO: root, experimentKey: KEY, priorStartedStreak: 1}).count,
      1,
    );
    assert.equal(
      discoveryResumeInfo({blocker: started, REPO: root, experimentKey: KEY, priorStartedStreak: 2}).count,
      0,
    );
    assert.equal(discoveryResumeInfo({blocker: completed, REPO: root, experimentKey: KEY}).count, 0);
    assert.equal(
      discoveryResumeInfo({
        blocker: started,
        newEvidence: '新证据',
        REPO: root,
        experimentKey: KEY,
        priorStartedStreak: 1,
      }).count,
      0,
    );
    assert.equal(
      discoveryResumeInfo({blocker: started, REPO: root, experimentKey: KEY2, priorStartedStreak: 1}).count,
      0,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('断点写盘失败只警告并退回进程内缓存，不让调用失败；占位文件挡住建目录也不抛错', () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-diskfail-'));
  try {
    const dir = join(root, 'out', 'blueocean');
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, '.checkpoints'), 'not a directory');
    const warnings = [];
    const cp = createDiscoveryCheckpoint(join(dir, '.checkpoints', `${KEY}.discovery.jsonl`), {
      onError: (e) => warnings.push(String(e?.message ?? e)),
    });
    assert.equal(warnings.length, 1);
    assert.deepEqual(cp.set('k1', {ok: 1}), {ok: 1});
    assert.equal(cp.get('k1').ok, 1);
    assert.equal(cp.size, 1);
    const safe = openDiscoveryCheckpoint(root, 'not-a-key', () => {});
    assert.equal(safe.size, 0);
    assert.deepEqual(safe.set('k', {a: 1}), {a: 1});
    assert.equal(safe.has('k'), false);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

function stubCtx(root, calls, opts = {}) {
  return {
    SITE: 'US',
    SEEDS: 1,
    INDEX_MAX_PAGES: 2,
    INDEX_PRICE_MIN: 0,
    INDEX_PRICE_MAX: 0,
    MARKETS: 1,
    CREDIT_BUDGET: 15000,
    CREDIT_PER_TOOL: {category_report: 2, category_trend: 25},
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 10,
    BLOCK_SEASONAL: false,
    MARKET_LINES: {},
    REPO: root,
    EXPERIMENT_KEY: opts.key ?? KEY,
    directions: ['cat bed'],
    log: () => {},
    rows: (raw) => (Array.isArray(raw) ? raw : []),
    num: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
    refreshBalance: async () => {},
    guardedCall: async (tool) => {
      calls.push(tool);
      if (tool === 'potential_product') {
        if (opts.failPotential) throw new Error('接口失败');
        return [{asin: 'B0TEST0001', sub_category: [['Cat Beds', '101']]}];
      }
      if (tool === 'category_trend') return {yoy: 12, seriesPoints: [1, 2]};
      throw new Error('unexpected tool ' + tool);
    },
    beginSpan: () => null,
    endSpan: () => {},
    callCapability: async () => {
      calls.push('category_report');
      return {
        competition: {
          top3ProductShare: 20,
          reviewHeadroomPct: 30,
          top3BrandShare: 10,
          amazonOwnedShare: 5,
          newProduct3mShare: 8,
        },
        demand: {monthlySalesVolume: 10000, monthlySalesAmount: 100000, avgPrice: 20},
        quality: {returnRate: 1.5},
      };
    },
    amazonAdapter: {},
    runLocalTask: async () => ({ok: true, model: 'stub', value: {order: [1], notes: {}}}),
    blueoceanCategoryRankInput: () => ({rows: [], want: 1}),
    parseCategoryTrend: () => ({ok: true, yoy: 12, seriesPoints: [1, 2]}),
    seasonalityOf: () => ({ok: true, ratio: 1.3}),
    siblingCategoryMatches: () => [],
    gateMarket: () => ({why: [], highBase: false}),
    marketSignals: () => ({metrics: {returnRate: 1.5}, risks: [], notes: []}),
    categoryGatingOf: () => null,
    marginOver: () => 1,
    marginUnder: () => 1,
    rankOf: () => ({weak: 1, sum: 2}),
    weakestOf: () => ({name: '进入余量', value: 1}),
  };
}

test('runDiscovery 第一次取数落盘，第二次同方案零付费调用且结果一致；不同方案互不复用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-run-'));
  try {
    const calls1 = [];
    const first = await runDiscovery(stubCtx(root, calls1));
    assert.match(calls1.join(','), /potential_product/);
    assert.match(calls1.join(','), /category_trend/);
    assert.match(calls1.join(','), /category_report/);
    assert.equal(first.passed.length, 1);
    assert.equal(first.passed[0].nodeId, '101');
    const file = discoveryCheckpointPath(root, KEY);
    assert.equal(existsSync(file), true);
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 3);

    const calls2 = [];
    const second = await runDiscovery(stubCtx(root, calls2));
    assert.deepEqual(calls2, []);
    assert.equal(second.passed.length, 1);
    assert.equal(second.blocked.length, 0);
    assert.deepEqual(second.passed[0].rows, first.passed[0].rows);
    assert.deepEqual(second.passed[0].trend, first.passed[0].trend);
    assert.equal(second.passed[0].weakest.value, 1);

    const callsOther = [];
    const other = await runDiscovery(stubCtx(root, callsOther, {key: KEY2}));
    assert.match(callsOther.join(','), /potential_product/);
    assert.equal(other.passed.length, 1);
    assert.equal(existsSync(discoveryCheckpointPath(root, KEY2)), true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('取数抛错不写断点；下次重跑会重新调用', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bo-discovery-fail-'));
  try {
    const calls = [];
    const failed = await runDiscovery(stubCtx(root, calls, {failPotential: true}));
    assert.equal(failed.passed.length, 0);
    const file = discoveryCheckpointPath(root, KEY);
    assert.equal(existsSync(file), false);
    const calls2 = [];
    const ok = await runDiscovery(stubCtx(root, calls2));
    assert.match(calls2.join(','), /potential_product/);
    assert.equal(ok.passed.length, 1);
    assert.equal(existsSync(file), true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('trailingStartedCount：只数同一方案末尾连续 started，completed 会截断', () => {
  const row = (state, keys = [KEY]) => ({
    schema: 2,
    state,
    keys,
    ...(state === 'completed' ? {progressed: false, qualified: 0} : {}),
  });
  assert.equal(trailingStartedCount([], [KEY]), 0);
  assert.equal(trailingStartedCount([row('completed'), row('started')], [KEY]), 1);
  assert.equal(trailingStartedCount([row('started'), row('started')], [KEY]), 2);
  assert.equal(trailingStartedCount([row('started'), row('completed'), row('started')], [KEY]), 1);
  assert.equal(trailingStartedCount([row('started', [KEY2])], [KEY]), 0);
});

test('接线：run-setup 续跑判断带连续 started 次数，blueocean 完成后清断点', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const setup = read('../programs/blueocean/run-setup.mjs');
  assert.match(setup, /priorStartedStreak/);
  assert.match(setup, /discoveryResumeInfo\(/);
  const main = read('../programs/blueocean.mjs');
  assert.match(main, /clearDiscoveryCheckpoint\(ctx\.REPO, ctx\.EXPERIMENT_KEY\)/);
});
