// tests/blueocean-playbooks.test.mjs — 蓝海四档变体：默认锁死 + 每档的线 + 单条覆盖 + 报告口径（0 积分）
//
// 为什么要有这一层（2026-12-10 用户定调）：
//   蓝海是主心骨，四档（铺货 / 精铺 / 精品 / 品牌化）只是换筛孔，不改流程。
//   第一件必须保证的事是"不加档 = 今天这套"，一个数都不能变——否则老报告全被悄悄改口径。
//   第二件是"说了哪档就真按哪档跑"：铺货放宽售价、精品抬高售价，不是报告上写一行字。
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const {PLAYBOOK_MODES, BASE_LINES, MODE_LINES, MODE_META, MODE_QUANTITY, resolveLines, modeBanner, describeLines} =
  await import('../programs/blueocean/playbooks.mjs');
const {SELECTION_LINES} = await import('../knowledge/thresholds.mjs');
const {gateProduct} = await import('../programs/blueocean/rules.mjs');

const NOW = new Date('2026-12-10T00:00:00Z');

// ① 锁死：这就是"今天的蓝海线"。改任何一个数字，测试先红，逼人先想清楚。
test('默认线锁死：不加档时每一个数字都等于今天的蓝海线', () => {
  assert.deepEqual(
    {...BASE_LINES},
    {
      trendMin: 0,
      top3Max: 50,
      avgReviewMax: 1000,
      headroomMin: 10,
      reviewMax: 300,
      salesMin: 100,
      salesMax: 3000,
      priceMin: 15,
      priceMax: 50,
      ageMaxMonths: 24,
      feeShareMax: 30,
      adShareMax: 35,
      patentDenseMax: 50,
      patentImageGate: 100,
      blockSeasonal: true,
      blockFestival: true,
      ratingMin: 4,
    },
  );
});

test('默认线里的履约 / 广告两条必须来自 thresholds.mjs（不许这里另写一份）', () => {
  assert.equal(BASE_LINES.feeShareMax, SELECTION_LINES.fulfillmentShareMaxPct);
  assert.equal(BASE_LINES.adShareMax, SELECTION_LINES.adShareMaxPct);
});

test('不加档：resolveLines 原样返回默认线，没"改过"的记录', () => {
  for (const mode of [null, undefined, '']) {
    const r = resolveLines({mode});
    assert.equal(r.mode, null);
    assert.deepEqual({...r.lines}, {...BASE_LINES});
    assert.deepEqual(r.changed, []);
    assert.deepEqual(r.overridden, []);
  }
});

// ② 四档各自的线
test('四档名字固定：铺货 / 精铺 / 精品 / 品牌化', () => {
  assert.deepEqual([...PLAYBOOK_MODES], ['铺货', '精铺', '精品', '品牌化']);
  assert.deepEqual(Object.keys(MODE_LINES).sort(), [...PLAYBOOK_MODES].sort());
});

test('精铺：不改线（默认这套就是精铺），只改要几个', () => {
  const r = resolveLines({mode: '精铺'});
  assert.deepEqual({...r.lines}, {...BASE_LINES});
  assert.deepEqual(r.changed, []);
  assert.equal(MODE_QUANTITY['精铺'].want, 5);
});

test('铺货：低客单、宽入口、成本线收紧、关季节闸', () => {
  const r = resolveLines({mode: '铺货'});
  assert.equal(r.lines.priceMin, 8);
  assert.equal(r.lines.priceMax, 30);
  assert.equal(r.lines.reviewMax, 500);
  assert.equal(r.lines.salesMax, 8000);
  assert.equal(r.lines.ageMaxMonths, 36);
  assert.equal(r.lines.feeShareMax, 20, '低客单一单运费就吃光利润，必须比默认更严');
  assert.equal(r.lines.adShareMax, 15);
  assert.equal(r.lines.top3Max, 60);
  assert.equal(r.lines.headroomMin, 5);
  assert.equal(r.lines.blockSeasonal, false);
  assert.ok(r.changed.includes('priceMax') && r.changed.includes('feeShareMax'));
  assert.equal(MODE_QUANTITY['铺货'].want, 20);
});

test('精品：高客单、敢打头部、专利图搜不自动开（钱要人点头）', () => {
  const r = resolveLines({mode: '精品'});
  assert.equal(r.lines.priceMin, 30);
  assert.equal(r.lines.priceMax, 120);
  assert.equal(r.lines.reviewMax, 800);
  assert.equal(r.lines.salesMin, 300);
  assert.equal(r.lines.salesMax, 10000);
  assert.equal(r.lines.ageMaxMonths, 36);
  assert.equal(r.lines.trendMin, 5);
  assert.equal(r.lines.top3Max, 70);
  assert.equal(r.lines.headroomMin, 0);
  assert.equal(r.lines.feeShareMax, 35);
  assert.equal(r.lines.adShareMax, 50);
  assert.equal(r.lines.ratingMin, 4.3);
  assert.equal(r.lines.patentImageGate, 100, '基准默认全部候选；档位不再额外加码');
  assert.equal(MODE_QUANTITY['精品'].want, 2);
});

test('品牌化：再抬一档，且报告要写清蓝海没有品牌维度', () => {
  const r = resolveLines({mode: '品牌化'});
  assert.equal(r.lines.priceMin, 40);
  assert.equal(r.lines.priceMax, 200);
  assert.equal(r.lines.reviewMax, 1500);
  assert.equal(r.lines.salesMin, 500);
  assert.equal(r.lines.salesMax, 20000);
  assert.equal(r.lines.ageMaxMonths, 60);
  assert.equal(r.lines.trendMin, 10);
  assert.equal(r.lines.top3Max, 80);
  assert.equal(r.lines.feeShareMax, 40);
  assert.equal(r.lines.adShareMax, 60);
  assert.equal(r.lines.ratingMin, 4.4);
  assert.ok(MODE_META['品牌化'].limits.some((x) => /品牌/.test(x)));
});

// ③ 单条参数压过档位（卖家的原话优先）
test('显式参数压过档位默认值，并记进"你又单改"', () => {
  const r = resolveLines({mode: '精品', given: {priceMax: 200, reviewMax: 1000}});
  assert.equal(r.lines.priceMax, 200);
  assert.equal(r.lines.reviewMax, 1000);
  assert.deepEqual(r.overridden.sort(), ['priceMax', 'reviewMax']);
  assert.ok(r.changed.includes('priceMax'), '档位本身改了哪几条仍照实记');
});

test('显式参数和档位默认同值：不重复记"你又单改"', () => {
  const r = resolveLines({mode: '精品', given: {priceMax: 120}});
  assert.equal(r.lines.priceMax, 120);
  assert.deepEqual(r.overridden, []);
});

test('不加档但给了参数：以参数为准，仍无"档位"', () => {
  const r = resolveLines({mode: null, given: {reviewMax: 50}});
  assert.equal(r.mode, null);
  assert.equal(r.lines.reviewMax, 50);
  assert.deepEqual(r.changed, []);
  assert.ok(r.overridden.includes('reviewMax'));
});

// ④ 乱写要拒绝，不许"看不懂就照默认跑"
test('不认识的打法：报错并列出可选，不静默', () => {
  assert.throws(() => resolveLines({mode: '精品铺'}), /不认识的打法.*铺货.*精铺.*精品.*品牌化/);
});

test('不认识的判定线：报内部错误（防止拼错 key 静默失效）', () => {
  assert.throws(() => resolveLines({given: {reviewMaxx: 1}}), /没有这条判定线/);
});

test('类型不对要拦（布尔当成数字传会静默读错）', () => {
  assert.throws(() => resolveLines({given: {blockSeasonal: 1}}), /类型不对/);
});

// ⑤ 报告口径：不加档一个字都不多；加档要说清是哪档、改了哪几条、不是默认蓝海
test('报告头：不加档返回空串（默认报告不许变样）', () => {
  assert.equal(modeBanner(null, resolveLines({})), '');
});

test('报告头：加档写清档位、改了哪几条、并声明不是默认蓝海', () => {
  const r = resolveLines({mode: '精品'});
  const line = modeBanner('精品', r);
  assert.match(line, /打法变体：精品/);
  assert.match(line, /评论上限 800/);
  assert.match(line, /售价下限 30/);
  assert.match(line, /不是默认蓝海/);
  assert.match(line, /做不到的/);
});

test('报告头：卖家单改的也要写出来（以你为准）', () => {
  const r = resolveLines({mode: '精品', given: {priceMax: 200}});
  assert.match(modeBanner('精品', r), /你又单独改了：售价上限 200（以你为准）/);
});

test('describeLines：中文名 + 值，布尔写开 / 关', () => {
  assert.equal(
    describeLines(['reviewMax', 'blockSeasonal'], {reviewMax: 800, blockSeasonal: false}),
    '评论上限 800、季节闸 关',
  );
});

// ⑥ 评分线真的进了品闸（以前写死 4，精品 4.3 调不动）
test('品闸评分线：默认仍是 4；精品 4.3 时 4.2 的品被拦、4.3 的放行', () => {
  const p = {reviews: 50, sales: 500, star: 4.2, price: 25, brand: 'X', onlineDate: '2025-06-01'};
  assert.equal(gateProduct({...p, star: 4.0}, {now: NOW}).pass, true, '默认线 4，4.0 算过');
  assert.equal(gateProduct({...p, star: 3.9}, {now: NOW}).pass, false);
  assert.equal(gateProduct(p, {now: NOW, ratingMin: 4.3}).pass, false, '精品档要 4.3，4.2 不够');
  assert.equal(gateProduct({...p, star: 4.3}, {now: NOW, ratingMin: 4.3}).pass, true);
});

// ⑦ 入口：点名打法就真改走蓝海变体，不是只贴一行字
test('blueoceanStep：拼出 --mode，只留蓝海认的参数，select 专有参数不硬塞', async () => {
  const {blueoceanStep} = await import('../programs/blueocean/playbooks.mjs');
  const s = blueoceanStep({
    mode: '精品',
    num: 1,
    site: 'GB',
    term: 'dog bed',
    want: 2,
    max: 120,
    params: {deep: 5, 'review-max': 800, preset: 'selection-brand', id: 'B0X'},
  });
  assert.equal(s.stage.program, 'blueocean');
  assert.equal(s.args.mode, '精品');
  assert.equal(s.args.site, 'GB');
  assert.equal(s.args.directions, 'dog bed');
  assert.equal(s.args.want, '2');
  assert.equal(s.args.max, '120');
  assert.equal(s.args['review-max'], '800');
  assert.equal(s.args.deep, undefined, 'select 的 --deep 不许塞给蓝海（会被当场拒绝）');
  assert.equal(s.args.preset, undefined);
  assert.equal(s.args.id, undefined);
  assert.throws(() => blueoceanStep({mode: '精品铺'}), /四档/);
});

test('ask 入口：点了打法 → blueocean --mode；没点打法 → select 预设一个参数都不变', async () => {
  const {planFromAsk} = await import('../programs/plan.mjs');
  const withMode = planFromAsk({platform: 'amazon', stages: [1], params: {mode: '精铺'}, wants: {count: 5}});
  assert.equal(withMode.steps.length, 1);
  assert.equal(withMode.steps[0].stage.program, 'blueocean');
  assert.equal(withMode.steps[0].args.mode, '精铺');
  assert.equal(withMode.steps[0].args.preset, undefined);
  assert.equal(withMode.steps[0].args.want, '5');
  const noMode = planFromAsk({platform: 'amazon', stages: [1], params: {}});
  assert.equal(noMode.steps[0].stage.program, 'select');
  // 默认画像（首批 ≤$500）= 铺货，所以默认预设是白牌铺货——这条以前就是这样，不许被这次改道改动
  assert.equal(noMode.steps[0].args.preset, 'selection-white-label');
});

test('ask 入口：点名了预设就预设优先，不被打法改道', async () => {
  const {planFromAsk} = await import('../programs/plan.mjs');
  const p = planFromAsk({platform: 'amazon', stages: [1], preset: 'selection-low-barrier', params: {mode: '精品'}});
  assert.equal(p.steps[0].stage.program, 'select');
  assert.equal(p.steps[0].args.preset, 'selection-low-barrier');
});

test('自然语言入口：--mode 也改走蓝海；不给 mode 仍是 select', async () => {
  const {plan} = await import('../programs/route.mjs');
  const p = plan('帮我选品', {mode: '精品', 'capital-cap': 3000});
  const sel = p.steps.find((s) => s.stage?.blockKey === 'select');
  assert.equal(sel.stage.program, 'blueocean');
  assert.equal(sel.args.mode, '精品');
  const plain = plan('帮我选品', {'capital-cap': 3000});
  const sel2 = plain.steps.find((s) => s.stage?.blockKey === 'select');
  assert.equal(sel2.stage.program, 'select', '不说打法时入口路径不许变');
});

// ⑧ 程序真的接上了（不是只写了个模块）
test('blueocean.mjs：读 --mode、走 resolveLines、档位写进产物和台账', async () => {
  const report = await readFile(new URL('../programs/blueocean/run-report.mjs', import.meta.url), 'utf8');
  const output = await readFile(new URL('../programs/blueocean/run-output.mjs', import.meta.url), 'utf8');
  const src = (await readBlueoceanSource()) + report;
  assert.match(src, /arg\('mode'/);
  assert.match(src, /resolveLines\(\{/);
  assert.match(src, /mode: MODE/);
  assert.match(src, /L\.push\(modeBanner\(MODE, RESOLVED\)/);
  assert.match(src, /const dirMode = (?:ctx\.)?MODE \? `-\$\{(?:ctx\.)?MODE\}` : ''/);
  assert.match(output, /\.\.\.\(mode \? \{mode\} : \{\}\)/);
  assert.match(src, /ratingMin: P_RATING_MIN/);
});

test('参数表登记了 --mode / --rating-min（卖家入口传得进来）', async () => {
  const {PROGRAMS} = await import('../programs/catalog.mjs');
  const flags = PROGRAMS.blueocean.flags;
  assert.ok(flags.includes('mode'));
  assert.ok(flags.includes('rating-min'));
});

test('帮助里写了打法和默认口径', async () => {
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const entry = fileURLToPath(new URL('../programs/blueocean.mjs', import.meta.url));
  const help = execFileSync(process.execPath, [entry, '--help'], {encoding: 'utf8'});
  assert.match(help, /--mode=铺货\|精铺\|精品\|品牌化/);
  assert.match(help, /一个数都不变/);
});
