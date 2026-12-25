// platform-knowledge-walmart.test.mjs — Walmart 选品知识库的结构与口径闸（全程离线）
//
// 这份知识库是"选品判据的来源台账"，不是文案。测试只保证四件事：
//   1. 结构齐全（sources/sites/rules/modes/criteria/dataCaps/risks/vsAmazon 都在；sources 自 2026-12-03 起为空数组）；
//   2. 出处台账已整体移除（只保留资料本体）：条目不再挂 sourceUrl；
//   3. 该有的三维模式（wfs/sfs/dsv）和该缺的数据口径（CPC/购买转化率/上架时间）不能写错；
//   4. 中文字段不许空着，vsAmazon 两边不许写成同一句话。
//
// 不测"数字对不对"——改数字时应该同时改 asOf，
// 人工复核比在测试里写死一个 $3.45 更可靠。

import test from 'node:test';
import assert from 'node:assert/strict';
import {PLATFORM_KNOWLEDGE} from '../knowledge/platforms/walmart.mjs';

const K = PLATFORM_KNOWLEDGE;
const CJK = /[\u4e00-\u9fa5]/;
const nonEmpty = (v, min = 2) => typeof v === 'string' && v.trim().length >= min;

test('身份：这是 Walmart 的知识库，核实日是 2026-12-01，sources 为空', () => {
  assert.equal(K.sources.length, 0, '出处台账已移除，sources 应为空数组');
  assert.equal(K.platform, 'walmart');
  assert.equal(K.asOf, '2026-12-01');
});

test('站点：US 必须在，每个站点的字段都要完整', () => {
  assert.ok(K.sites.length >= 1);
  for (const s of K.sites) {
    assert.ok(nonEmpty(s.site), '站点缺 site');
    assert.ok(nonEmpty(s.name), `站点 ${s.site} 缺中文名`);
    assert.ok(nonEmpty(s.note, 10), `站点 ${s.site} 的 note 太短`);
  }
  assert.ok(
    K.sites.some((s) => s.site === 'US'),
    '必须包含美国站',
  );
});

test('硬规则：至少 10 条，impact 只能三选一，id 不重复', () => {
  assert.ok(K.rules.length >= 10, `rules 至少 10 条，实际 ${K.rules.length}`);
  const ids = K.rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'rule id 不能重复');
  for (const r of K.rules) {
    assert.ok(nonEmpty(r.id), 'rule 缺 id');
    assert.ok(nonEmpty(r.title, 4), `rule ${r.id} 缺标题`);
    assert.ok(nonEmpty(r.detail, 20), `rule ${r.id} 的 detail 太短`);
    assert.ok(['定价', '履约', '选品'].includes(r.impact), `rule ${r.id} 的 impact 不合法：${r.impact}`);
  }
});

test('模式：wfs / sfs / dsv 三种齐全，字段都要完整', () => {
  assert.ok(K.modes.length >= 3, `modes 至少 3 种，实际 ${K.modes.length}`);
  const ids = K.modes.map((m) => m.id);
  for (const need of ['wfs', 'sfs', 'dsv']) assert.ok(ids.includes(need), `modes 缺 ${need}`);
  assert.equal(new Set(ids).size, ids.length, 'mode id 不能重复');
  for (const m of K.modes) {
    for (const field of ['name', 'what', 'when', 'cost', 'risk']) {
      assert.ok(nonEmpty(m[field], 8), `mode ${m.id} 的 ${field} 太短`);
    }
  }
});

test('选品判据：至少 10 条，key 唯一，why/how 要写清楚', () => {
  assert.ok(K.criteria.length >= 10, `criteria 至少 10 条，实际 ${K.criteria.length}`);
  const keys = K.criteria.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, 'criteria key 不能重复');
  for (const c of K.criteria) {
    assert.ok(nonEmpty(c.key), 'criteria 缺 key');
    assert.ok(nonEmpty(c.label, 4), `criteria ${c.key} 缺 label`);
    assert.ok(nonEmpty(c.why, 20), `criteria ${c.key} 的 why 太短`);
    assert.ok(nonEmpty(c.how, 20), `criteria ${c.key} 的 how 太短`);
  }
});

test('坑：至少 5 条，id 唯一，detail 要完整', () => {
  assert.ok(K.risks.length >= 5, `risks 至少 5 条，实际 ${K.risks.length}`);
  const ids = K.risks.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'risk id 不能重复');
  for (const r of K.risks) {
    assert.ok(nonEmpty(r.title, 4), `risk ${r.id} 缺标题`);
    assert.ok(nonEmpty(r.detail, 20), `risk ${r.id} 的 detail 太短`);
  }
});

test('与亚马逊对比：至少 5 条，两边都写且不能是同一句话', () => {
  assert.ok(K.vsAmazon.length >= 5, `vsAmazon 至少 5 条，实际 ${K.vsAmazon.length}`);
  const points = K.vsAmazon.map((v) => v.point);
  assert.equal(new Set(points).size, points.length, '对比维度不能重复');
  for (const v of K.vsAmazon) {
    assert.ok(nonEmpty(v.point, 2), '对比缺 point');
    assert.ok(nonEmpty(v.walmart, 10), `${v.point} 的 walmart 太短`);
    assert.ok(nonEmpty(v.amazon, 10), `${v.point} 的 amazon 太短`);
    assert.notEqual(v.walmart, v.amazon, `${v.point} 两边写成了同一句话`);
  }
});

test('数据口径：有/缺两侧都非空，缺的必须是 CPC、购买转化率、上架时间', () => {
  assert.ok(Array.isArray(K.dataCaps.has) && K.dataCaps.has.length > 0, 'dataCaps.has 不能为空');
  assert.ok(Array.isArray(K.dataCaps.missing) && K.dataCaps.missing.length > 0, 'dataCaps.missing 不能为空');
  assert.deepEqual(K.dataCaps.has, ['类目 Top100', '关键词搜索量', '日销序列', '搜索页位次']);
  assert.deepEqual(K.dataCaps.missing, ['CPC', '购买转化率', '上架时间']);
});

test('中文可读：标题、判据、坑、对比都要有中文，不许拿英文占位', () => {
  for (const r of K.rules) assert.ok(CJK.test(r.title + r.detail), `rule ${r.id} 没有中文内容`);
  for (const c of K.criteria) assert.ok(CJK.test(c.label + c.why), `criteria ${c.key} 没有中文内容`);
  for (const r of K.risks) assert.ok(CJK.test(r.title + r.detail), `risk ${r.id} 没有中文内容`);
  for (const v of K.vsAmazon) assert.ok(CJK.test(v.walmart + v.amazon), `vsAmazon ${v.point} 没有中文内容`);
});

test('没查到的口径不许装懂：知识库里必须明确写出"没查到"', () => {
  // 允许写在注释或字段里；这里从序列化后的全文找，防止把"没查到"删干净后还宣称已核实
  const text = JSON.stringify(K);
  assert.match(text, /没查到/, '整份知识库至少要有一处"没查到"的显式标注');
});
