// otel-trace-context.test.mjs — W3C traceparent 跨进程：子进程接上父进程的 OTel traceId 和 parentSpanId。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {
  finishTrace,
  getTraceContext,
  otelSpanIdFromRunId,
  otelTraceIdFromTraceId,
  parseTraceparent,
  startTrace,
  traceChildEnv,
} = await import('../runtime/trace.mjs');

test('traceparent 解析：只认合法 00 版本、非全零 traceId/spanId', () => {
  const good = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
  assert.deepEqual(parseTraceparent(good), {
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    parentSpanId: '00f067aa0ba902b7',
    flags: '01',
  });
  assert.equal(parseTraceparent('01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'), null);
  assert.equal(parseTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01'), null);
  assert.equal(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01'), null);
  assert.equal(parseTraceparent('not-a-header'), null);
});

test('OTel 关联字段可复现，traceChildEnv 给出合法 traceparent', () => {
  const traceId = 'tr_123456789abc';
  assert.equal(otelTraceIdFromTraceId(traceId), otelTraceIdFromTraceId(traceId));
  assert.match(otelTraceIdFromTraceId(traceId), /^[0-9a-f]{32}$/);
  assert.match(otelSpanIdFromRunId('run_x'), /^[0-9a-f]{16}$/);
  const parent = startTrace({label: 'otel-parent-test', persist: false});
  try {
    const ctx = getTraceContext(parent);
    const env = traceChildEnv(parent);
    assert.equal(env.SORFTIME_TRACE_ID, parent.traceId);
    assert.equal(env.TRACEPARENT, ctx.traceparent);
    assert.match(env.TRACEPARENT, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  } finally {
    finishTrace('completed', {session: parent});
  }
});

test('跨进程：子进程接到同一个 OTel traceId，并把父 span 记成 parentSpanId', () => {
  const parent = startTrace({label: 'otel-parent-process-test', persist: false});
  const env = traceChildEnv(parent);
  const traceUrl = new URL('../runtime/trace.mjs', import.meta.url).href;
  const script = [
    `import {startTrace} from ${JSON.stringify(traceUrl)};`,
    "const s = startTrace({label: 'otel-child-process-test', persist: false});",
    'console.log(JSON.stringify({traceId: s.traceId, otelTraceId: s.otelTraceId, spanId: s.spanId, parentSpanId: s.parentSpanId, started: s.events[0]}));',
  ].join('\n');
  try {
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: {...process.env, ...env},
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    const child = JSON.parse(res.stdout);
    assert.equal(child.traceId, parent.traceId);
    assert.equal(child.otelTraceId, parent.otelTraceId);
    assert.equal(child.parentSpanId, parent.spanId);
    assert.notEqual(child.spanId, parent.spanId);
    assert.equal(child.started.data.parentSpanId, parent.spanId);
    assert.equal(child.started.data.otelTraceId, parent.otelTraceId);
  } finally {
    finishTrace('completed', {session: parent});
  }
});
