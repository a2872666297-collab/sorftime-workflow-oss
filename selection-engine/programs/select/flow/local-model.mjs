// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：local-model.mjs
import {applyProductTags, candidateRankInput, productInput, runTask} from '../../../local/tasks.mjs';

/** 本地打标分块跑：一次丢 80–85 条给本地模型会 HTTP 500（2026-11-25 实测 36 秒后整批失败）。每块 30 条、各自编号 1..30 */
export async function tagProducts(rows, {size = 30, run = runTask} = {}) {
  const out = rows.map((r) => ({...r, tag: null}));
  const stats = {ok: false, calls: 0, failed: 0, dropped: 0, ms: 0, errors: []};
  for (let start = 0; start < rows.length; start += size) {
    const chunk = rows.slice(start, start + size);
    const res = await run('product-tagging', productInput(chunk));
    stats.calls += 1;
    stats.ms += res.ms ?? 0;
    stats.dropped += res.dropped?.length ?? 0;
    if (res.ok) {
      applyProductTags(chunk, res).forEach((r, i) => {
        out[start + i] = r;
      });
      stats.ok = true;
    } else {
      stats.failed += 1;
      stats.errors.push(...(res.errors ?? []));
    }
  }
  return {rows: out, stats};
}

/**
 * 详情候选的先后交给本地模型排（2026-12-04）：分块跑，每块 30 条。返回 {order, notes, stats}：
 *   order = 按模型给的先后排好的候选（同一输入对象）；notes = Map<行 id, {weight, risks, reason}>；
 *   stats.ok = 至少有一块排成。没排成的块按原顺序接在后面——排序只决定先查谁，不让候选凭空消失
 */
export async function rankCandidatesLocally(items, {category = null, narrow = {}, size = 30, run = runTask} = {}) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x?.row);
  const stats = {ok: false, calls: 0, failed: 0, dropped: 0, ms: 0, ranked: 0, errors: []};
  const order = [];
  const notes = new Map();
  for (let start = 0; start < list.length; start += size) {
    const chunk = list.slice(start, start + size);
    const input = candidateRankInput(
      chunk.map((x) => x.row),
      {category, narrow},
    );
    const res = await run('candidate-rank', input);
    stats.calls += 1;
    stats.ms += res.ms ?? 0;
    stats.dropped += res.dropped?.length ?? 0;
    if (!res.ok) {
      stats.failed += 1;
      stats.errors.push(...(res.errors ?? []));
      order.push(...chunk);
      continue;
    }
    stats.ok = true;
    stats.ranked += chunk.length;
    const byPos = new Map(input.rows.map((r, i) => [String(r.id), chunk[i]]));
    for (const id of res.value?.order ?? []) {
      const x = byPos.get(String(id));
      if (x) order.push(x);
    }
    for (const [id, note] of Object.entries(res.value?.notes ?? {})) {
      const x = byPos.get(String(id));
      if (x && x.row?.id) notes.set(String(x.row.id), note);
    }
  }
  return {order, notes, stats};
}
