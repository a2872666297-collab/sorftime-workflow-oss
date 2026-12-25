// tests/net-margin.test.mjs — 净利情景：粗毛利 → 扣关税/退货/广告后的三档判定
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {grossFromDossier, netScenarios, scanDiveDir, renderNetTable, supplySuspicion} from '../programs/net-margin.mjs';

test('成本没算全的 dossier 不许当数字用', () => {
  assert.equal(
    grossFromDossier({totals: {complete: false, price: 44.99, grossProfit: 38.24}}),
    null,
    'complete=false 必须丢',
  );
  assert.equal(grossFromDossier({totals: {complete: true, price: 69.97, grossProfit: 46.17}}).gross, 46.17);
  assert.equal(grossFromDossier({}), null);
});

test('退货与广告按比例扣，关税三档情景', () => {
  const r = netScenarios({price: 100, gross: 50});
  assert.equal(r.returns, 12.8, '退货 12.8% × 100');
  assert.equal(r.ad, 12, '广告 12% × 100');
  assert.deepEqual(
    r.scenarios.map((s) => s.net),
    [25.2, 20.2, 15.2],
  );
  assert.equal(r.verdict, '可做');
});

test('判定线：5% 税后仍为正 → 可做；只在 0% 税为正 → 擦线；都负 → 不做', () => {
  assert.equal(netScenarios({price: 100, gross: 40}).verdict, '可做');
  assert.equal(netScenarios({price: 100, gross: 26}).verdict, '擦线'); // 26-12.8-12=1.2；5% 税后 -3.8
  assert.equal(netScenarios({price: 100, gross: 20}).verdict, '不做');
});

test('自定义退货率/广告比例', () => {
  const r = netScenarios({price: 100, gross: 50}, {returnRate: 0.05, adRate: 0.1});
  assert.equal(r.returns, 5);
  assert.equal(r.ad, 10);
});

test('目录扫描：算不全的进 skipped，不进表', async () => {
  // 2026-12-10 改：以前拿 out/dive/2026-12-02 那一轮真跑的输出当夹具，out/ 一清就红。
  // 夹具必须是造的，不是留着的真数据——这样清目录不会把测试带坏。
  const {mkdtempSync, writeFileSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'net-margin-'));
  const dossier = (id, price, goodsUsd, extra = {}) => ({
    product: {id, title: 'Test Product'},
    totals: {price, grossProfit: price - goodsUsd - 8, complete: true, fbaSharePct: 22},
    costLines: [{key: 'goods', usd: goodsUsd}],
    ...extra,
  });
  writeFileSync(join(dir, 'good.json'), JSON.stringify({dossier: dossier('B0GOOD1', 30, 6)}));
  writeFileSync(
    join(dir, 'partial.json'),
    JSON.stringify({dossier: {product: {id: 'B0PART'}, totals: {complete: false}}}),
  );
  writeFileSync(join(dir, 'doubt.json'), JSON.stringify({dossier: dossier('B0DOUBT', 30, 0.1)}));
  writeFileSync(join(dir, 'broken.json'), 'not json');
  const r = scanDiveDir(dir);
  assert.deepEqual(
    r.rows.map((x) => x.asin),
    ['B0GOOD1'],
  );
  assert.equal(r.skipped.length, 3, `三个算不全的都要列出来：${JSON.stringify(r.skipped)}`);
  assert.ok(r.skipped.some((s) => /成本没算全/.test(s.reason)));
  assert.ok(r.skipped.some((s) => /货源可疑/.test(s.reason)));
  assert.ok(r.skipped.some((s) => /json 读不了/.test(s.reason)));
  for (const row of r.rows) {
    assert.ok(Number.isFinite(row.price) && row.price > 0, '表里的每个品都要有售价');
    assert.ok(Number.isFinite(row.gross), '表里的每个品都要有粗毛利');
    assert.ok(['可做', '擦线', '不做'].includes(row.verdict));
  }
  const md = renderNetTable(r);
  assert.match(md, /净利\(5%\)/);
  assert.equal(md.includes('undefined'), false);
});

test('货源可疑：货款占比过低或 1688 标题像配件，都要挡掉', () => {
  const dossier = (price, goods) => ({
    totals: {price, grossProfit: 10},
    costLines: [{key: 'goods', usd: goods}],
    product: {title: 'Vacuum Garment Steamer'},
  });
  assert.match(String(supplySuspicion(dossier(129, 0.42), {quote: {title: '扫地机滤芯'}})), /几乎不可能是同款/);
  assert.match(
    String(supplySuspicion(dossier(46.99, 3.56), {quote: {title: '适用于家用吸尘器配件大全'}})),
    /配件\/耗材/,
  );
  assert.equal(
    supplySuspicion(dossier(49.97, 6.39), {quote: {title: '跨境可折叠烫衣板'}}),
    null,
    '占比正常且标题不是配件 → 不挡',
  );
  assert.equal(supplySuspicion({totals: {price: 100}, costLines: []}, null), null, '没货款数据时不乱判');
});
