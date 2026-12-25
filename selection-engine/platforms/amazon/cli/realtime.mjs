// cli-realtime.mjs — 亚马逊 CLI 实时接口：实时 SERP、官方披露销量序列与任务状态小件（从 cli.mjs 拆出）
import {cliCall} from '../../core/cli.mjs';

export function parseSerpRows(data) {
  return (Array.isArray(data) ? data : [])
    .filter((r) => Array.isArray(r) && r.length >= 3)
    .map((r) => ({
      asin: r[0] ? String(r[0]) : null,
      image: r[1] ? String(r[1]) : null,
      title: r[2] ? String(r[2]) : null,
      positionText: r[5] !== undefined && r[5] !== null && r[5] !== '' ? String(r[5]) : null,
      raw: r,
    }));
}

export const REALTIME_STATUS = Object.freeze({
  0: {label: '完成', terminal: true, ok: true, desc: '可以采集'},
  4: {label: '积分不足', terminal: true, ok: false, desc: '任务根本没执行，需要充值'},
  11: {label: '无采集任务', terminal: true, ok: false, desc: '该时间窗内没有任务'},
  97: {label: '无匹配商品', terminal: true, ok: false, desc: '有效业务信号（该词没结果），不是失败'},
  98: {label: '采集失败', terminal: true, ok: false, desc: '终态失败，重提会拿回同一个死任务'},
  99: {label: '采集中', terminal: false, ok: false, desc: '还在跑，稍后再查'},
});

export function classifyRealtimeStatus(status) {
  const s = Number(status);
  const def = REALTIME_STATUS[s];
  if (!def) return {code: s, label: '未知状态', terminal: false, ok: false, desc: `未收录的状态码 ${status}`};
  return {code: s, ...def};
}

export function parseSubmitResult(data) {
  const arr = Array.isArray(data) ? data : data ? [data] : [];
  return arr
    .map((s) => {
      const m = String(s).match(/^(.*):(\d+)$/);
      return m ? {keyword: m[1], taskId: Number(m[2])} : null;
    })
    .filter(Boolean);
}

export function pickTaskForKeyword(statusRows, keyword) {
  const rows = (Array.isArray(statusRows) ? statusRows : []).filter(
    (r) => r && String(r.Keyword ?? '').toLowerCase() === String(keyword).toLowerCase(),
  );
  if (!rows.length) return null;
  return rows.sort((a, b) => String(b.CreateDate ?? '').localeCompare(String(a.CreateDate ?? '')))[0];
}

export function submitRealtimeSerp({keywords, mode = 0, area = '10041', page = 1, site = 'US', call = cliCall}) {
  const kw = Array.isArray(keywords) ? keywords : [keywords];
  if (!kw.length) throw new Error('submitRealtimeSerp 需要至少一个关键词');
  const body = call('KeywordSearchRealtimeRequest', {keyword: kw, mode, area, page}, {platform: 'amazon', site});
  return parseSubmitResult(body.Data ?? body.data);
}

export function queryRealtimeStatus({updateHours = 2, site = 'US', call = cliCall} = {}) {
  const h = Math.max(1, Math.min(240, Number(updateHours)));
  const body = call('KeywordSearchRealtimeRequestStatusQuery', {Update: h}, {platform: 'amazon', site});
  return Array.isArray(body.Data ?? body.data) ? (body.Data ?? body.data) : [];
}

export function collectRealtimeSerp({taskId, site = 'US', call = cliCall}) {
  const body = call('KeywordSearchRealtimeRequestCollection', {taskId}, {platform: 'amazon', site});
  const d = body.Data ?? body.data;
  return Array.isArray(d) ? d : d === null || d === undefined ? null : [d];
}

export async function fetchRealtimeSerp({
  keyword,
  mode = 0,
  area = '10041',
  page = 1,
  site = 'US',
  maxPolls = 6,
  pollMs = 20000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  call = cliCall,
} = {}) {
  if (!keyword) throw new Error('fetchRealtimeSerp 需要 keyword');

  // 1) 先查状态：已有在途/已完成任务就别重提（重提拿回同一个任务，白烧一次提交额度）
  let task = pickTaskForKeyword(queryRealtimeStatus({updateHours: 6, site, call}), keyword);
  let submitted = false;
  if (!task) {
    const got = submitRealtimeSerp({keywords: [keyword], mode, area, page, site, call});
    submitted = true;
    if (!got.length)
      return {
        keyword,
        taskId: null,
        status: null,
        statusLabel: '提交未返回任务',
        ok: false,
        items: null,
        reason: 'submitted-no-taskid',
        polls: 0,
      };
    task = {TaskId: got[0].taskId, Keyword: keyword, CreateDate: new Date().toISOString(), Status: 99};
  }

  // 2) 轮询到终态
  let polls = 0;
  let status = classifyRealtimeStatus(task.Status);
  while (!status.terminal && polls < maxPolls) {
    await sleep(pollMs);
    polls += 1;
    const rows = queryRealtimeStatus({updateHours: 6, site, call});
    const fresh = pickTaskForKeyword(rows, keyword);
    if (fresh) {
      task = fresh;
      status = classifyRealtimeStatus(fresh.Status);
    }
  }

  if (!status.terminal) {
    return {
      keyword,
      taskId: task.TaskId,
      status: status.code,
      statusLabel: status.label,
      ok: false,
      items: null,
      reason: `轮询 ${polls} 次仍未完成（${status.desc}）`,
      polls,
      submitted,
    };
  }
  if (!status.ok) {
    return {
      keyword,
      taskId: task.TaskId,
      status: status.code,
      statusLabel: status.label,
      ok: false,
      items: null,
      reason: status.desc,
      polls,
      submitted,
    };
  }

  // 3) 采集（只有确认完成才采）
  const items = collectRealtimeSerp({taskId: task.TaskId, site, call});
  return {
    keyword,
    taskId: task.TaskId,
    status: status.code,
    statusLabel: status.label,
    ok: items !== null,
    items,
    rows: items === null ? null : parseSerpRows(items),
    reason: items === null ? '状态显示完成但采集返回 null（可能仍在写入）' : null,
    polls,
    submitted,
  };
}

export const SALES_TYPE = Object.freeze({1: 'weekly', 2: 'monthly'});

export function parseSalesHistory(data) {
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((r) => {
      if (!Array.isArray(r) || r.length < 3) return null;
      const date = String(r[0]);
      const sales = Number(r[1]);
      const typeNum = Number(r[2]);
      const kind = SALES_TYPE[typeNum] ?? null;
      return {
        date,
        sales: Number.isFinite(sales) ? sales : null,
        salesType: Number.isFinite(typeNum) ? typeNum : null,
        kind, // 'weekly' | 'monthly' | null(未知类型)
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function fetchAsinSalesHistory({asin, site = 'US', call = cliCall} = {}) {
  if (!asin) throw new Error('fetchAsinSalesHistory 需要 asin');
  const body = call('AsinSalesVolume', {asin}, {platform: 'amazon', site});
  const points = parseSalesHistory(body.Data ?? body.data);
  const weekly = points.filter((p) => p.kind === 'weekly');
  const monthly = points.filter((p) => p.kind === 'monthly');
  const unknown = points.filter((p) => p.kind === null);
  return {
    asin,
    points,
    weekly,
    monthly,
    unknownType: unknown,
    // 最新一条月销/周销（这才是"当前销量"的正确读法）
    latestMonthly: monthly.at(-1)?.sales ?? null,
    latestMonthlyDate: monthly.at(-1)?.date ?? null,
    latestWeekly: weekly.at(-1)?.sales ?? null,
    caveat: '官方披露值，与 Sorftime 估算的月销不同口径，不可混用；每行是当日记录的快照，不是当日销量',
  };
}

export const dataOf = (body) => (body && typeof body === 'object' ? (body.Data ?? body.data ?? null) : null);

export function taskRowOf(statusRows, taskId) {
  const want = String(taskId);
  return (
    (Array.isArray(statusRows) ? statusRows : []).find((r) => r && String(r.TaskId ?? r.taskId ?? '') === want) ?? null
  );
}

export function isCollecting(err) {
  return /code=99\b/.test(String(err?.message ?? err));
}

export function emptyReason(status, doneText) {
  if (status === null || status === undefined) return '任务结束了但结果是空的';
  if (Number(status) === 0) return doneText;
  return REALTIME_STATUS[Number(status)]?.desc ?? `任务结束（状态码 ${status}）但结果是空的`;
}
