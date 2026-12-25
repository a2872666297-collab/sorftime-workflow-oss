// tests/synthesis.test.mjs — 一条链跑完后的"合并结论"：2026-12-08
//
// 以前执行器只把每步的结论标签列一遍，"把选品说的和趋势说的放在一起"是大模型在对话里现写的。
// 这一层盯四件事：
//   ① 每个数字都来自某一步交回来的报告，合并结果里不夹带原始报告；
//   ② 对得上的摆一起：同一个品在别的步骤里被查到了什么，接在它那一行后面；
//   ③ 对不上的单列：选品说可做、深挖说不通过，不许替任何一边圆场；
//   ④ 过了初筛的只叫"线索"，没算账就说"不能说值得做"，不说"更值得做"。
import '../tests/_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {synthesize, renderSynthesis} from '../programs/synthesis.mjs';
import {validateAsk} from '../programs/ask.mjs';
import {planFromAsk} from '../programs/plan.mjs';
import {runWorkflowGraph, makeStepRunner, BLOCK_LABELS} from '../programs/route.mjs';

// 12 个月：前 9 个月每月 1000，最近 3 个月每月 400 → 近 3 个月 vs 前 3 个月 −60%，判退潮
const SEVERE_POINTS = Array.from({length: 12}, (_, i) => ({
  period: `2026-${String(i + 1).padStart(2, '0')}`,
  value: i < 9 ? 1000 : 400,
}));
const FLAT_POINTS = SEVERE_POINTS.map((p) => ({period: p.period, value: 1000}));

const selectOut = () => ({
  meta: {
    platform: 'amazon',
    site: 'US',
    callsUsed: 120,
    productSourceLabel: '隐赚榜（低评高销，US）',
    completion: {status: 'complete', reasons: []},
    outDir: 'out/boards/2026-12-08/select-demo',
  },
  summary: {
    byVerdict: {可做: 2, 擦线: 0, 待核: 1, 不做: 0},
    unseen: 3,
    ops: {newCount: 2, scaleCount: 0, cutCount: 0, watchCount: 1, validUntil: '2027-01-05'},
  },
  answer: {
    asked: {count: 10},
    delivered: {count: 2, verdicts: {可做: 2, 擦线: 0, 待核: 1, 不做: 0}},
    satisfied: false,
    shortfall: {need: 10, got: 2, gap: 8},
    notRun: [{stage: '深挖算账（到岸成本/毛利/首单）', why: '未取', note: '本轮没开深挖'}],
    shortfalls: {
      products: {need: 10, got: 2, gap: 8},
      money: null,
      data: [{stage: '深挖算账（到岸成本/毛利/首单）', why: '未取'}],
      time: null,
    },
  },
  picklist: [
    {
      id: 'B0AAA',
      title: 'Over The Door Hooks Heavy Duty, 6 Door Hooks for Hanging',
      verdict: '可做',
      nodeId: '16412751',
      market: 'Over-the-Door Hooks',
      price: 19.99,
      salesMonthly: 166,
      reviewCount: 112,
      star: 4.2,
      adHeavy: true,
      patentScreen: {ok: true, keyword: 'over the door hooks', total: 12, riskLevel: 'medium'},
    },
    {
      id: 'B0BBB',
      title: 'Shower Caddy Rustproof, Stainless Steel Bathroom Shelf',
      verdict: '可做',
      nodeId: '999',
      market: 'Shower Caddies',
      price: 25,
      salesMonthly: 300,
      reviewCount: 80,
      star: 4.5,
    },
    {
      id: 'B0CCC',
      title: 'Door Hook Small',
      verdict: '待核',
      nodeId: '16412751',
      market: 'Over-the-Door Hooks',
      price: 9.99,
      salesMonthly: 40,
      reviewCount: 20,
      star: 4.6,
      pending: ['上架不到两个月'],
    },
  ],
  markets: [
    {
      nodeId: '16412751',
      name: 'Over-the-Door Hooks',
      status: '候选',
      trendChecked: true,
      categoryTrend: {ok: true, pct: 1.2, severe: false, warn: false},
      headroom: {pct: 45.2, tier: 'open'},
    },
    {nodeId: '999', name: 'Shower Caddies', status: '候选', trendChecked: false, headroom: {pct: 6.4, tier: 'sealed'}},
  ],
  limitations: ['名次 = 在该 search_name 词榜内的名次，榜内按隐赚指数降序。跨词比名次只用于排序展示。'],
});

const trendOut = (name = 'Over-the-Door Hooks', nodeId = '16412751', points = SEVERE_POINTS) => ({
  view: 'trend',
  term: name,
  platform: 'amazon',
  site: 'US',
  callsUsed: 9,
  category: {id: nodeId, name},
  categoryTrend: {nodeId, site: 'US', points},
  items: [
    {id: 'B0TOP1', title: 'Top Seller Door Hook 1', price: 15, salesMonthly: 5000, growthPct: -4.3},
    {
      id: 'B0TOP2',
      title: 'Top Seller Door Hook 2',
      price: 12,
      salesMonthly: 3000,
      growthPct: 12.5,
      takeoffPeriod: '2026-08',
    },
  ],
  notes: [],
});

const diveOut = (id, gate = 'fail') => ({
  dossier: {
    gate,
    missing: gate === 'fail' ? [] : ['goods', 'freight'],
    totals: {price: 19.99, complete: true, grossProfit: 2.1, grossMarginPct: 10.5, fbaSharePct: 28},
    restock: {qty: null},
  },
  product: {id, title: 'Over The Door Hooks'},
  patent: {riskLevel: 'medium', reason: '命中 30 条，法律状态未核实'},
  errors: [],
  skipped: [],
});

const planOf = (raw) => planFromAsk(validateAsk(raw).ask);
const runWith = async (plan, outs) => {
  const seen = [];
  const runner = makeStepRunner({
    run: async (step) => {
      seen.push(step.stage);
      const out = outs[step.stage.num] ?? outs[step.stage.program];
      if (typeof out === 'function') return out(step);
      if (out === undefined) throw new Error(`测试没给这一步的结果：${step.stage.name}`);
      return out;
    },
  });
  const chain = await runWorkflowGraph(plan, {runner, persist: false});
  return {chain, seen};
};

// ── ① 每个数字来自某一步，结果里不夹带原始报告 ─────────────────────

test('选品 + 趋势：结论先行说清跑了几步、出几条线索、够不够要的数', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 41],
    params: {term: 'over the door hooks', max: 20},
    wants: {count: 10},
  });
  const {chain} = await runWith(plan, {1: selectOut, 41: trendOut()});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s.steps.length, 2);
  assert.deepEqual(
    s.steps.map((x) => x.status),
    ['ran', 'ran'],
  );
  assert.equal(s.calls, 129, '选品记 120 次 + 趋势记 9 次');
  assert.equal(s.platformLabel, 'amazon US');
  assert.match(s.headline.join('\n'), /跑了 选品 \+ 趋势拐点分析/);
  assert.match(s.headline.join('\n'), /选出 线索 2 条（其中 1 条所在类目难进，单列）；1 条没过初筛/);
  assert.match(s.headline.join('\n'), /你要 10 个，给了 2 个，不够——不够的是：品、数据/);
  assert.match(s.headline.join('\n'), /趋势拐点分析：看的类目：Over-the-Door Hooks/);
  assert.match(s.headline.join('\n'), /类目近 3 个月 -60%，判退潮/);
  // 结果里不许夹带原始报告
  const json = JSON.stringify(s);
  assert.equal(json.includes('"picklist"'), false);
  assert.equal(json.includes('"limitations"'), false);
  assert.equal(s.steps[0].out, undefined);
});

// ── ② 对得上的摆一起 ────────────────────────────────────────────────

test('同一个品在深挖里被算过账：接在它那一行后面', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 89],
    params: {max: 20},
    targets: [{kind: 'asin', id: 'B0AAA'}],
  });
  const {chain} = await runWith(plan, {1: selectOut, 89: (step) => diveOut(step.args.id, 'pass')});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  const a = s.picks.leads.find((r) => r.id === 'B0AAA');
  assert.ok(
    a.joinedLines.some((l) => /算账（单品深度分析）：售价 19.99，毛利 2.1（10.5%）/.test(l)),
    a.joinedLines.join(' | '),
  );
  assert.ok(a.joinedLines.some((l) => /专利（单品深度分析）：medium/.test(l)));
  assert.equal(a.checked, true);
  assert.match(s.headline.join('\n'), /1 条 线索 在这一轮里被别的步骤单独查过/);
  assert.match(renderSynthesis(s), /- 售价 19.99、月销 166、评论 112 条、评分 4.2\n {2}- 算账/);
});

test('品在趋势体检的头部商品里 / 类目榜上 / 关键词下有排名：都接上去', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 41, 23, 78],
    params: {term: 'over the door hooks', keyword: 'over the door hooks', asin: 'B0AAA', max: 20},
  });
  const {chain} = await runWith(plan, {
    1: selectOut,
    41: {
      ...trendOut('Over-the-Door Hooks', '16412751', FLAT_POINTS),
      items: [{id: 'B0AAA', title: 'x', price: 19.99, salesMonthly: 166, growthPct: 35.2}],
    },
    23: {
      view: 'category',
      term: 'over the door hooks',
      callsUsed: 5,
      market: {
        name: 'Over-the-Door Hooks',
        demand: {monthlySalesVolume: 20000, avgPrice: 17.5},
        competition: {
          top3ProductShare: 30.1,
          top3BrandShare: 41,
          amazonOwnedShare: 3.2,
          avgReviewCount: 2145,
          newProduct3mShare: 0.6,
        },
        quality: {returnRate: 4.2},
      },
      rows: [{id: 'B0AAA', rank: 13}],
      notes: [],
    },
    78: {
      view: 'keyword',
      keyword: 'over the door hooks',
      callsUsed: 4,
      detail: {keywords: {monthlySearchVolume: 120000, cpc: 0.51, searchConversionRate90d: 3.9}},
      extends: [{a: 1}],
      ranking: {asin: 'B0AAA', summary: {total: 3, bestOrganic: 27}},
      notes: [],
    },
  });
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  const a = s.picks.leads.find((r) => r.id === 'B0AAA');
  const joined = a.joinedLines.join(' | ');
  assert.match(joined, /它在趋势体检的头部商品里（趋势拐点分析）：月销 166，近 3 个月 \+35.2%/);
  assert.match(joined, /它在类目榜第 13 位（竞争烈度分析）/);
  assert.match(joined, /在「over the door hooks」下自然位最好第 27（关键词排名轨迹分析）/);
  assert.match(joined, /所在类目的趋势体检（趋势拐点分析）：类目近 3 个月 0%，平稳/);
  const md = renderSynthesis(s);
  assert.match(md, /类目：Over-the-Door Hooks；月销 20000，均价 17.5/);
  assert.match(md, /「over the door hooks」：月搜索量 120000，点击价 0.51，购买转化率 3.9%/);
  assert.equal(s.conflicts.length, 0, '趋势平稳，没有对不上的');
});

test('趋势体检看的是别的类目：口径里写清线索所在的类目这轮没做趋势体检', async () => {
  const plan = planOf({version: 1, platform: 'amazon', stages: [80, 41], params: {term: 'quilted basket', max: 20}});
  const {chain} = await runWith(plan, {1: selectOut, 41: trendOut('Yarn Storage', '262671011', FLAT_POINTS)});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.match(
    s.caliber.join('\n'),
    /趋势体检只看了 Yarn Storage；线索所在的另外 2 个类目这轮没做趋势体检：Over-the-Door Hooks、Shower Caddies/,
  );
  assert.equal(s.conflicts.length, 0);
});

// ── ③ 对不上的单列 ──────────────────────────────────────────────────

test('选品说可做、深挖算账判不通过：单列成"对不上"，建议里写先别下单', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 89],
    params: {max: 20},
    targets: [{kind: 'asin', id: 'B0AAA'}],
  });
  const {chain} = await runWith(plan, {1: selectOut, 89: (step) => diveOut(step.args.id, 'fail')});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s.conflicts.length, 1);
  assert.equal(s.conflicts[0].what, '选品说可做，深挖算账判不通过');
  assert.deepEqual(s.conflicts[0].from, ['选品', '单品深度分析']);
  assert.match(s.headline.at(-1), /对不上的有 1 处/);
  assert.ok(s.actions.some((a) => /对不上的先别下单/.test(a)));
  assert.match(renderSynthesis(s), /## 三、对不上的地方\n\n- \*\*B0AAA\*\*/);
});

test('选品自己那边的类目走势没判退潮、趋势体检说退潮：对不上；选品自己也判了退潮就不重复报', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 41],
    params: {term: 'over the door hooks', max: 20},
  });
  const {chain} = await runWith(plan, {1: selectOut, 41: trendOut('Over-the-Door Hooks', '16412751', SEVERE_POINTS)});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s.conflicts.length, 1, '只有 B0AAA 在这个类目里，而且选品自己没判退潮');
  assert.match(s.conflicts[0].what, /趋势体检说它所在的类目判退潮（类目近 3 个月 -60%，判退潮）/);
  const out2 = selectOut();
  out2.markets[0].categoryTrend = {ok: true, pct: -55, severe: true, warn: true};
  const {chain: chain2} = await runWith(plan, {1: out2, 41: trendOut()});
  assert.equal(synthesize({plan, chain: chain2, blockLabels: BLOCK_LABELS}).conflicts.length, 0);
});

test('环节诊断判"重做"：也单列成对不上', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 2],
    params: {max: 20},
    targets: [{kind: 'asin', id: 'B0AAA'}],
  });
  const {chain} = await runWith(plan, {
    1: selectOut,
    2: {
      id: 'B0AAA',
      label: '重做',
      verdict: 'fail',
      counts: {pass: 2, fail: 3, unknown: 1},
      lines: [{label: '标题字符', value: 120, threshold: 75, unit: ' 字符', status: 'fail', fix: '压到 75 字符以内'}],
      fixes: [],
      verify: [],
    },
  });
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s.conflicts.length, 1);
  assert.match(s.conflicts[0].what, /环节诊断判「重做」/);
  assert.match(s.steps[1].lines[1], /标题字符：现在 120 字符（线 75 字符） → 压到 75 字符以内/);
});

// ── ④ 口径：线索、不算推荐强度、没跑的步骤照实写 ───────────────────

test('只跑了选品：明说线索都只过了初筛、不能说值得做；给出出清单 / 算账 / 记分牌三条命令', async () => {
  const plan = planOf({version: 1, platform: 'amazon', stages: [80], params: {max: 20}, wants: {count: 10}});
  const {chain} = await runWith(plan, {1: selectOut});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  const h = s.headline.join('\n');
  assert.match(h, /这 2 条 线索 都只过了初筛，还没有哪一步单独查过它们：拿货价、头程、关税、专利都没核，不能说值得做/);
  assert.match(h, /这一轮没有能互相对照的步骤，谈不上对不对得上/);
  assert.match(s.actions.join('\n'), /consolidate-picks\.mjs out\/boards\/2026-12-08\/select-demo/);
  assert.ok(s.actions.some((a) => /dive-leads\.mjs --picks=/.test(a)));
  assert.ok(s.actions.some((a) => /track-picks\.mjs --baseline/.test(a)));
  assert.ok(s.actions.some((a) => /品不够：要 10 个，过筛 2 个，差 8 个/.test(a)));
  assert.ok(s.actions.some((a) => /数据不够：深挖算账（到岸成本\/毛利\/首单）（未取）/.test(a)));
  assert.ok(s.caliber.some((k) => /不是推荐强度/.test(k)));
  assert.ok(
    s.caliber.some((k) => k.includes('线索') && /还没算账/.test(k)),
    '带上"线索"是什么意思的那句话',
  );
});

test('提醒按类汇总：大词广告、专利词面命中、类目难进、类目走势没查，各算各的', async () => {
  const plan = planOf({version: 1, platform: 'amazon', stages: [80], params: {max: 20}});
  const {chain} = await runWith(plan, {1: selectOut});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  const labels = s.risks.map((r) => r.label);
  assert.ok(labels.some((l) => l === '大词广告打不动，要靠长尾词或自然流'));
  // 同一种提醒归成一行：专利命中只出一个名字，数它挂在几条上
  const patent = s.risks.find((r) => r.key === 'patent');
  assert.match(patent.label, /主词在专利库词面命中/);
  assert.deepEqual(patent.ids, ['B0AAA']);
  assert.match(
    s.picks.leads[0].flags.find((f) => f.key === 'patent').text,
    /主词「over the door hooks」在专利库词面命中 12 件/,
  );
  assert.ok(labels.some((l) => /类目难进：所在类目评论不多的品分不到量/.test(l)));
  assert.ok(labels.some((l) => l === '类目走势没查（不是查了没数据）'));
  assert.equal(s.risks.length, 4, '大词广告、专利、类目难进、走势没查：四种，不多不少');
  assert.equal(s.picks.crowded.length, 1);
  assert.equal(s.picks.crowded[0].id, 'B0BBB');
  assert.equal(s.picks.leads.length, 1);
  assert.equal(s.picks.pendingCount, 1);
  assert.deepEqual(s.picks.pendingWhy, ['上架不到两个月']);
  const md = renderSynthesis(s);
  assert.match(md, / {2}- ⚠ 大词广告打不动，要靠长尾词或自然流/);
  assert.match(md, /没过初筛的 1 条（待核 \/ 不做），原因最多的是：上架不到两个月/);
});

test('辅助分析被跳过 / 报错：口径里照实写，建议里给补跑；不算链停', async () => {
  const plan = planOf({version: 1, platform: 'amazon', stages: [80, 41], params: {max: 20}});
  const {chain} = await runWith(plan, {1: selectOut});
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s.steps[1].status, 'skipped');
  assert.ok(s.caliber.some((k) => /「趋势拐点分析」没跑：缺品类词.*（缺参数，不是失败）/.test(k)));
  assert.ok(s.actions.some((a) => /补跑「趋势拐点分析」：缺品类词/.test(a)));
  const md = renderSynthesis(s);
  assert.match(md, /\| 趋势拐点分析 \| 数据面 No\.41（趋势体检） \| 跳过：缺品类词/);

  const plan2 = planOf({version: 1, platform: 'amazon', stages: [80, 41], params: {term: 'x', max: 20}});
  const {chain: chain2} = await runWith(plan2, {
    1: selectOut,
    41: () => {
      throw new Error('接口超时');
    },
  });
  const s2 = synthesize({plan: plan2, chain: chain2, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  assert.equal(s2.steps[1].status, 'failed');
  assert.ok(s2.caliber.some(() => /「趋势拐点分析」没跑：接口超时（程序报错，不是判不过）/));
  assert.ok(s2.actions.some((a) => /重跑「趋势拐点分析」/.test(a)));
});

test('一步都没真跑：照实说，渲染不崩，没有线索小节', () => {
  const plan = planOf({version: 1, platform: 'amazon', stages: [41], params: {term: undefined}});
  const chain = {
    results: [
      {step: plan.steps[0], out: {skipped: true, reason: '缺品类词：趋势拐点分析要按这个查（--term=…），先跳过'}},
    ],
    ran: [],
    stopped: false,
  };
  const s = synthesize({plan, chain, blockLabels: BLOCK_LABELS});
  assert.equal(s.headline[0], '这轮一步都没真跑：不是判不过，也不是没问题。');
  const md = renderSynthesis(s);
  assert.match(md, /## 一、结论先行/);
  assert.equal(md.includes('### 线索'), false);
  assert.equal(s.calls, 0);
});

test('没给数量时无从核对够不够；没选出线索时说清为什么', () => {
  const out = selectOut();
  out.answer.asked.count = null;
  out.answer.satisfied = null;
  const plan = planOf({version: 1, platform: 'amazon', stages: [80], params: {max: 20}});
  const chain = {results: [{step: plan.steps[0], out}], ran: ['选品'], stopped: false};
  assert.match(synthesize({plan, chain, blockLabels: BLOCK_LABELS}).headline.join('\n'), /没给数量，无从核对够不够/);

  const empty = selectOut();
  empty.picklist = [];
  empty.summary.byVerdict = {可做: 0, 擦线: 0, 待核: 0, 不做: 0};
  empty.answer.delivered.verdicts = {可做: 0, 擦线: 0, 待核: 0, 不做: 0};
  empty.meta.completion = {status: 'cut', reasons: ['调用上限用满（40/40）']};
  const s = synthesize({
    plan,
    chain: {results: [{step: plan.steps[0], out: empty}], ran: ['选品'], stopped: false},
    blockLabels: BLOCK_LABELS,
  });
  assert.match(s.headline.join('\n'), /这一轮没选出 线索：这一轮没跑完（cut：调用上限用满（40\/40））/);
  assert.equal(renderSynthesis(s).includes('### 线索'), false);
});

test('多平台联合选品：结论先行按平台各报一句线索数，证据里并排一张对照表，明写不横比', async () => {
  const plan = planOf({
    version: 1,
    stages: [80],
    platforms: ['amazon', 'tiktok'],
    params: {max: 20},
    wants: {count: 5},
  });
  const tiktokOut = {
    ...selectOut(),
    meta: {...selectOut().meta, platform: 'tiktok', callsUsed: 40, productSourceLabel: 'TikTok 畅销榜'},
  };
  tiktokOut.answer = {
    ...selectOut().answer,
    asked: {count: 5},
    delivered: {count: 1, verdicts: {可做: 1, 擦线: 0, 待核: 2, 不做: 0}},
    satisfied: false,
    shortfall: {need: 5, got: 1, gap: 4},
  };
  tiktokOut.answer.shortfalls = {products: {need: 5, got: 1, gap: 4}};
  tiktokOut.picklist = [
    {
      id: '1731798750895051454',
      title: 'Nail Art Kit 42000 Pieces',
      verdict: '可做',
      nodeId: '852112',
      market: 'Nail Art',
      price: 18.99,
      salesMonthly: 23036,
      reviewCount: 6723,
      star: 4.8,
    },
  ];
  tiktokOut.markets = [{nodeId: '852112', name: 'Nail Art', status: '候选'}];
  const {chain} = await runWith(plan, {
    1: (step) =>
      String(step.args.platform) === 'tiktok'
        ? tiktokOut
        : {...selectOut(), answer: {...selectOut().answer, asked: {count: 5}}},
  });
  const s = synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS});
  const h = s.headline.join('\n');
  assert.match(
    h,
    /2 个平台各跑了一遍选品：amazon 线索 1 条、tiktok 线索 1 条。各平台的月销、评论数不是一个口径，只并排摆、不横比。/,
  );
  assert.match(h, /你要 5 个（amazon），给了 2 个，不够/);
  assert.match(h, /你要 5 个（tiktok），给了 1 个，不够/);
  assert.deepEqual(
    s.crossPlatform.map((c) => [c.platform, c.leads, c.crowded, c.pending]),
    [
      ['amazon', 1, 1, 1],
      ['tiktok', 1, 0, 0],
    ],
  );
  assert.equal(s.crossPlatform[1].source, 'TikTok 畅销榜');
  const md = renderSynthesis(s);
  assert.match(md, /### 跨平台对照（只并排摆，不横比）/);
  assert.match(md, /\| amazon \| 1 \| 1 \| 1 \| 隐赚榜（低评高销，US） \| 120 \|/);
  assert.match(md, /\| tiktok \| 1 \| 0 \| 0 \| TikTok 畅销榜 \| 40 \|/);
  assert.match(md, /- \*\*1731798750895051454\*\* Nail Art Kit 42000 Pieces｜tiktok｜类目：Nail Art/);
  // 没进入余量这个数的平台不报"缺"
  assert.equal(
    s.risks.some((r) => r.key === 'headroomMissing' && r.ids.includes('1731798750895051454')),
    false,
  );
});

test('渲染出来的六段顺序：结论先行 → 证据 → 对不上 → 风险 → 建议 → 口径', async () => {
  const plan = planOf({
    version: 1,
    platform: 'amazon',
    stages: [80, 41],
    params: {term: 'over the door hooks', max: 20},
  });
  const {chain} = await runWith(plan, {1: selectOut, 41: trendOut()});
  const md = renderSynthesis(synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS}));
  const order = [
    '## 一、结论先行',
    '## 二、数据证据',
    '## 三、对不上的地方',
    '## 四、风险清单',
    '## 五、可执行建议',
    '## 六、口径说明',
  ].map((h) => md.indexOf(h));
  assert.ok(
    order.every((i) => i >= 0),
    md.slice(0, 200),
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.match(md, /站点：amazon US；数据取自 2026-12-08 的接口调用/);
});

// ── ⑤ 风险清单只数线索（2026-12-08 链上真跑：线索 0 条，风险清单却写"4 条"） ──

test('风险清单：标题问的是线索有几条，就只数线索；没过初筛的品单列个数', async () => {
  const base = selectOut();
  const mixed = () => ({
    ...base,
    picklist: [
      {
        id: 'B0LEAD',
        title: 'Kitchen Sponge Holder',
        verdict: '可做',
        nodeId: '16412751',
        market: 'Over-the-Door Hooks',
        price: 12,
        salesMonthly: 300,
        reviewCount: 50,
        star: 4.6,
        adHeavy: true,
      },
      {
        id: 'B0P1',
        title: 'Pending One',
        verdict: '待核',
        nodeId: '16412751',
        market: 'Over-the-Door Hooks',
        price: 9,
        salesMonthly: 40,
        reviewCount: 20,
        star: 4.5,
        adHeavy: true,
        pending: ['上架不到两个月'],
      },
      {
        id: 'B0P2',
        title: 'Pending Two',
        verdict: '待核',
        nodeId: '16412751',
        market: 'Over-the-Door Hooks',
        price: 9,
        salesMonthly: 40,
        reviewCount: 20,
        star: 4.5,
        adHeavy: true,
        pending: ['上架不到两个月'],
      },
    ],
  });
  const plan = planOf({version: 1, platform: 'amazon', stages: [80], params: {max: 20}});
  const {chain} = await runWith(plan, {1: mixed});
  const md = renderSynthesis(synthesize({plan, chain, day: '2026-12-08', blockLabels: BLOCK_LABELS}));
  assert.match(md, /大词广告打不动[^：]*：1 条（B0LEAD）；另外 2 条没过初筛的品也带这条/);

  // 只有没过初筛的品带这条：不写成"2 条"，写成"2 条没过初筛的品也带这条"
  const onlyPending = () => ({...mixed(), picklist: mixed().picklist.slice(1)});
  const {chain: chain2} = await runWith(plan, {1: onlyPending});
  const md2 = renderSynthesis(synthesize({plan, chain: chain2, day: '2026-12-08', blockLabels: BLOCK_LABELS}));
  assert.match(md2, /大词广告打不动[^：]*：2 条没过初筛的品也带这条/);
  assert.ok(!/大词广告打不动[^：]*：2 条（/.test(md2), '线索 0 条时不许写成"2 条"');
});
