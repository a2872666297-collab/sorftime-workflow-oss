// knowledge-failure-patterns.test.mjs — 失败模式规则表的回归测试（2026-11-27 建）
//
// 被审查的硬要求（这一层最容易变成"AI 瞎猜原因"，所以管得比别的层更死）：
//
//   1. **归因必须附"要验什么"**：只给原因不给验证方法的规则，等于教人拍脑袋。
//   2. **同组信号必须一起列**：销量断崖有五种解释，报告里只写一种就是拿假设冒充结论。
//   3. **'data-logic' 不能滥用**：这个级别声称"数学上穷尽"，全表只允许少数几条，
//      一旦有人把"行业经验"也标成'逻辑必然'，测试就挂。
//   4. **数据残缺不许崩、也不许当命中**：触发器抛错按"不命中"处理，不能把空数据判成问题。
//   5. **这一层不参与否决**：它只产生解释，不进 stop——接入层的测试在 select-rules 里。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FAILURE_PATTERNS_VERSION,
  PATTERNS,
  explainPatterns,
  failurePatternAudit,
  renderPatternNotes,
  salesPerReview,
} from '../knowledge/failure-patterns.mjs';

test('规则表：每条都要齐活——信号、归因、验证方法、倾向、置信度', () => {
  assert.ok(FAILURE_PATTERNS_VERSION);
  assert.ok(PATTERNS.length >= 20, '至少二十条才配叫规则表');

  const ids = new Set();
  for (const p of PATTERNS) {
    assert.ok(p.id, '缺 id');
    assert.ok(!ids.has(p.id), `id 重复：${p.id}`);
    ids.add(p.id);
    assert.ok(p.group, `${p.id} 缺 group——没有分组就没法做"同组一起列"`);
    assert.ok(p.signal, `${p.id} 缺 signal（什么数触发了）`);
    assert.equal(typeof p.trigger, 'function', `${p.id} 缺 trigger`);
    assert.ok(p.reading, `${p.id} 缺 reading（这大概率是什么）`);
    assert.ok(p.verify, `${p.id} 缺 verify——只给归因不给验证方法，等于教人拍脑袋`);
    assert.ok(['进', '慎', '改良', '换'].includes(p.lean), `${p.id} lean 不合法`);
    assert.ok(['data-logic', 'common-practice', 'hypothesis'].includes(p.confidence), `${p.id} confidence 不合法`);
  }

  const audit = failurePatternAudit();
  assert.equal(audit.count, PATTERNS.length);
  assert.ok(audit.groups.length >= 6, '至少六个分组');
});

test('置信度不许滥用："逻辑必然"级最多四条，且必须真的穷尽', () => {
  const hard = PATTERNS.filter((p) => p.confidence === 'data-logic');
  assert.ok(hard.length <= 4, `'data-logic' 已有 ${hard.length} 条，这个级别声称数学穷尽，多了就是滥用`);

  // 允许标"逻辑必然"的只有这两类：数量关系倒挂、单位成本算不通
  const allowed = new Set(['high_sales_low_review', 'expensive_traffic', 'heavy_low_price']);
  for (const p of hard) {
    assert.ok(allowed.has(p.id), `${p.id} 被标成逻辑必然，但它不属于"数量关系/成本算不通"这两类`);
  }
});

test('同组信号：命中一条，同组其他解释必须一起出现在输出里', () => {
  // 销量断崖：这一组有五解释，命中后不许只给一种
  const cliff = explainPatterns({growthPct: -60});
  assert.ok(cliff.hits.some((h) => h.id === 'sales_cliff'));
  assert.ok(cliff.alternatives.length > 0, '同组其他解释必须被带出来');

  const notes = renderPatternNotes(cliff);
  // 措辞钉死：这里列的是"同组其他现象"，不是"同一信号的其他解释"。
  // 写成"其他可能"会被误读成同一信号多解——2026-11-27 改过，别改回去。
  assert.ok(
    notes.some((n) => /同组其他现象/.test(n)),
    '渲染结果里必须有"同组其他现象"这一段，否则就是只挑一种说',
  );
  assert.ok(!notes.some((n) => /其他可能/.test(n)), '不许写"其他可能"——那是把不同现象说成同一信号的多解，语义是错的');
  assert.ok(
    notes.some((n) => /断货/.test(n)),
    '断崖的归因要提到断货这类具体原因',
  );
  assert.ok(
    notes.some((n) => /季节性|淡季/.test(n)),
    '断崖必须提醒季节性，否则会把淡季当崩盘',
  );
});

test('归因必须标置信度，假设级不许说成定论', () => {
  const {hits} = explainPatterns({growthPct: -60});
  const cliff = hits.find((h) => h.id === 'sales_cliff');
  assert.equal(cliff.confidence, 'hypothesis', '销量断崖是假设级，不许标成行业经验或逻辑必然');

  const notes = renderPatternNotes({hits: [cliff]});
  assert.ok(
    notes.some((n) => /仅假设/.test(n)),
    '假设级必须在输出里标出来',
  );
});

test('数据残缺：空对象、缺字段、触发器抛错，都不许崩、也不许当命中', () => {
  assert.deepEqual(explainPatterns({}).hits, [], '空数据不该命中任何规则');
  assert.deepEqual(explainPatterns(null).hits, []);
  assert.deepEqual(explainPatterns({salesMonthly: 0}).hits, []);

  // 故意塞脏数据：字符串、NaN、undefined 混合
  const dirty = explainPatterns({salesMonthly: 'abc', reviewCount: NaN, star: undefined, growthPct: 'x'});
  assert.deepEqual(dirty.hits, [], '脏数据不许被当成命中');

  // 渲染空结果不该抛错
  assert.deepEqual(renderPatternNotes({}), []);
  assert.deepEqual(renderPatternNotes(), []);
});

test('每评论销量：正常评论率边界要算对，0 评论不许除零', () => {
  assert.equal(salesPerReview({salesMonthly: 300, reviewCount: 10}), 30);
  assert.equal(salesPerReview({salesMonthly: 100, reviewCount: 0}), Infinity, '零评论应按无穷大处理，不是 0');
  assert.equal(salesPerReview({salesMonthly: null, reviewCount: 10}), null);
  assert.equal(salesPerReview({salesMonthly: 100}), null);

  // 正常评论率（1–3% → 30–100 倍）不该被判成倒挂
  const normal = explainPatterns({salesMonthly: 300, reviewCount: 10, star: 4.5});
  assert.ok(!normal.hits.some((h) => h.id === 'high_sales_low_review'), '正常评论率不该命中倒挂');

  // 极端倒挂要命中
  const weird = explainPatterns({salesMonthly: 800, reviewCount: 2, star: 4.5, ageMonths: 18});
  assert.ok(
    weird.hits.some((h) => h.id === 'high_sales_low_review'),
    '极端倒挂必须被标出来',
  );
});

test('低分高销：要判成改良机会，不是雷', () => {
  const r = explainPatterns({star: 3.6, salesMonthly: 400});
  const hit = r.hits.find((h) => h.id === 'low_star_high_sales');
  assert.ok(hit, '低分高销必须命中');
  assert.equal(hit.lean, '改良', '低分高销的倾向是"改良机会"，不是"换"');
  assert.match(hit.reading, /需求是真的|改良/, '归因要写出"需求真产品烂"这个意思');
  assert.match(hit.verify, /差评|主题/, '要给出验证方法：去拉差评主题');
});

test('竞争结构：品牌焊死要劝退，碎片市场要提示风险而不是叫好', () => {
  const locked = explainPatterns({top3BrandShare: 70});
  assert.ok(locked.hits.some((h) => h.id === 'brand_locked'));
  assert.equal(locked.hits.find((h) => h.id === 'brand_locked').lean, '换');

  const fragmented = explainPatterns({top3BrandShare: 20, brandCount: 50});
  const f = fragmented.hits.find((h) => h.id === 'fragmented_market');
  assert.ok(f, '碎片市场必须命中');
  assert.equal(f.lean, '慎', '碎片市场容易进也容易被打，倾向是"慎"不是"进"');
});

test('价格带：窄价带劝退，宽价带才是好消息', () => {
  const narrow = explainPatterns({priceP10: 18, priceP90: 22});
  assert.equal(narrow.hits.find((h) => h.id === 'narrow_price_band')?.lean, '换', '窄价带是价格战打完了，要劝退');

  const wide = explainPatterns({priceP10: 8, priceP90: 45});
  assert.equal(wide.hits.find((h) => h.id === 'wide_price_band')?.lean, '进', '宽价带说明有分层机会');
});

test('履约：重货低价是算不通，必须是逻辑必然级', () => {
  const r = explainPatterns({weightKg: 2.5, price: 18});
  const hit = r.hits.find((h) => h.id === 'heavy_low_price');
  assert.ok(hit);
  assert.equal(hit.confidence, 'data-logic', '运费吃掉利润是算得出来的，属逻辑必然');
});

test('差评主题：三种主题要能分别归因到不同的改法', () => {
  const fit = explainPatterns({reviewThemes: ['too small', "doesn't fit my bottle"]});
  assert.ok(
    fit.hits.some((h) => h.id === 'fit_issue'),
    '尺寸不符要单独归因',
  );

  const expect = explainPatterns({reviewThemes: ['not as pictured', 'cheap looking']});
  assert.ok(
    expect.hits.some((h) => h.id === 'expectation_gap'),
    '图文不符要单独归因',
  );

  const quality = explainPatterns({reviewThemes: ['broke after two weeks', 'poor quality']});
  assert.ok(
    quality.hits.some((h) => h.id === 'durability_complaint'),
    '耐久性要单独归因',
  );

  // 三种都不该混淆成同一条
  assert.notEqual(fit.hits[0]?.id, expect.hits[0]?.id);
});
