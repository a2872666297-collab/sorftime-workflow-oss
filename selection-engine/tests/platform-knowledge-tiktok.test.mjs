// tests/platform-knowledge-tiktok.test.mjs — TikTok Shop 平台知识库的守门测试（2026-12-01）
//
// 这份知识库是"联网核实过的事实层"，不是凭记忆写的经验帖。所以测试守四件事：
//   ① 结构不能缺：数组长度、字段、唯一 id —— 少一条就报错；
//   ② 出处台账已于 2026-12-03 整体移除（只保留资料本体）：条目不再挂 sourceUrl，sources 恒为空数组；

//   ③ 不许拿空话凑数：vsAmazon 两边都要写、且不能写成同一句；mode 必须有 when/cost/risk；
//   ④ 查不到就写查不到的纪律：dataCaps 的 missing 不能为空 —— 一个 18 个工具的接口集
//      不可能什么都有，承认缺口比假装完整有用。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PLATFORM_KNOWLEDGE} from '../knowledge/platforms/tiktok.mjs';

const K = PLATFORM_KNOWLEDGE;
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

test('平台标识与核实日期：platform=tiktok、asOf=2026-12-01', () => {
  assert.equal(K.platform, 'tiktok');
  assert.equal(K.asOf, '2026-12-01');
  // 顶层结构必须齐全：下游按这些键取知识，少一个键就等于少一段
  assert.ok(Array.isArray(K.sources) && K.sources.length === 0, 'sources 应为空数组（出处已移除）');
  for (const key of ['sites', 'rules', 'modes', 'criteria', 'risks', 'vsAmazon']) {
    assert.ok(Array.isArray(K[key]), `${key} 必须是数组`);
    assert.ok(K[key].length > 0, `${key} 不能为空`);
  }
  assert.ok(
    K.dataCaps && Array.isArray(K.dataCaps.has) && Array.isArray(K.dataCaps.missing),
    'dataCaps 要 has/missing 两个数组',
  );
});

test('sites：每个站点有 site/name/note，且包含美国站', () => {
  assert.ok(K.sites.length >= 1);
  const codes = new Set();
  for (const s of K.sites) {
    assert.ok(nonEmpty(s.site), '站点缺 site');
    assert.ok(nonEmpty(s.name), `${s.site} 缺中文名`);
    assert.ok(nonEmpty(s.note), `${s.site} 缺 note（费率/物流/口径都要写清）`);
    assert.ok(!codes.has(s.site), `站点重复：${s.site}`);
    codes.add(s.site);
  }
  assert.ok(codes.has('US'), '美国站必须在列表里（TikTok 最大市场）');
});

test('rules ≥ 8，每条 id/title/detail/impact 齐全，且不再挂出处', () => {
  assert.ok(K.rules.length >= 8, `rules 至少 8 条，现在 ${K.rules.length}`);
  const ids = new Set();
  for (const r of K.rules) {
    for (const f of ['id', 'title', 'detail', 'impact']) {
      assert.equal(r.sourceUrl, undefined, `rule ${r.id} 不该再有 sourceUrl`);
      assert.ok(nonEmpty(r[f]), `rule ${r.id ?? '?'} 缺 ${f}`);
    }
    assert.ok(!ids.has(r.id), `rule id 重复：${r.id}`);
    ids.add(r.id);
    // impact 不是 title 的复读：至少要说清"所以选品时该怎么做"
    assert.notEqual(r.impact, r.title, `rule ${r.id} 的 impact 不能等于 title`);
  }
});

test('modes ≥ 4，四种内容/渠道模式齐全，每条都有 when/cost/risk', () => {
  assert.ok(K.modes.length >= 4, `modes 至少 4 条，现在 ${K.modes.length}`);
  const ids = K.modes.map((m) => m.id);
  for (const required of ['affiliate', 'selfLive', 'shortVideo', 'mall']) {
    assert.ok(ids.includes(required), `四种模式里缺 ${required}`);
  }
  for (const m of K.modes) {
    for (const f of ['id', 'name', 'what', 'when', 'cost', 'risk']) {
      assert.equal(m.sourceUrl, undefined, `mode ${m.id} 不该再有 sourceUrl`);
      assert.ok(nonEmpty(m[f]), `mode ${m.id ?? '?'} 缺 ${f}`);
    }
    // when/cost/risk 必须是三件不同的事，不能一句话复制三遍
    assert.equal(new Set([m.when, m.cost, m.risk]).size, 3, `mode ${m.id} 的 when/cost/risk 不能重复`);
  }
});

test('criteria ≥ 8，key 唯一，why/how 齐全', () => {
  assert.ok(K.criteria.length >= 8, `criteria 至少 8 条，现在 ${K.criteria.length}`);
  const keys = new Set();
  for (const c of K.criteria) {
    for (const f of ['key', 'label', 'why', 'how']) {
      assert.equal(c.sourceUrl, undefined, `criteria ${c.key} 不该再有 sourceUrl`);
      assert.ok(nonEmpty(c[f]), `criteria ${c.key ?? '?'} 缺 ${f}`);
    }
    assert.ok(!keys.has(c.key), `criteria key 重复：${c.key}`);
    keys.add(c.key);
    // why 回答"为什么这条对 TikTok 成立"，how 回答"缺数据怎么核"，不能写成同一句
    assert.notEqual(c.why, c.how, `criteria ${c.key} 的 why 与 how 不能相同`);
  }
});

test('risks ≥ 5，id 唯一，detail 齐全', () => {
  assert.ok(K.risks.length >= 5, `risks 至少 5 条，现在 ${K.risks.length}`);
  const ids = new Set();
  for (const r of K.risks) {
    for (const f of ['id', 'title', 'detail']) {
      assert.equal(r.sourceUrl, undefined, `risk ${r.id} 不该再有 sourceUrl`);
      assert.ok(nonEmpty(r[f]), `risk ${r.id ?? '?'} 缺 ${f}`);
    }
    assert.ok(!ids.has(r.id), `risk id 重复：${r.id}`);
    ids.add(r.id);
  }
});

test('dataCaps：has 与 missing 都非空，且不能自相矛盾', () => {
  assert.ok(K.dataCaps.has.length > 0, 'has 不能为空');
  assert.ok(K.dataCaps.missing.length > 0, 'missing 不能为空——接口集不可能什么都有，承认缺口比假装完整有用');
  const has = new Set(K.dataCaps.has.map((s) => s.trim()));
  const missing = new Set(K.dataCaps.missing.map((s) => s.trim()));
  assert.equal(has.size, K.dataCaps.has.length, 'has 里有重复项');
  assert.equal(missing.size, K.dataCaps.missing.length, 'missing 里有重复项');
  // 同一个能力不能既说"有"又说"没有"
  for (const m of missing) assert.ok(!has.has(m), `dataCaps 自相矛盾：${m}`);
  // CPC/转化率/重量这些是我们明确拿不到的，必须在 missing 里（下游要靠它写"没采到"）
  const joined = K.dataCaps.missing.join('｜');
  for (const needle of ['CPC', '转化率', '重量']) {
    assert.ok(joined.includes(needle), `missing 里要写明没有 ${needle}`);
  }
});

test('vsAmazon ≥ 5，每条 tiktok 与 amazon 都写了，且不是同一句', () => {
  assert.ok(K.vsAmazon.length >= 5, `vsAmazon 至少 5 条，现在 ${K.vsAmazon.length}`);
  const points = new Set();
  for (const v of K.vsAmazon) {
    assert.ok(nonEmpty(v.point), 'vsAmazon 缺 point');
    assert.ok(nonEmpty(v.tiktok), `${v.point} 缺 tiktok 一栏`);
    assert.ok(nonEmpty(v.amazon), `${v.point} 缺 amazon 一栏`);
    assert.notEqual(v.tiktok.trim(), v.amazon.trim(), `${v.point} 两边写成了一样，等于没对比`);
    assert.ok(!points.has(v.point), `vsAmazon 对比维度重复：${v.point}`);
    points.add(v.point);
  }
  // 必须点到"货找人 / 人找货"这个本质差异（这是本轮调研的核心结论）
  const all = K.vsAmazon.map((v) => `${v.tiktok}${v.amazon}`).join('');
  assert.ok(/货找人/.test(all), 'vsAmazon 里要写明 TikTok 是"货找人"');
  assert.ok(/人找货/.test(all), 'vsAmazon 里要写明亚马逊是"人找货"');
});

test('口径交叉：成交结构的三套公开口径都被写进知识库', () => {
  // 美区渠道结构公开口径互相打架，这是本轮最重要的核实结论之一。
  // 如果哪天有人把它"统一"成一个数，等于把口径问题藏起来了。
  const all = JSON.stringify(K);
  assert.ok(all.includes('51.4%'), '要保留商城 51.4% 口径');
  assert.ok(all.includes('8.2%'), '要保留直播 8.2% 口径');
  assert.ok(all.includes('14天') || all.includes('14 天'), '要写明 14 天达人归因窗口');
  assert.ok(/口径/.test(all), '知识库要提醒口径差异');
});

test('适配器接线：caps.shopProfile=true，getShopProfile 存在且空名不查', async () => {
  // 知识库写了"店铺画像可采"，就要有一条测试盯住适配器真的接上了；
  // 不然下一轮有人删掉 caps 或方法，报告会静默退回"没采到"。
  const {createAdapter} = await import('../programs/select/adapters/tiktok.mjs');
  const a = createAdapter({site: 'US', cacheRoot: 'out/test-cache', day: '2026-12-01'});
  assert.equal(a.caps.shopProfile, true);
  assert.equal(typeof a.getShopProfile, 'function');
  // 空店铺名必须直接返回 null（不发请求、不落缓存）
  assert.equal(await a.getShopProfile(null), null);
  assert.equal(await a.getShopProfile(''), null);
});
