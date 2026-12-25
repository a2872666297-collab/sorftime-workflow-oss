// tests/seller-profile.test.mjs — 卖家画像：什么都不说也能跑，说了就按说的跑
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PROFILE,
  CAPITAL_TIERS,
  PLAYBOOKS,
  recommendPlaybook,
  checkPlaybookFit,
  resolveProfile,
  renderProfileHeader,
  renderSensitivity,
  renderProfileSensitivity,
  profileLine,
  saveProfileFile,
  loadProfileFile,
  estimateCredits,
} from '../programs/seller-profile.mjs';
import {tempDir} from './_tmpdir.mjs';

test('什么都不说：L3，全部按默认画像跑，不报错', () => {
  const r = resolveProfile();
  assert.equal(r.level, 'L3');
  assert.equal(r.given.length, 0);
  assert.equal(r.assumed.length, Object.keys(DEFAULT_PROFILE).length);
  assert.equal(r.profile.platform, 'amazon');
  assert.equal(r.profile.capitalCapUsd, 500);
  assert.match(renderProfileHeader(r), /全部按默认画像/);
});

test('说了一部分：L2，说了的生效、没说的标成假设', () => {
  const r = resolveProfile({capitalCapUsd: 3000, mode: '精品'});
  assert.equal(r.level, 'L2');
  assert.equal(r.profile.capitalCapUsd, 3000);
  assert.equal(r.profile.mode, '精品');
  assert.ok(r.assumed.includes('platform'));
  const md = renderProfileHeader(r);
  assert.match(md, /假设/);
  assert.match(md, /\$3000/);
});

test('说全了：L1，不拿默认值覆盖卖家说的', () => {
  const full = {
    platform: 'walmart',
    site: 'US',
    mode: '精品',
    capitalCapUsd: 20000,
    factory: true,
    ownBrand: true,
    brandAuthorized: false,
    goal: '做品牌',
    myShop: 'A123456789',
  };
  const r = resolveProfile(full);
  assert.equal(r.level, 'L1');
  assert.equal(r.assumed.length, 0);
  assert.equal(r.profile.factory, true);
  assert.match(renderProfileHeader(r), /自有品牌/);
});

test('占位符和空值不算卖家说的', () => {
  const r = resolveProfile({platform: '<待确认>', mode: '', capitalCapUsd: null});
  assert.equal(r.level, 'L3');
});

test('资金三档情景：不追问，按档给对照', () => {
  assert.equal(CAPITAL_TIERS.length, 3);
  const md = renderSensitivity();
  assert.match(md, /试水档/);
  assert.match(md, /备货档/);
  assert.match(md, /会翻盘/);
});

test('一行画像：有工厂/自有品牌要体现出来', () => {
  const line = profileLine(resolveProfile({factory: true, ownBrand: true}));
  assert.match(line, /有工厂/);
  assert.match(line, /自有品牌/);
});

test('没说打法：按画像推荐主推+备选+翻盘条件，不是默认铺货一刀切', () => {
  const trial = recommendPlaybook({...DEFAULT_PROFILE, capitalCapUsd: 500});
  assert.equal(trial.primary.id, '铺货');
  assert.match(trial.why, /低客单/);
  assert.match(trial.flip, /精铺/);

  const mid = recommendPlaybook({...DEFAULT_PROFILE, capitalCapUsd: 3000});
  assert.equal(mid.primary.id, '精铺', '$3,000 应该推精铺，不是铺货');

  const pro = recommendPlaybook({...DEFAULT_PROFILE, capitalCapUsd: 20000, factory: true});
  assert.equal(pro.primary.id, '精品', '有钱+有工厂应该推精品');
  assert.ok(pro.alternative);
});

test('说了打法：够条件就按他说的跑，不够条件就摆两条路，不硬顶也不盲从', () => {
  const rich = checkPlaybookFit('精品', {...DEFAULT_PROFILE, capitalCapUsd: 20000, factory: true});
  assert.equal(rich.ok, true);
  assert.ok(rich.notes.some((n) => n.includes('启动条件')));
  assert.ok(rich.options[0].includes('按 精品 跑'));

  const poor = checkPlaybookFit('精品', {...DEFAULT_PROFILE, capitalCapUsd: 500});
  assert.equal(poor.ok, false);
  assert.ok(poor.notes.some((n) => n.includes('条件不够')));
  assert.ok(
    poor.options.some((o) => o.includes('先跑')),
    '要给出降级路径',
  );
  assert.ok(
    poor.options.some((o) => o.includes('加资源')),
    '也要给出加资源路径',
  );

  const unknown = checkPlaybookFit('乱说的打法', DEFAULT_PROFILE);
  assert.equal(unknown.ok, false);
  assert.ok(unknown.notes[0].includes('不认识'));
});

test('四种打法都有门槛数字和注意事项', () => {
  for (const id of ['铺货', '精铺', '精品', '品牌化']) {
    assert.ok(PLAYBOOKS[id].minCapitalUsd > 0);
    assert.ok(PLAYBOOKS[id].capitalHint);
    assert.ok(PLAYBOOKS[id].watch, id + ' 缺注意事项');
  }
});

test('画像能存能读：卖家说过一次就不用重说；坏了不拦路', () => {
  const dir = tempDir('dsh-profile-');
  assert.equal(loadProfileFile(dir), null, '没存过要返回 null');
  const saved = saveProfileFile({...DEFAULT_PROFILE, platform: 'temu', capitalCapUsd: 3000}, dir);
  assert.equal(saved.platform, 'temu');
  const back = loadProfileFile(dir);
  assert.equal(back.platform, 'temu');
  assert.equal(back.capitalCapUsd, 3000);
  assert.equal(back.junk, undefined, '不认识的字段不落盘');
});

test('预算预估：和额度守卫同一个公式——每个环节按调用上限 × 平台最常见的单价（2026-12-04 并成一套）', () => {
  // 环节程序（listing / keywords 等）默认上限 20 次；亚马逊最常见的单价 2 积分
  const a = estimateCredits(['listing', 'keywords'], 'amazon');
  assert.equal(a.calls, 40);
  assert.equal(a.credits, 80);
  assert.equal(a.per, 2);
  const b = estimateCredits(['listing'], 'shopee');
  assert.equal(b.calls, 20);
  assert.equal(b.credits, 40);
  // 选品按选品程序自己的默认上限（250 次），不是另写的一张表
  const s = estimateCredits(['select'], 'amazon');
  assert.equal([s.calls, s.credits].join(','), '250,500');
  const byProgram = estimateCredits([{stage: {program: 'select', blockKey: 'selection'}, args: {}}], 'amazon');
  assert.equal(byProgram.calls, 250, '计划里的步骤带程序名：按程序认，不靠环节名');
  // 步骤里显式给了 --max 就按它算
  const m = estimateCredits([{stage: {program: 'stage', blockKey: 'listing'}, args: {max: '5'}}], 'amazon');
  assert.equal(m.calls, 5);
  assert.deepEqual(estimateCredits([], 'amazon'), {calls: 0, credits: 0, per: 2});
});

test('画像敏感性：按当前预算说清往上走一步放开什么，不画饼', () => {
  const low = renderProfileSensitivity(resolveProfile({capitalCapUsd: 500}));
  assert.match(low, /\$2,000/);
  assert.match(low, /精铺/);
  const mid = renderProfileSensitivity(resolveProfile({capitalCapUsd: 3000}));
  assert.match(mid, /有工厂或自有品牌/);
  const high = renderProfileSensitivity(resolveProfile({capitalCapUsd: 20000, factory: true, ownBrand: true}));
  assert.equal(high.includes('预算到 $2,000'), false, '已经过了这档就别重复提');
});
