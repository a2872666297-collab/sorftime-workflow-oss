// runtime-state.test.mjs — 第 2 步验证：显式运行态、检查点落盘/恢复、结构化交接单、画像记忆治理
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

const tmp = offlineEnv();
const {
  createRunState,
  validateRunState,
  mergeFacts,
  appendHandoff,
  attachArtifact,
  setWaitingApproval,
  resolveApproval,
  saveCheckpoint,
  loadCheckpoint,
  listCheckpoints,
  deleteCheckpoint,
} = await import('../runtime/state.mjs');
const {DEFAULT_PROFILE, saveProfileFile, loadProfileFile, inspectProfileFile, clearProfileFile} =
  await import('../programs/seller-profile.mjs');

test('RunState 生命周期：事实溯源合并 + 不拿 null 静默覆盖真值 + 工件引用', () => {
  let st = createRunState({
    workflow: 'select-then-dive',
    input: {keyword: 'desk tray', apiKey: 'secret-999'},
    facts: {platform: 'amazon'},
  });
  assert.equal(validateRunState(st).ok, true);
  assert.equal(st.input.apiKey, '[REDACTED]', '输入里的密钥不得进运行态');

  st = mergeFacts(st, {id: 'B0TEST1234', price: 29.99}, {source: 'select', node: 'pick'});
  assert.equal(st.facts.id, 'B0TEST1234');
  assert.equal(st.factProvenance.id.node, 'pick');

  // 不拿 null 覆盖已有事实
  st = mergeFacts(st, {id: null, keyword: 'desk tray'}, {source: 'dive', node: 'dive'});
  assert.equal(st.facts.id, 'B0TEST1234');
  assert.equal(st.facts.keyword, 'desk tray');

  st = attachArtifact(st, 'selectReport', 'out/boards/2026-12-03/select.md');
  assert.equal(st.artifacts.selectReport.ref, 'out/boards/2026-12-03/select.md');
});

test('结构化交接单校验：缺字段拒收，合规交接单入态', () => {
  let st = createRunState({workflow: 'chain'});
  assert.throws(() => appendHandoff(st, {from: 'select', status: 'completed'}), /缺 to/);
  assert.throws(() => appendHandoff(st, {from: 'select', to: 'dive', status: 'maybe'}), /status 非法/);

  st = appendHandoff(st, {
    from: 'select',
    to: 'dive',
    status: 'completed',
    facts: {id: 'B0HFD2MPLL', keyword: 'car cup holder tray'},
    evidence: ['product_search:page1'],
    uncertainties: ['weight_not_verified_by_factory'],
    requestedNextAction: 'run_dive',
  });
  assert.equal(st.handoffs.length, 1);
  assert.equal(st.handoffs[0].facts.id, 'B0HFD2MPLL');
  assert.deepEqual(st.handoffs[0].evidence, ['product_search:page1']);
});

test('应用层人在环 + 检查点持久化与恢复：真停在 waiting_approval，批准后可续跑、拒绝则升级', () => {
  const dir = join(tmp, 'ckpt-test');
  let st = createRunState({workflow: 'high-credit-run', runId: 'run_ckpt_01', entryNode: 'deep_dive'});
  st = setWaitingApproval(st, {
    node: 'deep_dive',
    reason: '预估 620 积分超过 500 积分审批线',
    riskLevel: 'high',
    summary: {estimatedCredits: 620, token: 'secret-token'},
    resumeNode: 'deep_dive',
  });
  assert.equal(st.status, 'waiting_approval');
  const file = saveCheckpoint(st, {dir});
  assert.ok(!readFileSync(file, 'utf8').includes('secret-token'), '落盘检查点也必须脱敏');

  const listed = listCheckpoints({dir, status: 'waiting_approval'});
  assert.equal(listed.length, 1);
  assert.equal(listed[0].runId, 'run_ckpt_01');

  // 模拟进程重启后重新读取并批准
  const loaded = loadCheckpoint('run_ckpt_01', {dir});
  const resumed = resolveApproval(loaded, {
    approved: true,
    actor: 'seller',
    note: '同意继续',
    overrides: {approveCredits: true},
  });
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.pendingApproval, null);
  assert.equal(resumed.nextNode, 'deep_dive');
  assert.equal(resumed.facts.approveCredits, true);
  assert.equal(resumed.approvals.length, 1);

  // 拒绝分支
  const rejected = resolveApproval(loaded, {approved: false, actor: 'seller', note: '太贵先不跑'});
  assert.equal(rejected.status, 'escalated');
  assert.equal(rejected.stopReason, 'approval_rejected');
  assert.equal(rejected.nextNode, null);

  assert.equal(deleteCheckpoint('run_ckpt_01', {dir}), true);
  assert.equal(loadCheckpoint('run_ckpt_01', {dir}), null);
});

test('卖家画像记忆治理：附带来源与时间戳、支持查看/TTL 过期/清除，且向后兼容', () => {
  const dir = tempDir('profile-gov-');
  const t0 = new Date('2026-12-01T00:00:00Z');
  saveProfileFile({...DEFAULT_PROFILE, capitalCapUsd: 1400}, dir, {source: 'cli-remember', ttlDays: 30, now: t0});

  const info = inspectProfileFile(dir, {now: new Date('2026-12-10T00:00:00Z')});
  assert.equal(info.exists, true);
  assert.equal(info.expired, false);
  assert.equal(info.meta.source, 'cli-remember');
  assert.equal(info.profile.capitalCapUsd, 1400);

  // 未过期可正常读（且不含 _meta 污染）
  const active = loadProfileFile(dir, {now: new Date('2026-12-10T00:00:00Z')});
  assert.equal(active.capitalCapUsd, 1400);
  assert.equal(active._meta, undefined);

  // 过期后自动失效
  assert.equal(loadProfileFile(dir, {now: new Date('2027-01-15T00:00:00Z')}), null);
  assert.equal(inspectProfileFile(dir, {now: new Date('2027-01-15T00:00:00Z')}).expired, true);

  // 支持用户主动清除
  assert.equal(clearProfileFile(dir), true);
  assert.equal(inspectProfileFile(dir).exists, false);
});
