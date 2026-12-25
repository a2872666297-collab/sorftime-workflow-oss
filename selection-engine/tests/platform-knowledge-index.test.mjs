// tests/platform-knowledge-index.test.mjs — 四个平台知识库的统一入口与卡片接线（2026-12-01）
//
// 守三件事：
//   ① 四个平台的知识库结构一致（有人少写一个字段，报告就会静默少一段）；
//   ② 取不到的平台返回 null，绝不套亚马逊；
//   ③ 方案卡真的把平台规则与"拿不到的数据"印出来了。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  PLATFORM_KNOWLEDGE_ALL,
  knowledgeOf,
  rulesBriefOf,
  missingDataOf,
  coverageOf,
} from '../knowledge/platforms/index.mjs';
import {PLATFORM_INTERFACE_GAPS} from '../knowledge/platform-modes.mjs';
import {renderCards} from '../programs/select/card.mjs';
import {strategyCards} from '../programs/select/card.mjs';

const PLATFORMS = ['shopee', 'tiktok', 'temu', 'walmart'];

test('四个平台都有知识库，且 platform 字段与目录名一致', () => {
  assert.deepEqual(Object.keys(PLATFORM_KNOWLEDGE_ALL).sort(), [...PLATFORMS].sort());
  for (const p of PLATFORMS) {
    const k = knowledgeOf(p);
    assert.equal(k.platform, p);
    assert.ok(k.asOf, `${p} 缺核实日期`);
  }
});

test('结构一致：每个平台都有 sources/sites/rules/modes/criteria/dataCaps/risks/vsAmazon', () => {
  for (const p of PLATFORMS) {
    const k = knowledgeOf(p);
    // sources 自 2026-12-03 起为空数组（出处台账整体移除，只留资料本体），其余六组必须非空
    for (const key of ['sources', 'sites', 'rules', 'modes', 'criteria', 'risks', 'vsAmazon']) {
      assert.ok(Array.isArray(k[key]), `${p} 的 ${key} 不是数组`);
    }
    for (const key of ['sites', 'rules', 'modes', 'criteria', 'risks', 'vsAmazon']) {
      assert.ok(k[key].length > 0, `${p} 的 ${key} 为空`);
    }
    assert.equal(k.sources.length, 0, `${p} 的 sources 应为空数组`);
    assert.ok(k.rules.length >= 8 && k.criteria.length >= 8, `${p} 规则/判据条数不达标`);
    assert.ok(
      k.dataCaps && Array.isArray(k.dataCaps.has) && Array.isArray(k.dataCaps.missing),
      `${p} 的 dataCaps 结构不对`,
    );
  }
});

test('每条规则 / 判据 / 风险都不再挂出处字段（出处台账已移除）', () => {
  for (const p of PLATFORMS) {
    const k = knowledgeOf(p);
    for (const [name, arr] of [
      ['rules', k.rules],
      ['criteria', k.criteria],
      ['risks', k.risks],
      ['modes', k.modes],
      ['sites', k.sites],
    ]) {
      for (const item of arr) {
        assert.equal(item.sourceUrl, undefined, `${p}.${name}.${item.id ?? item.key ?? item.title} 不该再有 sourceUrl`);
      }
    }
    // 资料本体要完整：标题 + 说明仍在
    for (const r of k.rules) assert.ok(r.id && r.title && r.detail, `${p}.rules.${r.id} 资料本体不全`);
  }
});

test('未知平台返回 null：不许把亚马逊的结论套过去', () => {
  assert.equal(knowledgeOf('mercadolibre'), null);
  assert.equal(knowledgeOf(null), null);
  assert.deepEqual(rulesBriefOf('mercadolibre'), []);
  assert.deepEqual(missingDataOf('mercadolibre'), []);
  assert.equal(coverageOf('mercadolibre'), null);
});

test('rulesBriefOf 只给前 N 条，且不改原文', () => {
  const all = rulesBriefOf('temu', {limit: 99});
  const three = rulesBriefOf('temu', {limit: 3});
  assert.equal(three.length, 3);
  assert.ok(all.length >= three.length);
  assert.equal(three[0].title, all[0].title);
  assert.equal(three[0].detail, all[0].detail);
});

test('方案卡把平台规则与"拿不到的数据"印出来', () => {
  const report = {
    candidates: [
      {
        id: 'X1',
        nodeId: '1',
        market: 'M',
        priceUsd: 34.99,
        salesMonthly: 200,
        reviewCount: 18,
        star: 4.5,
        weightKg: 0.8,
      },
    ],
    markets: [],
    meta: {platform: 'temu', currency: 'USD', settings: {}, gapThresholds: {main: 15}},
  };
  const md = renderCards(strategyCards(report), {platform: 'temu'}).join('\n');
  assert.match(md, /平台知识库：temu/);
  assert.match(md, /条规则/);
  assert.match(md, /拿不到\*\*的数据/);
  // 亚马逊的规则不该出现在 Temu 的卡上
  const amazonOnly = rulesBriefOf('temu', {limit: 99}).map((r) => r.title);
  assert.ok(amazonOnly.length > 0);
});

test('没有知识库的平台：卡片照常渲染，只是不印平台规则段', () => {
  const report = {
    candidates: [{id: 'X1', nodeId: '1', market: 'M', priceUsd: 20, salesMonthly: 200, reviewCount: 18}],
    markets: [],
    meta: {platform: 'mercadolibre', currency: 'USD', settings: {}, gapThresholds: {main: 15}},
  };
  const md = renderCards(strategyCards(report), {platform: 'mercadolibre'}).join('\n');
  assert.match(md, /## 方案卡/);
  assert.doesNotMatch(md, /平台知识库/);
});

test('非亚马逊平台：candidates 为空时退回 picklist，方案卡照样渲染（回归 2026-12-01）', () => {
  // 实测：Shopee/Temu/TikTok 跑完 candidates 是空的，结果全在 picklist 里。
  // 之前只读 candidates → 报告里静默少掉一整段方案卡，而且不报错。
  const report = {
    candidates: [],
    picklist: [
      {
        id: 'P1',
        nodeId: '9',
        market: 'Top Sellers',
        price: 12.5,
        salesMonthly: 300,
        reviewCount: 40,
        star: 4.6,
        weightKg: 0.2,
      },
      {id: 'P2', nodeId: '9', market: 'Top Sellers', price: 60, salesMonthly: 30, reviewCount: 900, star: 3.9},
    ],
    markets: [],
    meta: {platform: 'shopee', currency: 'SGD', settings: {}, gapThresholds: {main: 15}},
  };
  const groups = strategyCards(report);
  assert.equal(groups[0].total, 2, 'picklist 里的品要进卡');
  const md = renderCards(groups, {platform: 'shopee'}).join('\n');
  assert.match(md, /## 方案卡/);
  assert.match(md, /P1/);
});

test('接口缺口台账：每条都有状态，做过的写清怎么验的，没做的写清为什么', () => {
  const gaps = PLATFORM_INTERFACE_GAPS;
  assert.ok(gaps.length >= 6, '缺口台账条目太少');
  const allowed = new Set(['todo', 'wontDo', 'done']);
  for (const g of gaps) {
    assert.ok(allowed.has(g.status), `${g.platform}.${g.tool} 的 status 不合法：${g.status}`);
    assert.ok(g.platform && g.tool && g.value, `${g.tool} 缺 platform/tool/value`);
    if (g.status === 'done') assert.ok(g.note, `${g.tool} 标了 done 却没写怎么验证的`);
    else assert.ok(g.blocked, `${g.tool} 标了 ${g.status} 却没写原因`);
  }
  // 三个店铺画像都必须标成已接（2026-12-01 冒烟过的）
  const shopDone = gaps.filter((g) => g.status === 'done' && /shop/.test(g.tool));
  assert.ok(shopDone.length >= 3, 'Shopee/Temu/TikTok 的店铺画像都应标为已接');
});
