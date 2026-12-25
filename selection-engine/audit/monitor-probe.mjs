// audit/monitor-probe.mjs — 监控类接口的端到端验证：订阅 → 等采集 → 查数据 → 删任务（不留残留）。
//
// 为什么单独做：关键词 / 跟卖 / 榜单监控都会改账号状态、按次扣积分，不能像只读接口那样随手反复调。
// 这个脚本把"建→等→查→删"一次做完，验证完不留任务；要保留任务做长期监控，加 --keep。
//
// 用法（仓库根）：
//   node selection-engine/audit/monitor-probe.mjs --family=keyword --keyword="jump rope" [--page=1] [--area=10041] [--period="1,2,3,4,5,6,7|3|1"] [--wait=240] [--interval=15] [--keep] [--dry]
//   node selection-engine/audit/monitor-probe.mjs --family=seller --asin=B0FVFS8YGL [--period=…] [--checkstock=0]
//   node selection-engine/audit/monitor-probe.mjs --family=bestseller --node=3744031 [--list-type=5] [--period=100] [--query-date="2026-12-08 00"]
// 花积分：关键词监控按"词数×页数×执行次数"；跟卖每个 ASIN 每次 2 积分；榜单监控 top100 每天 10 积分。
// 结果写 out/audit/monitor-probe.json。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {cliCall, cliAvailable} from '../platforms/core/cli.mjs';
import {shanghaiDay} from '../programs/shared.mjs';

const here = fileURLToPath(new URL('../../', import.meta.url));
const OUT = path.join(here, 'out', 'audit', 'monitor-probe.json');
const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n) => argv.includes(`--${n}`);
const family = String(flag('family') ?? '');
if (!['keyword', 'seller', 'bestseller'].includes(family)) {
  console.log('用法：--family=keyword|seller|bestseller（参数见文件头）');
  process.exit(1);
}
const domain = Number(flag('domain') ?? 1);
const waitSec = Number(flag('wait') ?? 240);
const intervalSec = Number(flag('interval') ?? 15);
const keep = has('keep');
const dry = has('dry');
const day = shanghaiDay(new Date());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 原始留痕（铁律 6）2026-12-09 起由 cliCall 在出口上统一写（tool 记成 cli:<端点>，业务码不是 0 也写），这里不再自己补一遍

/** 调 CLI；业务错误把 code 和原话带出来 */
async function call(endpoint, params) {
  try {
    const res = await cliCall(endpoint, params, {domain});
    return {ok: true, code: res?.Code ?? 0, message: res?.Message ?? null, data: res?.Data ?? null, raw: res};
  } catch (err) {
    const message = String(err?.message ?? err);
    const m = /code=(\d+)/i.exec(message);
    const code = m ? Number(m[1]) : null;
    return {ok: false, code, message, data: null};
  }
}

/** 等批次跑完：schedule 行形如 "yyyyMMddHHmm:batchId:1:yyyyMMddHHmm"（第三段 1=完成） */
async function waitKeywordBatch(taskId) {
  const deadline = Date.now() + waitSec * 1000;
  const seen = new Set();
  while (Date.now() < deadline) {
    const r = await call('KeywordBatchScheduleList', {TaskId: taskId});
    const rows = Array.isArray(r.data) ? r.data : [];
    for (const line of rows) {
      const parts = String(line).split(':');
      if (parts[2] === '1' && parts[1]) seen.add(parts[1]);
    }
    if (seen.size) return {batches: [...seen], rows};
    await sleep(intervalSec * 1000);
  }
  const r = await call('KeywordBatchScheduleList', {TaskId: taskId});
  return {batches: [], rows: Array.isArray(r.data) ? r.data : [], timeout: true};
}

async function waitSellerBatch(taskId) {
  const deadline = Date.now() + waitSec * 1000;
  while (Date.now() < deadline) {
    const r = await call('ProductSellerTaskScheduleList', {TaskId: taskId});
    const rows = Array.isArray(r.data) ? r.data : [];
    if (rows.length) return {batches: rows, timeout: false};
    await sleep(intervalSec * 1000);
  }
  const r = await call('ProductSellerTaskScheduleList', {TaskId: taskId});
  return {batches: Array.isArray(r.data) ? r.data : [], timeout: true};
}

const out = {family, day, startedAt: new Date().toISOString(), keep, steps: []};
const log = (name, extra = {}) => {
  out.steps.push({at: new Date().toISOString(), step: name, ...extra});
  console.log(`  ${name}：${extra.note ?? JSON.stringify(extra).slice(0, 160)}`);
};

if (dry) {
  console.log('dry：只列计划，不调接口');
  if (family === 'keyword')
    console.log(`订阅关键词 ${flag('keyword') ?? '?'}，period=${flag('period') ?? '1,2,3,4,5,6,7|3|1'}`);
  if (family === 'seller')
    console.log(`订阅 ASIN ${flag('asin') ?? '?'}，period=${flag('period') ?? '1,2,3,4,5,6,7|3|1'}`);
  if (family === 'bestseller')
    console.log(
      `订阅榜单 node=${flag('node') ?? '?'}，type=${flag('list-type') ?? 5}，period=${flag('period') ?? 100}`,
    );
  process.exit(0);
}
if (!cliAvailable()) {
  console.log('本机没装 sorftime-cli，跑不了');
  process.exit(1);
}
startRun({label: `audit:monitor-probe:${family}`, maxCalls: 60});

let cleanup = null;
if (family === 'keyword') {
  const keyword = String(flag('keyword') ?? '').trim();
  if (!keyword) {
    console.log('--family=keyword 需要 --keyword');
    process.exit(1);
  }
  const params = {
    keyword: [keyword],
    mode: Number(flag('mode') ?? 0),
    page: Number(flag('page') ?? 1),
    period: flag('period') ?? '1,2,3,4,5,6,7|3|1',
  };
  if (params.mode === 0) params.area = flag('area') ?? '10041';
  const sub = await call('KeywordBatchSubscription', params);
  log('KeywordBatchSubscription', {ok: sub.ok, code: sub.code, data: sub.data});
  const taskLine = (Array.isArray(sub.data) ? sub.data : []).find((x) => String(x).includes(':')) ?? null;
  const taskId = taskLine ? Number(String(taskLine).split(':').pop()) : null;
  if (!taskId || taskId < 0) {
    log('订阅失败', {note: String(sub.message ?? sub.data ?? '').slice(0, 160)});
  } else {
    const wait = await waitKeywordBatch(taskId);
    log('KeywordBatchScheduleList', {batches: wait.batches, timeout: Boolean(wait.timeout), rawRows: wait.rows});
    if (wait.batches.length) {
      const detail = await call('KeywordBatchScheduleDetail', {ScheduelId: wait.batches.join(',')});
      const rows = Array.isArray(detail.data) ? detail.data : [];
      log('KeywordBatchScheduleDetail', {rows: rows.length, sample: rows[0] ? String(rows[0]).slice(0, 120) : null});
      out.detail = {rows: rows.length, sample: rows.slice(0, 2)};
    }
    cleanup = async () => {
      const del = await call('KeywordBatchTaskUpdate', {taskId, update: 9});
      log('KeywordBatchTaskUpdate(delete)', {ok: del.ok, data: del.data});
    };
  }
} else if (family === 'seller') {
  const asin = String(flag('asin') ?? '').trim();
  if (!asin) {
    console.log('--family=seller 需要 --asin');
    process.exit(1);
  }
  const period = flag('period') ?? '1,2,3,4,5,6,7|3|1';
  const sub = await call('ProductSellerSubscription', {asin, checkstock: Number(flag('checkstock') ?? 0), period});
  log('ProductSellerSubscription', {ok: sub.ok, code: sub.code, data: sub.data});
  const line = (Array.isArray(sub.data) ? sub.data : []).find((x) => String(x).includes(':')) ?? null;
  const taskId = line ? Number(String(line).split(':').pop()) : null;
  if (!taskId || taskId < 0) {
    log('订阅失败', {note: String(sub.message ?? sub.data ?? '').slice(0, 160)});
  } else {
    const tasks = await call('ProductSellerTasks', {pageIndex: 1, pageSize: 20});
    log('ProductSellerTasks', {rows: Array.isArray(tasks.data) ? tasks.data.length : 0});
    const wait = await waitSellerBatch(taskId);
    log('ProductSellerTaskScheduleList', {batches: wait.batches, timeout: Boolean(wait.timeout)});
    if (wait.batches.length) {
      const batch = String(wait.batches[0]).split(':')[1] ?? String(wait.batches[0]);
      const detail = await call('ProductSellerTaskScheduleDetail', {ScheduelId: batch});
      const rows = Array.isArray(detail.data) ? detail.data : [];
      log('ProductSellerTaskScheduleDetail', {
        rows: rows.length,
        sample: rows[0] ? String(rows[0]).slice(0, 120) : null,
      });
      out.detail = {rows: rows.length, sample: rows.slice(0, 2)};
    }
    cleanup = async () => {
      const del = await call('ProductSellerTaskUpdate', {taskId, update: 9});
      log('ProductSellerTaskUpdate(delete)', {ok: del.ok, data: del.data});
    };
  }
} else {
  const node = String(flag('node') ?? '').trim();
  if (!node) {
    console.log('--family=bestseller 需要 --node');
    process.exit(1);
  }
  const listType = Number(flag('list-type') ?? 5);
  const sub = await call('BestSellerListSubscription', {
    nodeid: node,
    Range: 1,
    Period: Number(flag('period') ?? 100),
    BestSellerListType: listType,
  });
  log('BestSellerListSubscription', {ok: sub.ok, code: sub.code, data: sub.data});
  const taskId = Number(sub.data ?? -1);
  if (!sub.ok || !taskId || taskId < 0) {
    log('订阅失败', {note: String(sub.message ?? sub.data ?? '').slice(0, 200)});
  } else {
    const tasks = await call('BestSellerListTask', {pageIndex: 1, pageSize: 20});
    log('BestSellerListTask', {rows: Array.isArray(tasks.data) ? tasks.data.length : 0});
    const data = await call('BestSellerListDataCollect', {
      nodeid: node,
      BestSellerListType: listType,
      ...(flag('query-date') ? {queryDate: flag('query-date')} : {}),
    });
    const rows = Array.isArray(data.data) ? data.data : [];
    log('BestSellerListDataCollect', {
      rows: rows.length,
      code: data.code,
      sample: rows[0] ? String(rows[0]).slice(0, 120) : null,
    });
    out.detail = {rows: rows.length, sample: rows.slice(0, 2)};
    cleanup = async () => {
      const del = await call('BestSellerListDelete', {nodeid: node, BestSellerListType: listType});
      log('BestSellerListDelete', {ok: del.ok, data: del.data});
    };
  }
}

if (cleanup && !keep) {
  await cleanup();
} else if (cleanup && keep) {
  log('保留任务（--keep）', {note: '要删自己按文档调删除接口'});
}
const s = budgetStats();
out.finishedAt = new Date().toISOString();
out.calls = s.calls ?? null;
fs.mkdirSync(path.dirname(OUT), {recursive: true});
fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
console.log(`完成 ${family}：${out.steps.length} 步，调用 ${out.calls} 次 → ${OUT}`);
