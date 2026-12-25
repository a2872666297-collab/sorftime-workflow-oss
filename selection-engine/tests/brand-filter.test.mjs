// tests/brand-filter.test.mjs — 白牌预设：只排"已知大牌"，不排壳品牌通款
//
// 2026-12-02 两轮教训：
//   第一轮：准入四问空转，3M Command 的挂钩被判"可做"。
//   第二轮：改成一刀切"品牌进标题就排" → 91 条全灭，连 KANMANINA 这种壳牌窗帘杆都没了。
// 现在：只排名单里的大牌（知识库显式维护），壳品牌照常进，报告里把品牌标出来让卖家自己核。
import test from 'node:test';
import assert from 'node:assert/strict';
import {brandInTitle, viabilityOf, NARROW} from '../programs/select/rules.mjs';
import {isKnownBrand} from '../knowledge/known-brands.mjs';
import {applyAdmission} from '../programs/select/admission.mjs';

const row = (over = {}) => ({
  title: 'x',
  brand: null,
  salesMonthly: 300,
  price: 15,
  reviewCount: 50,
  star: 4.5,
  ...over,
});
const narrowOn = {...NARROW.product, excludeBranded: true, priceMin: null, priceMax: 20};

test("大牌名单：Command / Chef'n / OXO 认得，壳品牌不认", () => {
  assert.equal(isKnownBrand('Command'), true);
  assert.equal(isKnownBrand('Chef‘n'), true); // 弯引号要归一
  assert.equal(isKnownBrand('OXO'), true);
  assert.equal(isKnownBrand('EDEGG'), false);
  assert.equal(isKnownBrand('KAMANINA'), false);
  assert.equal(isKnownBrand('CoguZed'), false);
  assert.equal(isKnownBrand(''), false);
  // 旅行箱包直营大牌（2026-12-04 核实后补：当天初筛里它的四件套收纳袋被当成可做）
  assert.equal(isKnownBrand('Away'), true);
  assert.equal(isKnownBrand('Away Travel'), true);
  // 只认整词：连在别的词里的 "away" 不算
  assert.equal(isKnownBrand('Getaway Goods'), false);
  assert.equal(isKnownBrand('Faraway Home'), false);
});

test('品牌名写进标题仍然认得出（留着做展示/排查用）', () => {
  assert.equal(brandInTitle('Command', 'Command Medium Black Hooks'), true);
  assert.equal(brandInTitle('Command', 'Commanding heavy duty hooks'), false); // 词边界
});

test('白牌预设：大牌直接硬否决，理由写清品牌名', () => {
  const r = viabilityOf(row({brand: 'Command', title: 'Command Medium Black Hooks'}), {narrow: narrowOn});
  assert.equal(
    r.hard.some((x) => /大牌（Command）/.test(x)),
    true,
  );
});

test('白牌预设：壳品牌通款照常过判（不因为"有品牌"就杀）', () => {
  const r = viabilityOf(row({brand: 'KAMANINA', title: 'Curtain Rods for Windows 32-80 Inch'}), {narrow: narrowOn});
  assert.equal(
    r.hard.some((x) => /大牌/.test(x)),
    false,
  );
});

test('没开 excludeBranded 的预设不受影响', () => {
  const r = viabilityOf(row({brand: 'Command', title: 'Command Hooks'}), {
    narrow: {...NARROW.product, excludeBranded: false},
  });
  assert.equal(
    r.hard.some((x) => /大牌/.test(x)),
    false,
  );
});

test('准入：大牌未确认授权 → 降待核', () => {
  const rows = [{verdict: '可做', brand: 'Command', price: 14.99}];
  applyAdmission(rows, {capitalCapUsd: 500, ownBrand: false, brandAuthorized: false});
  assert.equal(rows[0].verdict, '待核');
});

test('准入：壳品牌不降级（通款可以贴自己牌子卖）', () => {
  const rows = [{verdict: '可做', brand: 'KAMANINA', price: 15}];
  applyAdmission(rows, {capitalCapUsd: 500, ownBrand: false});
  assert.equal(rows[0].verdict, '可做');
});

test('准入：明确没授权的大牌 → 直接不做', () => {
  const rows = [{verdict: '可做', brand: 'Command', brandAuthorized: false, price: 14.99}];
  const stats = applyAdmission(rows, {capitalCapUsd: 500});
  assert.equal(rows[0].verdict, '不做');
  assert.equal(stats.blocked, 1);
});
