// cloud-bridge.test.mjs — 本机没装本地模型：任务写成"待作答"文件，云端 AI 写回，校验后继续（2026-12-09）
//
// 这条路是给"客户在 AI harness 里跑项目"用的：云端模型就是跑项目的那个 AI，没有单独的 key。
// 测试全程离线：本地模型探测用一个必失败的假 fetch，答案由测试自己扮演云端 AI 写进去。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';

const sandbox = tempDir('cloud-bridge-');
// 不读用户主目录的 ~/.sorftime/ai.json：测试/残留配置会让云端 API 分支先跑重试、拖慢等待策略（2026-12-18）
process.env.SORFTIME_AI_CONFIG = join(sandbox, 'no-ai.json');
process.env.SORFTIME_MCP_AUTH = 'offline-cloud-bridge';
process.env.SORFTIME_RAW_LOG = join(sandbox, 'demo_raw.jsonl');
process.env.SORFTIME_CALL_LEDGER = join(sandbox, 'call-ledger.jsonl');
process.env.SORFTIME_CLI_LEDGER = join(sandbox, 'cli-ledger.jsonl');
process.env.SORFTIME_LOCAL_LEDGER = join(sandbox, 'local-ledger.jsonl');
process.env.SORFTIME_LOCAL_CACHE_DIR = join(sandbox, 'local-cache');
process.env.SORFTIME_CLOUD_TASK_DIR = join(sandbox, 'cloud-tasks');
process.env.SORFTIME_CLOUD_WAIT_MS = '6000';
process.env.SORFTIME_CLOUD_FALLBACK = 'on';
process.env.SORFTIME_TRACE_DIR = join(sandbox, 'traces');
process.env.SORFTIME_STATE_DIR = join(sandbox, 'state');
process.env.SORFTIME_APPROVE_CREDITS = '1';
delete process.env.SORFTIME_LOCAL_DISABLED;
delete process.env.SORFTIME_OFFLINE;

const {runTask} = await import('../local/tasks.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');
const {cloudStats, localStats, cloudWaitPlan} = await import('../platforms/core/local.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayDir = () =>
  join(process.env.SORFTIME_CLOUD_TASK_DIR, new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10));
const list = (suffix) => {
  const dir = dayDir();
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(suffix)) : [];
};
const reqSet = () => new Set(list('.req.json'));

/** 等一份"这一轮新写的"任务文件（之前留下的旧文件不算） */
async function waitNewReq(before, ms = 4000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const fresh = list('.req.json').find((f) => !before.has(f));
    if (fresh) return fresh;
    await sleep(50);
  }
  throw new Error('等不到新的 .req.json');
}

const answer = (reqFile, value) => writeFileSync(reqFile.replace(/\.req\.json$/, '.ans.json'), JSON.stringify({value}));
const downFetch = async () => {
  throw new Error('ECONNREFUSED（本机没开本地模型服务）');
};
const tagInput = (title) => ({items: [{id: 1, title, category: 'Home'}]});
const tagAnswer = (type) => ({
  items: [{id: '1', product_type: type, is_part_or_accessory: false, is_multipack: false}],
});

test('本地模型不可用：任务写给云端，写回合格答案后校验通过、继续往下跑', async () => {
  startRun({label: 'cloud-bridge-ok', maxCalls: 10, approveCredits: true});
  const before = reqSet();
  const pending = runTask('product-tagging', tagInput('Stainless Steel Storage Basket'), {fetchImpl: downFetch});
  const req = await waitNewReq(before);
  const body = JSON.parse(readFileSync(join(dayDir(), req), 'utf8'));
  assert.equal(body.task, 'product-tagging');
  assert.ok(Array.isArray(body.messages) && body.messages.length >= 2, '提示词要原样带给云端 AI');
  assert.equal(body.input.items.length, 1);
  assert.ok(body.answerFormat.includes('value'));
  answer(join(dayDir(), req), tagAnswer('storage basket'));
  const res = await pending;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.transport, 'cloud-bridge');
  assert.equal(res.value.items[0].productType, 'storage basket');
  assert.equal(cloudStats().answered, 1);
  assert.equal(localStats().calls, 0, '云端补做的不算本地调用');
});

test('同一输入再来一次读缓存：不再写任务文件、不再等', async () => {
  startRun({label: 'cloud-bridge-cache', maxCalls: 10, approveCredits: true});
  const before = reqSet();
  const res = await runTask('product-tagging', tagInput('Stainless Steel Storage Basket'), {fetchImpl: downFetch});
  assert.equal(res.ok, true);
  assert.equal(res.cached, true);
  assert.equal(reqSet().size, before.size, '缓存命中不该再写任务');
});

test('答案不合规：单独留档、退回重写；连续三次不过才失败，不给假数据过闸', async () => {
  startRun({label: 'cloud-bridge-reject', maxCalls: 10, approveCredits: true});
  const before = reqSet();
  const pending = runTask('product-tagging', tagInput('Cotton Canvas Laundry Hamper'), {fetchImpl: downFetch});
  const req = await waitNewReq(before);
  answer(join(dayDir(), req), tagAnswer('plastic basket')); // 标题里没有 plastic：校验器必须挡
  await sleep(1600);
  assert.equal(list('.rej-1.json').length, 1, '不合规的答案要单独留档');
  answer(join(dayDir(), req), tagAnswer('laundry hamper'));
  const res = await pending;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(cloudStats().rejected >= 1);
});

test('云端答不了就明说 decline：流程按没这一层继续，不假装做过', async () => {
  startRun({label: 'cloud-bridge-decline', maxCalls: 10, approveCredits: true});
  const before = reqSet();
  const pending = runTask('product-tagging', tagInput('Bamboo Cutting Board Set'), {fetchImpl: downFetch});
  const req = await waitNewReq(before);
  writeFileSync(
    join(dayDir(), req).replace(/\.req\.json$/, '.ans.json'),
    JSON.stringify({decline: true, reason: '拿不准'}),
  );
  const res = await pending;
  assert.equal(res.ok, false);
  assert.equal(res.available, false);
  assert.match(String(res.reason ?? res.errors?.join(' ')), /放弃作答|拿不准/);
});

test('等待策略：纯命令行（有终端）不干等；harness 里先探 30 秒，有人答过才按 2 分钟等', () => {
  // 显式设置优先：0 = 立即跳过，120000 = 强等
  assert.deepEqual(cloudWaitPlan({env: '0', isTTY: true}), {ms: 0, why: 'env'});
  assert.deepEqual(cloudWaitPlan({env: '120000', isTTY: false}), {ms: 120000, why: 'env'});
  // 有终端：人手在敲命令，没人作答，立即跳过
  assert.deepEqual(cloudWaitPlan({env: null, isTTY: true, isWorkBuddy: false}), {ms: 0, why: 'tty'});
  // 没终端：先只探一次，避免纯命令行/无人值守干等 2 分钟
  assert.equal(cloudWaitPlan({env: null, isTTY: false, answeredOnce: false, isWorkBuddy: false}).why, 'probe');
  assert.equal(cloudWaitPlan({env: null, isTTY: false, answeredOnce: false, isWorkBuddy: false}).ms, 30000);
  // 探到有人服务之后，后面按 2 分钟等
  assert.equal(cloudWaitPlan({env: null, isTTY: false, answeredOnce: true, isWorkBuddy: false}).ms, 120000);
});

test('纯命令行（等 0 秒）：直接跳过、不写任务文件，工作流照常往下跑', async () => {
  const before = reqSet();
  process.env.SORFTIME_CLOUD_WAIT_MS = '0';
  try {
    startRun({label: 'cloud-bridge-cli', maxCalls: 10, approveCredits: true});
    const t0 = Date.now();
    const res = await runTask('product-tagging', tagInput('Ceramic Plant Pot With Tray'), {fetchImpl: downFetch});
    assert.equal(res.ok, false);
    assert.equal(res.available, false);
    assert.match(String(res.reason ?? res.errors?.join(' ')), /纯命令行|跳过/);
    assert.ok(Date.now() - t0 < 800, '纯命令行不许干等');
    assert.equal(reqSet().size, before.size, '不等人就不写任务文件');
  } finally {
    process.env.SORFTIME_CLOUD_WAIT_MS = '6000';
  }
});

test('等不到答案：超时退回跳过，并记住这一轮后面不再干等', async () => {
  startRun({label: 'cloud-bridge-timeout', maxCalls: 10, approveCredits: true});
  const t0 = Date.now();
  const res = await runTask('product-tagging', tagInput('Glass Spice Jar With Lid'), {fetchImpl: downFetch});
  assert.equal(res.ok, false);
  assert.match(String(res.reason ?? res.errors?.join(' ')), /超时/);
  assert.ok(Date.now() - t0 >= 5000, '至少等到设定时间');
  assert.equal(cloudStats().timeouts, 1);
  // 这一轮后面的任务不再等
  const t1 = Date.now();
  const again = await runTask('product-tagging', tagInput('Wooden Coat Hooks'), {fetchImpl: downFetch});
  assert.equal(again.ok, false);
  assert.ok(Date.now() - t1 < 1000, '超时过一次后不再干等');
});
