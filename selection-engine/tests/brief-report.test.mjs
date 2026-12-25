// brief-report.test.mjs — 日报内容的三条底线（原 boards.test.mjs 的断言，搬到 programs/brief 上）
//
// 1. 空数据 / 全 null：不崩、不输出假结论（不出现"0 件""0%""0 元"冒充数据），明说"数据不足"。
// 2. 缺利润字段：该列显示"缺"，不是 0；结论必须带数据充分性，说清哪些列是实测、哪些缺。
// 3. 数据不足的品类进"待补区"，不混进主榜；榜单只排序、不筛选，缺字段的不入榜并计数。
// 全部离线：快照直接写临时目录，不发任何请求。
import test from 'node:test';
import assert from 'node:assert';
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {offlineEnv} from './_offline.mjs';

// 先指好离线落点再动态 import（budget.mjs 在模块加载时读环境变量定台账位置）
const tmp = offlineEnv();
const {marketRecord, provenance} = await import('../platforms/core/schema.mjs');
const {appendSnapshot, platformSnapDir} = await import('../programs/brief/store.mjs');
const {loadPlatforms} = await import('../programs/brief/load.mjs');
const {marketMetrics, profitJudgement} = await import('../programs/brief/metrics.mjs');
const {buildProfitBoard} = await import('../programs/brief/profit.mjs');
const {buildCrossPlatform} = await import('../programs/brief/compare.mjs');
const {buildCategoryGrowth, buildHotProducts} = await import('../programs/brief/rankings.mjs');
const {buildBrief, writeBrief, sanityIssues, nonFiniteNumbers} = await import('../programs/brief/report.mjs');
const {DEFAULT_TOPIC} = await import('../programs/brief/platforms.mjs');

const DAY = '2026-11-24';
const REPO = join(process.cwd());

const tempSeries = () => mkdtempSync(join(tmp, 'series-'));
const clean = (dir) => rmSync(dir, {recursive: true, force: true});

/** 直接往 day 目录写一份快照文件（模拟"历史上已经采过"的存量数据，不过写入校验） */
function seedDay(series, platform, date, kind, rows) {
  const dir = join(platformSnapDir(platform, {series}), date);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, `${kind}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({platform, date, partial: []}));
}

const amazonMarket = (id, {sales = 509708, price = 17.78, profit = 8.45, name = null, allNull = false} = {}) =>
  marketRecord({
    platform: 'amazon',
    kind: 'category',
    id,
    name,
    currency: 'USD',
    demand: allNull ? {} : {monthlySalesVolume: sales, monthlySalesAmount: sales * price, avgPrice: price},
    competition: allNull ? {} : {top3ProductShare: 26.63, top3SellerShare: 27.68},
    quality: allNull ? {} : {returnRate: 5.9, conversionRate: 0},
    economics: allNull ? {} : {priceAvg: price, profitAvg: profit, profitMax: profit * 4, profitMin: profit / 10},
    provenance: provenance('category_report', {node_id: id}),
  });

const keywordRecord = (marketId) => {
  const rec = marketRecord({
    platform: 'amazon',
    kind: 'keyword',
    id: 'storage organizer',
    name: 'storage organizer',
    demand: {avgPrice: 48.68},
    keywords: {
      cpc: 0.45,
      cpcMin: 0.34,
      cpcMax: 0.56,
      purchaseCvr: 3.5587,
      acosDerived: 25.98,
      page1AdBudgetDaily: 37.92,
      page1DailySalesNeeded: 3,
      monthlySearchVolume: 54543,
    },
    provenance: provenance('keyword_detail', {keyword: 'storage organizer'}),
  });
  rec.relatedMarketIds = [marketId];
  return rec;
};

const tiktokMarket = (id, name, sales = 146782) =>
  marketRecord({
    platform: 'tiktok',
    kind: 'category',
    id,
    name,
    demand: {monthlySalesVolume: sales, monthlySalesAmount: sales * 24.95, avgPrice: 24.95},
    competition: {avgStar: 4.58},
    provenance: provenance('tiktok_category_search', {node_id: '851848'}),
  });

const topic = {
  key: 'test-topic',
  label: '测试品类',
  note: '测试用 topic',
  selectors: {
    amazon: {marketId: 'A1', scope: '类目 Top100 · A1'},
    tiktok: {marketId: 'T1', scope: '类目 Top300 · T1'},
  },
};

function seed(series, {amazonNull = false, onlyNull = false} = {}) {
  if (onlyNull) {
    appendSnapshot('amazon', 'markets', [amazonMarket('A0', {allNull: true})], DAY, {series, mode: 'replay'});
    return;
  }
  appendSnapshot(
    'amazon',
    'markets',
    [
      amazonMarket('A1', {name: 'Kitchen Storage & Organization Accessories'}),
      amazonMarket('A2', {profit: 14.79, price: 26.22, name: 'Gift Wrap Storage', sales: 58715}),
    ],
    DAY,
    {series, mode: 'replay'},
  );
  appendSnapshot('amazon', 'keywords', [keywordRecord(amazonNull ? 'A0' : 'A1')], DAY, {series, mode: 'replay'});
  appendSnapshot('tiktok', 'markets', [tiktokMarket('T1', 'Storage Bags')], DAY, {series, mode: 'replay'});
}

// ---------------------------------------------------------------------------
// 1. 空数据
// ---------------------------------------------------------------------------
test('空数据：全平台无快照时日报不崩，明说"数据不足"，不出现假 0', () => {
  const series = tempSeries();
  try {
    const {markdown, json} = buildBrief({asOf: '2026-11-30', series});
    assert.match(markdown, /数据不足/);
    assert.match(markdown, /不下结论/);
    assert.equal(json.overview.platformsWithData, 0);
    assert.equal(json.overview.coverage.length, 8, '8 个平台都要出现在覆盖表里');
    assert.ok(json.overview.coverage.every((c) => c.date === null));
    // 不允许出现"0 件/月""利润率 0.0%"这种假数据
    assert.ok(!/月销 0( |件)/.test(markdown), markdown.slice(0, 400));
    assert.ok(!/利润率 0\.0%/.test(markdown));
    assert.ok(!/\$0\.00/.test(markdown));
    // 正文没有没格式化的值，JSON 没有非有限数（自检用的同一套体检）
    assert.deepEqual(sanityIssues(markdown), []);
    assert.deepEqual(nonFiniteNumbers(json), []);
  } finally {
    clean(series);
  }
});

test('空数据：利润榜主榜为空、不说"没机会"，只说不排名', () => {
  const series = tempSeries();
  try {
    const profit = buildProfitBoard(loadPlatforms({asOf: DAY, series}));
    const {markdown} = profit;
    assert.equal(profit.main.length, 0);
    assert.match(markdown, /主榜为空/);
    assert.match(markdown, /不排名/);
    assert.ok(!/利润率 0\.0%/.test(markdown));
    assert.ok(profit.pending.length > 0, '未采集平台应进待补区');
    assert.ok(profit.pendingDetailCount > 0);
  } finally {
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 2. 全 null 数据
// ---------------------------------------------------------------------------
test('全 null 市场记录：字段显示"缺"，利润率不显示 0，结论说没有利润锚点', () => {
  const series = tempSeries();
  try {
    seed(series, {onlyNull: true});
    const {markdown, json} = buildBrief({asOf: DAY, series});
    assert.match(markdown, /没有平台拿到利润锚点|没有任何平台拿到利润锚点/);
    assert.ok(!/利润率 0\.0%/.test(markdown));
    assert.equal(json.overview.details.length, 1);
    assert.ok(
      json.overview.details[0].focus.lines.every((l) => l.missing),
      '五个统一字段都该标缺',
    );

    const metrics = marketMetrics('amazon', amazonMarket('A0', {allNull: true}));
    assert.equal(metrics.hasValue.profit, false);
    assert.equal(metrics.profit.marginPct, null);
    assert.deepEqual(metrics.missingFields, ['demand', 'competition', 'profit', 'entryCost', 'quality']);

    const judgement = profitJudgement(metrics);
    assert.equal(judgement.code, 'unknown');
    assert.match(judgement.head, /不能判断/);
  } finally {
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 3. 跨平台：缺利润列显示"缺"
// ---------------------------------------------------------------------------
test('跨平台：缺利润字段的平台显示"缺"而不是 0，结论带数据充分性', () => {
  const series = tempSeries();
  try {
    seed(series);
    const cross = buildCrossPlatform(loadPlatforms({asOf: DAY, series}), {topic});
    const {markdown} = cross;

    const tiktok = cross.rows.find((r) => r.platform === 'tiktok');
    assert.equal(tiktok.profitPerUnit, '缺');
    assert.equal(tiktok.profitMarginPct, '缺');
    assert.notEqual(tiktok.profitPerUnit, '0');
    assert.match(tiktok.status, /平台无此字段/);

    const amazon = cross.rows.find((r) => r.platform === 'amazon');
    assert.equal(amazon.profitPerUnit, '$8.45');
    assert.equal(amazon.profitMarginPct, '47.5%');

    assert.match(cross.conclusion, /跨平台利润率对比不成立/);
    assert.equal(cross.sufficiency.measured, 6);
    assert.equal(cross.sufficiency.derived, 1);
    assert.equal(cross.sufficiency.missing, 3);
    assert.match(markdown, /数据充分性/);
    assert.match(markdown, /不能得出的结论/);
    // 表格里 TikTok 行的利润单元格必须是"缺"
    const row = markdown.split('\n').find((l) => l.startsWith('| TikTok Shop |'));
    assert.ok(row, '应有 TikTok 行');
    assert.match(row, /\| 缺 \|/);
    assert.ok(!row.includes('| 0 |'), row);
  } finally {
    clean(series);
  }
});

test('跨平台：哪一格真有数就说哪一格（Shopee 走势只给月销，不许说成"均价有数"）；默认题材五个平台都有对照类目', () => {
  const series = tempSeries();
  try {
    appendSnapshot(
      'shopee',
      'markets',
      [
        marketRecord({
          platform: 'shopee',
          kind: 'category',
          id: '11011300',
          name: 'Storage',
          demand: {monthlySalesVolume: 52095},
          provenance: provenance('shopee_category_trend', {
            node_id: '11011300',
            site: 'SG',
            trend_index: 'MonthlySalesVolume',
          }),
        }),
      ],
      DAY,
      {series, mode: 'replay'},
    );
    const cross = buildCrossPlatform(loadPlatforms({asOf: DAY, series}), {topic: null});
    const shopee = cross.rows.find((r) => r.platform === 'shopee');
    assert.match(String(shopee.demand), /件\/月/, '默认题材要选中 Shopee 的收纳类目');
    assert.equal(shopee.avgPrice, '缺', '走势只给月销：均价就是缺，不许补');
    assert.match(shopee.status, /^需求有数；利润列缺（未采集）$/);
  } finally {
    clean(series);
  }
  // 默认题材（收纳整理）五个需求侧平台都有实测过的对照类目；Shopee 以前被排除在外
  assert.deepEqual(Object.keys(DEFAULT_TOPIC.selectors).sort(), ['amazon', 'shopee', 'temu', 'tiktok', 'walmart']);
  assert.equal(DEFAULT_TOPIC.selectors.shopee.marketId, '11011300');
});

// ---------------------------------------------------------------------------
// 4. 利润榜：待补区不混进主榜
// ---------------------------------------------------------------------------
test('利润榜：数据不足的品类进待补区，主榜只收有平台原生利润的品类，按利润率排序', () => {
  const series = tempSeries();
  try {
    seed(series);
    const profit = buildProfitBoard(loadPlatforms({asOf: DAY, series}));
    const {markdown} = profit;

    assert.equal(profit.main.length, 2);
    assert.ok(profit.main.every((r) => r.platform === 'amazon'));
    assert.ok(profit.main[0].profitMarginPct > profit.main[1].profitMarginPct, '应按利润率降序');
    assert.equal(profit.main[0].name, 'Gift Wrap Storage');

    // TikTok 有需求没利润 → 只能在待补区
    assert.ok(!profit.main.some((r) => r.platform === 'tiktok'));
    const pending = profit.pending.find((p) => p.platform === 'tiktok');
    assert.ok(pending, 'TikTok 应进待补区');
    assert.match(pending.reason, /平台无利润字段/);

    const mainSection = markdown.split('### 待补区')[0];
    assert.ok(mainSection.includes('Gift Wrap Storage'));
    assert.ok(!mainSection.includes('Storage Bags'), '待补区的品类不得出现在主榜段落里');

    // 按单件利润排序时第一名仍应是 Gift Wrap Storage（$14.79 > $8.45）
    const byProfit = buildProfitBoard(loadPlatforms({asOf: DAY, series}), {sort: 'profit'});
    assert.ok(byProfit.main[0].profitAvg >= byProfit.main[1].profitAvg);
    assert.equal(byProfit.main[0].name, 'Gift Wrap Storage');
  } finally {
    clean(series);
  }
});

test('利润榜：有利润但缺进入成本时，判断写"不能判断"，不编造 ACOS 结论', () => {
  const series = tempSeries();
  try {
    appendSnapshot('amazon', 'markets', [amazonMarket('A9')], DAY, {series, mode: 'replay'});
    const profit = buildProfitBoard(loadPlatforms({asOf: DAY, series}));
    assert.equal(profit.main.length, 1);
    assert.equal(profit.main[0].judgement.code, 'unknown');
    assert.match(profit.main[0].judgement.head, /缺进入成本/);
    assert.equal(profit.main[0].entryCost.adCostPerOrder, null);
    assert.equal(profit.main[0].entryCost.acosAtMarketPricePct, null);
  } finally {
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 5. 两张榜单：只排序、不筛选、不补 0
// ---------------------------------------------------------------------------
test('两张榜单：只按实测值排序，缺周销/环比的项不入榜并计数，不补 0', () => {
  const series = tempSeries();
  try {
    // 存量形状的 TikTok 商品行：weekly 是周销；有一条没有周销，必须只计数、不进榜
    seedDay(series, 'tiktok', DAY, 'products', [
      {id: 'p1', name: 'Slow Item', price: 10, monthly: 400, weekly: 40, star: 4.5, reviews: 20, date: DAY},
      {id: 'p2', name: 'Hot Item', price: 12, monthly: 800, weekly: 260, star: 4.8, reviews: 50, date: DAY},
      {id: 'p3', name: 'No Weekly', price: 9, monthly: 100, star: 4.2, reviews: 5, date: DAY},
    ]);
    // 类目行：两条有月环比，一条没有
    seedDay(series, 'tiktok', DAY, 'markets', [
      {
        id: 'C1',
        platform: 'tiktok',
        name: 'Storage Bags',
        currency: 'USD',
        demand: {monthlySalesVolume: 100000, avgPrice: 20},
        growth: {momPct: 12.5},
        signals: {weeklySalesVolume: 25000, weeklyMomPct: 3.1},
        competition: {top10ProductShare: 30},
        date: DAY,
      },
      {
        id: 'C2',
        platform: 'tiktok',
        name: 'Flat Category',
        currency: 'USD',
        demand: {monthlySalesVolume: 50000, avgPrice: 15},
        growth: {momPct: -4},
        signals: {weeklySalesVolume: 9000, weeklyMomPct: -2},
        competition: {top10ProductShare: 40},
        date: DAY,
      },
      {
        id: 'C3',
        platform: 'tiktok',
        name: 'No Mom',
        currency: 'USD',
        demand: {monthlySalesVolume: 30000, avgPrice: 12},
        date: DAY,
      },
    ]);
    const all = loadPlatforms({asOf: DAY, series, platforms: ['tiktok']});

    const hot = buildHotProducts(all);
    const g = hot.platforms.find((x) => x.platform === 'tiktok');
    assert.deepEqual(
      g.rows.map((r) => r.id),
      ['p2', 'p1'],
      '按周销降序，缺周销的不入榜',
    );
    assert.equal(g.withoutWeekly, 1);
    assert.equal(g.rows[0].accelRatio, (260 * 4.35) / 800);
    assert.match(hot.markdown, /周销爆款榜/);
    assert.match(hot.markdown, /1 条商品没有周销字段，没入榜/);
    assert.ok(!/NaN|undefined|Infinity/.test(hot.markdown));

    const growth = buildCategoryGrowth(all);
    const c = growth.platforms.find((x) => x.platform === 'tiktok');
    assert.deepEqual(
      c.rows.map((r) => r.id),
      ['C1', 'C2'],
      '按月环比降序，缺环比的不入榜',
    );
    assert.equal(c.withoutMom, 1);
    assert.equal(c.growing, 1);
    assert.match(growth.markdown, /类目增幅榜/);
    assert.match(growth.markdown, /1 个类目没有环比字段，没入榜/);
    assert.ok(!/NaN|undefined|Infinity/.test(growth.markdown));
  } finally {
    clean(series);
  }
});

// ---------------------------------------------------------------------------
// 6. 产物：Markdown + JSON 双份落盘，CLI 能跑；体检函数能抓到坏值
// ---------------------------------------------------------------------------
test('日报产物：Markdown + JSON 双份落盘，CLI 参数能跑，体检能抓 NaN/undefined', () => {
  const series = tempSeries();
  try {
    seed(series);
    const result = buildBrief({asOf: DAY, series});
    const outDir = join(series, 'out', 'boards', DAY);
    const files = writeBrief(result, outDir);
    assert.ok(existsSync(files.mdPath) && files.mdPath.endsWith('brief.md'));
    assert.ok(existsSync(files.jsonPath) && files.jsonPath.endsWith('brief.json'));
    assert.equal(JSON.parse(readFileSync(files.jsonPath, 'utf8')).board, 'brief');
    for (const heading of [
      '## 今日概览',
      '## 利润看板',
      '## 跨平台对比',
      '## 类目增幅榜',
      '## 周销爆款榜',
      '## 口径与来源',
    ]) {
      assert.ok(result.markdown.includes(heading), `缺章节 ${heading}`);
    }

    // 体检：坏值必须抓到，正常正文必须放行
    assert.equal(sanityIssues(result.markdown).length, 0);
    assert.equal(sanityIssues('利润 undefined').length, 1);
    assert.deepEqual(nonFiniteNumbers({a: [1, NaN], b: {c: Infinity}}), ['$.a[1]', '$.b.c']);

    // CLI 端到端（--series/--out 指向临时目录，不碰仓库数据）
    const cliOut = join(series, 'cli-brief');
    execFileSync(
      process.execPath,
      ['selection-engine/programs/brief.mjs', `--date=${DAY}`, `--series=${series}`, `--out=${cliOut}`],
      {cwd: REPO, encoding: 'utf8', timeout: 60000},
    );
    assert.ok(existsSync(join(cliOut, 'brief.md')));
    assert.equal(JSON.parse(readFileSync(join(cliOut, 'brief.json'), 'utf8')).board, 'brief');
  } finally {
    clean(series);
  }
});
