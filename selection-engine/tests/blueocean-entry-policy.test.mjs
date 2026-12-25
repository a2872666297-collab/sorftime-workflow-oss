// blueocean-entry-policy.test.mjs — 画像驱动的入口门槛策略（2026-12-19，离线，0 积分）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {
  buildEntryPolicyBaseline,
  buildEntryPolicyInput,
  profileCapabilityCeilings,
  resolveEntryPolicy,
  runEntryPolicyAgent,
  entrySoftGateHits,
  softGatePenalty,
  compareSoftGateHits,
  entryPolicyLines,
  entryPolicyTable,
} from '../programs/blueocean/entry-policy.mjs';
import {buildProfileFull} from '../programs/blueocean/profile-parse.mjs';
import {TASKS, runTask} from '../local/tasks.mjs';
import {buildEntryPolicyOverrides} from '../programs/blueocean/run-config-core.mjs';

const current = () => buildProfileFull({description: '个人卖家，10万元资金，没有供应链，不能做认证，毛利20%以上'});
const improved = () =>
  buildProfileFull({
    description: '团队，30万预算，有工厂，能改款，能做认证，毛利20%以上',
    capabilities: {supplyChain: true, design: true, content: false, certification: true},
    budget: {firstOrderCny: 300000},
    experience: 'pro',
    constraints: {maxVariationCount: 3, maxWeightKg: 2},
  });

test('当前画像（10万/无供应链/无设计/不能认证/新手）：默认线 上架 ≤24 个月硬门 / 6 变体 / 认证硬 / 25–60 / 月销 ≥100 不设上限', () => {
  const {profile, policy} = current();
  const baseline = buildEntryPolicyBaseline(profile, policy);
  const byKey = Object.fromEntries(baseline.gates.map((g) => [g.key, g]));
  assert.equal(byKey.ageMaxMonths.mode, 'hard');
  assert.equal(byKey.ageMaxMonths.value, 24);
  assert.equal(byKey.ageMaxMonths.ceiling, 24);
  assert.equal(byKey.ageMaxMonths.unlockable, false);
  assert.equal(byKey.maxVariationCount.value, 6);
  assert.equal(byKey.maxVariationCount.ceiling, 6);
  assert.equal(byKey.certification.mode, 'hard');
  assert.equal(byKey.certification.value, true);
  assert.deepEqual(byKey.priceBand.value, {min: 25, max: 60});
  assert.deepEqual(byKey.priceBand.ceiling, {min: 25, max: 60});
  assert.deepEqual(
    byKey.salesBand.value,
    {min: 100, max: null},
    '2026-12-23：月销 ≥100，>3000 不再自动淘汰（不设上限）',
  );
  assert.ok(
    baseline.gates.every((g) => g.mode === 'hard'),
    '默认五条底线全为硬门（上架 24 个月已恢复硬筛）',
  );
  // 纯函数：不传 aiResult 就走固定规则回退，policy 原值不变 + 加上 entryGateModes
  const resolved = resolveEntryPolicy({profile, policy});
  assert.equal(resolved.entryPolicy.source, 'fallback');
  assert.equal(resolved.policy.entryGateModes.certification, 'hard');
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.equal(resolved.policy.maxVariationCount, 6);
  assert.equal(resolved.policy.dropCertRequired, true);
  assert.equal(resolved.policy.priceMax, 60);
  assert.match(
    entryPolicyLines({entryPolicy: resolved.entryPolicy, policy: resolved.policy}).join('\n'),
    /固定规则回退/,
  );
});

test('agent 想给当前画像放宽（上架36/变体10/认证软/售价45/月销6000）：五条全部驳回，底线不动', () => {
  const {profile, policy} = current();
  const resolved = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {
      ok: true,
      model: 'stub-model',
      value: {
        summary: '想放宽',
        gates: {
          ageMaxMonths: {mode: 'soft', value: 36, reason: '放宽上架'},
          maxVariationCount: {mode: 'hard', value: 10, reason: '多备货'},
          certification: {mode: 'soft', reason: '认证不淘汰'},
          priceBand: {mode: 'hard', value: {min: 15, max: 45}, reason: '抬高售价'},
          salesBand: {mode: 'soft', value: {min: 100, max: 6000}, reason: '放大销量'},
        },
      },
    },
  });
  assert.equal(resolved.entryPolicy.source, 'agent');
  assert.equal(resolved.entryPolicy.model, 'stub-model');
  assert.equal(resolved.entryPolicy.adjustments.length, 0);
  assert.equal(resolved.entryPolicy.rejected.length, 5);
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.equal(resolved.policy.maxVariationCount, 6);
  assert.equal(resolved.policy.dropCertRequired, true);
  assert.equal(resolved.policy.priceMax, 60);
  assert.equal(resolved.policy.salesMax, null);
  assert.ok(resolved.entryPolicy.gates.every((g) => g.mode === 'hard'));
});

test('画像提升后自动解锁：能力上限放宽，agent 可在上限内改硬门槛/软门槛与阈值', () => {
  const {profile, policy} = improved();
  const ceilings = profileCapabilityCeilings(profile, policy);
  assert.equal(ceilings.ageMaxMonths, 24, '上架 24 个月硬线是卖家定死线，画像提升也不解锁放宽上限');
  assert.equal(ceilings.maxVariationCount, 20, '有工厂+能改款：变体上限到 20');
  assert.equal(ceilings.certification, true);
  assert.equal(ceilings.priceBand.max, 80, '能改款→60，老手+30万再+20');
  assert.deepEqual(ceilings.salesBand, {min: 50, max: null}, '有供应链/老手：下限可到 50；不设上限');

  const baseline = buildEntryPolicyBaseline(profile, policy);
  const byKey = Object.fromEntries(baseline.gates.map((g) => [g.key, g]));
  assert.equal(byKey.ageMaxMonths.unlockable, false);
  assert.equal(byKey.maxVariationCount.unlockable, true);
  assert.equal(byKey.certification.unlockable, true);
  assert.equal(byKey.priceBand.unlockable, true);
  assert.equal(byKey.salesBand.unlockable, true);

  const resolved = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {
      ok: true,
      model: 'stub-model',
      value: {
        summary: '团队+工厂+认证+老手，按能力放宽',
        gates: {
          maxVariationCount: {mode: 'hard', value: 10, reason: '有工厂能备变体'},
          certification: {mode: 'soft', reason: '能做认证'},
          priceBand: {mode: 'hard', value: {min: 25, max: 80}, reason: '能改款抬价'},
          salesBand: {mode: 'soft', value: {min: 50, max: 6000}, reason: '工厂能接量'},
        },
      },
    },
  });
  assert.equal(resolved.entryPolicy.rejected.length, 0);
  assert.equal(resolved.entryPolicy.adjustments.length, 4);
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.maxVariationCount, 10);
  assert.equal(resolved.policy.dropCertRequired, false);
  assert.equal(resolved.policy.priceMax, 80);
  assert.equal(resolved.policy.salesMin, 50);
  assert.equal(resolved.policy.salesMax, 6000);
  assert.equal(
    resolved.policy.entryGateModes.ageMaxMonths,
    'hard',
    '即便老手画像，agent 未提议改上架时也必须保持 24 个月硬门',
  );
  assert.equal(resolved.policy.entryGateModes.salesBand, 'soft');
  assert.equal(resolved.policy.entryGateModes.maxVariationCount, 'hard');
  const text = entryPolicyLines({entryPolicy: resolved.entryPolicy, policy: resolved.policy}).join('\n');
  assert.match(text, /软门槛/);
  assert.match(text, /本地\/云端策略 agent（stub-model）/);
});

test('能力上限内也不能无理由放：无供应链/设计/资金时变体不能超 6，上架硬门不能放宽超过 24', () => {
  const {profile} = current();
  const p = {...profile, capabilities: {...profile.capabilities}, budget: {firstOrderCny: 100000}};
  const policy = {...buildProfileFull({description: '个人卖家，10万元资金，没有供应链，不能做认证'}).policy};
  const r = resolveEntryPolicy({
    profile: p,
    policy,
    aiResult: {
      ok: true,
      value: {
        gates: {
          maxVariationCount: {mode: 'hard', value: 9, reason: '试试'},
          ageMaxMonths: {mode: 'hard', value: 30, reason: '试试'},
          certification: {mode: 'soft', reason: '试试'},
        },
      },
    },
  });
  assert.equal(r.entryPolicy.rejected.length, 3);
  assert.equal(r.policy.maxVariationCount, 6);
  assert.equal(r.policy.ageMaxMonths, 24);
  assert.equal(r.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.equal(r.policy.dropCertRequired, true);
  // 收紧方向是允许的：当前画像可以把上限改得更严
  const tighter = resolveEntryPolicy({
    profile: p,
    policy,
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 1, reason: '只做单规格'}}}},
  });
  assert.equal(tighter.entryPolicy.rejected.length, 0);
  assert.equal(tighter.policy.maxVariationCount, 1);
});

test('模型失败/抛错自动回退固定底线，不拖垮流程', async () => {
  const {profile, policy} = current();
  const failed = await runEntryPolicyAgent({
    profile,
    policy,
    runTask: async () => ({ok: false, errors: ['离线模式：没有调用本地模型']}),
  });
  assert.equal(failed.entryPolicy.source, 'fallback');
  assert.match(failed.entryPolicy.summary, /入口策略任务没跑成/);
  assert.equal(failed.policy.ageMaxMonths, 24);
  const thrown = await runEntryPolicyAgent({
    profile,
    policy,
    runTask: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(thrown.entryPolicy.source, 'fallback');
  assert.equal(thrown.policy.maxVariationCount, 6);
  const ok = await runEntryPolicyAgent({
    profile,
    policy,
    runTask: async () => ({
      ok: true,
      model: 'm',
      value: {summary: '收紧变体', gates: {maxVariationCount: {mode: 'hard', value: 5, reason: '收紧'}}},
    }),
  });
  assert.equal(ok.entryPolicy.source, 'agent');
  assert.equal(ok.entryPolicy.adjustments.length, 1);
});

test('软门槛只打标签：超出软门槛只给提醒文字，不淘汰；硬门槛没有提醒', () => {
  const policy = {
    priceMin: 15,
    priceMax: 40,
    ageMaxMonths: 24,
    maxVariationCount: 3,
    salesMin: 100,
    salesMax: 3000,
    entryGateModes: {
      ageMaxMonths: 'soft',
      maxVariationCount: 'hard',
      priceBand: 'hard',
      salesBand: 'soft',
      certification: 'soft',
    },
  };
  const hits = entrySoftGateHits(
    {price: 25, ageMonths: 30, variationCount: 5, sales: 5000, certification: {hard: ['CPC']}},
    policy,
  );
  assert.ok(hits.some((h) => /上架 30 个月 > 24/.test(h)));
  assert.ok(hits.some((h) => /月销 5000 不在/.test(h)));
  assert.ok(hits.some((h) => /需要认证/.test(h)));
  assert.equal(
    hits.some((h) => /变体/.test(h)),
    false,
    '硬门槛不在这里打标签',
  );
  assert.deepEqual(
    entrySoftGateHits({price: 25, ageMonths: 10, variationCount: 1, sales: 500}, {entryGateModes: {}}),
    [],
  );
});

test('上架软门槛纯函数仍支持显式 max=null；默认硬门基线下 agent 缺 value 改硬门提议被驳回并保持 24', () => {
  const policy = {ageMaxMonths: null, entryGateModes: {ageMaxMonths: 'soft'}};
  assert.deepEqual(entrySoftGateHits({ageMonths: 240}, policy), []);
  assert.deepEqual(entrySoftGateHits({ageMonths: null}, policy), []);
  const limited = {ageMaxMonths: 36, entryGateModes: {ageMaxMonths: 'soft'}};
  assert.ok(entrySoftGateHits({ageMonths: 48}, limited).some((h) => /上架 48 个月 > 36/.test(h)));
  assert.ok(entrySoftGateHits({ageMonths: null}, limited).some((h) => /上架月数缺失/.test(h)));
  // 直接调 resolve 的边界：基线不限（null）时，提议 {mode:'hard'} 不带数字也不能变成“硬门槛 + 阈值 null”
  const {profile, policy: basePolicy} = current();
  const badHard = resolveEntryPolicy({
    profile,
    policy: basePolicy,
    aiResult: {ok: true, value: {gates: {ageMaxMonths: {mode: 'hard', reason: '想改回硬门槛'}}}},
  });
  assert.equal(badHard.entryPolicy.rejected.length, 1);
  assert.equal(badHard.policy.ageMaxMonths, 24);
  assert.equal(badHard.policy.entryGateModes.ageMaxMonths, 'hard');
});

test('不传 policy：底线/校验按画像现算（上架 ≤24 硬门 / 6 / 25–60 / 月销 ≥100 不设上限），不落回旧默认线', () => {
  const {profile} = buildProfileFull({});
  const baseline = buildEntryPolicyBaseline(profile);
  const byKey = Object.fromEntries(baseline.gates.map((g) => [g.key, g]));
  assert.equal(byKey.ageMaxMonths.mode, 'hard');
  assert.equal(byKey.ageMaxMonths.value, 24);
  assert.equal(byKey.maxVariationCount.value, 6);
  assert.deepEqual(byKey.priceBand.value, {min: 25, max: 60});
  assert.deepEqual(byKey.salesBand.value, {min: 100, max: null});
  const resolved = resolveEntryPolicy({profile});
  assert.equal(resolved.policy.ageMaxMonths, 24);
  assert.equal(resolved.policy.maxVariationCount, 6);
  assert.equal(resolved.policy.priceMin, 25);
  assert.equal(resolved.policy.priceMax, 60);
  assert.equal(resolved.policy.salesMin, 100);
  assert.equal(resolved.policy.reviewMax, 1000);
  assert.equal(resolved.policy.minMarginPct, 20);
  // 部分 constraints/capabilities 也要和默认值浅合并，不能把没给的变体上限丢了变成不限
  const partial = buildEntryPolicyBaseline({constraints: {maxWeightKg: 2}});
  const partialByKey = Object.fromEntries(partial.gates.map((g) => [g.key, g]));
  assert.equal(partialByKey.maxVariationCount.mode, 'hard');
  assert.equal(partialByKey.maxVariationCount.value, 6);
  assert.equal(partialByKey.ageMaxMonths.mode, 'hard');
  assert.equal(partialByKey.ageMaxMonths.value, 24);
  assert.deepEqual(partialByKey.priceBand.value, {min: 25, max: 60});
  assert.deepEqual(partialByKey.salesBand.value, {min: 100, max: null});
  assert.equal(partialByKey.certification.value, true);
});

test('校验器丢弃的不合规提议也计入 rejected 返回，不静默消失', () => {
  const {profile, policy} = current();
  const r = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {
      ok: true,
      model: 'stub',
      value: {gates: {maxVariationCount: {mode: 'hard', value: 5, reason: '收紧'}}},
      dropped: [{key: 'ageMaxMonths', reason: 'ageMaxMonths 的 value 必须是数字'}],
    },
  });
  assert.equal(r.entryPolicy.rejected.length, 1);
  assert.equal(r.entryPolicy.rejected[0].key, 'ageMaxMonths');
  assert.match(r.entryPolicy.rejected[0].reason, /必须是数字/);
  assert.equal(r.policy.maxVariationCount, 5);
});

test('entry-policy 任务已登记：形状校验只认合法门槛，空输出报错', async () => {
  const task = TASKS['entry-policy'];
  assert.ok(task, 'entry-policy 任务必须登记');
  const {profile, policy} = current();
  const baseline = buildEntryPolicyBaseline(profile, policy);
  const input = buildEntryPolicyInput(profile, baseline);
  assert.equal(input.gates.length, 5);
  assert.ok(input.gates.some((g) => g.key === 'maxVariationCount' && g.ceiling === 6 && g.unlockable === false));
  const messages = task.build(input);
  assert.match(messages[0].content, /entry-policy gates/);
  assert.match(messages[0].content, /unlockable is false/);
  const ok = task.validate({
    summary: '保持',
    gates: {
      ageMaxMonths: {mode: 'hard', value: 24, reason: '当前画像'},
      priceBand: {mode: 'hard', value: {min: 15, max: 40}, reason: '售价带'},
      certification: {mode: 'hard', reason: '不能认证'},
    },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.gates.priceBand.value, {min: 15, max: 40});
  assert.equal(ok.value.gates.certification.mode, 'hard');
  assert.equal(task.validate({gates: {}}).ok, false);
  assert.equal(task.validate({gates: {ageMaxMonths: {mode: 'weird', value: 24}}}).ok, false);
  assert.equal(task.validate({gates: {priceBand: {value: {min: 'x', max: 40}}}}).ok, false);
  assert.equal(typeof runTask, 'function');
});

test('接线：配置阶段先跑画像策略 agent，报告写出策略表', () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const core = read('../programs/blueocean/run-config-core.mjs');
  assert.match(core, /runEntryPolicyAgent\(/);
  assert.match(core, /runTask: \(name, input, opts\) => runPolicyTask\(name, input, opts\)/);
  assert.match(core, /POLICY = resolved\.policy/);
  assert.match(core, /ENTRY_POLICY = resolved\.entryPolicy/);
  const report = read('../programs/blueocean/run-report-intro.mjs');
  assert.match(report, /entryPolicyLines\(\{entryPolicy: ENTRY_POLICY/);
});

test('阻断回归：变体提议缺 value / 空串 / 非法值不能默认成不限变体；显式 null 超上限也驳回', async () => {
  const currentP = current();
  for (const proposal of [
    {mode: 'hard'},
    {mode: 'soft'},
    {value: ''},
    {value: 'null'},
    {value: 'abc'},
    {value: null},
  ]) {
    const r = resolveEntryPolicy({
      profile: currentP.profile,
      policy: currentP.policy,
      aiResult: {ok: true, value: {gates: {maxVariationCount: proposal}}},
    });
    assert.equal(r.policy.maxVariationCount, 6, `current profile proposal ${JSON.stringify(proposal)} 不能改上限`);
    assert.equal(r.policy.entryGateModes.maxVariationCount, 'hard');
    assert.equal(r.entryPolicy.rejected.length, 1);
  }
  // 画像提升 + 20 个上限：缺 value 同样驳回；显式 25 超上限驳回
  const up = improved();
  for (const proposal of [{mode: 'soft'}, {mode: 'hard'}, {value: null}, {value: 25}, {value: ''}]) {
    const r = resolveEntryPolicy({
      profile: up.profile,
      policy: up.policy,
      aiResult: {ok: true, value: {gates: {maxVariationCount: proposal}}},
    });
    assert.equal(r.policy.maxVariationCount, 3, `improved profile proposal ${JSON.stringify(proposal)} 保持底线`);
    assert.equal(r.entryPolicy.rejected.length, 1);
  }
  // 任务校验器也不再放过缺 value 的变体条目
  const task = TASKS['entry-policy'];
  for (const g of [{mode: 'hard'}, {mode: 'soft'}, {value: ''}, {value: 'abc'}]) {
    const out = task.validate({gates: {maxVariationCount: g}});
    assert.equal(out.ok, false, `validator 应丢弃缺/非法 value：${JSON.stringify(g)}`);
  }
  const okNull = task.validate({gates: {maxVariationCount: {mode: 'soft', value: null, reason: '卖家说不限'}}});
  assert.equal(okNull.ok, true);
});

test('阻断回归：更严的变体基线（0/1/2）不会被无能力上限抬回 3；有设计/供应链能力才放', () => {
  for (const base of [0, 1, 2]) {
    const {profile, policy} = buildProfileFull({
      description: '个人卖家，10万元资金，没有供应链，不能做认证，毛利20%以上',
      constraints: {maxVariationCount: base},
    });
    assert.equal(policy.maxVariationCount, base);
    const baseline = buildEntryPolicyBaseline(profile, policy);
    const vg = baseline.gates.find((g) => g.key === 'maxVariationCount');
    assert.equal(vg.ceiling, base, `无能力时 ceiling 应等于基线 ${base}`);
    assert.equal(vg.unlockable, false);
    const r = resolveEntryPolicy({
      profile,
      policy,
      aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 3, reason: '想抬到3'}}}},
    });
    assert.equal(r.entryPolicy.rejected.length, 1);
    assert.equal(r.policy.maxVariationCount, base);
  }
  const design = buildProfileFull({
    description: '个人卖家，10万元资金，能改款，不能做认证，毛利20%以上',
    capabilities: {design: true},
    constraints: {maxVariationCount: 1},
  });
  const designBaseline = buildEntryPolicyBaseline(design.profile, design.policy);
  const dg = designBaseline.gates.find((g) => g.key === 'maxVariationCount');
  assert.equal(dg.ceiling, 6, '有设计能力才可把 1 抬到 6');
  assert.equal(dg.unlockable, true);
});

test('显式参数/打法覆盖的门槛强制硬门槛且用实际显式值；agent 提议被驳回；报告注明显式覆盖', () => {
  const up = improved();
  const overrides = {
    ageMaxMonths: {value: 18},
    maxVariationCount: {value: 2},
    priceBand: {value: {min: 15, max: 50}},
    salesBand: {value: {min: 100, max: 4000}},
  };
  const r = resolveEntryPolicy({
    profile: up.profile,
    policy: up.policy,
    overrides,
    aiResult: {
      ok: true,
      value: {
        summary: '想放宽显式门槛',
        gates: {
          ageMaxMonths: {mode: 'soft', value: 36, reason: '放宽'},
          maxVariationCount: {mode: 'hard', value: 10, reason: '放宽'},
          priceBand: {mode: 'soft', value: {min: 15, max: 80}, reason: '放宽'},
          salesBand: {mode: 'soft', value: {min: 50, max: 6000}, reason: '放宽'},
        },
      },
    },
  });
  assert.equal(r.entryPolicy.rejected.length, 4);
  assert.equal(r.entryPolicy.adjustments.length, 0);
  assert.equal(r.policy.ageMaxMonths, 18);
  assert.equal(r.policy.maxVariationCount, 2);
  assert.equal(r.policy.priceMin, 15);
  assert.equal(r.policy.priceMax, 50);
  assert.equal(r.policy.salesMin, 100);
  assert.equal(r.policy.salesMax, 4000);
  assert.equal(r.policy.entryGateModes.ageMaxMonths, 'hard');
  assert.equal(r.policy.entryGateModes.priceBand, 'hard');
  assert.equal(r.policy.entryGateModes.salesBand, 'hard');
  assert.equal(r.policy.entryGateModes.maxVariationCount, 'hard');
  assert.equal(r.entryPolicy.gates.filter((g) => g.overridden).length, 4);
  assert.equal(r.entryPolicy.gates.find((g) => g.key === 'ageMaxMonths').value, 18);
  assert.ok(r.entryPolicy.gates.every((g) => g.reason.includes('显式覆盖') || g.key === 'certification'));
  const text = entryPolicyLines({entryPolicy: r.entryPolicy, policy: r.policy}).join('\n');
  assert.match(text, /显式覆盖/);
  assert.match(text, /\| 上架月数 \| 硬门槛（不达线就淘汰） \| 18/);
  const core = readFileSync(
    fileURLToPath(new URL('../programs/blueocean/run-config-core.mjs', import.meta.url)),
    'utf8',
  );
  assert.match(core, /buildEntryPolicyOverrides\(/);
  assert.match(core, /resolvedLines: RESOLVED\.lines/);
  assert.match(core, /overrides: ENTRY_OVERRIDES/);
});

test('显式覆盖的取值与 P_* 公式一致：MODE 四档/手点参数取 RESOLVED，其余取画像底线', async () => {
  const base = {ageMaxMonths: 24, priceMin: 15, priceMax: 40, salesMin: 100, salesMax: 3000, maxVariationCount: 3};
  const resolved = {ageMaxMonths: 36, priceMin: 30, priceMax: 120, salesMin: 300, salesMax: 10000};
  const modeOv = buildEntryPolicyOverrides({
    mode: '精品',
    flagOn: () => false,
    resolvedLines: resolved,
    policyBase: base,
  });
  assert.deepEqual(modeOv, {
    ageMaxMonths: {value: 36},
    priceBand: {value: {min: 30, max: 120}},
    salesBand: {value: {min: 300, max: 10000}},
  });
  const flags = new Set(['age-max-months', 'price-max', 'sales-min', 'max-variations']);
  const flagOv = buildEntryPolicyOverrides({
    mode: null,
    flagOn: (f) => flags.has(f),
    resolvedLines: {ageMaxMonths: 18, priceMax: 50, salesMin: 300, priceMin: 99, salesMax: 999},
    policyBase: base,
  });
  assert.deepEqual(flagOv, {
    ageMaxMonths: {value: 18},
    priceBand: {value: {min: 15, max: 50}},
    salesBand: {value: {min: 300, max: 3000}},
    maxVariationCount: {value: 3},
  });
  // 四档打法：每档的覆盖值都要等于 RESOLVED.lines（与实际 P_* 同源）
  const {PLAYBOOK_MODES, resolveLines} = await import('../programs/blueocean/playbooks.mjs');
  for (const mode of PLAYBOOK_MODES) {
    const modeLines = resolveLines({mode});
    const ov = buildEntryPolicyOverrides({
      mode,
      flagOn: () => false,
      resolvedLines: modeLines.lines,
      policyBase: base,
    });
    assert.equal(ov.ageMaxMonths.value, modeLines.lines.ageMaxMonths, `${mode} 上架`);
    assert.deepEqual(
      ov.priceBand.value,
      {min: modeLines.lines.priceMin, max: modeLines.lines.priceMax},
      `${mode} 售价`,
    );
    assert.deepEqual(
      ov.salesBand.value,
      {min: modeLines.lines.salesMin, max: modeLines.lines.salesMax},
      `${mode} 月销`,
    );
  }
  // 把覆盖值套进 resolve：策略表必须是实际生效值，不是画像底线
  const up = improved();
  const applied = resolveEntryPolicy({
    profile: up.profile,
    policy: up.policy,
    overrides: {
      ageMaxMonths: {value: 36},
      priceBand: {value: {min: 30, max: 120}},
      salesBand: {value: {min: 300, max: 10000}},
    },
    aiResult: {ok: true, value: {gates: {}}},
  });
  assert.equal(applied.policy.ageMaxMonths, 36);
  assert.deepEqual(applied.policy.priceMin ? {min: applied.policy.priceMin, max: applied.policy.priceMax} : null, {
    min: 30,
    max: 120,
  });
  assert.equal(applied.entryPolicy.gates.find((g) => g.key === 'ageMaxMonths').value, 36);
  assert.equal(applied.entryPolicy.gates.find((g) => g.key === 'priceBand').value.max, 120);
  // 2026-12-19 三评补：覆盖后 ceiling/reason 不能再写画像基线造成 36（上限 24）矛盾
  const appliedText = entryPolicyLines({entryPolicy: applied.entryPolicy, policy: applied.policy}).join('\n');
  assert.doesNotMatch(appliedText, /36（上限 24）/);
  assert.doesNotMatch(appliedText, /30–120（上限 15–80）/);
  const ageGate = applied.entryPolicy.gates.find((g) => g.key === 'ageMaxMonths');
  assert.equal(ageGate.ceiling, 36);
  assert.equal(ageGate.profileCeiling, 24, '画像能力上限是 24（定死硬线），不跟显式值 36 混');
  assert.match(ageGate.reason, /显式覆盖：上架月数.*取 36/);
  assert.match(ageGate.reason, /画像基线 24/);
  assert.doesNotMatch(ageGate.reason, /不再放宽/);
  const priceGate = applied.entryPolicy.gates.find((g) => g.key === 'priceBand');
  assert.deepEqual(priceGate.ceiling, {min: 30, max: 120});
  assert.match(priceGate.reason, /取 30–120/);
  const appliedTable = entryPolicyTable(applied.entryPolicy);
  assert.ok(appliedTable.rows.some((row) => row[0] === '上架月数' && row[2] === '36' && /取 36/.test(row[3])));
  assert.ok(!appliedTable.rows.some((row) => /不再放宽/.test(row[3])));
  // 显式不限变体：覆盖为 null 时保持“不限/不计”，不伪装成硬门槛
  const nullVar = resolveEntryPolicy({
    profile: up.profile,
    policy: {...up.policy, maxVariationCount: null},
    overrides: {maxVariationCount: {value: null}},
    aiResult: {ok: true, value: {gates: {maxVariationCount: {mode: 'hard', value: 5, reason: '想收窄'}}}},
  });
  assert.equal(nullVar.policy.maxVariationCount, null);
  assert.equal(nullVar.policy.entryGateModes.maxVariationCount, 'soft');
  assert.equal(nullVar.entryPolicy.rejected.length, 1);
  const vg = nullVar.entryPolicy.gates.find((g) => g.key === 'maxVariationCount');
  assert.equal(vg.mode, 'soft');
  assert.equal(vg.value, null);
  assert.match(vg.reason, /显式覆盖：.*不限/);
  const text = entryPolicyLines({entryPolicy: nullVar.entryPolicy, policy: nullVar.policy}).join('\n');
  assert.match(text, /不限（不淘汰）/);
  assert.doesNotMatch(text, /\| 变体数 \| 硬门槛/);
});

test('严格数字：数组/布尔/空白/对象不能被 Number() 成 0；校验器丢弃、resolve 不改变底线', async () => {
  const task = TASKS['entry-policy'];
  for (const bad of [[], false, '   ', [24], {}, 'abc']) {
    const out = task.validate({gates: {ageMaxMonths: {mode: 'hard', value: bad}}});
    assert.equal(out.ok, false, `age value ${JSON.stringify(bad)} 应被丢弃`);
    const out2 = task.validate({gates: {maxVariationCount: {mode: 'hard', value: bad}}});
    assert.equal(out2.ok, false, `variation value ${JSON.stringify(bad)} 应被丢弃`);
  }
  const {profile, policy} = current();
  for (const bad of [[], false, '   ', '[24]', {}]) {
    const r = resolveEntryPolicy({
      profile,
      policy,
      aiResult: {
        ok: true,
        value: {gates: {ageMaxMonths: {mode: 'hard', value: bad}, maxVariationCount: {mode: 'hard', value: bad}}},
      },
    });
    assert.equal(r.policy.ageMaxMonths, 24, `age ${JSON.stringify(bad)} 保持底线 24`);
    assert.equal(r.policy.maxVariationCount, 6, `variation ${JSON.stringify(bad)} 保持底线`);
    assert.equal(r.entryPolicy.rejected.length, 2);
  }
  for (const bad of [[], false, '   ', [15], {}]) {
    const r = resolveEntryPolicy({
      profile,
      policy,
      aiResult: {
        ok: true,
        value: {
          gates: {
            priceBand: {mode: 'hard', value: {min: bad, max: bad}},
            salesBand: {mode: 'hard', value: {min: bad, max: bad}},
          },
        },
      },
    });
    assert.equal(r.policy.priceMin, policy.priceMin);
    assert.equal(r.policy.priceMax, policy.priceMax);
    assert.equal(r.policy.salesMin, policy.salesMin);
    assert.equal(r.policy.salesMax, policy.salesMax);
    assert.equal(r.entryPolicy.rejected.length, 2);
  }
});

test('只有设计能力的画像：售价带上限 60、可设软门槛但不能借设计超过上限；理由不再说无设计', () => {
  const {profile, policy} = buildProfileFull({
    description: '个人卖家，10万元资金，能改款，不能做认证，毛利20%以上',
    capabilities: {design: true},
  });
  assert.equal(policy.priceMax, 60);
  const baseline = buildEntryPolicyBaseline(profile, policy);
  const pg = baseline.gates.find((g) => g.key === 'priceBand');
  assert.equal(pg.unlockable, true);
  assert.equal(pg.reason.includes('无设计'), false);
  assert.match(pg.reason, /能改款/);
  const softOk = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {
      ok: true,
      value: {gates: {priceBand: {mode: 'soft', value: {min: 25, max: 60}, reason: '设计款可接受高价位'}}},
    },
  });
  assert.equal(softOk.entryPolicy.rejected.length, 0);
  assert.equal(softOk.policy.entryGateModes.priceBand, 'soft');
  const over = resolveEntryPolicy({
    profile,
    policy,
    aiResult: {ok: true, value: {gates: {priceBand: {mode: 'hard', value: {min: 15, max: 70}, reason: '抬高'}}}},
  });
  assert.equal(over.entryPolicy.rejected.length, 1);
  assert.equal(over.policy.priceMax, 60);
});

test('软门槛缺数据要标待核，不能静默当满足；软门槛排序比较器确定性降权', () => {
  const policy = {
    priceMin: 15,
    priceMax: 40,
    ageMaxMonths: 24,
    maxVariationCount: 3,
    salesMin: 100,
    salesMax: 3000,
    entryGateModes: {
      ageMaxMonths: 'soft',
      maxVariationCount: 'soft',
      priceBand: 'soft',
      salesBand: 'soft',
      certification: 'hard',
    },
  };
  const hits = entrySoftGateHits(
    {price: null, ageMonths: null, variationCount: null, sales: null, certification: {hard: []}},
    policy,
  );
  for (const word of ['上架月数缺失', '变体数缺失', '售价缺失', '月销缺失']) {
    assert.ok(
      hits.some((h) => h.includes(word) && h.includes('待核')),
      word,
    );
  }
  const clean = {asin: 'CLEAN', softGateHits: []};
  const soft1 = {asin: 'SOFT1', softGateHits: ['a']};
  const soft2 = {asin: 'SOFT2', softGateHits: ['a', 'b']};
  assert.equal(softGatePenalty(soft2), 2);
  assert.deepEqual(
    [soft2, clean, soft1].sort(compareSoftGateHits).map((x) => x.asin),
    ['CLEAN', 'SOFT1', 'SOFT2'],
  );
});
