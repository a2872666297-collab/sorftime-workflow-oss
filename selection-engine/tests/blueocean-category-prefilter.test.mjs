// tests/blueocean-category-prefilter.test.mjs — 类目付费验证前的结构预筛（0 积分，只认变体超限/上架超龄）：纯函数与接线断言
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  rowPassesStructFit,
  rowBlockedByStructGate,
  structFitRowCount,
  prefilterStructHopelessMarkets,
  STRUCT_PREFILTER_MIN_DEFAULT,
} from '../programs/blueocean/category-prefilter.mjs';

const NOW = new Date('2026-12-25T00:00:00Z');
const LIMITS = {ageMaxMonths: 24, maxVariations: 6, now: NOW};
const row = (over = {}) => ({
  rating_count: 20,
  monthly_sales_volume: 300,
  ratings: 4.5,
  price: 30,
  online_date: '2026-01-01',
  variation_count: 1,
  ...over,
});

test('rowPassesStructFit：只认两种结构性硬门——变体超限、上架超 24 月', () => {
  assert.equal(rowPassesStructFit(row(), LIMITS), true);
  assert.equal(rowPassesStructFit(row({variation_count: 8}), LIMITS), false, '变体 8 > 6');
  assert.equal(rowPassesStructFit(row({variation_count: 6}), LIMITS), true, '变体 6 正好过线');
  assert.equal(rowPassesStructFit(row({online_date: '2023-01-01'}), LIMITS), false, '上架约 36 个月 > 24');
  assert.equal(rowBlockedByStructGate(row({variation_count: 8}), LIMITS), true);
});

test('月销/售价/评论/评分不在这道预筛里判（留给入口品级门照旧判）；缺字段不算明确不过', () => {
  assert.equal(rowPassesStructFit(row({monthly_sales_volume: 50}), LIMITS), true, '月销 50 不归预筛判');
  assert.equal(
    rowPassesStructFit(row({rating_count: 2000, ratings: 3.0, price: 0}), LIMITS),
    true,
    '评论/评分/价格不归预筛判',
  );
  assert.equal(rowPassesStructFit(row({variation_count: null}), LIMITS), true, '变体数未知不算明确超限');
  assert.equal(rowPassesStructFit({}, LIMITS), true, '缺字段不当坏行');
  assert.equal(rowPassesStructFit(row({online_date: null}), LIMITS), true, '上架日期缺 = 判不了，不当坏行');
});

test('软门槛不当淘汰依据：变体上限为 null 时变体超限不再挡；年龄上限为 null 时年龄不再挡', () => {
  assert.equal(rowPassesStructFit(row({variation_count: 8}), {...LIMITS, maxVariations: null}), true);
  assert.equal(rowPassesStructFit(row({online_date: '2023-01-01'}), {...LIMITS, ageMaxMonths: null}), true);
});

test('structFitRowCount 与 prefilterStructHopelessMarkets：全部明确挡死的类目跳过，≥1 条可能行就保留（minRows 自定值，0=关）', () => {
  assert.equal(STRUCT_PREFILTER_MIN_DEFAULT, 1);
  const markets = [
    {nodeId: '1', name: '全是老货', rows: [row({online_date: '2022-01-01'}), row({online_date: '2021-06-01'})]},
    {nodeId: '2', name: '全是多子体', rows: [row({variation_count: 8}), row({variation_count: 12})]},
    {nodeId: '3', name: '有一条可能行', rows: [row({online_date: '2022-01-01'}), row()]},
    {nodeId: '4', name: '没有榜上行', rows: []},
    {nodeId: '5', name: '缺数据类目', rows: [{asin: 'B0X'}]},
  ];
  assert.equal(structFitRowCount(markets[0].rows, LIMITS), 0);
  assert.equal(structFitRowCount(markets[2].rows, LIMITS), 1);
  const {kept, skipped} = prefilterStructHopelessMarkets(markets, LIMITS);
  assert.deepEqual(
    kept.map((m) => m.name),
    ['有一条可能行', '缺数据类目'],
  );
  assert.deepEqual(
    skipped.map((m) => m.name),
    ['全是老货', '全是多子体', '没有榜上行'],
  );
  assert.equal(skipped[0].structFit, 0);
  const off = prefilterStructHopelessMarkets(markets, LIMITS, {minRows: 0});
  assert.equal(off.kept.length, markets.length);
  assert.equal(off.skipped.length, 0);
});

test('接线：run-discovery 验类目前先过结构预筛（只用 viableMarkets 送预排/付费验证），并把 structSkipped 交出去', () => {
  const src = readFileSync(new URL('../programs/blueocean/run-discovery.mjs', import.meta.url), 'utf8');
  const helper = readFileSync(new URL('../programs/blueocean/run-discovery-helpers.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes("import {summarizeStructSkipped} from './category-prefilter.mjs';"));
  assert.ok(helper.includes("import {structPrefilterForCtx} from './category-prefilter.mjs';"));
  assert.ok(helper.includes('structPrefilterForCtx({...ctx, allMarkets}'));
  assert.match(helper, /blueoceanCategoryRankInput\(viableMarkets,/);
  assert.match(helper, /const candidates = rankedMarkets\.slice\(0, paidMarketCap\)/);
  assert.match(src, /structSkipped: summarizeStructSkipped\(structSkipped\)/);
});
