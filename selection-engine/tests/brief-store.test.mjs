// brief-store.test.mjs — 快照仓库的三道闸 + "每类数据各取最新一天"
//
// 这些测试是"别把脏数据存进快照"的唯一防线，也是日报"该读哪份快照"的依据：
//   1. 写入前过 schema.validateMarket + 含数组的深扫，-1/NaN 整批拒写（0 行落盘）。
//   2. 同一 (platform,id,date) 只写一次，重复跑不膨胀。
//   3. TikTok 历史路径（series/tiktok-niche-blue-ocean）原样可用，旧数据不迁移、旧行照样读得出。
//   4. 一天里只采了某几类时，日报按"每类各取最新一天"读，不让前一天采到的类目消失；
//      采到一半的那天不冒充"最新状态"。
// 离线：不发任何请求（store.mjs 本来就不发；归一化只吃仓库里的真实回包夹具）。
import test from 'node:test';
import assert from 'node:assert';
import {mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture, offlineEnv} from './_offline.mjs';

// 必须先指好离线落点，再动态 import：budget.mjs 在模块加载时读环境变量定台账位置
const tmp = offlineEnv();
const {marketRecord, provenance} = await import('../platforms/core/schema.mjs');
const {
  appendSnapshot,
  latestSnapshot,
  platformSnapDir,
  readSnapshotDay,
  seriesRoot,
  snapshotDatesFor,
  SnapshotRejectedError,
  validateSnapshotRow,
  writeSnapshotManifest,
} = await import('../programs/brief/store.mjs');
const {
  fromAmazonCategoryReport,
  fromAmazonKeyword,
  fromTiktokCategoryRow,
  fromTiktokProductRow,
  categoryView,
  productView,
} = await import('../programs/brief/rows.mjs');

const DAY = '2026-11-24';
const NEXT = '2026-11-26';
const KEYWORD_FIXTURE = 'selection-engine/platforms/amazon/fixtures/amazon.keyword_detail.storage-organizer.json';

const tempSeries = () => mkdtempSync(join(tmp, 'series-'));
const clean = (dir) => rmSync(dir, {recursive: true, force: true});

const amazonMarket = (id = '3744031') =>
  marketRecord({
    platform: 'amazon',
    kind: 'category',
    id,
    name: 'Kitchen Storage & Organization Accessories',
    currency: 'USD',
    demand: {monthlySalesVolume: 509708, monthlySalesAmount: 8945501.83, avgPrice: 17.78},
    competition: {top3ProductShare: 26.63, top3SellerShare: 27.68},
    quality: {returnRate: 5.9, conversionRate: 0},
    economics: {priceAvg: 17.78, profitAvg: 8.45, profitMax: 70.73, profitMin: 0.54},
    provenance: provenance('category_report', {node_id: id}),
  });

/** 直接往 day 目录写一份快照文件和 manifest（模拟"历史上已经采过"的存量数据） */
function seedDay(series, platform, date, kind, rows, {partial = []} = {}) {
  const dir = join(platformSnapDir(platform, {series}), date);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, `${kind}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({platform, date, partial}));
}

test('按平台分目录：amazon 写入 series/amazon/...，TikTok 仍走历史目录', () => {
  const series = tempSeries();
  try {
    const res = appendSnapshot('amazon', 'markets', [amazonMarket()], DAY, {series, mode: 'live'});
    assert.equal(res.added, 1);
    assert.ok(res.file.includes(join('amazon', 'data', 'snapshots', DAY, 'markets.jsonl')));
    assert.equal(readSnapshotDay('amazon', 'markets', DAY, {series}).length, 1);

    // TikTok 的平台目录 = 历史系列目录，不搬数据；仓库根是 series/ 的上一级
    assert.equal(platformSnapDir('tiktok', {series}), join(series, 'tiktok-niche-blue-ocean', 'data', 'snapshots'));
    assert.ok(seriesRoot.endsWith(join('series')));
    assert.deepEqual(snapshotDatesFor('amazon', {series}), [DAY]);
    // 截至某天：有就用那天及以前最新的；那天之前什么都没有就是 null
    assert.equal(latestSnapshot('amazon', 'markets', {date: DAY, series}).date, DAY);
    assert.equal(latestSnapshot('amazon', 'markets', {date: '2026-11-01', series}).date, null);
    assert.deepEqual(snapshotDatesFor('shopee', {series}), [], '没采过的平台返回空数组，不报错');
  } finally {
    clean(series);
  }
});

test('脏数据 -1：整批拒写，0 行落盘，报错能定位平台/日期/行号', () => {
  const series = tempSeries();
  try {
    const dirty = amazonMarket();
    dirty.demand.avgPrice = -1;
    assert.throws(
      () => appendSnapshot('amazon', 'markets', [amazonMarket('ok'), dirty], DAY, {series}),
      (e) => {
        assert.ok(e instanceof SnapshotRejectedError);
        assert.equal(e.platform, 'amazon');
        assert.equal(e.date, DAY);
        assert.equal(e.problems.length, 1);
        assert.equal(e.problems[0].id, '3744031');
        assert.ok(/sentinel|-1|哨兵/.test(e.problems[0].problems.join(' | ')));
        return true;
      },
    );
    // 整批 0 行：不是"脏的那行跳过，干净的先写"
    assert.equal(readSnapshotDay('amazon', 'markets', DAY, {series}).length, 0);
    assert.equal(existsSync(platformSnapDir('amazon', {series})), false, '体检失败不应留下 day 目录');
  } finally {
    clean(series);
  }
});

test('NaN 与数组里的 -1 也拦得住（validateMarket 不递归数组，深扫补位）', () => {
  const series = tempSeries();
  try {
    const nan = amazonMarket('nan-case');
    nan.economics.profitAvg = NaN;
    assert.throws(() => appendSnapshot('amazon', 'markets', [nan], DAY, {series}), SnapshotRejectedError);

    // 数组内的 -1：validateMarket 的 walk 会跳过数组，必须靠深扫
    const arr = amazonMarket('array-case');
    arr.growth = {forecast: [{month: 1, pct: -1}], momPct: null};
    const problems = validateSnapshotRow(arr, 'markets');
    assert.ok(
      problems.some((p) => /growth\.forecast\[0\]\.pct/.test(p)),
      `应定位到数组元素，实际：${problems.join(';')}`,
    );

    assert.throws(() => appendSnapshot('amazon', 'markets', [arr], DAY, {series}), SnapshotRejectedError);
    assert.equal(readSnapshotDay('amazon', 'markets', DAY, {series}).length, 0);
  } finally {
    clean(series);
  }
});

test('-1 归一化后可以写入：真实 keyword_detail 夹具里为 -1 的字段必须是 null，绝不能变成 0', () => {
  const series = tempSeries();
  try {
    // 夹具实测 theoretical_acos_90d = -1（无数据）。适配器用 schema.num() 归一成 null；
    // 变成 0 更糟——0% 的 ACOS 会被下游当成"广告不要钱"
    const rec = fromAmazonKeyword(fixture('amazon.keyword_detail.storage-organizer'), {
      sourceFile: KEYWORD_FIXTURE,
      fetchedAt: null,
      args: {keyword: 'storage organizer'},
    });
    assert.equal(rec.keywords.theoreticalAcos90d, null);
    assert.equal(rec.keywords.cpc, 0.45);
    assert.ok(
      Math.abs(rec.keywords.purchaseCvr - 3.5587) < 0.001,
      `购买转化率应为 3.5587，实际 ${rec.keywords.purchaseCvr}`,
    );
    assert.equal(rec.relatedMarketIds.includes('3744031'), true, '关联类目表要带上（看板靠它把关键词挂到类目上）');
    const res = appendSnapshot('amazon', 'keywords', [rec], DAY, {series, mode: 'replay'});
    assert.equal(res.added, 1);
    const written = readFileSync(res.file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .at(-1);
    const sentinels = [];
    const walk = (v, path) => {
      if (typeof v === 'number') {
        if (v === -1 || Number.isNaN(v)) sentinels.push(path);
        return;
      }
      if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(written, 'row');
    assert.deepEqual(sentinels, [], '快照里不应残留 -1/NaN');
  } finally {
    clean(series);
  }
});

test('同一 (platform,id,date) 只写一次：重复跑只跳过去重，不膨胀', () => {
  const series = tempSeries();
  try {
    const rows = [amazonMarket('a'), amazonMarket('b')];
    const first = appendSnapshot('amazon', 'markets', rows, DAY, {series});
    assert.deepEqual({added: first.added, skipped: first.skipped}, {added: 2, skipped: 0});

    const second = appendSnapshot('amazon', 'markets', rows, DAY, {series});
    assert.deepEqual({added: second.added, skipped: second.skipped}, {added: 0, skipped: 2});
    assert.equal(readSnapshotDay('amazon', 'markets', DAY, {series}).length, 2);

    // 同一 id 不同天 = 新的时间序列点，允许写
    const nextDay = appendSnapshot('amazon', 'markets', rows, NEXT, {series});
    assert.equal(nextDay.added, 2);
    assert.deepEqual(snapshotDatesFor('amazon', {series}), [DAY, NEXT]);
  } finally {
    clean(series);
  }
});

test('缺 id / 缺 platform 拒写（去重与归属都靠它们）', () => {
  const series = tempSeries();
  try {
    const noId = amazonMarket();
    delete noId.id;
    assert.throws(() => appendSnapshot('amazon', 'markets', [noId], DAY, {series}), SnapshotRejectedError);
    const problems = validateSnapshotRow({id: 'x', demand: {}}, 'markets');
    assert.ok(problems.some((p) => /platform 缺失/.test(p)));
  } finally {
    clean(series);
  }
});

test('原始响应不重复入快照：有 sourceFile 时存 rawRef，没有则保留 raw', () => {
  const series = tempSeries();
  try {
    const withRef = amazonMarket('withref');
    withRef.raw = {big: 'x'.repeat(100)};
    withRef.provenance.sourceFile = 'demo_raw.jsonl';
    appendSnapshot('amazon', 'markets', [withRef], DAY, {series});
    const written = readSnapshotDay('amazon', 'markets', DAY, {series})[0];
    assert.equal(written.raw, undefined);
    assert.equal(written.rawRef, 'demo_raw.jsonl');

    const noRef = amazonMarket('noref');
    noRef.raw = {keep: true};
    noRef.provenance = null;
    appendSnapshot('amazon', 'markets', [noRef], DAY, {series});
    const written2 = readSnapshotDay('amazon', 'markets', DAY, {series}).find((r) => r.id === 'noref');
    assert.deepEqual(written2.raw, {keep: true}, '没有 sourceFile 时不能丢原始响应');
  } finally {
    clean(series);
  }
});

test('TikTok 类目行：top10 口径进 competition 不伪装成 top3；利润保持 null；周销 / 周环比作为信号留在行上', () => {
  const row = {
    node_id: '852744',
    name: 'Storage Bags',
    monthly_sale_count: 146782,
    monthly_sale_count_mom: -29.17,
    monthly_sale_amount: 3660000.5,
    weekly_sale_count: 30212,
    weekly_sale_count_mom: 0.5,
    avg_price: 24.95,
    avg_star: 4.58,
    avg_review_count: 526,
    shop_count: 223,
    top10_product_monthly_sale_count_share: 43.22,
    top10_seller_monthly_sale_count_share: 57.67,
    new_product_monthly_sale_count_share: 7.53,
  };
  const rec = fromTiktokCategoryRow(row, {
    sourceFile: 'demo_raw.jsonl',
    fetchedAt: '2026-11-24T08:43:46Z',
    args: {node_id: '851848'},
  });
  assert.equal(rec.platform, 'tiktok');
  assert.equal(rec.demand.monthlySalesVolume, 146782);
  assert.equal(rec.competition.top3ProductShare, null);
  assert.equal(rec.competition.top10ProductShare, 43.22);
  assert.equal(rec.economics.profitAvg, null);
  assert.equal(rec.quality.returnRate, null);
  // 适配器的 marketRecord 不带周销：快照层把它当信号补在行上，而且必须是百分数原值（0.5 就是 0.5%，不是 50%）
  assert.deepEqual(rec.signals, {weeklySalesVolume: 30212, weeklyMomPct: 0.5});
  assert.deepEqual(validateSnapshotRow(rec, 'markets'), []);
  assert.equal(rec.provenance.args.node_id, '851848');
  assert.equal(rec.provenance.sourceFile, 'demo_raw.jsonl');
});

test('类目行两种形状读出来是同一种视图：新采的适配器行、2026-11-24 的手写老行；新品占比整列不读', () => {
  const raw = {
    node_id: '852744',
    name: 'Storage Bags',
    monthly_sale_count: 146782,
    monthly_sale_count_mom: -29.17,
    weekly_sale_count: 30212,
    weekly_sale_count_mom: 56.33,
    avg_price: 24.95,
    shop_count: 223,
    top10_product_monthly_sale_count_share: 43.22,
    top10_seller_monthly_sale_count_share: 57.67,
  };
  const fresh = fromTiktokCategoryRow(raw, {});
  // 老行：手写归一化把 top10 份额 / 店铺数 / 周销放在 extra
  const legacy = {
    platform: 'tiktok',
    kind: 'category',
    id: '852744',
    name: 'Storage Bags',
    currency: 'USD',
    demand: {monthlySalesVolume: 146782, monthlySalesAmount: 3660000.5, avgPrice: 24.95},
    competition: {top3ProductShare: null, top10ProductShare: null, avgStar: 4.58},
    quality: {returnRate: null, conversionRate: null, orderRate: null},
    economics: {priceAvg: null, profitAvg: null},
    growth: {forecast: null, momPct: -29.17},
    extra: {
      scope: 'Top300',
      top10ProductShare: 43.22,
      top10SellerShare: 57.67,
      shopCount: 223,
      weeklySaleCount: 30212,
      weeklySaleCountMomPct: 56.33,
    },
    provenance: {tool: 'tiktok_category_search', mode: 'replay'},
  };
  const pick = (v) => ({
    id: v.id,
    name: v.name,
    monthlySalesVolume: v.monthlySalesVolume,
    monthlyMomPct: v.monthlyMomPct,
    top10ProductShare: v.top10ProductShare,
    top10SellerShare: v.top10SellerShare,
    shopCount: v.shopCount,
  });
  assert.deepEqual(pick(categoryView(fresh)), pick(categoryView(legacy)));
  assert.equal(categoryView(fresh).weeklySalesVolume, 30212);
  assert.equal(categoryView(legacy).weeklySalesVolume, 30212);
  assert.equal(categoryView(legacy).weeklyMomPct, 56.33);
  // 老行里有 25 行新品占比被放大了 100 倍，分不清是哪 25 行，所以视图里根本没有这个字段
  legacy.competition.newProduct3mShare = 5; // 原始值其实是 0.05
  assert.equal('newProduct3mShare' in categoryView(legacy), false);
  assert.equal(categoryView(null), null);
  assert.equal(categoryView({demand: {}}), null, '没有 id 的行不算一条记录');
});

test('Amazon 类目行：接口返回 0 的质量字段单独留证（日报据此说"不是 0%，是接口给了 0"）', () => {
  const rec = fromAmazonCategoryReport(fixture('amazon.category_report.3744031'), {});
  assert.equal(rec.quality.conversionRate, null, 'rate() 把 0 当未采到');
  assert.deepEqual(rec.extra.qualityRaw, {returnRate: null, conversionRate: 0, orderRate: null});
  assert.deepEqual(validateSnapshotRow(rec, 'markets'), []);
  // 类目名报表不返回，调用方补了就用补的
  assert.equal(
    fromAmazonCategoryReport(fixture('amazon.category_report.3744031'), {}, {name: '补的名字'}).name,
    '补的名字',
  );
});

test('manifest 记录当日种类计数与采集模式（供日报解释"这批数据怎么来的"）', () => {
  const series = tempSeries();
  try {
    appendSnapshot('amazon', 'markets', [amazonMarket('m1')], DAY, {series, mode: 'live'});
    appendSnapshot(
      'amazon',
      'keywords',
      [fromAmazonKeyword(fixture('amazon.keyword_detail.storage-organizer'), {sourceFile: 'f.json'})],
      DAY,
      {series, mode: 'replay'},
    );
    writeSnapshotManifest('amazon', DAY, {mode: 'live'}, {series});
    const manifest = writeSnapshotManifest(
      'amazon',
      DAY,
      {mode: 'replay', calls: 2, sources: [{kind: 'mcp', tool: 'category_report'}]},
      {series},
    );
    assert.deepEqual(manifest.kinds, {markets: 1, products: 0, keywords: 1});
    assert.deepEqual([...manifest.modes].sort(), ['live', 'replay']);
    assert.equal(manifest.calls, 2);
    assert.equal(manifest.sources.length, 1);
    assert.ok(existsSync(join(platformSnapDir('amazon', {series}), DAY, 'manifest.json')));
  } finally {
    clean(series);
  }
});

test('旧的 TikTok 商品快照能被新读取器读到（历史目录兼容，不迁移）；旧行 star=0 是"还没有评价"不是 0 星', () => {
  const series = tempSeries();
  try {
    seedDay(series, 'tiktok', DAY, 'products', [
      {
        id: 'p1',
        name: 'Legacy Row',
        price: 12,
        monthly: 500,
        weekly: 100,
        star: 4.6,
        reviews: 9,
        liveSince: '2026-01-01',
        fetchedAt: '2026-11-24T08:56:00Z',
        date: DAY,
      },
      {
        id: 'p2',
        name: 'No Reviews Yet',
        price: 3,
        monthly: 7,
        weekly: 1,
        star: 0,
        reviews: 0,
        fetchedAt: '2026-11-24T08:56:00Z',
        date: DAY,
      },
    ]);
    const rows = readSnapshotDay('tiktok', 'products', DAY, {series});
    assert.equal(rows.length, 2);
    assert.equal(rows[0].name, 'Legacy Row');
    assert.deepEqual(snapshotDatesFor('tiktok', {series}), [DAY]);
    const view = productView(rows[0]);
    assert.equal(view.monthlySales, 500);
    assert.equal(view.weeklySales, 100);
    assert.equal(view.star, 4.6);
    assert.equal(productView(rows[1]).star, null, 'star=0 是哨兵');
    assert.equal(productView({id: 'x'})?.monthlySales, null, '没有的字段是 null，不是 0');
  } finally {
    clean(series);
  }
});

test('新采的 TikTok 商品行（适配器形状）：周销来自 signals，星级 / 售价 / 月销与真实回包一致', () => {
  const raw = fixture('tiktok.product_search.nail-art').data[0];
  const rec = fromTiktokProductRow(raw, {
    sourceFile: 'f.json',
    fetchedAt: '2026-11-26T01:00:08Z',
    args: {node_id: raw.category?.node_id, page: 1, site: 'US'},
  });
  const view = productView(rec);
  assert.equal(view.id, String(raw.product_id));
  assert.equal(view.weeklySales, raw.weekly_sale_count);
  assert.equal(view.monthlySales, raw.monthly_sale_count);
  assert.equal(view.price, raw.price);
  assert.equal(view.star, raw.star > 0 ? raw.star : null);
  // 类目列显示叶子类目（sub_category）：采集按子类目 node 跑，父类目名在 90 个子类目之间会重复，无法区分
  assert.equal(view.categoryName, raw.sub_category?.[0]?.name ?? raw.category?.name ?? null);
  assert.equal(view.categoryId, String(raw.sub_category?.[0]?.node_id ?? raw.category?.node_id));
  assert.ok(rec.provenance.args.page === 1);
  // 老回放写入的 Amazon 行（title / monthlySales）也是同一种视图
  const replayed = productView({
    platform: 'amazon',
    id: 'B1',
    title: 'Replay Row',
    price: '9.9',
    monthlySales: 42,
    weeklySales: null,
    star: 4.5,
    reviewCount: 12,
  });
  assert.equal(replayed.title, 'Replay Row');
  assert.equal(replayed.monthlySales, 42);
  assert.equal(replayed.weeklySales, null);
});

test('每类数据各取最新一天：某天只采了商品时，类目仍取前一天那份，不让它从日报里消失', () => {
  const series = tempSeries();
  try {
    seedDay(series, 'amazon', DAY, 'markets', [amazonMarket('A1')]);
    seedDay(series, 'amazon', DAY, 'products', [{platform: 'amazon', id: 'P1', title: 'Day1 product'}]);
    seedDay(series, 'amazon', NEXT, 'products', [
      {platform: 'amazon', id: 'P1', title: 'Day2 product'},
      {platform: 'amazon', id: 'P2', title: 'Only on day2'},
    ]);

    const markets = latestSnapshot('amazon', 'markets', {series});
    assert.equal(markets.date, DAY);
    assert.equal(markets.rows.length, 1);
    assert.equal(markets.rows[0].id, 'A1');
    const products = latestSnapshot('amazon', 'products', {series});
    assert.equal(products.date, NEXT);
    assert.equal(products.rows.length, 2);
    // 同一个 id 两天都有：取最新那天的行
    assert.equal(products.rows.find((r) => r.id === 'P1').title, 'Day2 product');
    // 截至第一天就只看第一天及以前的
    assert.equal(latestSnapshot('amazon', 'products', {date: DAY, series}).rows[0].title, 'Day1 product');
    assert.equal(latestSnapshot('amazon', 'keywords', {series}).date, null, '从没采过的类就是 null，不编');
    assert.equal(latestSnapshot('walmart', 'products', {series}).date, null, '从没采过的平台也是 null');
    // 万一同一天同 id 写了两行（绕过了入库去重），保留最后写入的那行
    seedDay(series, 'amazon', '2026-11-28', 'markets', [amazonMarket('A1'), amazonMarket('A1')]);
    assert.equal(latestSnapshot('amazon', 'markets', {series}).rows.length, 1);
  } finally {
    clean(series);
  }
});

test('采到一半的那天不冒充最新状态：往前找完整的一天并记进 superseded；只有半截数据时才退而用它', () => {
  const series = tempSeries();
  try {
    seedDay(series, 'tiktok', DAY, 'products', [
      {id: 'full-1', weekly: 100},
      {id: 'full-2', weekly: 90},
    ]);
    // 第二天额度用完，商品只采到 2 行就被标成半截；类目那天采完整了
    seedDay(series, 'tiktok', NEXT, 'products', [{id: 'half-1', weekly: 300}], {partial: ['products']});
    seedDay(series, 'tiktok', NEXT, 'markets', [{id: 'M2', demand: {}}], {partial: ['products']});

    const products = latestSnapshot('tiktok', 'products', {series});
    assert.equal(products.date, DAY, '半截的那天不用，用的是前一天的完整快照');
    assert.deepEqual(
      products.rows.map((r) => r.id),
      ['full-1', 'full-2'],
    );
    assert.equal(products.partial, false);
    assert.deepEqual(products.superseded, [{date: NEXT, count: 1}], '但要把"今天采到一半没采用"交代出来');
    // 同一份 manifest 里，没采完的只是商品；类目那天是完整的，照常用
    const markets = latestSnapshot('tiktok', 'markets', {series});
    assert.equal(markets.date, NEXT);
    assert.deepEqual(markets.superseded, []);

    // 只有半截数据（从来没有完整的一天）：退而用它，并标 partial=true
    seedDay(series, 'walmart', DAY, 'products', [{id: 'w1'}], {partial: ['products']});
    const only = latestSnapshot('walmart', 'products', {series});
    assert.equal(only.date, DAY);
    assert.equal(only.partial, true);
    assert.deepEqual(only.superseded, [], '它自己不算"被取代的那天"');
  } finally {
    clean(series);
  }
});
