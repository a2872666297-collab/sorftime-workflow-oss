// otel-export.test.mjs — Sorftime trace JSONL → OTLP JSON：一个运行一个 span，带 ids/status/events。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const {finishTrace, readTraceFile, recordEvent, startTrace} = await import('../runtime/trace.mjs');
const {toOtlpPayload} = await import('../runtime/otel-export.mjs');

test('otlp 导出：run 的 traceId/spanId/status 与事件保留，空数组返回 null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-otel-export-'));
  try {
    const session = startTrace({label: 'otel-export-test', persist: true, dir, runId: 'run_otel_export_test'});
    recordEvent('tool_completed', {tool: 'fake', ok: true}, {session});
    finishTrace('completed', {stopReason: 'ok', session});
    const {events} = readTraceFile(join(dir, 'run_otel_export_test.jsonl'));
    const payload = toOtlpPayload(events);
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(span.traceId, session.otelTraceId);
    assert.equal(span.spanId, session.spanId);
    assert.equal(span.parentSpanId, undefined);
    assert.equal(span.status.code, 1);
    assert.equal(span.events.length, events.length);
    assert.equal(
      span.events.some((e) => e.name === 'tool_completed'),
      true,
    );
    assert.match(span.startTimeUnixNano, /^\d+$/);
    assert.equal(toOtlpPayload([]), null);
    assert.match(readFileSync(join(dir, 'run_otel_export_test.jsonl'), 'utf8'), /otel-export-test/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
