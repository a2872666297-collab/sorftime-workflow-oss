// tests/chain-surfaces.test.mjs — 一条链里带辅助分析（数据面）：2026-12-08
//
// 以前 ask.json 只认 14 个环节，AGENTS.md 演示示例里的"No.80 + No.41"这种主辅组合程序串不起来，
// 只能手跑两次再自己汇总。这一层盯三件事：
//   ① ask 里写老编号的预设 / 数据面都认得出，顺序照卖家写的；
//   ② 缺词的辅助分析跳过并说明，不报"执行失败"；选品只出一个类目时自动把类目词交给它；
//   ③ 一个步骤的参数拼装对得上各自的程序。
import '../tests/_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAsk, resolveTarget, resolveSurface} from '../programs/ask.mjs';
import {planFromAsk} from '../programs/plan.mjs';
import {
  runWorkflowGraph,
  buildStepArgs,
  runnableStep,
  renderPlan,
  termOfOutput,
  makeStepRunner,
  plan,
} from '../programs/route.mjs';

const askOf = (raw) => {
  const v = validateAsk(raw);
  assert.equal(v.ok, true, v.errors.join('；'));
  return v.ask;
};

// ── ① 认得出：环节 / 老编号预设 / 数据面 ─────────────────────────────

test('老编号的选品预设和数据面都认：No.80（选品）+ No.41（趋势拐点）排成一条链', () => {
  const a = askOf({
    version: 1,
    utterance: '隐赚选品，再看下趋势',
    stages: [80, 41],
    params: {term: 'storage organizer'},
  });
  assert.deepEqual(a.flow, [
    {kind: 'preset', preset: 'selection-hidden-profit-index', num: 1},
    {kind: 'surface', num: 41, key: 'analysis-inflection'},
  ]);
  assert.deepEqual(a.stages, [1]);
  assert.equal(a.preset, 'selection-hidden-profit-index');
  assert.equal(a.surfaces.length, 1);
});

test('数据面用 key 写也认；重复写的编号只算一次', () => {
  const a = askOf({version: 1, platform: 'amazon', stages: ['analysis-inflection', 41, 80, 80], params: {term: 'x'}});
  assert.equal(a.flow.length, 2);
  assert.equal(a.flow[0].kind, 'surface');
  assert.equal(a.flow[1].kind, 'preset');
});

test('不存在的编号照样拒（99 不是环节也不是数据面）', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [99]});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /没有这个环节：99/);
});

test('编号带了预设、又另写一个不一样的 preset：拒，不许两个打法打架', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [80], preset: 'selection-white-label'});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /不要再另写 preset/);
});

test('编号带的预设和 preset 写的是同一个：通过', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [80], preset: 'selection-hidden-profit-index'});
  assert.equal(r.ok, true, r.errors.join('；'));
});

test('两个选品打法按编号各跑一步（No.49 + No.62 都是 TikTok）', () => {
  const a = askOf({version: 1, stages: [49, 62]});
  assert.deepEqual(
    a.flow.map((f) => f.kind),
    ['preset', 'preset'],
  );
  assert.deepEqual(a.presets, ['selection-tiktok-trend', 'tiktok-video-selection']);
});

test('平台没写时跟编号带的预设走：TikTok 的打法就在 TikTok 上跑', () => {
  const p = planFromAsk(askOf({version: 1, stages: [49]}));
  assert.equal(p.profile.platform, 'tiktok');
  assert.equal(p.steps[0].args.preset, 'selection-tiktok-trend');
  assert.equal(p.steps[0].args.platform, 'tiktok');
  assert.equal(p.budget.credits, 500, '积分预估照旧按调用上限 × 单价');
});

test('resolveTarget / resolveSurface：环节优先，其次是数据面，最后才是老编号别名', () => {
  const doc = {
    stages: [{num: 1, key: 'selection'}],
    dataSurfaces: [
      {num: 41, key: 'analysis-inflection', program: 'market', view: 'trend'},
      {num: 94, key: 'mercado-keyword-scan', program: 'market', view: 'mercado'},
    ],
    aliases: {
      80: {type: 'preset', stage: 1, preset: 'selection-hidden-profit-index'},
      41: {type: 'surface', key: 'analysis-inflection'},
    },
  };
  assert.equal(resolveTarget(doc, 1).kind, 'stage');
  assert.equal(resolveTarget(doc, 41).kind, 'surface');
  assert.equal(resolveTarget(doc, 'mercado-keyword-scan').surface.num, 94, '94 没有老编号别名，按数据面编号也认');
  assert.equal(resolveTarget(doc, 80).preset, 'selection-hidden-profit-index');
  assert.equal(resolveTarget(doc, 999), null);
  assert.equal(resolveSurface(doc, 'nope'), null);
  assert.equal(resolveSurface({stages: [{num: 1}]}, 41), null, '目录里没有数据面数组也不许崩');
});

// ── ② 计划：参数落到各自的步骤上，缺什么提前说 ───────────────────────

test('选品 + 趋势：两步，趋势带 --term，积分预估把辅助分析也算进去', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {term: 'storage organizer', max: 20}}),
  );
  assert.equal(p.steps.length, 2);
  assert.equal(p.steps[0].stage.program, 'select');
  assert.equal(p.steps[0].args.preset, 'selection-hidden-profit-index');
  assert.equal(p.steps[1].stage.program, 'market');
  assert.equal(p.steps[1].stage.view, 'trend');
  assert.equal(p.steps[1].stage.num, 41);
  assert.deepEqual(p.steps[1].stage.needs, ['term']);
  assert.equal(p.steps[1].args.term, 'storage organizer');
  assert.deepEqual(buildStepArgs(p.steps[1]), ['market', 'trend', '--term=storage organizer', '--max=20']);
  // params 是给整条链的：max=20 两步都带上，预估 = (20 + 20) 次 × 2 积分；趋势自己不给 max 时按数据面默认 30 算
  assert.deepEqual([p.budget.calls, p.budget.credits], [40, 80]);
  const noCap = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {term: 'storage organizer'}}),
  );
  assert.deepEqual([noCap.budget.calls, noCap.budget.credits], [280, 560], '选品默认 250 次 + 趋势默认 30 次');
  assert.equal(p.missing.length, 0);
});

test('趋势没给品类词、前面也没有选品：计划里问一个', () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [41]}));
  assert.match(p.missing.join('；'), /辅助分析「趋势拐点分析」需要一个品类词/);
  assert.match(p.questions.join('；'), /辅助分析要按词查/);
});

test('趋势没给品类词、但前面有选品：不问，跑的时候选品只出一个类目就自动用它', () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {max: 20}}));
  assert.equal(p.missing.length, 0);
  assert.ok(p.steps[1].defaults.includes('term←选品类目'));
  assert.equal(p.steps[1].args.term, undefined);
});

test('今昔对比要品类词和月份两个：缺月份就只报缺月份', () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [77], params: {term: 'coasters'}}));
  assert.match(p.missing.join('；'), /需要一个月份/);
  assert.equal(p.missing.length, 1);
});

test('单品深挖当辅助分析：没有商品就在计划里要一个；给了链接就带上', () => {
  const none = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [1, 89], params: {max: 20}}));
  assert.match(none.missing.join('；'), /单品深度分析 需要一个商品/);
  const withId = planFromAsk(
    askOf({
      version: 1,
      platform: 'amazon',
      stages: [1, 89],
      params: {max: 20},
      targets: [{kind: 'asin', id: 'B0GMFM5TYL'}],
    }),
  );
  assert.equal(withId.steps[1].args.id, 'B0GMFM5TYL');
  assert.deepEqual(buildStepArgs(withId.steps[1]), ['dive', '--id=B0GMFM5TYL', '--max=20']);
  assert.equal(withId.missing.length, 0);
});

test('数据面的参数也要过参数表：占位符照拒', () => {
  const r = validateAsk({version: 1, platform: 'amazon', stages: [41], params: {term: '<品类词>'}});
  assert.equal(r.ok, false);
  assert.match(r.errors.join('；'), /占位符/);
  const bad = validateAsk({version: 1, platform: 'amazon', stages: [41], params: {猜的参数: 1}});
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join('；'), /环节 41 不认识参数：猜的参数/);
});

test('非亚马逊平台：辅助分析这一步也带 --platform/--site，不会按亚马逊跑', () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      platform: 'shopee',
      site: 'SG',
      stages: [1, 61],
      params: {term: 'storage box', max: 20},
      preset: 'shopee-trend-selection',
    }),
  );
  assert.equal(p.steps[1].args.platform, 'shopee');
  assert.equal(p.steps[1].args.site, 'SG');
  assert.equal(p.steps[1].args.term, 'storage box');
});

test('计划渲染里，辅助分析写"数据面 No.N"，不冒充环节', () => {
  const p = planFromAsk(
    askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {term: 'storage organizer', max: 20}}),
  );
  const md = renderPlan(p);
  assert.match(md, /数据面 No\.41 趋势拐点分析/);
  assert.match(md, /环节 1 选品/);
});

// ── ③ 执行前检查与图里的交接 ─────────────────────────────────────────

test('辅助分析缺词：跳过并说明，不报"执行失败"', () => {
  const trend = {stage: {num: 41, name: '趋势拐点分析', program: 'market', view: 'trend', needs: ['term']}, args: {}};
  assert.equal(runnableStep(trend).ok, false);
  assert.match(runnableStep(trend).reason, /缺品类词/);
  assert.equal(runnableStep({...trend, args: {term: 'coasters'}}).ok, true);
  // 老计划里的数据面步骤没带 needs：按视角名补
  assert.match(
    runnableStep({
      stage: {num: 0, name: '类目体检（数据面）', program: 'market', view: 'category', blockKey: null},
      args: {node: '1'},
    }).reason,
    /缺品类词/,
  );
  assert.match(
    runnableStep({stage: {num: 0, name: '店铺体检', program: 'market', view: 'seller', blockKey: null}, args: {}})
      .reason,
    /缺卖家/,
  );
  assert.match(
    runnableStep({stage: {num: 0, name: '合规体检', program: 'market', view: 'compliance', blockKey: null}, args: {}})
      .reason,
    /缺关键词/,
  );
  assert.equal(
    runnableStep({
      stage: {num: 0, name: '合规体检', program: 'market', view: 'compliance', blockKey: null},
      args: {image: 'https://x/1.jpg'},
    }).ok,
    true,
  );
});

test('单品档案：给了图或货源词也能跑；只给关键词不够', () => {
  const dive = (args) => ({stage: {num: 0, name: '单品档案', program: 'dive', blockKey: null}, args});
  assert.equal(runnableStep(dive({keyword: 'quilted basket'})).ok, false, '深挖必须先有一个商品编号');
  assert.equal(runnableStep(dive({'source-keyword': '缝纫收纳篮'})).ok, true);
  assert.equal(runnableStep(dive({image: 'https://x/1.jpg'})).ok, true);
  assert.equal(runnableStep(dive({id: 'B0X'})).ok, true);
});

test('日报步骤拼装成 brief 前缀', () => {
  assert.deepEqual(buildStepArgs({stage: {num: 48, name: '竞对动态监控', program: 'brief'}, args: {collect: 'true'}}), [
    'brief',
    '--collect=true',
  ]);
});

test('类目词什么时候交给下一步：只在唯一的时候给', () => {
  const market = (nodeId, name) => ({nodeId, name});
  assert.equal(termOfOutput({term: 'coasters'}), 'coasters', '体检类自己报了 term 就用它');
  assert.equal(termOfOutput({markets: [market('111', 'Mail Sorters')]}), 'Mail Sorters', '整轮只有一个类目');
  assert.equal(termOfOutput({markets: [market('111', 'A'), market('222', 'B')]}), null, '两个类目、没出品：不替卖家挑');
  assert.equal(
    termOfOutput({markets: [market('111', 'A'), market('222', 'B')], picklist: [{verdict: '可做', nodeId: '222'}]}),
    'B',
    '可做的品都落在一个类目',
  );
  assert.equal(
    termOfOutput({
      markets: [market('111', 'A'), market('222', 'B')],
      picklist: [
        {verdict: '可做', nodeId: '111'},
        {verdict: '擦线', nodeId: '222'},
      ],
    }),
    null,
    '可做的品散在两个类目：不挑',
  );
  assert.equal(
    termOfOutput({picklist: [{verdict: '不做', nodeId: '111'}], markets: [market('111', 'A')]}),
    'A',
    '不做的品不算出品，整轮只有一个类目就用它',
  );
  assert.equal(termOfOutput(null), null);
});

test('整条链真跑一遍（假的执行器）：选品出一个类目，趋势那一步自动拿到类目词', async () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {max: 20}}));
  const seen = [];
  const skipped = [];
  const runner = makeStepRunner({
    skipped,
    run: async (step) => {
      seen.push({program: step.stage.program, args: step.args});
      if (step.stage.program === 'select')
        return {
          picklist: [{id: 'B0TEST1', nodeId: '16412751', verdict: '可做'}],
          markets: [{nodeId: '16412751', name: 'Over-the-Door Hooks'}],
        };
      return {view: 'trend', term: step.args.term, items: [], notes: []};
    },
  });
  const chain = await runWorkflowGraph(p, {runner, persist: false});
  assert.equal(chain.stopped, false);
  assert.equal(chain.ran.length, 2, '两步都跑了');
  assert.equal(skipped.length, 0);
  assert.equal(seen[1].args.term, 'Over-the-Door Hooks', '趋势那一步拿到了选品的类目');
  assert.equal(chain.results[1].out.term, 'Over-the-Door Hooks');
});

test('选品出了好几个类目：趋势那一步拿不到唯一的词，跳过并说明，不算失败', async () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {max: 20}}));
  const skipped = [];
  const runner = makeStepRunner({
    skipped,
    run: async (step) => {
      if (step.stage.program === 'select')
        return {
          picklist: [
            {id: 'B0TEST1', nodeId: '111', verdict: '可做'},
            {id: 'B0TEST2', nodeId: '222', verdict: '可做'},
          ],
          markets: [
            {nodeId: '111', name: 'A'},
            {nodeId: '222', name: 'B'},
          ],
        };
      throw new Error('趋势这一步不该被跑到');
    },
  });
  const chain = await runWorkflowGraph(p, {runner, persist: false});
  assert.equal(chain.ran.length, 1);
  assert.equal(chain.results[1].out.skipped, true);
  assert.match(chain.results[1].out.reason, /缺品类词/);
  assert.equal(skipped.length, 1);
  assert.equal(chain.stopped, false, '辅助分析跳过不算链停');
});

test('一步报错不拖垮整条链：记"执行失败"，后面的照跑', async () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [41, 42], params: {term: 'coasters'}}));
  const runner = makeStepRunner({
    run: async (step) => {
      if (step.stage.num === 41) throw new Error('接口超时');
      return {view: 'social', term: 'coasters', notes: []};
    },
  });
  const chain = await runWorkflowGraph(p, {runner, persist: false});
  assert.equal(chain.results[0].out.label, '执行失败');
  assert.match(chain.results[0].out.error, /接口超时/);
  assert.equal(chain.ran.length, 1);
  assert.equal(chain.stopped, false);
});

// ── ④ 多平台联合选品：一条链里按平台各跑一遍 ───────────────────────

test('ask 里写 platforms：选品按平台各跑一步，各用各的默认打法；辅助分析只按主平台跑', () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      stages: [80, 41],
      platforms: ['amazon', 'tiktok', 'walmart'],
      params: {term: 'storage organizer', max: 20},
      wants: {count: 5},
    }),
  );
  assert.deepEqual(p.chainPlatforms, ['amazon', 'tiktok', 'walmart']);
  assert.deepEqual(
    p.steps.map((s) => [s.stage.name, s.stage.program, s.args.platform, s.args.preset]),
    [
      ['选品（amazon）', 'select', undefined, 'selection-hidden-profit-index'],
      ['选品（tiktok）', 'select', 'tiktok', 'selection-tiktok-trend'],
      ['选品（walmart）', 'select', 'walmart', 'walmart-trend-selection'],
      ['趋势拐点分析', 'market', undefined, undefined],
    ],
  );
  assert.ok(p.steps[0].args.want === undefined || p.steps[0].args.want === '5', '数量诉求每个平台各带一份');
  assert.equal(p.steps[0].args.want, '5');
  assert.equal(p.steps[1].args.want, '5');
  assert.deepEqual([p.budget.calls, p.budget.credits], [80, 160]);
  assert.ok(p.assumptions.some((a) => /只并排摆、不横比/.test(a)));
  assert.ok(p.assumptions.some((a) => /数量诉求按每个平台各算/.test(a)));
  assert.deepEqual(
    buildStepArgs(p.steps[1]).sort(),
    [
      '1',
      '--platform=tiktok',
      '--preset=selection-tiktok-trend',
      '--term=storage organizer',
      '--max=20',
      '--want=5',
    ].sort(),
  );
  assert.match(renderPlan(p), /你点了 3 个平台：选品在同一条链里按平台各跑一遍/);
});

test('多平台时点名的打法只属于它那个平台：其余平台用各自的默认打法', () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      platform: 'tiktok',
      stages: [1],
      preset: 'selection-tiktok-trend',
      platforms: ['tiktok', 'amazon'],
      params: {max: 20},
    }),
  );
  assert.deepEqual(
    p.steps.map((s) => [s.args.platform, s.args.preset]),
    [
      ['tiktok', 'selection-tiktok-trend'],
      [undefined, 'selection-low-barrier'],
    ],
  );
  assert.equal(p.profile.platform, 'tiktok');
});

test('platforms 写得不对要拒：少于两个、不认识的平台、主平台不在里面', () => {
  assert.match(validateAsk({version: 1, stages: [1], platforms: ['amazon']}).errors.join('；'), /至少写两个平台/);
  assert.match(
    validateAsk({version: 1, stages: [1], platforms: ['amazon', '敦煌网']}).errors.join('；'),
    /不认识的平台：敦煌网/,
  );
  assert.match(
    validateAsk({version: 1, platform: 'shopee', stages: [1], platforms: ['amazon', 'tiktok']}).errors.join('；'),
    /platform（shopee）必须写在 platforms 里/,
  );
  const ok = validateAsk({version: 1, platform: 'tiktok', stages: [1], platforms: ['amazon', 'tiktok']});
  assert.equal(ok.ok, true, ok.errors.join('；'));
  assert.equal(ok.ask.platform, 'tiktok');
  assert.deepEqual(ok.ask.platforms, ['amazon', 'tiktok']);
  assert.equal(validateAsk({version: 1, stages: [1]}).ask.platforms, null, '没写就是 null');
});

test('关键词兜底：明说"一起 / 对比"才按平台各跑一遍；没明说照旧提示单独一轮', () => {
  const joint = plan('我亚马逊和 TikTok 都做，帮我一起选品对比', {});
  // 亚马逊那一步的打法照旧跟打法推荐走（默认画像推"铺货"）；TikTok 用它自己的趋势选品
  assert.deepEqual(
    joint.steps.map((s) => [s.args.platform, s.args.preset]),
    [
      ['amazon', 'selection-white-label'],
      ['tiktok', 'selection-tiktok-trend'],
    ],
  );
  assert.deepEqual(joint.chainPlatforms, ['amazon', 'tiktok']);
  assert.deepEqual(joint.platforms.others, []);
  assert.match(renderPlan(joint), /同一条链里按平台各跑一遍/);
  assert.equal(renderPlan(joint).includes('单独一轮'), false);
  const separate = plan('我亚马逊和 TikTok 都做，帮我选品', {});
  assert.equal(separate.steps.filter((s) => s.stage.program === 'select').length, 1);
  assert.deepEqual(separate.platforms.others, ['tiktok']);
  assert.equal(separate.chainPlatforms, null);
});

// ── ⑤ 上游交下来的品：只交给"拿一个品来查"的步骤，而且只认线索（2026-12-08 链上真跑后立） ──

test('上游选品出的商品编号不喂给后面的选品步骤（真跑：亚马逊的编号被挂到了沃尔玛选品的命令上）', async () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      stages: [80, 41],
      platforms: ['amazon', 'walmart'],
      platform: 'amazon',
      params: {term: 'storage organizer', max: 20},
    }),
  );
  const seen = [];
  const runner = makeStepRunner({
    run: async (step) => {
      seen.push({program: step.stage.program, platform: step.args.platform, id: step.args.id});
      if (step.stage.program === 'select')
        return {
          picklist: [{id: 'B0TEST1', nodeId: '111', verdict: '可做'}],
          markets: [{nodeId: '111', name: 'Kitchen Storage'}],
        };
      return {view: 'trend', term: step.args.term, items: [], notes: []};
    },
  });
  await runWorkflowGraph(p, {runner, persist: false});
  const selects = seen.filter((s) => s.program === 'select');
  assert.equal(selects.length, 2, '两个平台各选一遍');
  assert.ok(
    selects.every((s) => s.id === undefined),
    `选品步骤不收上游的品：${JSON.stringify(selects)}`,
  );
  const lookups = seen.filter((s) => s.program !== 'select');
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].id, 'B0TEST1', '"拿一个品来查"的步骤照旧拿到上游的品');
});

test('选品交下去的品只认线索：待核排在前面时，交的是第一条线索，不是第一条待核', async () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [80, 41], params: {max: 20}}));
  const seen = [];
  const runner = makeStepRunner({
    run: async (step) => {
      seen.push({program: step.stage.program, id: step.args.id});
      if (step.stage.program === 'select') {
        return {
          picklist: [
            {id: 'B0PENDING', nodeId: '111', verdict: '待核'},
            {id: 'B0LEAD', nodeId: '111', verdict: '可做'},
          ],
          markets: [{nodeId: '111', name: 'Over-the-Door Hooks'}],
        };
      }
      return {view: 'trend', term: step.args.term, items: [], notes: []};
    },
  });
  await runWorkflowGraph(p, {runner, persist: false});
  assert.equal(seen[1].id, 'B0LEAD');
  // 只出待核（线索 0 条）：不交任何品下去
  const seen2 = [];
  const runner2 = makeStepRunner({
    run: async (step) => {
      seen2.push({program: step.stage.program, id: step.args.id});
      if (step.stage.program === 'select')
        return {
          picklist: [{id: 'B0PENDING', nodeId: '111', verdict: '待核'}],
          markets: [{nodeId: '111', name: 'Over-the-Door Hooks'}],
        };
      return {view: 'trend', term: step.args.term, items: [], notes: []};
    },
  });
  await runWorkflowGraph(p, {runner: runner2, persist: false});
  assert.equal(seen2[1].id, undefined, '没过初筛的品不该被当成"这个品"交给后面的步骤');
});
