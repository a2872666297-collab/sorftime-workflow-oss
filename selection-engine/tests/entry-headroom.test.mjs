// entry-headroom.test.mjs — 类目进入余量（评论分档 → 新人能分到多少销量）
// 全程离线：用的是 2026-11-25 category_report 真实回包里的分档数组。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEADROOM_SAMPLE,
  HEADROOM_TIERS,
  entryHeadroom,
  headroomAudit,
  headroomTier,
  parseReviewBucket,
  renderEntryHeadroom,
  salesShareUnderCap,
  sampleNote,
} from '../analyzers/entry-headroom.mjs';

// 真实回包（node 3735611）：21 档，最后一档 1001+ 吃掉 85.74% 月销
const REAL_LIST = [
  {star_range: '0-50', product_count: 0, monthly_sales_share: 0},
  {star_range: '51-100', product_count: 0, monthly_sales_share: 0},
  {star_range: '101-150', product_count: 0, monthly_sales_share: 0},
  {star_range: '151-200', product_count: 0, monthly_sales_share: 0},
  {star_range: '201-250', product_count: 1, monthly_sales_share: 0.56},
  {star_range: '251-300', product_count: 2, monthly_sales_share: 0.74},
  {star_range: '301-350', product_count: 1, monthly_sales_share: 0.45},
  {star_range: '351-400', product_count: 2, monthly_sales_share: 0.87},
  {star_range: '401-450', product_count: 3, monthly_sales_share: 2.44},
  {star_range: '451-500', product_count: 2, monthly_sales_share: 1.07},
  {star_range: '501-550', product_count: 1, monthly_sales_share: 0.36},
  {star_range: '551-600', product_count: 2, monthly_sales_share: 0.85},
  {star_range: '601-650', product_count: 0, monthly_sales_share: 0},
  {star_range: '651-700', product_count: 4, monthly_sales_share: 1.42},
  {star_range: '701-750', product_count: 2, monthly_sales_share: 1.32},
  {star_range: '751-800', product_count: 1, monthly_sales_share: 0.79},
  {star_range: '801-850', product_count: 3, monthly_sales_share: 2.35},
  {star_range: '851-900', product_count: 0, monthly_sales_share: 0},
  {star_range: '901-950', product_count: 0, monthly_sales_share: 0},
  {star_range: '951-1000', product_count: 2, monthly_sales_share: 1.03},
  {star_range: '1001+', product_count: 74, monthly_sales_share: 85.74},
];

test('分档解析：认得首档、末档、区间，认不出就 null', () => {
  assert.deepEqual(parseReviewBucket('0-50'), {min: 0, max: 50});
  assert.deepEqual(parseReviewBucket('451-500'), {min: 451, max: 500});
  assert.deepEqual(parseReviewBucket('1001+'), {min: 1001, max: null});
  assert.equal(parseReviewBucket('乱写'), null);
  assert.equal(parseReviewBucket(null), null);
});

// 这条锁的是本次改掉的一个真 bug：旧实现用正则 /1001\+|501-1000/ 匹配标签，
// 但接口根本没有 "501-1000" 这一档，导致它只算了 1001+，把 501–1000 的十个点漏掉。
test('低评论份额按档累计：501–1000 那十档必须算进"高评论"，不能只算 1001+', () => {
  const low = salesShareUnderCap(REAL_LIST, 500);
  assert.equal(low, 6.1, '评论 ≤500 的品占月销 6.1%');
  // 1001+ 单独是 85.74；真实的高评论份额必须是 93.9（含 501–1000 的 8.16），不是 85.74
  const headroom = entryHeadroom(REAL_LIST, {cap: 500});
  assert.equal(headroom.heavySalesPct, 93.9);
  assert.equal(headroom.lowReviewSalesPct + headroom.heavySalesPct, 100);
  assert.ok(headroom.heavySalesPct > 85.74, '旧实现只算到 1001+，这里必须比它大');
});

test('进入余量：3.6% 这种类目判"被焊死"', () => {
  const h = entryHeadroom(REAL_LIST, {cap: 500});
  assert.equal(h.ok, true);
  assert.equal(h.cap, 500);
  assert.equal(h.tier.key, 'sealed');
  assert.match(h.note, /被焊死/);
  // 样本说明从 HEADROOM_SAMPLE 出，别在文案里写死数字（写死 13 → 涨到 22 → 当天又涨到 25）
  assert.match(h.note, /2026-11-25/, '要标清楚样本是哪天取的');
  assert.match(h.note, /样本太小|不能说已通用/, '样本偏差必须跟着结论一起说');
});

test('样本说明：说实话但不写死会变的数字', () => {
  // 这条锁的是"文案里不许出现具体类目数"：样本每跑一次就涨，写死的数字必然过期。
  // 样本每跑一次真接口就涨，所以对外文案只说日期和范围，不说数量。
  const note = sampleNote();
  assert.match(note, /2026-11-25/);
  assert.match(note, /美国站/);
  assert.match(note, /样本太小/, '要如实说对照样本不够');
  assert.match(note, /不能说已通用/, '没验证过的事不许说成验证过');
  // 文案里不许出现"N 个类目"这种会过期的精确数
  assert.equal(/\d+\s*个(?=类目)/.test(note), false, `样本说明里不该写死类目数：${note}`);
  // 数量仍然记录在代码里，供人查
  assert.ok(HEADROOM_SAMPLE.categoriesAtLastCheck >= 25);
});

test('口径可换：cap 调大，低评论份额跟着变', () => {
  const strict = salesShareUnderCap(REAL_LIST, 200);
  const loose = salesShareUnderCap(REAL_LIST, 1000);
  assert.equal(strict, 0, '≤200 的档全是 0 销量');
  assert.equal(loose, 14.3, '≤1000 要把 0-50 到 951-1000 全算上');
  assert.ok(loose > strict);
});

test('档位：边界值落在哪一档', () => {
  assert.equal(headroomTier(5).key, 'sealed');
  assert.equal(headroomTier(10).key, 'tight');
  assert.equal(headroomTier(19.9).key, 'tight');
  assert.equal(headroomTier(20).key, 'workable');
  assert.equal(headroomTier(35).key, 'open');
  assert.equal(headroomTier(null), null);
  assert.equal(headroomTier(Number.NaN), null);
});

test('没数据就说判不了，不许当 0%', () => {
  for (const bad of [[], null, undefined, [{star_range: '???', monthly_sales_share: 1}]]) {
    const h = entryHeadroom(bad);
    assert.equal(h.ok, false, `输入 ${JSON.stringify(bad)} 应该判不了`);
    assert.equal(h.lowReviewSalesPct, null, '没数据不许补 0');
    assert.match(h.note, /判不了/);
  }
});

test('自检与渲染', () => {
  const a = headroomAudit();
  assert.ok(a.ok, a.problems.join('；'));
  assert.equal(HEADROOM_TIERS[HEADROOM_TIERS.length - 1].max, null, '最后一档必须是开区间');

  const lines = renderEntryHeadroom(entryHeadroom(REAL_LIST)).join('\n');
  assert.match(lines, /进入余量（被焊死）/);
  assert.match(lines, /6.1%/);
  assert.match(lines, /不是"评论多少才能做"/);
  assert.match(renderEntryHeadroom({ok: false, note: '没算'}).join('\n'), /没算/);
});
