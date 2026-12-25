// blueocean-freshface.test.mjs — 入口"新面孔"硬门（2026-12-22，离线，0 积分）
// 客户反馈选出来的是大众老品：类目新面孔分不到量时，候选自己必须新上架；缺上架月数转待核，不淘汰。
import test from 'node:test';
import assert from 'node:assert/strict';
import {freshFaceVerdict, applyFreshFaceGate} from '../programs/blueocean/run-entry-freshface.mjs';

function makeEs() {
  const drops = [];
  const pending = [];
  return {
    drops,
    pending,
    recordDrop: (p, m, gate, tags) => drops.push({asin: p.asin, gate, tags: tags.map(String)}),
    recordEarlyPending: (p, m, stage, code, reason) => pending.push({asin: p.asin, stage, code, reason}),
  };
}

const market = (newShare) => ({name: 'Kitchen Shears', marketSignals: {newProduct3mShare: newShare}});

test('新面孔判定：类目新品参与量正常就不管；类目低但本品新→过；类目低且本品老→淘汰', () => {
  assert.equal(freshFaceVerdict({categoryNewSharePct: 8, ageMonths: 40}).status, 'pass');
  assert.equal(freshFaceVerdict({categoryNewSharePct: 8, ageMonths: 40}).triggered, false);
  const fresh = freshFaceVerdict({categoryNewSharePct: 2.76, ageMonths: 2});
  assert.equal(fresh.status, 'pass');
  assert.equal(fresh.triggered, true);
  const stale = freshFaceVerdict({categoryNewSharePct: 2.76, ageMonths: 45});
  assert.equal(stale.status, 'stale');
  // 边界：恰好 12 个月算新面孔
  assert.equal(freshFaceVerdict({categoryNewSharePct: 1, ageMonths: 12}).status, 'pass');
  assert.equal(freshFaceVerdict({categoryNewSharePct: 1, ageMonths: 13}).status, 'stale');
});

test('新面孔判定：缺类目新品占比不触发（不误杀）；缺上架月数转 age-unknown', () => {
  assert.equal(freshFaceVerdict({categoryNewSharePct: null, ageMonths: 40}).status, 'not-applicable');
  assert.equal(freshFaceVerdict({categoryNewSharePct: undefined, ageMonths: 40}).triggered, false);
  assert.equal(freshFaceVerdict({categoryNewSharePct: 1, ageMonths: null}).status, 'age-unknown');
  assert.equal(freshFaceVerdict({categoryNewSharePct: 1, ageMonths: ''}).status, 'age-unknown');
});

test('流程：老的砍成 drop（带三个数），缺上架月数进待核不淘汰，门关掉什么都不做', () => {
  const es = makeEs();
  const st = {dropped: {}};
  const out = applyFreshFaceGate({
    p: {asin: 'B0STALE', online_date: '2023-03-10'},
    m: market(2.76),
    es,
    st,
    on: true,
    newProductMinPct: 5,
    newFaceMonths: 12,
  });
  assert.equal(out, 'continue');
  assert.equal(es.drops.length, 1);
  assert.equal(es.drops[0].gate, '新面孔');
  assert.ok(es.drops[0].tags.some((t) => /newProduct3mShare=2\.76%/.test(t)));
  assert.ok(es.drops[0].tags.some((t) => /ageMonths=\d+/.test(t)));
  assert.equal(st.dropped.profileStale, 1);

  const es2 = makeEs();
  const out2 = applyFreshFaceGate({
    p: {asin: 'B0NOAGE', online_date: null},
    m: market(1),
    es: es2,
    st: {dropped: {}},
    on: true,
    newProductMinPct: 5,
    newFaceMonths: 12,
  });
  assert.equal(out2, 'continue');
  assert.equal(es2.drops.length, 0, '缺上架月数不能当淘汰');
  assert.equal(es2.pending[0].code, 'AGE_UNKNOWN');
  assert.equal(es2.pending[0].stage, 'freshface');

  const es3 = makeEs();
  const p = {asin: 'B0FRESH', online_date: '2026-10-24'};
  assert.equal(
    applyFreshFaceGate({p, m: market(1), es: es3, st: {dropped: {}}, on: true, newProductMinPct: 5, newFaceMonths: 12}),
    undefined,
  );
  assert.equal(es3.drops.length, 0);
  assert.equal(p.freshFace.status, 'pass');
  assert.equal(p.freshFace.triggered, true);

  const es4 = makeEs();
  assert.equal(
    applyFreshFaceGate({p: {asin: 'B0OFF', online_date: null}, m: market(1), es: es4, st: {dropped: {}}, on: false}),
    undefined,
  );
  assert.equal(es4.drops.length + es4.pending.length, 0);
});

// 2026-12-22 复评遗留项（用户要求当场解决）：文案必须跟运行期阈值走，关门时语序不能自相矛盾。
test('文案：这两行用运行期阈值，不用默认值；关门时先写"已关"再提原规则', async () => {
  const {hardGateLines, newFaceGateLine} = await import('../programs/blueocean/markdown-sections.mjs');
  const lines = hardGateLines({
    gates: {newProductMin: 8, deadWaterAvgReviews: 4000, deadWaterNewSharePct: 1, returnRateMax: 12},
    policy: {entryGateModes: {}},
    SITE: 'US',
    SITE_LABEL: '美国站',
    CUR: '$',
    imageGate: 0,
  }).join('\n');
  assert.match(lines, /类目新品占比 < 8%/, '要显示本轮传进来的触发线，不能退回默认 5%');
  assert.match(lines, /平均评论 ≥ 4000/);
  assert.match(lines, /近 3 个月新品 = 1%/);
  assert.match(lines, /退货率 > 12%/, '类目信号那行也要跟运行期阈值走');
  assert.doesNotMatch(lines, /类目新品占比 < 5%/);

  const off = newFaceGateLine('US', '美国站', undefined, 12, false);
  assert.match(off, /新面孔门本轮已关、不判/);
  assert.match(off, /只剩死水门/);
  assert.ok(off.indexOf('已关') < off.indexOf('须上架'), '关门的结论要排在原规则之前，别读成要求还在');
});
