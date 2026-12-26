// budget-per-tool.test.mjs — 额度线按工具真实单价逐次累计（2026-12-04 用户定调"保护线按真实价格算"）。离线，不花积分。
//
// 以前亚马逊每次调用一律按 6 积分估，500 的硬线只够 83 次；而翻页 2 积分、查详情 1 积分——力大飞砖卡在次数上。
// 现在：跑前按最常见的单价粗估（亚马逊 2），跑的时候每个工具按自己的单价（留 50% 余量）逐次累计，累计到硬线就停。
// 这里钉住：
//   ① 单价表与换算：表里的工具留余量，表外的按平台保守单价
//   ② 跑前粗估：亚马逊 250 次放行、251 次拦下；别的平台行为不变
//   ③ 贵调用多的轮次提前停在额度线上，停机走调用上限同一条路；免费查询不占额度
//   ④ 便宜调用占大头时只受调用上限管
//   ⑤ 批准后额度线不拦
//   ⑥ CLI 调用先按保守单价记、回包带实际消耗就换掉
//   ⑦ dry-run 不累计
process.env.SORFTIME_TRACE_PERSIST = '0';
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';

offlineEnv();
const {
  startRun,
  stats,
  guardedCall,
  chargeCli,
  recordCliConsumed,
  estimateCredits,
  creditForTool,
  creditMeasuredForTool,
  creditFloorPerCallFor,
  BudgetExceeded,
  CREDIT_PER_TOOL,
  CREDIT_PER_TOOL_AS_OF,
  CREDIT_PER_TOOL_MANIFEST_AS_OF,
  CREDIT_TOOL_MARGIN,
  CREDIT_APPROVAL_LIMIT,
} = await import('../platforms/core/budget.mjs');

// 未批准地开跑：离线环境统一视为已批准，这里临时摘掉，开完恢复
const unapproved = (opts) => {
  const saved = process.env.SORFTIME_APPROVE_CREDITS;
  delete process.env.SORFTIME_APPROVE_CREDITS;
  try {
    startRun(opts);
  } finally {
    process.env.SORFTIME_APPROVE_CREDITS = saved;
  }
};
// 打一次：额度线 / 调用上限的停机原样抛出；假端点没准备回包之类的错不算，照样记了一次调用
const fire = async (tool, args = {}) => {
  try {
    await guardedCall(tool, args);
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
  }
};

test('① 单价表：表里的工具按留痕实测单价 × 余量，表外的按平台保守单价、不再叠加余量', () => {
  assert.equal(CREDIT_PER_TOOL_AS_OF, '2026-12-23');
  assert.equal(CREDIT_TOOL_MARGIN, 1.5);
  assert.deepEqual(Object.fromEntries(Object.entries(CREDIT_PER_TOOL).map(([k]) => [k, creditMeasuredForTool(k)])), {
    common_usage_query: 0,
    product_detail: 1,
    category_keywords: 1,
    potential_product: 2,
    category_report: 2,
    product_search: 2,
    category_search_from_product_name: 2,
    category_trend: 25,
    category_search_from_top_node: 1,
    'cli:SimilarProductRealtimeRequestStatusQuery': 0,
    'cli:SimilarProductRealtimeRequestCollection': 0,
    'cli:AlexaQuestionsCollectionStatusQuery': 0,
    'cli:AlexaQuestionsCollectionResultQuery': 0,
    'cli:AIResult': 0,
    'cli:ProductRealtimeRequestStatusQuery': 0,
    'cli:BrandRequest': 0,
    'cli:ProductRealtimeRequest': 1,
    'cli:ProductAssistant': 125,
    walmart_category_report: 5,
    shopee_category_report: 10,
    temu_category_report: 5,
    tiktok_category_report: 5,
    category_low_price_products: 5,
    variation_sales_trend: 10,
    category_voc: 1,
    category_voc_basedata: 200,
    product_financial_analysis: 1,
    global_consumer_preference_analysis: 1,
    product_reviews: 25,
    category_products: 10,
    product_customers_say: 1,
    similar_product_feature: 5,
    'cli:AlexaQuestionsCollection': 5,
  });
  assert.equal(creditForTool('product_detail', {platform: 'amazon'}), 1.5);
  // 查状态 / 取结果两步实测 0 积分（12 分钟轮询余额不变）；2026-12-23 实测新建采集任务 5 积分/个（3 个批次共扣 15），记账按单价×1.5 余量
  assert.equal(creditForTool('cli:SimilarProductRealtimeRequestCollection', {platform: 'amazon'}), 0);
  assert.equal(
    creditForTool('cli:AlexaQuestionsCollection', {platform: 'amazon'}),
    7.5,
    '买家问答新建采集任务：实测 5 分 × 1.5 余量',
  );
  assert.equal(creditForTool('potential_product', {platform: 'amazon'}), 3);
  assert.equal(creditForTool('category_trend', {platform: 'amazon'}), 37.5);
  assert.equal(creditForTool('common_usage_query', {platform: 'amazon'}), 0);
  // 2026-12-08 对账：亚马逊日常档一轮 25 次实扣 32 分，安全行业直筛这一步一次 1 分；以前按保守单价 6 记，光这 8 次就虚记 48 分
  assert.equal(
    creditForTool('category_search_from_top_node', {platform: 'amazon'}),
    1.5,
    '安全行业直筛：每次 1 分 × 余量',
  );
  assert.equal(creditForTool('seller_detail', {platform: 'amazon'}), 6, '表外的工具：亚马逊保守单价');
  assert.equal(creditForTool('shopee_product_search', {platform: 'shopee'}), 2);
  assert.equal(creditForTool('whatever', {}), 5, '没说平台：按默认保守单价');
});

test('①-补 专利三件套按工具清单标价记账：以前被当成表外工具，一次 60 分的检索只记 9 分，500 的线对它是瞎的', () => {
  assert.equal(CREDIT_PER_TOOL_MANIFEST_AS_OF, '2026-12-23');
  assert.equal(
    creditForTool('cli:SimilarProductRealtimeRequest', {platform: 'amazon'}),
    7.5,
    '图搜相似品提交：接口说明标价 5 × 余量',
  );
  assert.equal(creditMeasuredForTool('patent_search_from_keyword', {platform: 'amazon'}), 60);
  assert.equal(creditForTool('patent_search_from_keyword', {platform: 'amazon'}), 90, '清单标价同样留余量');
  assert.equal(creditMeasuredForTool('patent_search_from_image'), 450);
  assert.equal(creditForTool('patent_request', {platform: 'walmart'}), 225);
  // 连查多次按词检索就会撞线：以前账面只记一小笔、静默放行
  const perKeywordSearch = creditForTool('patent_search_from_keyword', {platform: 'amazon'});
  const times = Math.ceil(CREDIT_APPROVAL_LIMIT / perKeywordSearch) + 1;
  let used = 0;
  for (let i = 0; i < times; i += 1) used += perKeywordSearch;
  assert.ok(used > CREDIT_APPROVAL_LIMIT, `${times} 次按词检索累计 ${used} 分`);
});

test('② 跑前粗估：亚马逊刚好卡在硬线上的次数放行，多 1 次就拦下并说明怎么改；别的平台照旧', () => {
  assert.equal(creditFloorPerCallFor('amazon'), 2);
  assert.equal(creditFloorPerCallFor('temu'), 2);
  assert.equal(creditFloorPerCallFor(null), 5);
  assert.equal(estimateCredits(80, {platform: 'amazon'}), 480, '保守口径（给规划看）：80 × 6，没变');
  assert.equal(estimateCredits(80, {platform: 'amazon', floor: true}), 160, '跑前粗估：80 × 2');
  // 亚马逊粗估 2 分/次：这一轮硬线能放过的最大次数
  const passCalls = Math.floor(CREDIT_APPROVAL_LIMIT / 2);
  const overCalls = passCalls + 1;
  assert.throws(
    () => unapproved({label: 'a-over', maxCalls: overCalls, platform: 'amazon'}),
    (err) =>
      err.name === 'CreditApprovalRequired' &&
      err.message.includes(`预估消耗 ${overCalls * 2} 积分（${overCalls} 次 × 2`) &&
      err.message.includes(`--max 降到 ${passCalls} 次`),
  );
  unapproved({label: 'a-pass', maxCalls: passCalls, platform: 'amazon'});
  assert.equal(stats().creditEstimate, CREDIT_APPROVAL_LIMIT);
  assert.equal(stats().creditApproved, false);
  assert.equal([stats().creditUsed, stats().creditUsedMeasured, stats().platform].join(','), '0,0,amazon');
  // 别的平台照旧：单次 2 积分，多 1 次也拦
  assert.throws(
    () => unapproved({label: 't-over', maxCalls: overCalls, platform: 'temu'}),
    (err) => err.name === 'CreditApprovalRequired',
  );
});

test('③ 贵调用多的轮次提前停在额度线上：停机走调用上限同一条路，被拦的那次不计调用；免费的余额查询停机后照样能查', async () => {
  fakeMcp(() => ({data: {}}));
  const per = 37.5; // category_trend：25 × 1.5 余量
  const n = Math.floor(CREDIT_APPROVAL_LIMIT / per); // 刚好卡在硬线上的次数
  unapproved({label: 'trend-heavy', maxCalls: 250, platform: 'amazon'});
  for (let i = 0; i < n; i += 1) await fire('category_trend', {node_id: 'x'});
  assert.equal(stats().calls, n);
  assert.equal(stats().creditUsed, n * per, `${n} × 37.5`);
  assert.equal(stats().creditUsedMeasured, n * 25, '不留余量：按实测单价');
  await assert.rejects(
    () => fire('category_trend', {node_id: 'x'}),
    (err) =>
      err instanceof BudgetExceeded &&
      err.name === 'BudgetExceeded' &&
      /积分硬线/.test(err.message) &&
      /--approve-credits/.test(err.message),
  );
  assert.equal(stats().stopReason, 'credit_line');
  assert.equal(stats().calls, n, '被拦下的那次不计调用');
  assert.equal(stats().creditUsed, n * per);
  await fire('common_usage_query');
  assert.equal(stats().calls, n, '免费查询单价 0，不占额度线，也不占调用名额（2026-12-26 校准）');
  assert.equal(stats().creditUsed, n * per);
});

test('③b 删掉积分线（noCreditCap）：累计超过 6000 也不停，只受调用上限管，台账照记', async () => {
  fakeMcp(() => ({data: {}}));
  startRun({label: 'no-credit-cap', maxCalls: 250, platform: 'amazon', noCreditCap: true});
  for (let i = 0; i < 200; i += 1) await fire('category_trend', {node_id: 'x'});
  assert.equal(stats().calls, 200);
  assert.ok(stats().creditUsed > CREDIT_APPROVAL_LIMIT, `累计 ${stats().creditUsed} 应超过旧硬线`);
  assert.equal(stats().stopReason, null, '没有触发积分硬线');
});

test('④ 便宜调用占大头时只受调用上限管：停在第 21 次的是调用上限，不是额度线', async () => {
  fakeMcp(() => ({data: {}}));
  unapproved({label: 'cheap', maxCalls: 20, platform: 'amazon'});
  for (let i = 0; i < 20; i += 1) await fire('product_detail', {asin: 'B0TEST00001'});
  assert.equal(stats().creditUsed, 30);
  assert.equal(stats().creditUsedMeasured, 20);
  await assert.rejects(
    () => fire('product_detail', {asin: 'B0TEST00001'}),
    (err) => err instanceof BudgetExceeded && /调用上限 20/.test(err.message),
  );
  assert.equal(stats().stopReason, 'max_calls');
});

test('⑤ 批准后额度线不拦：--approve-credits 的轮次只受调用上限管，累计照记', async () => {
  fakeMcp(() => ({data: {}}));
  startRun({label: 'approved-big', maxCalls: 400, platform: 'amazon', approveCredits: true});
  for (let i = 0; i < 14; i += 1) await fire('category_trend', {node_id: 'x'});
  assert.equal(stats().calls, 14);
  assert.equal(stats().creditUsed, 525);
});

test('⑥ CLI 调用：先按平台的保守单价记一笔，回包带实际消耗就换成实际值', () => {
  unapproved({label: 'cli', maxCalls: 50, platform: 'amazon'});
  chargeCli('CoinQuery');
  assert.equal(stats().creditUsed, 6);
  recordCliConsumed('CoinQuery', 0, {ms: 10});
  assert.equal([stats().creditUsed, stats().creditUsedMeasured].join(','), '0,0', '免费的余额查询：换成实际值 0');
  chargeCli('ProductList');
  recordCliConsumed('ProductList', 3, {ms: 10});
  assert.equal([stats().creditUsed, stats().creditUsedMeasured].join(','), '3,3');
  chargeCli('NoConsumedField');
  recordCliConsumed('NoConsumedField', undefined, {ms: 10});
  assert.equal(stats().creditUsed, 9, '回包没带消耗：保守那笔照留');
  // 2026-12-09 真跑实测：图搜实扣 5 分，提交回包的 RequestConsumed 却写 0（扣分发生在任务完成时）——标价表里的端点不拿它换
  chargeCli('SimilarProductRealtimeRequest');
  recordCliConsumed('SimilarProductRealtimeRequest', 0, {ms: 10});
  assert.equal(stats().creditUsed, 16.5, '9 + 图搜按标价记的 7.5，不被回包里的 0 冲掉');
  // 2026-12-23 实测：买家问答建任务同样是回包 RequestConsumed=0、后台抓取阶段实扣（实测 5 分），不能被 0 冲成 0
  chargeCli('AlexaQuestionsCollection');
  recordCliConsumed('AlexaQuestionsCollection', 0, {ms: 10});
  assert.equal(stats().creditUsed, 24, '16.5 + 买家问答建任务按实测单价留余量记的 7.5，不被提交回包的 0 冲掉');
});

test('⑥-补 不计费的命令行端点（异步任务的查状态 / 取结果，单价表里是 0）不占调用上限：一轮轮询 2 次调用，深挖默认上限才 40 次，占的话后面的步骤会被跳掉（2026-12-09 真跑实测）', () => {
  startRun({label: 'cli-poll', maxCalls: 3, platform: 'amazon'});
  for (let i = 0; i < 40; i += 1) chargeCli('AlexaQuestionsCollectionStatusQuery');
  for (let i = 0; i < 40; i += 1) chargeCli('SimilarProductRealtimeRequestCollection');
  assert.equal(stats().calls, 0, '轮询 80 次也不占调用上限');
  assert.equal(stats().creditUsed, 0);
  chargeCli('SimilarProductRealtimeRequest');
  assert.equal(stats().calls, 1, '计费的提交那一步照占');
  assert.equal(stats().creditUsed, 7.5);
});

test('⑦ dry-run 不发请求、不累计', async () => {
  startRun({label: 'dry', maxCalls: 50, platform: 'amazon', dryRun: true});
  await fire('category_trend', {node_id: 'x'});
  assert.equal([stats().creditUsed, stats().creditUsedMeasured, stats().planned].join(','), '0,0,1');
});

test('⑧ 程序的默认调用上限只有一份：入口和跑前积分预估都读 DEFAULT_MAX_CALLS，不许各写各的（2026-12-04 并成一套）', async () => {
  const {readFileSync} = await import('node:fs');
  const {defaultMaxCalls, DEFAULT_MAX_CALLS} = await import('../platforms/core/budget.mjs');
  assert.equal(defaultMaxCalls('select'), 250, '选品默认 250 次');
  assert.equal(defaultMaxCalls('stage'), 20);
  assert.equal(defaultMaxCalls('dive'), 40);
  assert.equal(defaultMaxCalls('market'), 30);
  assert.equal(defaultMaxCalls('no-such-program'), DEFAULT_MAX_CALLS.stage, '不认识的程序按环节程序的默认算');
  // 入口文件里不许再写死数字：读的必须是 defaultMaxCalls('<自己的程序名>')
  for (const [file, program] of [
    ['select.mjs', 'select'],
    ['dive.mjs', 'dive'],
    ['market.mjs', 'market'],
    ['stage.mjs', 'stage'],
  ]) {
    const src = readFileSync(new URL(`../programs/${file}`, import.meta.url), 'utf8');
    assert.ok(
      src.includes(`intArg(args.max, defaultMaxCalls('${program}'))`),
      `${file} 的 --max 默认值要从 budget.mjs 取`,
    );
  }
  // 计划里的预估（seller-profile.estimateCredits）和守卫的粗估是同一个数
  const {estimateCredits: planEstimate} = await import('../programs/seller-profile.mjs');
  for (const n of [1, 3]) {
    const plan = planEstimate(
      Array.from({length: n}, () => 'listing'),
      'amazon',
    );
    assert.equal(plan.credits, estimateCredits(plan.calls, {platform: 'amazon', floor: true}));
  }
});

test('⑥-补 平台 AI 解读的取结果 / 实时刷新的查状态 / 品牌画像不计费也不占调用上限；提交那两步照占（2026-12-09 真跑实测）', () => {
  startRun({label: 'cli-three', maxCalls: 2, platform: 'amazon'});
  for (let i = 0; i < 30; i += 1) chargeCli('AIResult');
  for (let i = 0; i < 30; i += 1) chargeCli('ProductRealtimeRequestStatusQuery');
  for (let i = 0; i < 30; i += 1) chargeCli('BrandRequest');
  assert.equal(stats().calls, 0, '免费的 90 次不占调用上限');
  assert.equal(stats().creditUsed, 0);
  chargeCli('ProductRealtimeRequest');
  assert.equal(stats().calls, 1);
  assert.equal(stats().creditUsed, 1.5, '实时刷新的触发：2026-12-09 真跑实测 1 分 × 余量');
  chargeCli('ProductAssistant');
  assert.equal(stats().calls, 2, 'AI 解读的提交照占调用上限');
  assert.equal(stats().creditUsed, 189, 'AI 解读的提交：2026-12-09 真跑实测 125 分 × 余量 = 187.5——守卫对它不瞎');
  assert.equal(creditMeasuredForTool('cli:ProductAssistant', {platform: 'amazon'}), 125);
  assert.throws(() => chargeCli('ProductAssistant'), BudgetExceeded, '到调用上限就停');
});
