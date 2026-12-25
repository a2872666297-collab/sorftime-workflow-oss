// tests/blueocean-screening.test.mjs — 出钱前的两道硬闸：同款焊死 / 专利在权（0 积分）
//
// 由头（2026-12-10）：上一轮 3 个候选深挖全灭——同款最高评论 7466/22499/13844，三个都命中在权专利。
// 选品阶段却只"沉底"不拦，钱全花在"算完账才发现做不了"上。这两道闸必须能单独证明自己拦得对。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';

const {sameGoodsVerdict, patentLegalVerdict, SAME_GOODS_LINES} = await import('../programs/blueocean/screening.mjs');
const {classifyLegalStatus} = await import('../compliance/ip-check.mjs');

const NOW = new Date('2026-12-10T00:00:00Z');

const row = ({id, reviews, sales, launched}) => ({
  asin: id,
  title: 'x',
  rating_count: reviews,
  monthly_sales_volume: sales,
  online_date: launched,
});

test('同款焊死：老链接评论过千、近一年卖得动的新面孔不到 3 个 → 拦', () => {
  const rows = [
    row({id: 'B01', reviews: 7466, sales: 500, launched: '2019-01-01'}),
    row({id: 'B02', reviews: 1200, sales: 300, launched: '2020-01-01'}),
    row({id: 'B03', reviews: 40, sales: 150, launched: '2026-01-01'}), // 新，但月销不到 200
  ];
  const v = sameGoodsVerdict(rows, {excludeId: 'B0X', asOf: NOW, headroomPct: 8});
  assert.equal(v.pass, false);
  assert.match(v.why, /老人焊死/);
  assert.equal(v.stats.maxReviews, 7466);
  assert.equal(v.stats.freshSelling, 0);
});

test('同款老但类目余量宽（新人分得到量）→ 不算焊死（2026-12-10 修正）', () => {
  const rows = [
    row({id: 'B01', reviews: 43980, sales: 500, launched: '2019-01-01'}),
    row({id: 'B02', reviews: 1200, sales: 300, launched: '2020-01-01'}),
  ];
  assert.equal(sameGoodsVerdict(rows, {asOf: NOW, headroomPct: 58.7}).pass, true);
  assert.equal(sameGoodsVerdict(rows, {asOf: NOW, headroomPct: 5}).pass, false);
});

test('同款没焊死：新面孔卖得动 → 放行', () => {
  const rows = [
    row({id: 'B01', reviews: 5000, sales: 800, launched: '2019-01-01'}),
    row({id: 'B04', reviews: 30, sales: 400, launched: '2026-01-01'}),
    row({id: 'B05', reviews: 60, sales: 350, launched: '2026-02-01'}),
    row({id: 'B06', reviews: 90, sales: 260, launched: '2025-12-01'}),
  ];
  const v = sameGoodsVerdict(rows, {asOf: NOW});
  assert.equal(v.pass, true);
  assert.equal(v.stats.freshSelling, 3);
  assert.equal(v.why, null);
});

test('同款最高评论没到千：哪怕新面孔少也放行（不是所有类目都被焊死）', () => {
  const rows = [
    row({id: 'B01', reviews: 300, sales: 500, launched: '2019-01-01'}),
    row({id: 'B02', reviews: 150, sales: 100, launched: '2020-01-01'}),
  ];
  assert.equal(sameGoodsVerdict(rows, {asOf: NOW}).pass, true);
});

test('同款搜回 0 条：判不了，不当焊死（也不当干净，报告自己写）', () => {
  const v = sameGoodsVerdict([], {asOf: NOW});
  assert.equal(v.pass, true);
  assert.equal(v.stats.n, 0);
  assert.equal(v.stats.maxReviews, null);
});

test('自己不算在同款里', () => {
  const rows = [
    row({id: 'ME', reviews: 9000, sales: 900, launched: '2019-01-01'}),
    row({id: 'B02', reviews: 100, sales: 300, launched: '2025-11-01'}),
  ];
  const v = sameGoodsVerdict(rows, {excludeId: 'ME', asOf: NOW});
  assert.equal(v.stats.n, 1);
  assert.equal(v.stats.maxReviews, 100);
});

const hit = (no, date) => ({publication_no: no, publication_date: date, title: 't', legal_status: null});

test('专利在权：最新一件核出有效 → 拦', async () => {
  const raw = {
    data: [hit('US1000000B1', '2015-01-01'), hit('US2000000B2', '2025-06-01'), hit('US3000000A1', '2026-01-01')],
  };
  const calls = [];
  const statusOf = async (no) => {
    calls.push(no);
    return {ok: true, legalStatus: classifyLegalStatus(2)}; // 2 = 有效
  };
  const v = await patentLegalVerdict(raw, {maxLookups: 2, statusOf});
  assert.equal(v.blocked, true);
  assert.equal(v.riskLevel, 'high');
  assert.equal(v.verified, 2);
  assert.deepEqual(calls.slice(0, 2), ['US3000000A1', 'US2000000B2'], '先核最新的，不是按相关度从头核');
});

test('专利全部核成过期 → 不拦（这是唯一能判 low 的路）', async () => {
  const raw = {data: [hit('US1', '2015-01-01')]};
  const v = await patentLegalVerdict(raw, {
    maxLookups: 3,
    statusOf: async () => ({ok: true, legalStatus: classifyLegalStatus(1)}),
  });
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'low');
});

test('专利核不出状态：不拦，但记失败，不许当成干净', async () => {
  const raw = {data: [hit('US1', '2025-01-01')]};
  const v = await patentLegalVerdict(raw, {maxLookups: 3, statusOf: async () => ({ok: false, note: '工具报错'})});
  assert.equal(v.blocked, false);
  assert.equal(v.failures, 1);
  assert.equal(v.verified, 0);
  assert.match(v.reason, /未核|不构成|风险|专利/);
});

test('0 条命中：判不了（不是安全），不拦', async () => {
  const v = await patentLegalVerdict(
    {data: []},
    {
      maxLookups: 3,
      statusOf: async () => {
        throw new Error('不该被调');
      },
    },
  );
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'unknown');
});

test('检索接口报错：标"没拿到数据"，不拦也不当干净', async () => {
  const v = await patentLegalVerdict({data: 'No relevant data.'}, {maxLookups: 3});
  assert.equal(v.blocked, false);
  assert.equal(v.riskLevel, 'unknown');
  assert.match(v.reason, /没拿到可用数据/);
});

test('线是自定的、写在模块里（改线只改一处）', () => {
  assert.equal(SAME_GOODS_LINES.maxReviews, 1000);
  assert.equal(SAME_GOODS_LINES.minFreshSelling, 3);
});

test('蓝海程序真的接上了：两道闸在循环里，拦掉的计数进日志', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /sameGoodsVerdict\(rows\(sr\)/);
  assert.match(src, /patentLegalVerdict\(patentRaw/);
  assert.match(src, /dropped\.welded/);
  assert.match(src, /dropped\.patentLegal/);
  assert.match(src, /product_search_from_name/);
});

test('专利检索用货名、受理局跟站点走（2026-12-11 修：以前写死 US，英德站查错库）', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /const patentWord = headWords\(/);
  assert.match(src, /patent_search_from_keyword', \{keyword: kw, country\}/);
  assert.match(src, /patentKeyword: patentWord/);
  const {patentCountriesFor} = await import('../programs/blueocean/signals.mjs');
  assert.deepEqual(patentCountriesFor('GB'), ['GB', 'EP']);
  assert.deepEqual(patentCountriesFor('DE'), ['DE', 'EP']);
});
