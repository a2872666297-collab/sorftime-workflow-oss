// audit/parse-verify-runtime.mjs — 单工具解析对账核心（从 audit/parse-verify.mjs 拆出）
import {countOf, fieldCountOf, firstRecord, pickPath, present, rawHasData} from './parse-verify-core.mjs';

export function verifyToolWith(tool, entries, {contracts, cliContracts, samples}) {
  // CLI 端点：回包是 {Code, Message, Data}，Code!==0 是业务错误（No data / 参数不对 / 额度），不能算"读到"
  const isCli = tool.startsWith('cli:');
  const c = isCli ? cliContracts[tool] : contracts[tool];
  const sample = entries.slice(-samples);
  const rows = [];
  for (const e of sample) {
    if (isCli) rows.push(cliEntryRow(c, e));
    else rows.push(rawEntryRow(c, e));
  }
  return summarizeToolVerification(tool, c, rows);
}

function cliEntryRow(c, e) {
  const raw = e.response;
  const code = raw?.Code ?? raw?.code ?? null;
  const data = raw?.Data ?? raw?.data ?? null;
  // 99 = 任务已受理、正在采集（异步）；11 = 这批参数没有数据（没订阅 / 没任务）——都不是失败
  const pending = code === 99;
  const noData = code === 11;
  const hasData =
    !pending &&
    !noData &&
    code === 0 &&
    data != null &&
    !(Array.isArray(data) && data.length === 0) &&
    !(typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0);
  const codeError =
    !pending && !noData && code != null && code !== 0
      ? `Code ${code}: ${String(raw?.Message ?? '').slice(0, 60)}`
      : null;
  // 没登记契约的端点只核"回包有没有数据"（不算验证过）；登记了就跑程序真正读数用的那个解析器
  if (!c) {
    return {
      at: e.collectedAt ?? null,
      hasRaw: hasData,
      n: hasData ? (Array.isArray(data) ? data.length : 1) : 0,
      error: codeError,
      code,
      pending,
    };
  }
  let parsed = null;
  let parseErr = null;
  try {
    parsed = c.parser(raw, e.args ?? {});
  } catch (err) {
    if (hasData) parseErr = String(err?.message ?? err).slice(0, 120);
  }
  const n = codeError || parseErr || !hasData ? 0 : (c.count ?? countOf)(parsed);
  const missing = [];
  if (hasData && n > 0 && Array.isArray(c.must)) {
    const first = firstRecord(parsed);
    for (const field of c.must) if (!present(pickPath(first, field))) missing.push(field);
  }
  const first = hasData && n > 0 && parsed ? firstRecord(parsed) : null;
  return {
    at: e.collectedAt ?? null,
    hasRaw: hasData,
    n,
    error: codeError ?? parseErr,
    missing,
    fieldCount: hasData && n > 0 && first && typeof first === 'object' ? fieldCountOf(first) : null,
    code,
    pending,
  };
}

function rawEntryRow(c, e) {
  const raw = e.response;
  const hasRaw = rawHasData(raw);
  let parsed = null;
  let error = null;
  try {
    parsed = c ? c.parser(raw, e.args ?? {}) : (raw?.data ?? raw);
  } catch (err) {
    // 接口本来就没数据时，解析器抛"缺少 data 对象"是正常路径，不算解析错误
    if (hasRaw) error = String(err?.message ?? err).slice(0, 120);
  }
  const n = error || !hasRaw ? 0 : (c?.count ?? countOf)(parsed);
  const missing = [];
  if (hasRaw && n > 0 && Array.isArray(c?.must)) {
    const first = firstRecord(parsed);
    for (const field of c.must) if (!present(pickPath(first, field))) missing.push(field);
  }
  const first = hasRaw && n > 0 ? firstRecord(parsed) : null;
  return {
    at: e.collectedAt ?? null,
    hasRaw,
    n,
    error,
    missing,
    fieldCount: hasRaw && n > 0 && first && typeof first === 'object' ? fieldCountOf(first) : null,
  };
}

function summarizeToolVerification(tool, c, rows) {
  const read = rows.filter((r) => r.n > 0).length;
  // 没有解析契约的工具只核"原始回包有没有数据"，不判"解析读空"——那只说明还没登记解析器
  const parseEmpty = c && !c.emptyOk ? rows.filter((r) => r.hasRaw && r.n === 0 && !r.error).length : 0;
  const errored = rows.filter((r) => r.error).length;
  const rawEmpty = rows.filter((r) => !r.hasRaw).length;
  // 字段缺口：有数据的样本里，某个必填字段一个都没出现过 → 解析器漏了这个字段。
  // 没登记 must 的契约退到"至少 N 个像样字段"（默认 2），这样每个有契约的工具都有字段级检查。
  const withData = rows.filter((r) => r.hasRaw && r.n > 0);
  let fieldGap = [];
  if (Array.isArray(c?.must) && withData.length) {
    fieldGap = c.must.filter((f) => withData.every((r) => (r.missing ?? []).includes(f)));
  } else if (c && !c.emptyOk && withData.length) {
    const minFields = c.minFields ?? 2;
    if (withData.every((r) => typeof r.fieldCount === 'number' && r.fieldCount < minFields))
      fieldGap = [`少于 ${minFields} 个字段`];
  }
  let status;
  const pendingCount = rows.filter((r) => r.pending).length;
  if (errored) status = 'error';
  else if (parseEmpty) status = 'parse-empty';
  else if (fieldGap.length) status = 'field-gap';
  else if (read) status = c ? 'read' : 'raw-only';
  else if (c?.emptyOk) status = 'expected-empty';
  else if (pendingCount === rows.length && rows.length) status = 'pending';
  else status = 'raw-empty';
  return {tool, status, samples: rows.length, read, rawEmpty, parseEmpty, errored, fieldGap, rows};
}
