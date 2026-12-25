// platform-knowledge-shopee.test.mjs — Shopee 平台知识库 + 店铺画像接口的守门测试（2026-12-01）
//
// 这份测试防的是三件事：
//   1. 知识库退化成"几句形容词"——所以规则/判据/坑/模式/站点的条数与正文长度都要达标
//      （出处台账已于 2026-12-03 整体移除，只保留资料本体；sources 恒为空数组，不再登记链接）；
//   3. shopProfile 又变成"声明了 caps 但没方法"——所以直接把适配器方法跑一遍，看它到底调了哪个工具。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const {PLATFORM_KNOWLEDGE, KNOWLEDGE_SOURCES} = await import('../knowledge/platforms/shopee.mjs');

const K = PLATFORM_KNOWLEDGE;
const DAY = '2026-12-01';

test('平台标识与核实日期：这是 Shopee 的知识库，不是亚马逊改名', () => {
  assert.equal(K.platform, 'shopee');
  assert.equal(K.asOf, '2026-12-01', '核实日期要写死，过期了要重核');
  // 出处台账已于 2026-12-03 整体移除（只保留资料本体）：对外导出的 KNOWLEDGE_SOURCES 与 sources 都是空数组
  assert.equal(KNOWLEDGE_SOURCES.length, 0, '出处台账已移除，KNOWLEDGE_SOURCES 应为空');
  assert.equal(K.sources.length, 0, '出处台账已移除，sources 应为空');
});

test('深度达标：sites≥5 / rules≥8 / modes≥2 / criteria≥8 / risks≥5 / vsAmazon≥5', () => {
  const need = {sites: 5, rules: 8, modes: 2, criteria: 8, risks: 5, vsAmazon: 5};
  for (const [key, min] of Object.entries(need)) {
    assert.ok(Array.isArray(K[key]), `${key} 必须是数组`);
    assert.ok(K[key].length >= min, `${key} 只有 ${K[key].length} 条，至少要 ${min} 条`);
  }
});

test('rule/criteria/risk/mode/site 都不再挂出处字段（资料本体保留）', () => {
  const blocks = [
    ['rules', K.rules],
    ['criteria', K.criteria],
    ['risks', K.risks],
    ['modes', K.modes],
    ['sites', K.sites],
  ];
  for (const [name, list] of blocks) {
    for (const entry of list) {
      assert.equal(entry.sourceUrl, undefined, `${name} 的 ${entry.id ?? entry.key ?? entry.site} 不该再有 sourceUrl`);
    }
  }
});

test('凡是写了百分比或天数的条目，正文都要在（数字是资料本体，不能因为去出处被一起删掉）', () => {
  const entries = [...K.rules, ...K.criteria, ...K.risks, ...K.modes, ...K.sites];
  const withNumbers = entries.filter((e) =>
    Object.values(e).some((v) => typeof v === 'string' && (v.includes('%') || v.includes('天'))),
  );
  assert.ok(withNumbers.length >= 8, '知识库里得有实打实的数字条目，不能全是形容词');
});

test('criteria 的 key 唯一；rule/risk/mode 的 id 唯一（重复会让报告串行）', () => {
  const uniq = (list, field, name) => {
    const seen = new Set();
    for (const item of list) {
      const v = String(item[field] ?? '');
      assert.ok(v.length > 0, `${name} 有一条缺 ${field}`);
      assert.ok(!seen.has(v), `${name} 出现重复 ${field}：${v}`);
      seen.add(v);
    }
  };
  uniq(K.criteria, 'key', 'criteria');
  uniq(K.rules, 'id', 'rules');
  uniq(K.risks, 'id', 'risks');
  uniq(K.modes, 'id', 'modes');
});

test('criteria 每条都要写清：为什么这条对 Shopee 成立、缺数据时怎么核', () => {
  for (const c of K.criteria) {
    assert.ok(String(c.label ?? '').trim().length > 0, `${c.key} 缺 label`);
    assert.ok(String(c.why ?? '').trim().length > 20, `${c.key} 的 why 太短，等于没解释`);
    assert.ok(String(c.how ?? '').trim().length > 15, `${c.key} 没写缺数据时怎么核`);
  }
});

test('vsAmazon：每条两边都非空、且不能是同一句话（不许把亚马逊那套换个名字）', () => {
  const filler = /和亚马逊一样|与亚马逊相同|同亚马逊|同上|一样/g;
  for (const row of K.vsAmazon) {
    const point = String(row.point ?? '');
    const s = String(row.shopee ?? '').trim();
    const a = String(row.amazon ?? '').trim();
    assert.ok(point.length > 0, 'vsAmazon 缺 point');
    assert.ok(s.length > 0 && a.length > 0, `${point} 有一边是空的`);
    assert.notEqual(s, a, `${point}：两边写成一样了，这条等于没说`);
    assert.doesNotMatch(s, filler, `${point}：shopee 侧出现"和亚马逊一样"这类废话`);
    assert.doesNotMatch(a, filler, `${point}：amazon 侧出现"和亚马逊一样"这类废话`);
    assert.ok(s.length >= 15 && a.length >= 15, `${point} 两边都要写到能据以判断的长度`);
  }
});

test('modes：每条都要写清什么时候用、花什么钱、踩什么雷', () => {
  for (const m of K.modes) {
    assert.ok(String(m.name ?? '').trim().length > 0, `${m.id} 缺 name`);
    for (const field of ['what', 'when', 'cost', 'risk']) {
      assert.ok(String(m[field] ?? '').trim().length > 10, `mode ${m.id} 的 ${field} 太短`);
    }
  }
});

test('dataCaps：has 与 missing 都要有内容，且不能自相矛盾', () => {
  assert.ok(Array.isArray(K.dataCaps?.has) && K.dataCaps.has.length >= 5, 'has 至少要写 5 条');
  assert.ok(Array.isArray(K.dataCaps?.missing) && K.dataCaps.missing.length >= 5, 'missing 至少要写 5 条');
  const overlap = K.dataCaps.has.filter((h) => K.dataCaps.missing.includes(h));
  assert.deepEqual(overlap, [], `同一项不能既说能采又说采不到：${overlap.join('、')}`);
  // 缺什么必须点名到"算不了"，不能写一句"数据有限"糊过去
  const missingText = K.dataCaps.missing.join('｜');
  for (const key of ['CPC', '重量', '退货率']) {
    assert.ok(missingText.includes(key), `missing 里要点名 ${key} 这类硬缺口`);
  }
});

test('sites：八个站点齐全，每条都有站点特点', () => {
  const sites = K.sites.map((s) => s.site);
  for (const s of ['SG', 'MY', 'TH', 'VN', 'ID', 'PH', 'TW', 'BR']) {
    assert.ok(sites.includes(s), `缺站点 ${s}`);
  }
  for (const s of K.sites) {
    assert.ok(String(s.name ?? '').trim().length > 0, `${s.site} 缺中文名`);
    assert.ok(String(s.note ?? '').trim().length > 30, `${s.site} 的 note 太短，写不出站点差异`);
  }
});

test('shopProfile 接上了：caps 声明、方法存在、空参数不白花调用', async () => {
  const {createAdapter} = await import('../programs/select/adapters/shopee.mjs');
  const a = createAdapter({site: 'SG', cacheRoot: mkdtempSync(join(tmp, 'cache-')), day: DAY});
  assert.equal(a.caps.shopProfile, true, 'caps 必须声明 shopProfile');
  assert.equal(typeof a.getShopProfile, 'function', '声明了 caps 就必须有方法');
  assert.equal(await a.getShopProfile(''), null);
  assert.equal(await a.getShopProfile(null), null);
  assert.equal(await a.getShopProfile(), null);
});

test('getShopProfile 走 shopee_shop_request：按店铺 ID 取数，当天再调走缓存', async () => {
  const calls = fakeMcp((tool) =>
    tool === 'shopee_shop_request' ? fixture('shopee.shop_request.1238597944') : undefined,
  );
  const {createAdapter} = await import('../programs/select/adapters/shopee.mjs');
  const {startRun} = await import('../platforms/core/budget.mjs');
  startRun({label: 'platform-knowledge-shopee-test', maxCalls: 10});
  const adapter = createAdapter({site: 'SG', cacheRoot: mkdtempSync(join(tmp, 'cache-')), day: DAY});

  const shop = await adapter.getShopProfile('1238597944');
  assert.equal(calls.length, 1, '要真调一次');
  assert.equal(calls[0].tool, 'shopee_shop_request');
  assert.equal(calls[0].args.shop_id, '1238597944');
  assert.equal(calls[0].args.site, 'SG');
  assert.equal(shop.id, '1238597944');
  assert.equal(shop.name, 'My Choice Official Store');

  const again = await adapter.getShopProfile('1238597944');
  assert.equal(calls.length, 1, '同一天同一个店铺不该重复花额度');
  assert.deepEqual(again, shop);
});
