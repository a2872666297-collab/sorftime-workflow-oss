// tests/entry-gate.test.mjs — 入口关卡：选品没有商品链接也必须能跑；没跑就说没跑（不花积分）
//
// 2026-12-02 真跑踩到的：route --ask --run 把"选品"当成必须有 ASIN，新手入局（没链接）
// 一步没跑，却打印"这轮跑完了"并写了 passed 清单。这个文件盯住两件事不再回退。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runnableStep, runChain, renderStopGuidance} from '../programs/route.mjs';
import {planFromAsk} from '../programs/plan.mjs';
import {validateAsk} from '../programs/ask.mjs';
import {missingDirectionArg, SELECT_PRESETS} from '../programs/select/presets.mjs';

const askOf = (raw) => {
  const v = validateAsk(raw);
  assert.equal(v.ok, true, v.errors.join('；'));
  return v.ask;
};
const selectStep = (preset, extra = {}) => ({
  stage: {num: 1, name: '选品', program: 'select', blockKey: 'select'},
  args: {preset, ...extra},
});

test('选品：没商品链接也能跑（新手入局的入口就是没链接）', () => {
  for (const preset of [
    'selection-low-barrier',
    'selection-white-label',
    'selection-hidden-profit-index',
    'walmart-blue-ocean',
    'temu-blue-ocean',
    'shopee-blue-ocean',
  ]) {
    assert.equal(runnableStep(selectStep(preset)).ok, true, preset);
  }
});

test('ask 路径：新手没点名品类、没链接 → 计划不缺东西、第一步能跑', () => {
  const p = planFromAsk(
    askOf({
      version: 1,
      platform: 'amazon',
      stages: [1],
      preset: 'selection-low-barrier',
      params: {'capital-cap': 1400},
    }),
  );
  assert.equal(p.missing.length, 0);
  assert.equal(
    p.questions.some((q) => /有具体商品吗/.test(q)),
    false,
    '选品不该追问商品链接',
  );
  assert.equal(runnableStep(p.steps[0]).ok, true);
});

test('先有品才能跑的仍然拦：环节剧本、单品档案', () => {
  const stage = {stage: {num: 2, name: 'Listing 诊断', program: 'stage', blockKey: 'listing'}, args: {}};
  const dive = {stage: {num: 79, name: '商业投资决策与动态风控', program: 'dive'}, args: {}};
  assert.match(runnableStep(stage).reason, /缺商品/);
  assert.match(runnableStep(dive).reason, /缺商品/);
  assert.equal(runnableStep({stage: {num: 79, name: 'x', program: 'dive'}, args: {id: 'B0X'}}).ok, true);
  assert.equal(runnableStep({stage: {num: 79, name: 'x', program: 'brief'}, args: {}}).ok, true, '日报不需要商品');
});

test('从词来的打法：没词就跳过并说要词；给了词就能跑', () => {
  const reddit = runnableStep(selectStep('reddit-demand-mining'));
  assert.equal(reddit.ok, false);
  assert.match(reddit.reason, /缺产品词/);
  assert.doesNotMatch(reddit.reason, /ASIN/);
  assert.equal(runnableStep(selectStep('reddit-demand-mining', {term: 'neck pain'})).ok, true);
  // needsTerm 的可以用 --directions 顶替，和 select.mjs 自己的检查一致
  assert.equal(runnableStep(selectStep('selection-ali1688-sourcing')).ok, false);
  assert.equal(runnableStep(selectStep('selection-ali1688-sourcing', {directions: 'yoga mat'})).ok, true);
  // Reddit 的只认 --term
  assert.equal(runnableStep(selectStep('reddit-demand-mining', {directions: 'yoga mat'})).ok, false);
});

test('ask 点了从词来的打法却没给词：计划里要问词', () => {
  const p = planFromAsk(askOf({version: 1, platform: 'amazon', stages: [1], preset: 'reddit-demand-mining'}));
  assert.ok(p.missing.some((m) => /产品词或痛点词/.test(m)));
  assert.ok(p.questions.some((q) => /产品名或痛点词/.test(q)));
});

test('missingDirectionArg：不认识的预设不乱拦；38 条里只有"从词来"的要词', () => {
  assert.equal(missingDirectionArg('no-such-preset'), null);
  assert.equal(missingDirectionArg(undefined), null, '没点预设按默认档，能盲扫');
  const need = Object.entries(SELECT_PRESETS)
    .filter(([k]) => missingDirectionArg(k))
    .map(([k]) => k)
    .sort();
  assert.deepEqual(need, ['reddit-demand-mining', 'selection-ali1688-sourcing', 'tiktok-similar-product']);
});

test('链：跳过的、报错的不算"跑了"', async () => {
  const steps = [
    {stage: {num: 1, name: '选品', program: 'select', blockKey: 'select'}, args: {preset: 'reddit-demand-mining'}},
    {stage: {num: 2, name: 'Listing 诊断', blockKey: 'listing'}, args: {id: 'B0X'}},
  ];
  // 入口那一层先过 runnableStep：缺词的标记跳过；过了关的才交给 runner
  const gateThen = (run) => async (step) => {
    const ok = runnableStep(step);
    return ok.ok ? run(step) : {label: null, skipped: true, reason: ok.reason};
  };
  const chain = await runChain(steps, {
    runner: gateThen(async () => {
      throw new Error('接口炸了');
    }),
  });
  assert.equal(chain.results[0].out.skipped, true, '缺词的那步被跳过');
  assert.equal(chain.results[1].out.label, '执行失败');
  assert.deepEqual(chain.ran, []);
  const ok = await runChain(steps, {runner: gateThen(async () => ({label: '合格'}))});
  assert.deepEqual(ok.ran, ['Listing 诊断'], '跳过的不进"跑了"，真跑的进');
});

test('清单：一步都没跑就说没跑，不说"跑完了"', () => {
  const skippedOnly = renderStopGuidance({
    stopped: false,
    ran: [],
    results: [
      {step: {stage: {name: '选品', num: 1}}, out: {skipped: true, reason: '缺产品词：选品 这个打法要按词查，先跳过'}},
    ],
  });
  assert.match(skippedOnly, /一步都没跑/);
  assert.doesNotMatch(skippedOnly, /跑完了/);
  assert.match(skippedOnly, /没有一步真跑/);
  assert.match(skippedOnly, /--term=/);

  const failedOnly = renderStopGuidance({
    stopped: false,
    ran: [],
    results: [{step: {stage: {name: 'Listing 诊断'}}, out: {label: '执行失败', error: '接口炸了'}}],
  });
  assert.match(failedOnly, /没有跑出任何结论/);
  assert.match(failedOnly, /没跑成的步骤/);
  assert.match(failedOnly, /接口炸了/);
  assert.doesNotMatch(failedOnly, /各环节结论/, '报错不是结论');

  const mixed = renderStopGuidance({
    stopped: false,
    ran: ['选品'],
    results: [
      {step: {stage: {name: '选品'}}, out: {label: '有 3 个能测的', calls: 20}},
      {
        step: {stage: {name: '品牌布局', program: 'stage'}},
        out: {skipped: true, reason: '缺商品：品牌布局 需要有 ASIN 或链接，先跳过'},
      },
    ],
  });
  assert.match(mixed, /这轮跑完了/);
  assert.match(mixed, /跳过的步骤/);
});
