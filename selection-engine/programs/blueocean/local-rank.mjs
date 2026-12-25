// local-rank.mjs — 本地模型分块排序的共用实现（reference-rank / weight-rank 原来各抄一份）。
// 只改顺序和给一句理由，不增删候选、不让模型写数字；模型失败时保持原顺序，传了 sortFallback 才做全局兜底。
import {runTask} from '../../local/tasks.mjs';

/**
 * @param {Array<object>} picks
 * @param {{run?: Function, size?: number, sortFallback?: Function|null, task: string, buildInput: Function}} opts
 * @returns {Promise<{order:Array<object>, notes:Map<string,string>, stats:object}>}
 */
export async function rankByLocalModel(picks, {run = runTask, size = 20, sortFallback = null, task, buildInput}) {
  const list = Array.isArray(picks) ? picks : [];
  const order = [];
  const notes = new Map();
  const stats = {
    ok: list.length > 0,
    attempted: list.length > 1,
    calls: 0,
    failed: 0,
    dropped: 0,
    ranked: 0,
    ms: 0,
    model: null,
    promptTokens: 0,
    evalTokens: 0,
    cached: 0,
    errors: [],
    fallbackUsed: false,
  };
  if (list.length <= 1) return {order: list.slice(), notes, stats};

  for (let start = 0; start < list.length; start += size) {
    const chunk = list.slice(start, start + size);
    const input = buildInput(chunk);
    let res;
    try {
      res = await run(task, input);
    } catch (e) {
      res = {ok: false, errors: [String(e?.message ?? e).slice(0, 160)]};
    }
    stats.calls += 1;
    stats.ms += res?.ms ?? 0;
    stats.dropped += res?.dropped?.length ?? 0;
    stats.promptTokens += res?.promptTokens ?? 0;
    stats.evalTokens += res?.evalTokens ?? 0;
    stats.model = res?.model ?? stats.model;
    if (res?.cached) stats.cached += 1;
    if (!res?.ok) {
      stats.failed += 1;
      stats.errors.push(...(res?.errors ?? ['本地排序没返回结果']));
      order.push(...chunk);
      continue;
    }
    const byId = new Map(input.rows.map((row, i) => [String(row.id), chunk[i]]));
    const added = new Set();
    for (const id of res.value?.order ?? []) {
      const x = byId.get(String(id));
      if (x && !added.has(x)) {
        order.push(x);
        added.add(x);
      }
    }
    // 校验器会把没排到的 id 按输入顺序补在末尾；这里再兜底，任何候选都不消失。
    for (const x of chunk) if (!added.has(x)) order.push(x);
    for (const [id, reason] of Object.entries(res.value?.notes ?? {})) {
      const x = byId.get(String(id));
      if (x?.asin) notes.set(String(x.asin), reason);
    }
    stats.ranked += chunk.length;
  }
  stats.ok = stats.ok && stats.failed === 0;
  if (!stats.ok && typeof sortFallback === 'function') {
    // 任一块模型失败时对整个候选池一次性做全局兜底，不把块内排序拼成假全局；清掉局部模型 notes。
    const raw = sortFallback(list);
    const allowed = new Set(list);
    const seen = new Set();
    const globalOrder = [];
    for (const x of Array.isArray(raw) ? raw : []) {
      if (allowed.has(x) && !seen.has(x)) {
        globalOrder.push(x);
        seen.add(x);
      }
    }
    for (const x of list) if (!seen.has(x)) globalOrder.push(x);
    order.length = 0;
    order.push(...globalOrder);
    notes.clear();
    stats.fallbackUsed = true;
  }
  return {order, notes, stats};
}

/** 排序阶段空状态（referenceRanking / weightRanking 初始值同一形状） */
export function emptyRankingStatus() {
  return {attempted: false, ok: null, model: null, calls: 0, failed: 0, ranked: 0, notes: {}, errors: []};
}
