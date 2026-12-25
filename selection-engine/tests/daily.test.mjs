// tests/daily.test.mjs — 日常跑入口（2026-12-01）
//
// 目的不是"多一个入口"，而是让"每天跑一轮"这件事有固定参数、固定预算上限：
//   ① 每平台一条已验证的默认工作流；
//   ② 侦察默认开 2 个（2026-12-02 改：不开的话"首页好不好挤"那条判断线永远没用）；
//   ③ 预估超 1500 积分直接拒绝（2026-12-09 用户定调，原 300；日常默认初筛是 40 个线索那一档）；
//   ④ 敲 --help 只看用法、不认识的参数直接拒绝（2026-12-08：以前 --help 被悄悄扔掉，按默认档真跑了一轮 25 次调用）。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import './_offline.mjs';
const {DAILY_PROFILES, DAILY_CREDIT_CAP, DAILY_USAGE, dailyPlan, splitDailyArgs, main} =
  await import('../programs/daily.mjs');
const {loadCatalog, findStage} = await import('../programs/catalog.mjs');
const {SELECT_PRESETS} = await import('../programs/select/presets.mjs');

test('--help / -h：只打印用法，什么都不跑、不花积分', async () => {
  assert.equal(splitDailyArgs(['--help']).help, true);
  assert.equal(splitDailyArgs(['-h']).help, true);
  assert.equal(splitDailyArgs(['--platform=tiktok']).help, false);
  assert.match(DAILY_USAGE, /--dry/);
  // 以前这条命令 = 按亚马逊默认档真跑。现在必须原样返回、不进入选品
  const quiet = console.log;
  const lines = [];
  console.log = (x) => lines.push(String(x));
  try {
    assert.equal(await main(['--help']), null);
    assert.equal(await main(['-h']), null);
  } finally {
    console.log = quiet;
  }
  assert.equal(lines.length, 2, '两份用法，各自打印一次');
  assert.ok(
    lines.every((l) => l.includes('日常跑一轮')),
    lines.join('\n'),
  );
  assert.ok(!lines.some((l) => l.includes('[daily] amazon')), '不许走到"开跑"那几行');
});

test('不认识的参数直接拒绝，不悄悄扔掉；拼错的假设值也算不认识', async () => {
  const split = splitDailyArgs(['--platform=shopee', '--assume-fulfilment-usd=1.5']);
  assert.deepEqual(split.unknown, ['assume-fulfilment-usd']);
  assert.deepEqual(split.passthrough, []);
  await assert.rejects(
    main(['--platform=shopee', '--nope=1']),
    /日常入口不认识这些参数：--nope（选品参数表里没有它）.*什么都没跑、没花积分/,
  );
  // 换预设不算"带过去"：日常档的预设是定好的
  assert.deepEqual(splitDailyArgs(['--preset=selection-white-label']).unknown, ['preset']);
  await assert.rejects(
    main(['--preset=selection-white-label']),
    /--preset（日常档的预设是按平台定好的.*run\.mjs 1 --preset=/,
  );
});

test('选品登记在册的参数原样带给选品：平台不回的重量 / 履约费假设从日常入口也能给', () => {
  const split = splitDailyArgs([
    '--platform=shopee',
    '--deep=1',
    '--assume-weight-kg=0.5',
    '--assume-fulfillment-usd=1.5',
    '--no-return-benchmark',
    '--out=out/boards/x-r2',
  ]);
  assert.deepEqual(split.unknown, []);
  assert.deepEqual(split.passthrough, [
    '--assume-weight-kg=0.5',
    '--assume-fulfillment-usd=1.5',
    '--no-return-benchmark',
    '--out=out/boards/x-r2',
  ]);
  assert.deepEqual(split.args, {platform: 'shopee', deep: '1'});
  // 心跳转过来的那几种照旧只算这个入口自己的
  const beat = splitDailyArgs(['--platform=tiktok', '--max=25', '--yes']);
  assert.deepEqual(beat.args, {platform: 'tiktok', max: '25', yes: true});
  assert.deepEqual(beat.passthrough, []);
});

test('五个平台都有日常档，且都指向真实环节编号 + 存在的预设', () => {
  const doc = loadCatalog();
  for (const [platform, p] of Object.entries(DAILY_PROFILES)) {
    assert.equal(findStage(doc, p.entry)?.key, 'selection', `${platform} 的日常档没有指向选品环节`);
    assert.ok(SELECT_PRESETS[p.preset], `${platform} 的预设不存在：${p.preset}`);
    assert.ok(p.maxCalls > 0, `${platform} 没给调用上限`);
    assert.ok(p.note, `${platform} 没写为什么选这条`);
  }
});

test('默认开 2 个侦察（用户 2026-12-02 定：该开，不然那条判断线永远没用）', () => {
  const plan = dailyPlan({platform: 'walmart'});
  assert.ok(plan.argv.includes('--recon=2'), '默认就该带 --recon=2');
  assert.equal(plan.estimate, Math.round((25 + 4) * 2), '侦察的调用要算进预估');
});

test('显式给 recon=0 才关（想省这一天就关）', () => {
  const plan = dailyPlan({platform: 'walmart', recon: 0});
  assert.equal(
    plan.argv.some((x) => x.startsWith('--recon')),
    false,
  );
  assert.equal(plan.estimate, Math.round(25 * 2));
});

test('侦察开得越多，预估越高（不给自己留"预估骗人"的口子）', () => {
  const base = dailyPlan({platform: 'walmart'});
  const more = dailyPlan({platform: 'walmart', recon: 5});
  assert.ok(more.argv.includes('--recon=5'));
  assert.ok(more.estimate > base.estimate, '多开侦察，预估必须变高');
});

test('平台不认识就报错，不静默回落到 Amazon', () => {
  assert.throws(() => dailyPlan({platform: 'amazon-us'}), /没有这个平台的日常档/);
});

test('Amazon 日常档就是 40 个线索的默认初筛：11–13 个类目、预估不超日常线', () => {
  const amazon = dailyPlan({platform: 'amazon'});
  assert.equal(amazon.maxCalls, 240, '默认给足 240 次调用');
  assert.ok(
    amazon.argv.some((x) => x.startsWith('--directions=')),
    '默认走方向词反查类目，不走 8 个行业直筛',
  );
  assert.ok(amazon.argv.includes('--seeds=30'));
  assert.ok(amazon.argv.includes('--markets=12'));
  assert.ok(amazon.estimate <= DAILY_CREDIT_CAP, `Amazon 默认档预估 ${amazon.estimate} 超过日常线`);
  const fat = dailyPlan({platform: 'amazon', max: 300, recon: 30});
  assert.ok(fat.estimate > DAILY_CREDIT_CAP, '这个组合应该超线，用来验证拒绝逻辑');
  // 用户自己点了方向词 / 产品词：不再塞默认方向词（否则一次跑两套方向）
  const own = dailyPlan({platform: 'amazon', withDirections: false});
  assert.equal(
    own.argv.some((x) => x.startsWith('--directions=')),
    false,
  );
});

test('初筛档不许顺手加算账：--deep 一律拒绝，--yes 也不行，什么都不跑', async () => {
  await assert.rejects(main(['--platform=amazon', '--deep=2']), /这一档只做初筛，不提供算账/);
  await assert.rejects(main(['--platform=amazon', '--deep=2', '--yes']), /--yes 也不行/);
  await assert.rejects(main(['--platform=amazon', '--deep=2', '--max=200']), /先扫类目、再挑品、最后算账/);
});

test('--max 能覆盖平台默认值', () => {
  assert.equal(dailyPlan({platform: 'shopee', max: 12}).maxCalls, 12);
});

test('--deep：扫完给前几个品算账；每个品的专利检索要算进预估（清单标价，最贵的一步）', () => {
  const base = dailyPlan({platform: 'walmart'});
  assert.ok(!base.argv.some((x) => x.startsWith('--deep')), '默认不算账（日常档是扫一轮）');
  assert.equal(base.deep, 0);
  const plan = dailyPlan({platform: 'walmart', deep: 2});
  assert.ok(plan.argv.includes('--deep=2'));
  // 预估 =（抬高的上限 + 侦察）× 单价 + 每个品一次按词专利检索（60）
  assert.equal(plan.estimate, Math.round((base.maxCalls + 2 * 8 + 4) * 2) + 2 * 60);
  // 算账贵：开多了会超日常线，由 main 里的拒绝逻辑拦（显式 --yes 才跑）
  assert.ok(dailyPlan({platform: 'walmart', deep: 20}).estimate > DAILY_CREDIT_CAP);
  // 没显式给 --max：上限按日常档 + 每个算账的品加几次（不然扫描把 25 次吃光，算账轮不到）；显式给了就照给的
  assert.equal(plan.maxCalls, base.maxCalls + 2 * 8);
  assert.ok(plan.argv.includes(`--max=${base.maxCalls + 16}`), '传给选品的上限要是抬高后的数');
  assert.equal(dailyPlan({platform: 'walmart', deep: 2, max: 40}).maxCalls, 40);
});
