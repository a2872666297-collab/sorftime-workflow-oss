// runtime-spans.test.mjs — 阶段 Span：父子关系、事件归属、失败收尾、OTLP 多 span 与本地 HTTP 错误正文。
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {offlineEnv} from './_offline.mjs';

const tmp = offlineEnv();
const {
  beginSpan,
  endSpan,
  finishTrace,
  getActiveTrace,
  getTraceEvents,
  readTraceFile,
  recordEvent,
  startTrace,
  withSpan,
} = await import('../runtime/trace.mjs');
const {toOtlpPayload} = await import('../runtime/otel-export.mjs');
const {askLocal, LOCAL_MODEL} = await import('../platforms/core/local.mjs');
const {startRun} = await import('../platforms/core/budget.mjs');

test('阶段 Span：子步骤有自己的 spanId、父级正确，退出后恢复根 Span；失败也收尾', async () => {
  const file = join(tmp, 'span-nesting.jsonl');
  const session = startTrace({label: 'span-nesting', file});
  await withSpan('outer', {phase: 'test'}, async () => {
    recordEvent('outer_evt', {n: 1});
    await withSpan('inner', {asin: 'B0TEST0001'}, async () => {
      recordEvent('inner_evt', {n: 2});
      await withSpan('leaf', {}, async () => recordEvent('leaf_evt', {n: 3}));
    });
    recordEvent('outer_after', {n: 4});
  });
  const manual = beginSpan('manual', {phase: 'test'});
  await Promise.resolve();
  recordEvent('manual_evt', {n: 4.5});
  await new Promise((resolve) => setImmediate(resolve));
  recordEvent('manual_evt_after_await', {n: 4.6});
  endSpan(manual, {data: {note: 'x'}});
  await assert.rejects(
    withSpan('bad', {phase: 'test'}, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  recordEvent('root_after', {n: 5});
  finishTrace('completed', {session});

  const {events, bad} = readTraceFile(file);
  assert.equal(bad, 0);
  const starts = events.filter((e) => e.event === 'span_started');
  const ends = events.filter((e) => e.event === 'span_completed');
  assert.equal(starts.length, 5);
  assert.equal(ends.length, 5);
  const outer = starts.find((e) => e.data.name === 'outer');
  const inner = starts.find((e) => e.data.name === 'inner');
  const leaf = starts.find((e) => e.data.name === 'leaf');
  assert.equal(outer.parentSpanId, session.spanId);
  assert.equal(inner.parentSpanId, outer.spanId);
  assert.equal(leaf.parentSpanId, inner.spanId);
  assert.notEqual(outer.spanId, session.spanId);
  assert.equal(events.find((e) => e.event === 'outer_evt').spanId, outer.spanId);
  assert.equal(events.find((e) => e.event === 'inner_evt').spanId, inner.spanId);
  assert.equal(events.find((e) => e.event === 'leaf_evt').spanId, leaf.spanId);
  assert.equal(events.find((e) => e.event === 'outer_after').spanId, outer.spanId);
  assert.equal(
    events.find((e) => e.event === 'manual_evt').spanId,
    starts.find((e) => e.data.name === 'manual').spanId,
  );
  assert.equal(
    events.find((e) => e.event === 'manual_evt_after_await').spanId,
    starts.find((e) => e.data.name === 'manual').spanId,
  );
  assert.equal(events.find((e) => e.event === 'root_after').spanId, session.spanId);
  const badEnd = ends.find((e) => e.data.name === 'bad');
  assert.equal(badEnd.data.status, 'error');
  assert.match(badEnd.data.error, /boom/);
  assert.equal(ends.find((e) => e.data.name === 'inner').data.durationMs >= 0, true);
});

test('OTLP 导出把阶段 Span 导出成子 span，父子关系与根 span 的事件分组正确', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-otel-spans-'));
  try {
    const session = startTrace({
      label: 'otel-span-test',
      persist: true,
      dir,
      runId: 'run_otel_spans_test',
    });
    await withSpan('find', {categories: 3}, async () => {
      await withSpan('validate', {category: 'X'}, async () => recordEvent('inside', {v: 1}));
    });
    finishTrace('completed', {stopReason: 'done', session});
    const {events} = readTraceFile(join(dir, 'run_otel_spans_test.jsonl'));
    const payload = toOtlpPayload(events);
    const spans = payload.resourceSpans[0].scopeSpans[0].spans;
    assert.equal(spans.length, 3);
    const [root, find, validate] = spans;
    assert.equal(root.name, 'sorftime.run otel-span-test');
    assert.equal(find.name, 'find');
    assert.equal(validate.name, 'validate');
    assert.equal(find.parentSpanId, root.spanId);
    assert.equal(validate.parentSpanId, find.spanId);
    assert.equal(find.status.code, 1);
    assert.equal(validate.status.code, 1);
    assert.ok(find.events.every((e) => e.attributes.some((a) => a.value.stringValue === find.spanId)));
    assert.ok(root.events.some((e) => e.name === 'run_started'));
    assert.ok(!root.events.some((e) => e.name === 'inside'), '子 Span 的事件不应再重复挂到根上');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('本地模型 HTTP 500：把服务端响应正文带进错误和 model_retry，并记录每次重试', async () => {
  const ledger = join(tmp, 'http-error-local-ledger.jsonl');
  const cacheDir = join(tmp, 'http-error-local-cache');
  const response = (body, status) =>
    new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  let chatCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/models')) return response({object: 'list', data: [{id: LOCAL_MODEL}]}, 200);
    chatCalls += 1;
    return response({error: 'CUDA error: out of memory while allocating KV cache'}, 500);
  };
  const task = {
    name: 'http-error-test',
    version: 1,
    build: () => [{role: 'user', content: 'hi'}],
    validate: (o) => ({ok: Boolean(o?.ok), value: o, errors: ['缺 ok']}),
  };
  startRun({label: 'http-error-test', maxCalls: 10});
  const r = await askLocal(task, {x: 1}, {fetchImpl, retries: 1, useCache: false, ledger, cacheDir});
  assert.equal(r.ok, false);
  assert.equal(r.attempts, 2);
  assert.equal(chatCalls, 2);
  assert.match(r.errors[0], /HTTP 500/);
  assert.match(r.errors[0], /CUDA error: out of memory/);
  const retries = getTraceEvents().filter((e) => e.event === 'model_retry');
  assert.equal(retries.length, 2);
  assert.equal(retries[0].data.attempt, 1);
  assert.equal(retries[0].data.httpStatus, 500);
  assert.match(retries[0].data.responseBody, /CUDA error: out of memory/);
  assert.equal(retries[1].data.attempt, 2);
  assert.equal(retries[1].data.maxAttempts, 2);
  finishTrace('completed', {session: getActiveTrace()});
});
