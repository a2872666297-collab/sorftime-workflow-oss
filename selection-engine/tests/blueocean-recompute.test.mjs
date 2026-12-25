// PR-A：从落盘候选数据重算专利状态（不调接口）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recomputePatentStatus, recomputeSummary, resumeCandidate} from '../programs/blueocean/recompute.mjs';
import {decide} from '../programs/blueocean/dual-track.mjs';

const cand = (over = {}) => ({
  asin: 'B0TEST',
  patentStatus: 'paused',
  patentWeakHits: 0,
  patentStrongPending: 0,
  patentNoHits: false,
  patentImage: {level: 'high', allBlocking: [{no: 'USD1'}, {no: 'USD2'}]},
  ...over,
});

test('重算：A → paused，B/C → manual，无分级 → manual', () => {
  assert.equal(recomputePatentStatus({candidate: cand(), review: {USD1: 'A', USD2: 'C'}}), 'paused');
  assert.equal(recomputePatentStatus({candidate: cand(), review: {USD1: 'B', USD2: 'C'}}), 'manual');
  assert.equal(
    recomputePatentStatus({candidate: cand(), review: {USD1: 'C', USD2: 'C'}}),
    'manual',
    'C 不直接 cleared',
  );
  assert.equal(recomputePatentStatus({candidate: cand(), review: null}), 'manual', '没有分级 → 人工');
});

test('重算：图搜 low + 弱相关 → cleared_with_notes；无弱相关 → cleared', () => {
  assert.equal(
    recomputePatentStatus({candidate: cand({patentImage: {level: 'low'}, patentWeakHits: 2})}),
    'cleared_with_notes',
  );
  assert.equal(recomputePatentStatus({candidate: cand({patentImage: {level: 'low'}})}), 'cleared');
});

test('重算：关键词在权 / 发明待核优先', () => {
  assert.equal(recomputePatentStatus({candidate: cand({patentKeywordBlocked: true})}), 'paused');
  assert.equal(
    recomputePatentStatus({candidate: cand({patentImage: {level: 'low'}, patentUtilityPending: true})}),
    'manual',
  );
});

test('批量重算只返回变化的，不改原对象', () => {
  const a = cand({asin: 'A', patentStatus: 'manual', patentImage: {level: 'high', allBlocking: [{no: 'USD1'}]}});
  const b = cand({asin: 'B', patentStatus: 'cleared', patentImage: {level: 'low'}});
  const rows = recomputeSummary([a, b], {review: {USD1: 'A'}});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].asin, 'A');
  assert.equal(rows[0].before, 'manual');
  assert.equal(rows[0].after, 'paused');
  assert.equal(a.patentStatus, 'manual', '不改原对象');
});

test('续接：全部 C + confirmed + 商业通过 → ready；缺 confirmed → 不降级', () => {
  const c = {
    asin: 'B0R1',
    patentImage: {level: 'high', allBlocking: [{no: 'USD1'}, {no: 'USD2'}]},
    patentWeakHits: 0,
    patentStrongPending: 0,
    patentNoHits: false,
    account: {level: 'ok'},
    evidenceStatus: 'complete',
  };
  const ready = resumeCandidate({candidate: c, review: {USD1: 'C', USD2: 'C'}, confirmed: ['USD1', 'USD2']});
  assert.equal(ready.patentStatus, 'cleared');
  assert.equal(ready.aiReviewStatus, 'low_risk');
  assert.equal(ready.workflowStatus, 'ready');
  const open = resumeCandidate({candidate: c, review: {USD1: 'C', USD2: 'C'}, confirmed: ['USD1']});
  assert.equal(open.aiReviewStatus, 'uncertain');
  assert.equal(open.workflowStatus, 'ready_ip_open');
  const b = resumeCandidate({candidate: c, review: {USD1: 'C', USD2: 'B'}, confirmed: ['USD1', 'USD2']});
  assert.equal(b.workflowStatus, 'ready_ip_open');
});

test('续接：confirmed C + 弱相关提示 → cleared_with_notes', () => {
  const c = {
    asin: 'B0R2',
    patentImage: {level: 'high', allBlocking: [{no: 'USD1'}]},
    patentWeakHits: 2,
    patentStrongPending: 0,
    patentNoHits: false,
    account: {level: 'ok'},
    evidenceStatus: 'complete',
  };
  const r = resumeCandidate({candidate: c, review: {USD1: 'C'}, confirmed: ['USD1']});
  assert.equal(r.patentStatus, 'cleared_with_notes');
  assert.equal(r.workflowStatus, 'ready');
});

test('货源待确认：账/IP 都过也不叫 ready，改标 ready_supply_pending；IP 高风险仍 blocked', () => {
  const ip = {evidenceStatus: 'complete', aiReviewStatus: 'low_risk'};
  assert.equal(decide({commercial: 'pass', ip, supply: 'pending'}).workflow, 'ready_supply_pending');
  assert.equal(
    decide({commercial: 'pass', ip: {...ip, aiReviewStatus: 'uncertain'}, supply: 'pending'}).workflow,
    'ready_supply_pending',
  );
  assert.equal(
    decide({commercial: 'pass', ip: {evidenceStatus: 'complete', aiReviewStatus: 'high_risk'}, supply: 'pending'})
      .workflow,
    'blocked',
  );
  assert.equal(decide({commercial: 'pass', ip, supply: 'ok'}).workflow, 'ready');
});

test('续接：account=watch 且原因是库存 → ready_supply_pending', () => {
  const c = {
    asin: 'B0S1',
    patentImage: {level: 'high', allBlocking: [{no: 'USD9'}]},
    patentWeakHits: 0,
    patentStrongPending: 0,
    patentNoHits: false,
    account: {level: 'watch', reasons: ['1688 报价库存 0：下单前问供应商']},
    evidenceStatus: 'complete',
  };
  const r = resumeCandidate({candidate: c, review: {USD9: 'C'}, confirmed: ['USD9']});
  assert.equal(r.workflowStatus, 'ready_supply_pending');
});
