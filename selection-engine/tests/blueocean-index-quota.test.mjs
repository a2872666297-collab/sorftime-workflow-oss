// tests/blueocean-index-quota.test.mjs — 隐赚榜服务端筛选 + 逆势类目小配额（离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {
  resolveIndexFilters,
  indexFilterReportLine,
  indexFilterReportLines,
} from '../programs/blueocean/index-filters.mjs';
import {
  CONTRARIAN_DEFAULT_QUOTA,
  isTrendOnlyBlocked,
  cheapRowCount,
  pickContrarianMarkets,
} from '../programs/blueocean/contrarian-quota.mjs';
import {contrarianReportLines} from '../programs/blueocean/markdown-sections.mjs';
import {gateMarket, trendVerdict} from '../programs/blueocean/rules.mjs';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('隐赚榜服务端筛选：默认跟本轮生效的品级线，--index-price-* 可单独覆盖，0=不传', () => {
  const base = resolveIndexFilters({effective: {priceMin: 25, priceMax: 60, salesMin: 100, salesMax: 3000}});
  assert.deepEqual(base.args, {
    price_min: 25,
    price_max: 60,
    month_sales_volume_min: 100,
    month_sales_volume_max: 3000,
  });
  const widened = resolveIndexFilters({effective: {priceMin: 20, priceMax: 80, salesMin: 100, salesMax: null}});
  assert.equal(widened.args.price_min, 20, '用户改售价带后接口筛选要跟着改，不能还停在 25–60');
  assert.equal(widened.args.price_max, 80);
  assert.equal('month_sales_volume_max' in widened.args, false, '没有上限就不传上限');
  const onlyMin = resolveIndexFilters({effective: {priceMin: 25, priceMax: 60}, overrides: {priceMin: 0}});
  assert.equal('price_min' in onlyMin.args, false, '显式 0 = 这一项不传');
  assert.equal(onlyMin.args.price_max, 60, '只覆盖 min 时 max 仍跟生效线');
  const noValues = resolveIndexFilters({effective: {}});
  assert.deepEqual(noValues.args, {}, '没给生效线就不传服务端筛选');
});

test('隐赚榜服务端筛选：报告口径写出实际实传值，没有筛选也要说明没传', () => {
  const line = indexFilterReportLine({priceMin: 25, priceMax: 60, salesMin: 100, salesMax: 3000}, '$');
  assert.match(line, /价格 \$25–\$60/);
  assert.match(line, /月销 100–3000/);
  assert.match(indexFilterReportLine({priceMin: 0, priceMax: 0, salesMin: 0, salesMax: 0}), /没传/);
  assert.equal(indexFilterReportLine(null), null, '旧数据没有这字段就不瞎写');
  assert.deepEqual(indexFilterReportLines({priceMin: 25, priceMax: 60}, '$').length, 2);
});

test('隐赚榜服务端筛选：priceBand/salesBand 是 soft 时不能传（只打标签的软线不能变接口硬筛）', () => {
  const eff = {priceMin: 25, priceMax: 60, salesMin: 100, salesMax: 3000};
  const softPrice = resolveIndexFilters({effective: eff, modes: {priceBand: 'soft'}});
  assert.equal('price_min' in softPrice.args, false);
  assert.equal('price_max' in softPrice.args, false);
  assert.equal(softPrice.args.month_sales_volume_min, 100, '价格带 soft 不影响月销带');
  const softSales = resolveIndexFilters({effective: eff, modes: {salesBand: 'soft'}});
  assert.equal('month_sales_volume_min' in softSales.args, false);
  assert.equal('month_sales_volume_max' in softSales.args, false);
  assert.equal(softSales.args.price_min, 25);
  assert.deepEqual(resolveIndexFilters({effective: eff, modes: {priceBand: 'soft', salesBand: 'soft'}}).args, {});
});

const NOW = new Date('2026-12-24T00:00:00Z');
const goodRow = (o = {}) => ({
  price: 30,
  monthly_sales_volume: 200,
  online_date: '2026-11-01',
  ratings: 4.6,
  rating_count: 80,
  ...o,
});

test('逆势配额资格：只认结构化 trendCode；缺数据、仍下跌、多因同拦都不算逆势候选', () => {
  const m = (code, why = ['x'], extra = {}) => ({trend: {ok: true}, trendCode: code, why, ...extra});
  assert.equal(isTrendOnlyBlocked(m('yoy_below_min', ['同比 -7.9% < -5%'])), true);
  assert.equal(isTrendOnlyBlocked(m('no_sibling_growth', ['同比 -0.2%，没有增长的兄弟类目'])), true);
  assert.equal(isTrendOnlyBlocked(m('recent_declining', ['同比 -0.2%，近 3 月仍下跌'])), false);
  assert.equal(isTrendOnlyBlocked(m('recent_missing', ['同比 -0.2%，近 3 月数据缺失'])), false);
  assert.equal(isTrendOnlyBlocked(m('sibling_missing', ['同比 -0.2%，兄弟类目数据缺失'])), false);
  assert.equal(isTrendOnlyBlocked(m('qoq_negative', ['无同比，环比 -3% < 0%'])), false);
  assert.equal(
    isTrendOnlyBlocked(m('trend_not_checked', ['走势未查（类目报告粗筛未过）'], {trend: {ok: false}})),
    false,
  );
  assert.equal(isTrendOnlyBlocked(m('yoy_below_min', ['同比 -7.9% < -5%', '前三份额 61% > 50%'])), false);
  assert.equal(isTrendOnlyBlocked({trend: {ok: true}, why: ['同比 -7.9% < -5%']}), false, '旧数据没有结构化 code 不放');
  assert.equal(isTrendOnlyBlocked({trend: {ok: true}, trendCode: 'yoy_below_min', why: []}), false);
});

test('trendVerdict / gateMarket 暴露结构化 code，缺数据不被误当「只输在同比阈值」', () => {
  assert.equal(trendVerdict({yoy: -2.5, last3Avg: 10, prev3Avg: 20, siblingGrowth: 2}).code, 'recent_declining');
  assert.equal(trendVerdict({yoy: -2.5, last3Avg: null, prev3Avg: 20, siblingGrowth: 2}).code, 'recent_missing');
  assert.equal(trendVerdict({yoy: -2.5, last3Avg: 20, prev3Avg: 10, siblingGrowth: 0}).code, 'no_sibling_growth');
  assert.equal(trendVerdict({yoy: -6, last3Avg: 20, prev3Avg: 10, siblingGrowth: 2}).code, 'yoy_below_min');
  const r = gateMarket({trend: {ok: true, yoy: -6}, top3ProductShare: 30, headroomPct: 20});
  assert.equal(r.trendCode, 'yoy_below_min');
  assert.equal(gateMarket({trend: {ok: true, yoy: 8}, top3ProductShare: 30, headroomPct: 20}).trendCode, undefined);
});

test('逆势配额排序用便宜字段计数：价格/月销/上架/评分/评论有一项不达线就不计', () => {
  const limits = {
    salesMin: 100,
    salesMax: 3000,
    priceMin: 25,
    priceMax: 60,
    ageMaxMonths: 24,
    ratingMin: 3.8,
    reviewMax: 1000,
    now: NOW,
  };
  assert.equal(cheapRowCount([goodRow(), goodRow({price: 10}), goodRow({monthly_sales_volume: 50})], limits), 1);
  assert.equal(cheapRowCount([goodRow({online_date: '2023-01-01'}), goodRow({online_date: null})], limits), 0);
  assert.equal(cheapRowCount([goodRow({ratings: 3.1}), goodRow({rating_count: 1500})], limits), 0);
  assert.equal(cheapRowCount([goodRow({ratings: null}), goodRow({rating_count: null})], limits), 0, '缺数不当 0');
});

test('逆势配额只挑名额内最像样的类目：季节/集中度/缺走势类目不进；quota=0 关', () => {
  const mk = (id, rows, why, trendOk = true, trendCode = 'yoy_below_min') => ({
    nodeId: id,
    name: `Cat-${id}`,
    hits: 1,
    rows,
    trend: {ok: trendOk, yoy: -8},
    trendCode: trendOk ? trendCode : null,
    why,
  });
  const blocked = [
    mk('a', [goodRow(), goodRow()], ['同比 -9% < -5%']),
    mk('b', [goodRow()], ['同比 -0.2%，没有增长的兄弟类目'], true, 'no_sibling_growth'),
    mk('c', [goodRow(), goodRow(), goodRow()], ['同比 -9% < -5%', '强季节脉冲（峰值/淡季 5.2 倍）']),
    mk('d', [goodRow()], ['走势未查（类目报告粗筛未过）'], false),
    mk('e', [goodRow()], ['同比 -9% < -5%', '前三份额 60% > 50%']),
  ];
  const picked = pickContrarianMarkets(blocked, {
    quota: 2,
    now: NOW,
    salesMin: 100,
    priceMin: 25,
    priceMax: 60,
    ageMaxMonths: 24,
  });
  assert.deepEqual(
    picked.map((x) => [x.market.nodeId, x.cheapRows]),
    [
      ['a', 2],
      ['b', 1],
    ],
  );
  assert.deepEqual(pickContrarianMarkets(blocked, {quota: 0}), [], 'quota=0 关闭');
  assert.equal(CONTRARIAN_DEFAULT_QUOTA, 5);
  // priceBand 是 soft 时，排序计数不拿价格带当硬线；硬模式下同一行价 10 不算达标
  const softBand = [{...blocked[0], rows: [goodRow({price: 10})]}];
  const base = {
    quota: 1,
    now: NOW,
    salesMin: 100,
    priceMin: 25,
    priceMax: 60,
    ageMaxMonths: 24,
    ratingMin: 3.8,
    reviewMax: 1000,
  };
  assert.equal(pickContrarianMarkets(softBand, {...base, modes: {priceBand: 'hard'}}).length, 0);
  assert.equal(pickContrarianMarkets(softBand, {...base, POLICY: {entryGateModes: {priceBand: 'soft'}}}).length, 1);
});

test('逆势配额报告：只列 contrarian 类目并标明同比为负，不当正常过闸', () => {
  const lines = contrarianReportLines([
    {name: 'A', contrarian: true, trend: {yoy: -7.9}},
    {name: 'B', trend: {yoy: 5}},
  ]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /A（同比 -7\.9%）/);
  assert.doesNotMatch(lines[0], /B（/);
  assert.deepEqual(contrarianReportLines([{name: 'B', trend: {yoy: 5}}]), []);
});

test('接线：run-discovery 用 INDEX_SCAN_ARGS 扫榜并调逆势配额；run-config-core 用词库给建议', () => {
  const discovery = read('../programs/blueocean/run-discovery.mjs');
  const discoveryHelper = read('../programs/blueocean/run-discovery-helpers.mjs');
  assert.match(discoveryHelper, /\.\.\.INDEX_SCAN_ARGS/, '扫榜参数要带上算好的服务端筛选');
  assert.match(discovery, /pickContrarianMarkets\(blocked/);
  assert.match(discovery, /contrarian: true/);
  const coreHelper = read('../programs/blueocean/run-config-helpers.mjs');
  assert.match(coreHelper, /suggestDirections\(PROFILE,\s*\{/);
  assert.match(coreHelper, /word-bank\.json/);
});
