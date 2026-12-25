// tests/route.test.mjs — 卖家一句话 → 跑哪些环节（不花积分，只出计划）
import './_fx.mjs';
import {clearFxSnapshot, setFxSnapshot, TEST_FX} from './_fx.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_LABELS,
  HELP,
  matchIntents,
  plan,
  renderPlan,
  runChain,
  renderStopGuidance,
  termFrom,
  entityFrom,
  platformsFrom,
  buildStepArgs,
  runnableStep,
  dataSurfaceSummary,
  extractCompareTable,
  renderBalance,
} from '../programs/route.mjs';

test('常见问法能对上环节', () => {
  assert.deepEqual(matchIntents('我的 listing 为什么没单')[0].intent.stages, [
    'listing',
    'keywords',
    'reviews',
    'pricing',
  ]);
  assert.deepEqual(matchIntents('广告 ACOS 太高怎么办')[0].intent.stages, ['ads']);
  assert.deepEqual(matchIntents('要不要扩到 Temu')[0].intent.stages, ['crossplatform']);
  assert.deepEqual(matchIntents('这个有没有专利风险')[0].intent.stages, ['compliance']);
  assert.deepEqual(matchIntents('帮我选品')[0].intent.stages, ['select']);
});

test('没听懂：走默认套餐，只问最多两个问题', () => {
  const p = plan('随便看看', {});
  assert.equal(p.fallback, true);
  assert.deepEqual(
    p.steps.map((s) => s.stage.num),
    [1],
  );
  assert.ok(p.questions.length <= 2);
  assert.match(renderPlan(p), /没听懂|默认套餐/);
});

test('画像：卖家给了资金/平台就按他的，没给用默认并标假设', () => {
  const p = plan('帮我选品', {platform: 'walmart', 'capital-cap': 3000});
  assert.equal(p.profile.platform, 'walmart');
  assert.equal(p.profile.capitalCapUsd, 3000);
  assert.equal(p.level, 'L2');
  assert.ok(p.assumptions.length > 0);
  assert.match(renderPlan(p), /假设/);
});

test('打法：没提就推荐，提了不够条件就摆两条路', () => {
  const rec = plan('帮我选品', {});
  assert.ok(rec.playbook.recommend);
  assert.equal(rec.playbook.picked, '铺货');

  const poor = plan('我做精铺，帮我选品', {mode: '精铺', 'capital-cap': 500});
  assert.equal(poor.playbook.check.ok, false);
  assert.ok(poor.playbook.check.options.some((o) => o.includes('先跑')));
  assert.match(renderPlan(poor), /条件不够/);

  const rich = plan('我做精品', {mode: '精品', 'capital-cap': 20000, factory: true});
  assert.equal(rich.playbook.check.ok, true);
});

test('步骤参数：给了的标"你给的"，没给的标"默认"', () => {
  const p = plan('listing 没单', {id: 'B0TEST', platform: 'amazon'});
  const first = p.steps[0];
  assert.equal(first.args.id, 'B0TEST');
  assert.ok(first.given.includes('id'));
  assert.ok(first.defaults.length === 0 || first.defaults.every((d) => d !== 'id'));
});

test('选品环节的预设跟打法走', () => {
  const ship = plan('帮我选品', {'capital-cap': 3000});
  assert.equal(ship.playbook.picked, '精铺');
  const sel = ship.steps.find((s) => s.stage.num === 1);
  assert.ok(sel.args.preset, '选品必须带预设');
});

test('渲染出来的计划：先写假设，再写打法，再写环节，最后写翻盘点', () => {
  const md = renderPlan(plan('帮我选品', {}));
  assert.match(md, /跑之前先说明/);
  assert.match(md, /打法/);
  assert.match(md, /要跑的环节/);
  assert.match(md, /会翻盘/);
});

test('诊断链：前面判不过就停，不往下看', async () => {
  const steps = [
    {stage: {num: 2, name: 'Listing 诊断', blockKey: 'listing'}},
    {stage: {num: 3, name: '关键词布局', blockKey: 'keywords'}},
    {stage: {num: 4, name: '广告', blockKey: 'ads'}},
  ];
  const chain = await runChain(steps, {
    runner: async (s) => (s.stage.blockKey === 'listing' ? {label: '重做'} : {label: '合格'}),
  });
  assert.equal(chain.stopped, true);
  assert.equal(chain.at, 'Listing 诊断');
  assert.equal(chain.ran.length, 1, '只跑了第一个，后面的不该跑');
  assert.match(chain.reason, /先修它/);
});

test('诊断链：都过关就跑完整条；判不了不拦路', async () => {
  const steps = [
    {stage: {num: 2, name: 'Listing 诊断', blockKey: 'listing'}},
    {stage: {num: 3, name: '关键词布局', blockKey: 'keywords'}},
  ];
  const ok = await runChain(steps, {runner: async () => ({label: '合格'})});
  assert.equal(ok.stopped, false);
  assert.equal(ok.ran.length, 2);

  const unknown = await runChain(steps, {runner: async () => ({label: '判不了（数据不够）'})});
  assert.equal(unknown.stopped, false, '数据不够不是环节判不过，不该拦链条');
});

test('每个环节都有对应的不过标签', () => {
  for (const key of [
    'listing',
    'keywords',
    'ads',
    'reviews',
    'pricing',
    'competition',
    'launch',
    'replenish',
    'crossplatform',
    'brand',
    'compliance',
  ]) {
    assert.ok(BLOCK_LABELS[key], key + ' 缺不过标签');
  }
});

test('停链之后：告诉卖家先修哪几项、修完怎么验、这轮花了多少', () => {
  const chain = {
    stopped: true,
    at: 'Listing 诊断',
    reason: 'Listing 诊断 判不过（重做）：先修它',
    ran: ['Listing 诊断'],
    results: [
      {
        out: {
          calls: 2,
          lines: [
            {status: 'fail', label: '属性条数', value: 16, threshold: 20, unit: '条', fix: '把可选项也填上'},
            {status: 'fail', label: '描述词数', value: null, threshold: 150, unit: '词', fix: '补到 150 词'},
            {status: 'pass', label: '图片数', value: 9, threshold: 4, unit: '张', fix: '不用改'},
          ],
        },
      },
    ],
  };
  const md = renderStopGuidance(chain, {command: 'run.mjs 2 --id=B0X'});
  assert.match(md, /链停在这：Listing 诊断/);
  assert.match(md, /这轮调用 2 次/);
  assert.match(md, /属性条数：现在 16条（线 20条）/);
  assert.match(md, /描述词数：现在 没采到（线 150词）/, '没采到不能拼单位');
  assert.equal(md.includes('图片数'), false, '过了的项不该出现在待修清单');
  assert.match(md, /重跑这一个环节：run.mjs 2 --id=B0X/);
  assert.match(md, /后面的环节先别看/);
});

test('链没停：给"跑完了"的摘要，不硬造待修清单', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['Listing 诊断', '关键词布局'],
    results: [{out: {calls: 3}}, {out: {calls: 1}}],
  });
  assert.match(md, /跑完了/);
  assert.match(md, /调用：4 次/);
  assert.equal(md.includes('先修这几项'), false);
});

test('画像记忆：上次存的画像会被沿用；命令行优先', () => {
  const p = plan('帮我选品', {savedProfile: {platform: 'temu', capitalCapUsd: 3000}});
  assert.equal(p.profile.platform, 'temu');
  assert.equal(p.savedUsed, true);
  const over = plan('帮我选品', {savedProfile: {platform: 'temu'}, platform: 'walmart'});
  assert.equal(over.profile.platform, 'walmart', '命令行要比存的画像优先');
});

test('计划里带预算预估，卖家跑之前就知道大概花多少', () => {
  const p = plan('listing 没单', {id: 'B0X'});
  assert.ok(p.budget.credits > 0);
  assert.match(renderPlan(p), /预计花费/);
  assert.match(renderPlan(p), /积分/);
});

test('计划的积分预估和额度守卫是同一套：选品默认 250 次 → 最多约 500 积分（2026-12-04 并成一套）', () => {
  const p = plan('帮我选品');
  assert.deepEqual(
    p.steps.map((s) => s.stage?.program),
    ['select'],
  );
  assert.equal(p.budget.calls, 250);
  assert.equal(p.budget.credits, 500);
  assert.match(renderPlan(p), /最多约 500 积分/);
});

test('从话里认类目：想做收纳类目 / 看看厨房这个品类', () => {
  assert.equal(termFrom('我想做收纳类目，帮我看看'), '收纳');
  assert.equal(termFrom('看看厨房这个品类行不行'), '厨房');
  assert.equal(termFrom('帮我选品'), null);
  const p = plan('我想做收纳类目', {});
  assert.equal(p.term, '收纳');
  const sel = p.steps.find((s) => s.stage.num === 1);
  assert.equal(sel.args.term, '收纳', '类目词要进 --term');
  assert.match(renderPlan(p), /认出类目：收纳/);
});

test('类目链接：先跑类目体检（数据面），再选品；没给方向词就问一个', () => {
  const p = plan('看看这个类目 https://www.amazon.com/b?node=3735851', {});
  assert.equal(p.link.kind, 'category');
  assert.equal(p.steps[0].stage.program, 'market', '第一步应该是数据面类目体检');
  assert.equal(p.steps[0].args.node, '3735851');
  assert.equal(p.steps[1].stage.num, 1, '第二步才是选品');
  assert.equal(p.term, null, '不能说"这个"是类目词');
  assert.ok(
    p.questions.some((q) => q.includes('方向')),
    '要问方向词',
  );
  assert.match(renderPlan(p), /类目体检/);
});

test('行动清单带各环节结论：跑完和停链都要列出来', () => {
  const done = renderStopGuidance({
    stopped: false,
    ran: ['Listing 诊断', '关键词布局'],
    results: [
      {step: {stage: {name: 'Listing 诊断'}}, out: {calls: 0, label: '需改'}},
      {step: {stage: {name: '关键词布局'}}, out: {calls: 0, label: '有缺口'}},
    ],
  });
  assert.match(done, /各环节结论/);
  assert.match(done, /Listing 诊断：需改/);
  assert.match(done, /关键词布局：有缺口/);

  const stopped = renderStopGuidance({
    stopped: true,
    at: 'Listing 诊断',
    reason: 'Listing 诊断 判不过（重做）',
    ran: ['Listing 诊断'],
    results: [
      {
        step: {stage: {name: 'Listing 诊断'}},
        out: {
          calls: 2,
          label: '重做',
          lines: [{status: 'fail', label: '标题', value: null, threshold: null, fix: '补标题'}],
        },
      },
    ],
  });
  assert.match(stopped, /各环节结论/);
  assert.match(stopped, /Listing 诊断：重做/);
  assert.match(stopped, /补标题/);
});

test('判不了的环节：列出缺什么数据，不冒充没问题', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['评论改款'],
    results: [
      {
        step: {stage: {name: '评论改款'}},
        out: {calls: 0, label: '判不了（数据不够）', verify: [{label: '差评主题'}, {label: '负面提及占比'}]},
      },
    ],
  });
  assert.match(md, /没判出来的环节/);
  assert.match(md, /评论改款：缺 差评主题、负面提及占比/);
  assert.match(md, /不是没问题/);
});

test('一句话两个问题：合并且按先修基础再投放排序', () => {
  const p = plan('我的 listing 为什么没单，广告 ACOS 也高', {id: 'B0X'});
  const nums = p.steps.map((s) => s.stage.num);
  assert.ok(nums.includes(4), '广告要接上');
  assert.ok(nums.indexOf(2) < nums.indexOf(4), 'Listing 要排在广告前面');
  assert.equal(new Set(nums).size, nums.length, '环节不能重复');
  assert.ok(p.secondaryCount >= 1);
  assert.match(renderPlan(p), /合并成一条链/);
});

test('只给品牌/店铺名：先跑店铺体检，再问要具体商品', () => {
  assert.equal(entityFrom('帮我看看 Anker 这个牌子'), 'Anker');
  assert.equal(entityFrom('查查 华为 这个品牌'), '华为');
  assert.equal(entityFrom('帮我选品'), null);
  const p = plan('帮我看看 Anker 这个牌子', {});
  assert.equal(p.intent.id, 'brand-shop');
  assert.equal(p.entity, 'Anker');
  assert.equal(p.steps[0].stage.program, 'market');
  assert.equal(p.steps[0].stage.view, 'seller');
  assert.equal(p.steps[0].args.seller, 'Anker');
  assert.match(p.questions.join(' '), /品牌\/店铺布局/);
});

test('帮助：卖家第一次用能看到命令、参数、支持问法、限制', () => {
  assert.ok(HELP.usage.length >= 5);
  assert.ok(HELP.supported.length >= 4);
  assert.ok(HELP.limits.length >= 2);
  assert.match(HELP.usage.join(' '), /--run/);
  assert.match(HELP.limits.join(' '), /短链/);
});

test('多平台：按说话顺序取主平台，其余提示单独一轮', () => {
  assert.deepEqual(platformsFrom('我亚马逊和 TikTok 都做'), ['amazon', 'tiktok']);
  assert.deepEqual(platformsFrom('TikTok 和亚马逊都做'), ['tiktok', 'amazon']);
  const p = plan('我亚马逊和 TikTok 都做，帮我选品', {});
  assert.equal(p.profile.platform, 'amazon');
  assert.deepEqual(p.platforms.others, ['tiktok']);
  assert.match(renderPlan(p), /多个平台/);
  assert.match(renderPlan(p), /单独一轮/);
});

test('方向词也能认：帮我找 fishing line 这个方向', () => {
  assert.equal(termFrom('帮我找fishing line这个方向有什么好做的'), 'fishing line');
  assert.equal(termFrom('我想做收纳这个方向'), '收纳');
  const p = plan('帮我找fishing line这个方向有什么好做的', {});
  assert.equal(p.term, 'fishing line');
  assert.equal(p.steps[0].args.term, 'fishing line');
});

test('执行参数拼装：数据面用 program+view，环节用编号', () => {
  const brand = plan('帮我看看 Anker 这个牌子', {});
  assert.deepEqual(buildStepArgs(brand.steps[0]), ['market', 'seller', '--seller=Anker']);
  const cat = plan('看看这个类目 https://www.amazon.com/b?node=3735851', {});
  assert.deepEqual(buildStepArgs(cat.steps[0]), ['market', 'category', '--node=3735851']);
  const listing = plan('listing 没单', {id: 'B0X'});
  assert.deepEqual(buildStepArgs(listing.steps[0]), ['2', '--id=B0X']);
});

test('缺商品的环节不硬跑：标记跳过，不是失败', () => {
  const brand = plan('帮我看看 Anker 这个牌子', {});
  const stageStep = brand.steps.find((s) => s.stage.program === 'stage');
  const r = runnableStep(stageStep);
  assert.equal(r.ok, false);
  assert.match(r.reason, /缺商品/);
  assert.equal(runnableStep(brand.steps[0]).ok, true, '数据面不需要商品，能跑');
});

test('话里说预算：进画像、标出来、画像级别升到 L2', () => {
  const p = plan('我预算一万，帮我选品', {});
  assert.equal(p.profile.capitalCapUsd, 10000);
  assert.equal(p.capitalMention.usd, 10000);
  assert.equal(p.level, 'L2', '说了预算算说了一部分');
  assert.match(renderPlan(p), /认出预算：约 \$10000/);
});

test('带预算来问美国站选品：直接走蓝海主线，预算原值带进去（2026-12-23 纠错）', () => {
  const p = plan('我要在亚马逊美国站选品，我是新手，只有十万块钱人民币的预算，没有任何资源');
  assert.equal(p.capitalMention.cny, 100000);
  const sel = p.steps.find((s) => s.stage?.blockKey === 'select');
  assert.equal(sel.stage.program, 'blueocean', '带预算问选品不该落到只出线索的 select 初筛档');
  assert.equal(sel.args['budget-cny'], '100000');
  assert.equal(sel.args.mode, '精铺');
  assert.equal(p.profile.mode, '精铺', '画像里的打法要跟执行一致');
  assert.ok(!sel.given.includes('mode'), '打法按画像推荐，不该标成卖家点名');
  // 预估要按蓝海自定积分硬预算报（默认 15000），不能低报成 600 次 × 单价、绕开 6000 审批闸
  assert.equal(p.budget.blueoceanCredits, 15000);
  assert.ok(p.budget.credits >= 15000, `预算预估被低报：${p.budget.credits}`);
  const plain = plan('帮我选品');
  const plainSel = plain.steps.find((s) => s.stage?.blockKey === 'select');
  assert.equal(plainSel.stage.program, 'select', '没给预算时默认路径一个字不变');
  assert.equal(plainSel.args.preset, 'selection-white-label');
  assert.equal(plainSel.args['capital-cap'], '500');
});

test('美元预算同样带进蓝海（capital-cap）；没实时汇率的人民币预算明确报错，不退回 $500 档', () => {
  const usd = plan('预算 10000 美金，帮我选品');
  const sel = usd.steps.find((s) => s.stage?.blockKey === 'select');
  assert.equal(sel.stage.program, 'blueocean');
  assert.equal(sel.args['capital-cap'], '10000');
  assert.equal(sel.args['budget-cny'], undefined);
  clearFxSnapshot();
  try {
    assert.throws(() => plan('只有十万块钱人民币的预算，帮我选品'), /联网汇率/);
  } finally {
    setFxSnapshot(TEST_FX);
  }
});

test('多平台联合选品 + 预算：先按平台展开再改走蓝海，其他平台不被漏跑（2026-12-23 增量复评 M1）', () => {
  const p = plan('亚马逊和TikTok一起选品对比，预算 10000 美金');
  assert.equal(p.steps.length, 2, '两个平台各一步，不能漏掉 TikTok');
  const amazon = p.steps.find((s) => String(s.args?.platform ?? 'amazon') === 'amazon');
  const tiktok = p.steps.find((s) => String(s.args?.platform) === 'tiktok');
  assert.equal(amazon.stage.program, 'blueocean');
  assert.equal(amazon.args['capital-cap'], '10000');
  assert.equal(tiktok.stage.program, 'select');
  assert.ok(tiktok.args.preset);
});

test('跳过的步骤写进清单，不混成失败', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['卖家/店铺体检'],
    results: [
      {step: {stage: {name: '卖家/店铺体检'}}, out: {calls: 1, label: null}},
      {step: {stage: {name: '品牌布局'}}, out: {skipped: true, reason: '缺商品：品牌布局 需要有 ASIN 或链接，先跳过'}},
    ],
  });
  assert.match(md, /跳过的步骤/);
  assert.match(md, /品牌布局：缺商品/);
});

test('数据面跑完给摘要：只报结构里有的，不编', () => {
  assert.match(dataSurfaceSummary({markets: [1, 2, 3]}), /类目 3 个/);
  assert.match(dataSurfaceSummary({matches: [1, 2]}), /匹配 2 个/);
  assert.match(dataSurfaceSummary({seller: 'Anker'}), /卖家 Anker/);
  assert.equal(dataSurfaceSummary(null), null);
  assert.match(dataSurfaceSummary({}), /完成/);
});

test('清单带"下一步"：缺商品的给补跑办法，判不了的给补数据办法', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['卖家/店铺体检（数据面）', '品牌布局'],
    results: [
      {step: {stage: {name: '卖家/店铺体检（数据面）', program: 'market'}}, out: {matches: [1, 2], callsUsed: 2}},
      {
        step: {stage: {name: '品牌布局', program: 'stage'}},
        out: {skipped: true, reason: '缺商品：品牌布局 需要有 ASIN 或链接，先跳过'},
      },
    ],
  });
  assert.match(md, /数据面跑出来的/);
  assert.match(md, /卖家\/店铺匹配 2 个/);
  assert.match(md, /下一步（按这个顺序做）/);
  assert.match(md, /给一个 ASIN 或链接/);
});

test('资金测算问法：要多少钱 → 备货资金环节', () => {
  const hits = matchIntents('这个品要多少钱');
  assert.ok(hits.some((h) => h.intent.id === 'money'));
  const p = plan('这个品要多少钱', {id: 'B0X'});
  assert.ok(
    p.steps.some((s) => s.stage.num === 9),
    '要接上备货资金环节',
  );
});

test('两个品：走对比模式，各跑一次单品档案', () => {
  const p = plan('这两个哪个好 https://www.amazon.com/dp/B0GMFM5TYL https://www.amazon.com/dp/B0CQYDSVY9', {});
  assert.deepEqual(p.compareIds, ['B0GMFM5TYL', 'B0CQYDSVY9']);
  assert.equal(p.steps.length, 2);
  assert.ok(p.steps.every((s) => s.stage.program === 'dive'));
  assert.deepEqual(buildStepArgs(p.steps[0]), ['dive', '--id=B0GMFM5TYL']);
  assert.match(renderPlan(p), /对比 2 个品/);
  assert.match(renderPlan(p), /不做胜负判断/);
});

test('档案摘要：算了毛利就报数字，没算全就明说', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['单品档案 A'],
    results: [
      {
        step: {stage: {name: '单品档案 A', program: 'dive'}},
        out: {dossier: {totals: {price: 69.97, grossProfit: 46.17, complete: true}}},
      },
    ],
  });
  assert.match(md, /售价 \$69.97 \/ 毛利 \$46.17/);

  const partial = renderStopGuidance({
    stopped: false,
    ran: ['单品档案 B'],
    results: [
      {step: {stage: {name: '单品档案 B', program: 'dive'}}, out: {dossier: {totals: {price: 44.99, complete: false}}}},
    ],
  });
  assert.match(partial, /成本没算全（缺货源或费用）/);
});

test('回归：dive 结果里的 skipped 数组不能当成"跳过步骤"（真跳过只认 skipped === true）', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['单品档案 A'],
    results: [
      {
        step: {stage: {name: '单品档案 A', program: 'dive'}},
        out: {
          calls: 5,
          skipped: ['patent', 'social'],
          dossier: {totals: {price: 39.99, grossProfit: 20.39, complete: true}},
        },
      },
    ],
  });
  assert.equal(md.includes('跳过的步骤'), false, '数组不是跳过标记');
  assert.match(md, /调用：5 次/);
  assert.match(md, /售价 \$39.99/);
});

test('两个档案：出对比表 + 说清为什么不能直接比', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['A', 'B'],
    results: [
      {
        step: {stage: {name: 'A', program: 'dive'}},
        out: {
          calls: 3,
          product: {star: 4.4, reviewCount: 34},
          dossier: {totals: {price: 39.99, grossProfit: 20.39, complete: true}},
        },
      },
      {
        step: {stage: {name: 'B', program: 'dive'}},
        out: {
          calls: 3,
          product: {star: 5, reviewCount: 46},
          dossier: {totals: {price: 98.95, grossProfit: 61.52, complete: true}},
        },
      },
    ],
  });
  assert.match(md, /\| 品 \| 售价 \| 评分 \| 评论 \| 毛利 \| 货源 \|/);
  assert.match(md, /\$39.99/);
  assert.match(md, /为什么不能直接说/);
  assert.match(md, /价格带不同/);
  assert.match(md, /评论基数不同/);
});

test('单个档案：只列档案，不硬造对比表', () => {
  const md = renderStopGuidance({
    stopped: false,
    ran: ['A'],
    results: [
      {
        step: {stage: {name: 'A', program: 'dive'}},
        out: {calls: 1, dossier: {totals: {price: 39.99, grossProfit: 20.39, complete: true}}},
      },
    ],
  });
  assert.equal(md.includes('对比表'), false);
  assert.match(md, /单品档案：/);
});

test('店铺链接：先店铺体检，再品牌环节（不按默认选品跑）', () => {
  const p = plan('看看这个店 https://www.amazon.com/sp?seller=A294P4X9EWVXLJ', {});
  assert.equal(p.intent.id, 'brand-shop');
  assert.equal(p.steps[0].stage.program, 'market');
  assert.equal(p.steps[0].stage.view, 'seller');
  assert.equal(p.steps[0].args.seller, 'A294P4X9EWVXLJ');
  assert.equal(p.steps[1].stage.num, 11);
  assert.match(p.questions.join(' '), /品牌\/店铺布局/);
});

test('对比表能单独抠出来导出：只留表格，不带建议', () => {
  const md = [
    '说明',
    '**对比表：**',
    '| 品 | 价 |',
    '| --- | --- |',
    '',
    '**为什么不能直接说“哪个好”：**',
    '- 价差',
  ].join('\n');
  const table = extractCompareTable(md);
  assert.match(table, /\| 品 \| 价 \|/);
  assert.equal(table.includes('为什么不能直接说'), false);
  assert.equal(extractCompareTable('没有表'), null);
});

test('说目标毛利：广告环节带上 --margin-pct，计划里写明', () => {
  const p = plan('广告怎么投，我毛利要 30%', {id: 'B0X'});
  assert.equal(p.marginTarget, 30);
  const ads = p.steps.find((s) => s.stage.num === 4);
  assert.equal(ads.args['margin-pct'], '30');
  assert.deepEqual(buildStepArgs(ads), ['4', '--id=B0X', '--margin-pct=30']);
  assert.match(renderPlan(p), /目标毛利：30%/);
});

test('余额核对：跑前跑后报真实扣费，取不到就说取不到', () => {
  assert.match(renderBalance(10240, 10220), /10240 → 10220（这轮真实扣了 20 积分）/);
  assert.match(renderBalance(null, 10220), /没取到/);
  assert.match(renderBalance(undefined, undefined), /没取到/);
  assert.match(renderBalance(100, 120), /扣了 0 积分/, '余额变多不算扣费');
});

test('画像里的自有品牌/工厂进选品参数，不再只写画像', () => {
  const p = plan('帮我选品', {'own-brand': true, factory: true, 'capital-cap': 3000});
  const sel = p.steps.find((s) => s.stage.num === 1);
  const args = buildStepArgs(sel);
  assert.ok(args.includes('--own-brand=true'));
  assert.ok(args.includes('--factory=true'));
  assert.ok(args.includes('--capital-cap=3000'));
});

test('跨平台链接：每一步都带 --platform/--site，不会按亚马逊跑', () => {
  const p = plan('这个能不能做 https://www.walmart.com/ip/Ktaxon-Shoe-Rack/864680004', {});
  const args = buildStepArgs(p.steps[0]);
  assert.ok(args.includes('--platform=walmart'));
  // 非亚马逊平台要传 platform；站点跟着链接走也算合理
  assert.ok(args.includes('--site=US'));
});

test('合规缺关键词：跳过并说明，不是失败；执行出错也不崩链', () => {
  const p = plan('这个能不能做 https://www.amazon.com/dp/B0GMFM5TYL', {});
  const comp = p.steps.find((s) => s.stage.blockKey === 'compliance');
  const r = runnableStep(comp);
  assert.equal(r.ok, false);
  assert.match(r.reason, /缺关键词/);
  // 链遇错兜住
  return runChain([comp], {
    runner: async () => {
      throw new Error('接口炸了');
    },
  }).then((chain) => {
    assert.equal(chain.results[0].out.label, '执行失败');
    assert.match(chain.results[0].out.error, /接口炸了/);
  });
});

test('给了商品链接但没说干嘛：先做 Listing 诊断，不扫整轮选品', () => {
  for (const u of [
    '看看这个 https://shopee.sg/Berkley-FireLine-i.111.25605157228',
    '看看这个 https://www.temu.com/utensil-holder-g-605766295626790.html',
    '看看这个 https://www.amazon.com/dp/B0GMFM5TYL',
  ]) {
    const p = plan(u, {});
    assert.equal(p.intent.id, 'listing-check', u);
    assert.deepEqual(
      p.steps.map((s) => s.stage.num),
      [2],
      u,
    );
  }
});

test('平台不适用：按 stage 声明跳过并给平台原因，不算执行失败', () => {
  const temu = plan('看看这个 https://www.temu.com/utensil-holder-g-605766295626790.html', {});
  const r = runnableStep(temu.steps[0]);
  assert.equal(r.ok, false);
  assert.match(r.reason, /Temu 全托管/);
  const shopee = plan('看看这个 https://shopee.sg/Berkley-FireLine-i.111.25605157228', {});
  assert.equal(runnableStep(shopee.steps[0]).ok, true);
});

test('合规用链接里的商品名当关键词，不再直接跳过', () => {
  const p = plan('这个能不能做 https://www.walmart.com/ip/Ktaxon-Shoe-Rack/864680004', {});
  const comp = p.steps.find((s) => s.stage.blockKey === 'compliance');
  assert.equal(comp.args.keyword, 'Ktaxon Shoe Rack');
  assert.equal(runnableStep(comp).ok, true);
});
