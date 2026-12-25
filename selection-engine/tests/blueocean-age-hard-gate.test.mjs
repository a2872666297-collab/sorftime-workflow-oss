// blueocean-age-hard-gate.test.mjs — 上架月数 >24 个月（2 年）默认硬筛淘汰的防复发测试（2026-12-23，离线 0 积分）
//
// 背景：卖家 2026-12-18 定过「上架 >24 个月硬筛」；12-20 默认线放宽批次把上架一起改成了「不限（软门）」，
// 2026-12-23 中午那轮因此选出了 B07TKCK8X8（上架 89 个月）与 B0BVVF8V6F（上架 46 个月）两个超 2 年老品。
// 用户当晚明确要求恢复「超过 2 年直接硬筛掉」，且不能由画像策略 agent 擅自改软或放宽。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  buildEntryPolicyBaseline,
  profileCapabilityCeilings,
  resolveEntryPolicy,
  runEntryPolicyAgent,
} from '../programs/blueocean/entry-policy.mjs';
import {policyOf} from '../programs/blueocean/profile.mjs';
import {buildProfileFull} from '../programs/blueocean/profile-parse.mjs';
import {gateProduct} from '../programs/blueocean/rules.mjs';
import {HELP_TEXT} from '../programs/blueocean/run-cli.mjs';
import {buildEntryPolicyOverrides} from '../programs/blueocean/run-config-core.mjs';
import {TASKS} from '../local/tasks.mjs';
import {metricSpec} from '../programs/blueocean/data-dictionary.mjs';

const NOW = new Date('2026-12-23T00:00:00Z');
const currentSeller = () => buildProfileFull({description: '个人卖家，10万元资金，没有供应链，不能做认证，新手'});

test('默认画像：policyOf 与入口策略底线都是上架 ≤24 个月硬门，能力上限锁 24 且不可放宽', () => {
  const {profile, policy} = currentSeller();
  assert.equal(policy.ageMaxMonths, 24);
  assert.equal(policyOf(profile).ageMaxMonths, 24);

  const baseline = buildEntryPolicyBaseline(profile, policy);
  const ageGate = baseline.gates.find((g) => g.key === 'ageMaxMonths');
  assert.equal(ageGate.mode, 'hard');
  assert.equal(ageGate.value, 24);
  assert.equal(ageGate.baseline, 24);
  assert.equal(ageGate.ceiling, 24);
  assert.equal(ageGate.unlockable, false);

  // 不传 policy 的缺省调用（getDefault 路径）也是 24 硬门
  const noPolicyBase = buildEntryPolicyBaseline(profile);
  assert.equal(noPolicyBase.gates.find((g) => g.key === 'ageMaxMonths').value, 24);
  const resolved = resolveEntryPolicy({profile, policy});
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.entryGateModes.ageMaxMonths, 'hard');
});

test('策略 agent 不能绕过：无论提议改软、省略 value、放宽到 25/36/48，全部驳回并保持 24 硬门（老手画像也一样）', () => {
  for (const profileSpec of [
    currentSeller(),
    buildProfileFull({
      description: '团队，30万预算，有工厂，能改款，能做认证，毛利20%以上，做过3年',
      experience: 'pro',
    }),
  ]) {
    const {profile, policy} = profileSpec;
    const proposals = [
      {mode: 'soft', value: 36},
      {mode: 'soft'},
      {mode: 'soft', value: 18},
      {mode: 'hard', value: 25},
      {mode: 'hard', value: 36},
      {mode: 'hard', value: 48},
      {mode: 'hard', value: null},
      {mode: 'hard'},
    ];
    for (const p of proposals) {
      const r = resolveEntryPolicy({
        profile,
        policy,
        aiResult: {ok: true, model: 'stub', value: {summary: '试图放宽', gates: {ageMaxMonths: p}}},
      });
      assert.equal(r.policy.ageMaxMonths, 24, `提议 ${JSON.stringify(p)} 必须被拒绝，保持 24`);
      assert.equal(r.policy.entryGateModes.ageMaxMonths, 'hard');
      assert.equal(
        r.entryPolicy.rejected.filter((x) => x.key === 'ageMaxMonths').length,
        1,
        `必须记录驳回：${JSON.stringify(p)}`,
      );
      assert.equal(r.entryPolicy.adjustments.length, 0);
    }

    // 模型完全省略 ageMaxMonths（旧提示词让它 null 时省略）时，底线自动是 24 硬门而不是不限
    const omitted = resolveEntryPolicy({
      profile,
      policy,
      aiResult: {
        ok: true,
        model: 'stub',
        value: {summary: '只调变体', gates: {maxVariationCount: {mode: 'hard', value: 4}}},
      },
    });
    assert.equal(omitted.policy.ageMaxMonths, 24);
    assert.equal(omitted.policy.entryGateModes.ageMaxMonths, 'hard');
  }
});

test('全链路防绕过：schema 校验放行了的 soft 上架提议，进入 resolveEntryPolicy / runEntryPolicyAgent 后仍被拦死', async () => {
  const {profile, policy} = currentSeller();
  const validated = TASKS['entry-policy'].validate({
    summary: '想放宽',
    gates: {ageMaxMonths: {mode: 'soft', value: 48, reason: '试试软门'}},
  });
  // schema 层只验类型不验画像上限（放行也不代表通过），真正的红线必须在 resolve 层拦住
  assert.equal(validated.ok, true);
  const resolved = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {ok: true, model: 'stub', value: validated.value, dropped: validated.dropped},
  });
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.ok(resolved.entryPolicy.rejected.some((x) => x.key === 'ageMaxMonths'));

  const agentRun = await runEntryPolicyAgent({
    profile,
    policy,
    runTask: async () => ({
      ok: true,
      model: 'bad-local-model',
      value: {summary: '全部放宽', gates: {ageMaxMonths: {mode: 'soft', value: 60, reason: '老品也有好货'}}},
    }),
  });
  assert.equal(agentRun.policy.ageMaxMonths, 24);
  assert.equal(agentRun.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.ok(agentRun.entryPolicy.rejected.some((x) => x.key === 'ageMaxMonths'));

  // 收紧方向仍允许（比如卖家画像保守，agent 提议 ≤18 个月硬门）
  const tighter = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {ok: true, value: {gates: {ageMaxMonths: {mode: 'hard', value: 18, reason: '只做近两年内链接'}}}},
  });
  assert.equal(tighter.policy.ageMaxMonths, 18);
  assert.equal(tighter.policy.entryGateModes.ageMaxMonths, 'hard');
});

test('只有用户显式参数/打法（overrides）才能改上架线：显式 36 或显式不限都生效且驳回 agent 干预；不传参数时 overrides 为空', () => {
  const {profile, policy} = currentSeller();
  const noFlags = buildEntryPolicyOverrides({mode: null, flagOn: () => false, resolvedLines: {}, policyBase: policy});
  assert.equal('ageMaxMonths' in noFlags, false, '未给显式参数/档位时不得进 overrides，走画像 24 硬门');

  const explicit36 = resolveEntryPolicy({
    profile,
    policy,
    overrides: buildEntryPolicyOverrides({
      mode: null,
      flagOn: (f) => f === 'age-max-months',
      resolvedLines: {ageMaxMonths: 36},
      policyBase: policy,
    }),
    aiResult: {ok: true, value: {gates: {ageMaxMonths: {mode: 'soft', value: 60}}}},
  });
  assert.equal(explicit36.policy.ageMaxMonths, 36);
  assert.equal(explicit36.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.ok(explicit36.entryPolicy.rejected.some((x) => x.key === 'ageMaxMonths'));

  const explicitOff = resolveEntryPolicy({
    profile,
    policy,
    overrides: {ageMaxMonths: {value: null}},
  });
  assert.equal(explicitOff.policy.ageMaxMonths, null);
  assert.equal(explicitOff.policy.entryGateModes.ageMaxMonths, 'soft');
});

test('真实品级闸 gateProduct 复核 12-23 中午的 3 个候选：B07(89月)、B0BVV(46月) 超 2 年直接淘汰；B0GY(8月) 卡在月销<100', async () => {
  const {profile, policy: base} = currentSeller();
  const {policy} = resolveEntryPolicy({profile, policy: base});
  const lines = {
    reviewMax: policy.reviewMax,
    salesMin: policy.salesMin,
    salesMax: policy.salesMax,
    priceMin: policy.priceMin,
    priceMax: policy.priceMax,
    ageMaxMonths: policy.ageMaxMonths, // 24
    ratingMin: policy.ratingMin,
    now: NOW,
  };
  // 取 12-23 真实 run 落盘的三候选字段（onlineDate/price/sales 来自当时 variation_sales_trend / listing_row）
  const cases = [
    {
      asin: 'B07TKCK8X8',
      onlineDate: '2019-07-12',
      price: 35.95,
      sales: 106,
      reviews: 261,
      star: 4.7,
      expectPass: false,
      expectAgeDrop: true,
    },
    {
      asin: 'B0GY4FRWT1',
      onlineDate: '2026-04-24',
      price: 25.99,
      sales: 50,
      reviews: 21,
      star: 4.4,
      expectPass: false,
      expectAgeDrop: false,
    },
    {
      asin: 'B0BVVF8V6F',
      onlineDate: '2023-02-19',
      price: 38.99,
      sales: 166.7,
      reviews: 70,
      star: 4.6,
      expectPass: false,
      expectAgeDrop: true,
    },
  ];
  for (const c of cases) {
    const g = gateProduct({...c, brand: 'Generic', title: 'Hand tool'}, lines);
    assert.equal(g.pass, c.expectPass, `${c.asin} 按新硬门不得通过`);
    assert.equal(
      g.why.some((w) => w.includes('上架') && w.includes('> 24')),
      c.expectAgeDrop,
      `${c.asin} 超龄淘汰原因核对：${g.why.join('；')}`,
    );
  }
  // 月销 50 的 B0GY 还同时卡月销 <100
  const gy = cases[1];
  const gGy = gateProduct({...gy, brand: 'Generic', title: 'Organizer'}, lines);
  assert.ok(gGy.why.some((w) => /月销 50 < 100/.test(w)));

  // 24 个月边界（刚好 24.0 个月过，>24.5 个月四舍五入到 25 淘汰）
  const at24 = new Date(NOW.getTime() - 24 * 30.44 * 864e5).toISOString().slice(0, 10);
  const at25 = new Date(NOW.getTime() - 25 * 30.44 * 864e5).toISOString().slice(0, 10);
  const g24 = gateProduct(
    {onlineDate: at24, price: 30, sales: 150, reviews: 50, star: 4.5, brand: 'Generic', title: 'Storage box'},
    lines,
  );
  const g25 = gateProduct(
    {onlineDate: at25, price: 30, sales: 150, reviews: 50, star: 4.5, brand: 'Generic', title: 'Storage box'},
    lines,
  );
  assert.equal(g24.pass, true, `刚好 24 个月不能误杀：${g24.why.join('；')}`);
  assert.equal(g25.pass, false, '25 个月必须硬淘汰');

  // 入口主循环源码接线：ageHard 取自 entryGateModes，传给 gateProduct
  const entrySrc = readFileSync(new URL('../programs/blueocean/run-entry-helpers.mjs', import.meta.url), 'utf8');
  assert.match(entrySrc, /ageHard = gateModes\.ageMaxMonths !== 'soft'/);
  assert.match(entrySrc, /ageMaxMonths: ageHard \? P_AGE_MAX_MONTHS : null/);
});

test('提示词、HELP_TEXT、数据字典与使用文档同步为「上架默认 ≤24 个月硬筛」，不再残留「默认不限」误导', () => {
  const prompt = TASKS['entry-policy']
    .build({profile: {}, gates: []})
    .map((m) => m.content)
    .join('\n');
  assert.match(prompt, /ageMaxMonths is ALWAYS mode "hard"/);
  assert.match(prompt, /value":24/);
  assert.doesNotMatch(prompt, /omit ageMaxMonths when its baseline value is null/);

  assert.match(HELP_TEXT, /--age-max-months=24/);
  assert.doesNotMatch(HELP_TEXT, /--age-max-months（默认不限/);

  assert.deepEqual(metricSpec('ageMonths').usedIn, {gate: true, rank: true, report: true});
  const dictMd = readFileSync(new URL('../../docs/蓝海数据字典.md', import.meta.url), 'utf8');
  assert.match(dictMd, /默认硬门 ≤24 个月/);

  const doc = readFileSync(new URL('../../docs/蓝海选品.md', import.meta.url), 'utf8');
  assert.doesNotMatch(doc, /上架月数默认不限/);
  assert.doesNotMatch(doc, /上架不限（不硬淘汰/);
  assert.match(doc, /上架 ≤24 个月/);

  // profileCapabilityCeilings 对新手与老手都锁在 24（不再按经验/资金放到 30/36/48）
  assert.equal(profileCapabilityCeilings(currentSeller().profile).ageMaxMonths, 24);
});
