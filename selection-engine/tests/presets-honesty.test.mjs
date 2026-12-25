// tests/presets-honesty.test.mjs — 预设自述与实现必须一致，不许嘴上说 ≤$20、代码写 15–20
//
// 为什么要有它：2026-12-02 发现铺货预设的 basis 写着"售价 ≤$20"，
// 实际因为基线注入了 priceMin:15，跑成了 $15–20 的 5 块钱窗，
// 73% 的淘汰都栽在这条线上——而且没人发现，因为自述和实现分开写。
import test from 'node:test';
import assert from 'node:assert/strict';
import {SELECT_PRESETS, BASIS_CITED} from '../programs/select/presets.mjs';
import {NARROW} from '../programs/select/rules.mjs';

const presets = Object.entries(SELECT_PRESETS).map(([key, p]) => ({key, ...p}));

/** 把预设的 product 线按基线合并，得到"实际生效"的值 */
const effectiveProduct = (preset) => ({...NARROW.product, ...(preset.product ?? {})});

test('自述里的售价上限，必须等于实际生效的 priceMax', () => {
  const bad = [];
  for (const p of presets) {
    // 必须带 $：不然"履约费占售价 ≤25%"这种百分比会被误当成价格线
    const m = String(p.basis ?? '').match(/售价\s*≤\s*\$(\d+(?:\.\d+)?)/);
    if (!m) continue;
    const stated = Number(m[1]);
    const actual = effectiveProduct(p).priceMax;
    if (actual !== stated) bad.push(`${p.key}：说 ≤$${stated}，实际 priceMax=${actual}`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('自述里的售价下限，必须等于实际生效的 priceMin', () => {
  const bad = [];
  for (const p of presets) {
    const m = String(p.basis ?? '').match(/售价\s*≥\s*\$(\d+(?:\.\d+)?)/);
    if (!m) continue;
    const stated = Number(m[1]);
    const actual = effectiveProduct(p).priceMin;
    if (actual !== stated) bad.push(`${p.key}：说 ≥$${stated}，实际 priceMin=${actual}`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('自述里的评论上限，必须等于实际生效的 reviewMax', () => {
  const bad = [];
  for (const p of presets) {
    const m = String(p.basis ?? '').match(/评论\s*≤\s*(\d+)|同款评论\s*≤\s*(\d+)/);
    if (!m) continue;
    const stated = Number(m[1] ?? m[2]);
    const actual = effectiveProduct(p).reviewMax;
    if (actual !== stated) bad.push(`${p.key}：说 评论≤${stated}，实际 reviewMax=${actual}`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('自述只说上限（没提下限）时，不许偷偷塞一个下限', () => {
  // 这就是 2026-12-02 那个 bug 的形状：basis 写"售价 ≤$20"，
  // 代码只覆写 priceMax，基线里的 priceMin:15 留了下来 → 实际跑成 $15–20 的 5 块钱窗。
  const bad = [];
  for (const p of presets) {
    const b = String(p.basis ?? '');
    const hasMax = /售价\s*≤\s*\$(\d+)/.test(b);
    const hasMin = /售价\s*≥\s*\$(\d+)/.test(b);
    if (!hasMax || hasMin) continue;
    const actual = effectiveProduct(p).priceMin;
    if (actual !== null) bad.push(`${p.key}：自述只给了上限，实际却有 priceMin=${actual}`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('声称有外部出处的预设必须登记，不许只在 basis 里含糊一提', () => {
  const bad = [];
  for (const p of presets) {
    const claims = /官方|法规|业内|来源|调研|G2|CPSC|FCC|Prop ?65/.test(String(p.basis ?? ''));
    if (claims && !BASIS_CITED[p.key]) bad.push(`${p.key}：basis 提到外部依据但没进 BASIS_CITED`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('现在一条外部出处都没登记——这就是实情，别装作有', () => {
  // 这条测试的意义：把"全是自定"这件事钉在测试里。以后补了出处，改动这里才说明有进展。
  assert.deepEqual(Object.keys(BASIS_CITED), []);
  assert.equal(presets.length, 38);
});
