// tests/admission.test.mjs — 准入四问：钱、证、牌、货
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {admissionOf, admissionLine, applyAdmission, ADMISSION, BASIS} from '../programs/select/admission.mjs';

test('钱不够：首批超过首单上限', () => {
  const r = admissionOf({price: 129, capitalUsd: 4800, costUsd: 32, title: 'Storage box', brand: ''});
  assert.equal(r.ok, false);
  assert.ok(r.fails.some((f) => f.code === 'capital'));
});

test('带电/儿童/食品接触：明确没证才不做，没核过进未核', () => {
  const no = admissionOf({
    price: 69,
    capitalUsd: 300,
    costUsd: 20,
    title: 'Vacuum Garment Steamer for Clothes',
    brand: '',
    certConfirmed: false,
  });
  assert.equal(no.ok, false);
  assert.ok(no.fails.some((f) => f.code === 'cert' && f.label === '认证没确认'));

  const unknown = admissionOf({price: 69, capitalUsd: 300, costUsd: 20, title: 'Vacuum Garment Steamer', brand: ''});
  assert.equal(
    unknown.fails.some((f) => f.code === 'cert'),
    false,
    '没核过不许当成没证',
  );
  assert.ok(unknown.unknowns.some((u) => u.includes('证书')));

  const ok = admissionOf({
    price: 69,
    capitalUsd: 300,
    costUsd: 20,
    title: 'Vacuum Garment Steamer',
    brand: '',
    certConfirmed: true,
  });
  assert.equal(
    ok.fails.some((f) => f.code === 'cert'),
    false,
  );
  assert.equal(
    ok.unknowns.some((u) => u.includes('证书')),
    false,
  );
});

test('品牌货没授权才不做；自有品牌/没核不算不做', () => {
  const no = admissionOf({
    price: 69,
    capitalUsd: 300,
    costUsd: 20,
    title: 'CHI Steam Iron',
    brand: 'CHI',
    brandAuthorized: false,
    certConfirmed: true,
  });
  assert.equal(no.ok, false);
  assert.ok(no.fails.some((f) => f.code === 'brand'));

  const unknown = admissionOf({
    price: 69,
    capitalUsd: 300,
    costUsd: 20,
    title: 'CHI Steam Iron',
    brand: 'CHI',
    certConfirmed: true,
  });
  assert.equal(
    unknown.fails.some((f) => f.code === 'brand'),
    false,
    '没核过不许当成没授权',
  );
  assert.ok(unknown.unknowns.some((u) => u.includes('品牌')));

  const authed = admissionOf({
    price: 69,
    capitalUsd: 300,
    costUsd: 20,
    title: 'CHI Steam Iron',
    brand: 'CHI',
    brandAuthorized: true,
    certConfirmed: true,
  });
  assert.equal(
    authed.fails.some((f) => f.code === 'brand'),
    false,
  );
});

test('货源不可信：进"未核"，不当成品不行（数据不能用 ≠ 品不能做）', () => {
  const low = admissionOf({price: 129, capitalUsd: 300, costUsd: 0.42, title: 'Storage box', brand: ''});
  assert.equal(
    low.fails.some((f) => f.code === 'supply'),
    false,
    '不能因为匹配错就判品不行',
  );
  assert.ok(low.unknowns.some((u) => u.includes('货源不可信')));
  const parts = admissionOf({
    price: 47,
    capitalUsd: 300,
    costUsd: 3.56,
    title: 'Door Sweep Brush',
    brand: '',
    supplierTitle: '适用于家用吸尘器配件大全',
  });
  assert.ok(parts.unknowns.some((u) => u.includes('货源不可信')));
});

test('四问都过才 ok；缺数据进 unknowns，不冒充通过', () => {
  const pass = admissionOf({price: 20, capitalUsd: 300, costUsd: 6, title: 'Door Sweep Brush Aluminum', brand: ''});
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.fails, []);
  assert.match(admissionLine(pass), /四问都过/);

  const missing = admissionOf({price: 20, title: 'Door Sweep Brush', brand: ''});
  assert.equal(missing.ok, true, '缺资金/成本不算不过，是"未核"');
  assert.ok(missing.unknowns.length >= 2);
  assert.match(admissionLine(missing), /仍有未核/);
});

test('门槛数字集中在 ADMISSION，便于一处改', () => {
  assert.equal(ADMISSION.capitalCapUsd, 500);
  assert.ok(ADMISSION.certCategories.test('toy'));
  assert.ok(ADMISSION.certCategories.test('cosmetic'));
});

test('每条规矩都带依据说明，且分得清平台政策和自己定的线（不再带出处链接）', () => {
  for (const key of ['capital', 'cert', 'brand', 'supply']) {
    assert.ok(BASIS[key], key + ' 缺依据');
    assert.ok(Array.isArray(BASIS[key].sources), key + ' sources 要是数组');
    assert.ok(/平台政策|项目自定线|行业口径/.test(BASIS[key].kind), key + ' 没标依据类型');
    // 出处台账已于 2026-12-03 移除：条目只留 what，不再带 url
    for (const s of BASIS[key].sources) assert.equal(s.url, undefined, key + ' 的依据不该再带 url');
  }
  assert.ok(BASIS.cert.sources.length >= 1, '认证依据要有说明');
  assert.ok(BASIS.brand.sources.length >= 1, '品牌授权依据要有说明');
  assert.equal(ADMISSION.supplyFloorPct, 5, '货源门槛按行业 COGS 25–40% 反推，不再是 2.5%');
});

test('接进流程：钱/证/牌不过的候选改判不做，货源未核只记录', () => {
  const candidates = [
    {
      id: 'A',
      title: 'Vacuum Garment Steamer',
      brand: 'Nscntr',
      price: 129,
      capital: {cashRequiredUsd: 4800},
      decision: {verdict: '可做', stop: []},
    },
    {
      id: 'B',
      title: 'Door Sweep Brush',
      brand: 'Frienda',
      price: 47,
      capital: {cashRequiredUsd: 240},
      decision: {verdict: '待核', stop: []},
    },
    {
      id: 'C',
      title: 'Door Sweep Brush',
      brand: 'X',
      price: 47,
      capital: {cashRequiredUsd: 240},
      decision: {verdict: '可做', stop: []},
      supplyMatch: {same: false},
    },
  ];
  const stats = applyAdmission(candidates);
  assert.equal(candidates[0].decision.verdict, '不做', '钱/证/牌不过 → 不做');
  assert.equal(candidates[0].decision.verdictBeforeAdmission, '可做');
  assert.ok(candidates[0].admission.fails.length > 0);
  assert.equal(candidates[1].decision.verdict, '待核', '只有未核项时不改判');
  assert.ok(candidates[1].admission.unknowns.length > 0);
  assert.ok(
    candidates[2].admission.unknowns.some((u) => u.includes('不同款')),
    '货源不同款进未核',
  );
  assert.equal(stats.blocked, 1);
});

test('自有品牌/有授权：品牌不再当障碍；没核过也不误导', () => {
  const base = {price: 60, capitalUsd: 300, costUsd: 20, title: 'box', brand: 'MyBrand'};
  assert.ok(
    admissionOf(base).unknowns.some((u) => u.includes('品牌')),
    '默认要标未核',
  );
  assert.equal(
    admissionOf(base, {ownBrand: true}).unknowns.some((u) => u.includes('品牌')),
    false,
    '自有品牌不该再标',
  );
  assert.equal(
    admissionOf(base, {brandAuthorized: true}).unknowns.some((u) => u.includes('品牌')),
    false,
  );
  // 明确没授权且不是自有品牌，仍然不做
  const no = admissionOf({...base, brandAuthorized: false}, {ownBrand: false});
  assert.ok(no.fails.some((f) => f.code === 'brand'));
});

test('首单预算档开了软模式：超预算不判死，标成未核（可分批/降起订量）', () => {
  const soft = admissionOf(
    {price: 60, capitalUsd: 4800, costUsd: 20, title: 'Storage box', brand: '', certConfirmed: true},
    {capitalCapUsd: 1400, budgetSoft: true},
  );
  assert.equal(
    soft.fails.some((f) => f.code === 'capital'),
    false,
  );
  assert.ok(soft.unknowns.some((u) => u.includes('超预算档') && u.includes('分批')));
  const hard = admissionOf(
    {price: 60, capitalUsd: 4800, costUsd: 20, title: 'Storage box', brand: '', certConfirmed: true},
    {capitalCapUsd: 1400},
  );
  assert.ok(
    hard.fails.some((f) => f.code === 'capital'),
    '没开软模式还是硬拦',
  );
});
