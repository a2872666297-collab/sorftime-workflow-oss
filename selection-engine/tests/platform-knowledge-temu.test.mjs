// platform-knowledge-temu.test.mjs — Temu 选品知识库的守卫测试（2026-12-01 建）
//
// 这份测试不是在测"代码对不对"，是在测**知识库有没有退化成一本通用选品手册**：
//   - 出处台账已于 2026-12-03 整体移除（只保留资料本体）：条目不再挂 sourceUrl，sources 恒为空数组；
//   - criteria.why 必须写出"为什么对 Temu 成立"，写成亚马逊通用常识就拦下来；
//   - 四种模式一个都不能少，缺一种就等于把一类卖家的账算错；
//   - vsAmazon 两边不许写成同一句话（那等于没对比）。
//
// 纪律：这里只校验结构与正文完整性，不校验"数字对不对"，

import test from 'node:test';
import assert from 'node:assert/strict';
import {PLATFORM_KNOWLEDGE} from '../knowledge/platforms/temu.mjs';

const K = PLATFORM_KNOWLEDGE;

/** 允许的 impact 取值：知识库只写这三类影响，多出来的一律当写错。 */
const IMPACTS = new Set(['定价', '履约', '选品']);

test('骨架：platform 是 temu、asOf 是核实日，七组资料都在且长度达标，sources 为空', () => {
  assert.equal(K.sources.length, 0, '出处台账已移除，sources 应为空数组');
  assert.equal(K.platform, 'temu');
  assert.equal(K.asOf, '2026-12-01', 'asOf 是联网核实日，改数据要改这个日期');
  assert.ok(K.sites.length >= 1, '站点清单不能空');
  assert.ok(K.rules.length >= 5, `硬规则至少 5 条，现在 ${K.rules.length}`);
  assert.equal(K.modes.length >= 4, true, `模式至少 4 种，现在 ${K.modes.length}`);
  assert.ok(K.criteria.length >= 8, `判据至少 8 条，现在 ${K.criteria.length}`);
  assert.ok(K.risks.length >= 5, `坑至少 5 条，现在 ${K.risks.length}`);
  assert.ok(K.vsAmazon.length >= 5, `与亚马逊的差异至少 5 条，现在 ${K.vsAmazon.length}`);
});

test('规则：id 唯一、impact 只取 定价/履约/选品、标题与正文非空', () => {
  const ids = new Set();
  for (const r of K.rules) {
    assert.match(r.id, /^[a-z0-9-]+$/, `规则 id 建议用 kebab-case：${r.id}`);
    assert.ok(!ids.has(r.id), `规则 id 重复：${r.id}`);
    ids.add(r.id);
    assert.equal(typeof r.title, 'string');
    assert.ok(r.title.length >= 4, `规则标题太短：${r.id}`);
    assert.ok(r.detail.length >= 30, `规则正文太短，讲不清机制：${r.id}`);
    assert.ok(IMPACTS.has(r.impact), `impact 只能取 定价/履约/选品：${r.id} = ${r.impact}`);
  }
  // 三类影响都要有，否则说明这套规则只在谈一个维度
  for (const impact of IMPACTS) {
    assert.ok(
      K.rules.some((r) => r.impact === impact),
      `没有一条 ${impact} 类规则`,
    );
  }
});

test('模式：full / semiY1 / semiY2 / local 四种一个都不能少，五段式都写了', () => {
  const ids = K.modes.map((m) => m.id);
  for (const need of ['full', 'semiY1', 'semiY2', 'local']) {
    assert.ok(ids.includes(need), `缺模式：${need}`);
  }
  assert.equal(new Set(ids).size, ids.length, '模式 id 重复');
  for (const m of K.modes) {
    // name 是短标签（如"全托管"），只要求非空；其余四段必须是能读的句子
    assert.ok(typeof m.name === 'string' && m.name.length >= 2, `模式 ${m.id} 缺中文名`);
    for (const field of ['what', 'when', 'cost', 'risk']) {
      assert.ok(typeof m[field] === 'string' && m[field].length >= 20, `模式 ${m.id} 的 ${field} 写得太空`);
    }
    // cost 必须谈钱或账期，否则等于没写代价
    assert.match(m.cost, /保证金|佣金|账期|仓储|尾程/, `模式 ${m.id} 的 cost 没写实质代价`);
  }
});

test('判据：key 唯一、why/how 都写了、why 必须是"对 Temu 成立"的理由', () => {
  const keys = new Set();
  // why 里要出现 Temu 这套机制的关键词；只写"市场需求大"这种通用话会被这条拦下
  const TEMU_SPECIFIC = /Temu|平台|核价|比价|托管|流量|集货仓|海外仓/;
  for (const c of K.criteria) {
    assert.match(c.key, /^[a-z0-9-]+$/, `判据 key 建议 kebab-case：${c.key}`);
    assert.ok(!keys.has(c.key), `判据 key 重复：${c.key}`);
    keys.add(c.key);
    assert.ok(c.label.length >= 4, `判据 label 太短：${c.key}`);
    assert.ok(c.why.length >= 40, `判据 why 太短，没说清为什么：${c.key}`);
    assert.ok(c.how.length >= 20, `判据 how 太短，没法照着做：${c.key}`);
    assert.match(c.why, TEMU_SPECIFIC, `判据 ${c.key} 的 why 没提到 Temu 的机制，像亚马逊通用常识`);
  }
});

test('坑：id 唯一，且每条都写清"会发生什么"而不是只报风险名', () => {
  const ids = new Set();
  for (const r of K.risks) {
    assert.match(r.id, /^[a-z0-9-]+$/, `风险 id 建议 kebab-case：${r.id}`);
    assert.ok(!ids.has(r.id), `风险 id 重复：${r.id}`);
    ids.add(r.id);
    assert.ok(r.title.length >= 4, `风险标题太短：${r.id}`);
    assert.ok(r.detail.length >= 40, `风险正文太短，没写清后果：${r.id}`);
  }
});

test('与亚马逊对比：point 唯一，两侧都非空且不是同一句话', () => {
  const points = new Set();
  for (const v of K.vsAmazon) {
    assert.ok(v.point.length >= 2, '对比维度名不能空');
    assert.ok(!points.has(v.point), `对比维度重复：${v.point}`);
    points.add(v.point);
    assert.ok(typeof v.temu === 'string' && v.temu.length >= 20, `对比 ${v.point} 的 temu 侧太短`);
    assert.ok(typeof v.amazon === 'string' && v.amazon.length >= 20, `对比 ${v.point} 的 amazon 侧太短`);
    assert.notEqual(v.temu, v.amazon, `对比 ${v.point} 两侧写成了一样的话`);
    assert.notEqual(v.temu.trim(), v.amazon.trim());
  }
  // 定价权 / 流量 / 品牌 是任务书点名要对比的三件事
  for (const need of ['定价权', '流量分配', '品牌价值']) {
    assert.ok(points.has(need), `缺与亚马逊的关键对比维度：${need}`);
  }
});

test('数据口径：has / missing 两侧都不空、不重叠，且 missing 不偷偷混进 has', () => {
  const has = K.dataCaps.has;
  const missing = K.dataCaps.missing;
  assert.ok(Array.isArray(has) && has.length >= 1, 'has 不能空');
  assert.ok(Array.isArray(missing) && missing.length >= 1, 'missing 不能空');
  for (const x of has.concat(missing)) {
    assert.ok(typeof x === 'string' && x.length >= 2, `口径名不合法：${JSON.stringify(x)}`);
  }
  for (const x of missing) {
    assert.ok(!has.includes(x), `同一个口径同时出现在 has 和 missing：${x}`);
  }
  // Temu 接口没有的这三项，写在 missing 里就是提醒报告别拿亚马逊的同名字段顶上
  for (const need of ['CPC', '单品重量', '购买转化率']) {
    assert.ok(missing.includes(need), `missing 里要有 ${need}（Temu 接口没有这个口径）`);
  }
});

test('站点：每条有 site / name / note，site 码不重复', () => {
  const sites = new Set();
  for (const s of K.sites) {
    assert.match(s.site, /^[A-Z]{2}$/, `站点码建议用两位大写：${s.site}`);
    assert.ok(!sites.has(s.site), `站点重复：${s.site}`);
    sites.add(s.site);
    assert.ok(s.name.length >= 2, `站点缺中文名：${s.site}`);
    assert.ok(s.note.length >= 20, `站点 ${s.site} 的 note 太短，没写对选品的影响`);
  }
});
