// @ts-check
// runtime/otel-export.mjs — 把 Sorftime trace JSONL 事件流转成 OTLP/HTTP JSON 的 span 包。
// 一轮运行一个根 span；阶段 Span（span_started / span_completed）按 parentSpanId 挂成子 span。
// 跨进程的子运行仍通过 TRACEPARENT 挂在父 span 下（同一 otelTraceId）。
import {otelSpanIdFromRunId, otelTraceIdFromTraceId} from './trace.mjs';

/** @param {string} iso */
function ns(iso) {
  const ms = Date.parse(iso);
  return String(BigInt(Number.isFinite(ms) ? ms : 0) * 1000000n);
}

/** @param {unknown} value */
function attrValue(value) {
  if (typeof value === 'boolean') return {boolValue: value};
  if (typeof value === 'number' && Number.isFinite(value)) return {doubleValue: value};
  return {stringValue: String(value ?? '')};
}

/** @param {string} key @param {unknown} value */
function attr(key, value) {
  return {key, value: attrValue(value)};
}

/** @param {any} event */
function eventAsOtel(event) {
  return {
    timeUnixNano: ns(event.at),
    name: String(event.event),
    attributes: [
      attr('sorftime.seq', event.seq),
      attr('sorftime.span_id', event.spanId ?? ''),
      ...(event.parentSpanId ? [attr('sorftime.parent_span_id', event.parentSpanId)] : []),
    ],
  };
}

/** @param {Record<string, unknown>} data */
function dataAttrs(data) {
  const out = [];
  for (const [key, value] of Object.entries(data ?? {})) {
    if (['name', 'parentSpanId', 'status', 'durationMs'].includes(key)) continue;
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out.push(attr(`sorftime.${key}`, value));
    }
  }
  return out;
}

/**
 * @param {any[]} events 一条 trace 的事件数组（readTraceFile().events）
 */
export function toOtlpPayload(events) {
  if (!Array.isArray(events) || events.length === 0) return null;
  const started = events.find((e) => e?.event === 'run_started') ?? events[0];
  const ended =
    [...events].reverse().find((e) => ['run_completed', 'run_failed', 'run_escalated'].includes(e?.event)) ??
    events.at(-1);
  const traceId = started.data?.otelTraceId ?? otelTraceIdFromTraceId(started.traceId);
  const spanId = started.spanId ?? started.data?.spanId ?? otelSpanIdFromRunId(started.runId);
  const parentSpanId = started.data?.parentSpanId ?? started.parentSpanId ?? null;
  const bySpan = new Map();
  for (const e of events) {
    const id = e.spanId ?? spanId;
    if (!bySpan.has(id)) bySpan.set(id, []);
    bySpan.get(id).push(e);
  }
  const rootEvents = bySpan.get(spanId) ?? events;
  let statusCode = 0;
  let statusMessage = '';
  if (ended.event === 'run_failed' || ended.event === 'run_escalated') {
    statusCode = 2;
    statusMessage = String(ended.data?.stopReason ?? ended.event);
  } else if (ended.event === 'run_completed') {
    statusCode = 1;
  }
  const attributes = [
    attr('sorftime.run_id', started.runId),
    attr('sorftime.trace_id', started.traceId),
    attr('sorftime.label', started.label ?? 'unnamed'),
    attr('sorftime.event_count', rootEvents.length),
    attr('sorftime.span_count', bySpan.size),
    attr('sorftime.stop_reason', ended.data?.stopReason ?? ''),
  ];
  if (parentSpanId) attributes.push(attr('sorftime.parent_run_span_id', parentSpanId));
  const span = {
    traceId,
    spanId,
    ...(parentSpanId ? {parentSpanId} : {}),
    name: `sorftime.run ${started.label ?? 'unnamed'}`,
    kind: 1,
    startTimeUnixNano: ns(started.at),
    endTimeUnixNano: ns(ended.at),
    attributes,
    status: {code: statusCode, message: statusMessage},
    events: rootEvents.map(eventAsOtel),
  };
  const spans = [span];
  for (const [id, spanEvents] of bySpan) {
    if (id === spanId) continue;
    const began = spanEvents.find((e) => e.event === 'span_started') ?? spanEvents[0];
    const finished = [...spanEvents].reverse().find((e) => e.event === 'span_completed');
    const beginData = began.data ?? {};
    const endData = finished?.data ?? {};
    const spanName = String(beginData.name ?? began.spanName ?? id);
    const spanStart = began.at;
    const spanEnd = finished?.at ?? spanEvents.at(-1).at;
    const failed = endData.status === 'error';
    const childParent = began.parentSpanId ?? beginData.parentSpanId ?? spanId;
    spans.push({
      traceId,
      spanId: id,
      parentSpanId: childParent,
      name: spanName,
      kind: 1,
      startTimeUnixNano: ns(spanStart),
      endTimeUnixNano: ns(spanEnd),
      attributes: [
        attr('sorftime.run_id', started.runId),
        attr('sorftime.span.name', spanName),
        attr('sorftime.span.status', String(endData.status ?? 'unknown')),
        attr(
          'sorftime.span_duration_ms',
          Number(endData.durationMs ?? Math.max(0, Date.parse(spanEnd) - Date.parse(spanStart))),
        ),
        ...dataAttrs({...beginData, ...endData}),
      ],
      status: {code: failed ? 2 : finished ? 1 : 0, message: failed ? String(endData.error ?? '') : ''},
      events: spanEvents.map(eventAsOtel),
    });
  }
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [attr('service.name', 'sorftime-workflow'), attr('telemetry.sdk.name', 'sorftime-trace-bridge')],
        },
        scopeSpans: [{scope: {name: 'sorftime.runtime.trace', version: '1'}, spans}],
      },
    ],
  };
}
