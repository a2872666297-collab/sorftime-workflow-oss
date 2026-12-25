// tasks-helpers.mjs — 本地任务共用的校验小工具（与任务表分开，避免 tasks.mjs ↔ tasks.patent-utility.mjs 循环依赖）
export const squeeze = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** 去掉校验时加的排位号（对外不回传 index；等价于解构里丢掉 index） */
export const stripIndex = (row) => {
  const copy = {...row};
  delete copy.index;
  return copy;
};

/**
 * 按 id 逐条校验：输出里的 id 必须来自输入，同一个 id 只认第一次，每条再过 check。
 * 一条都没过才算失败；过了的按输入顺序排好，没被提到的 id 列进 untagged。
 */
export function validateById({output, outputKey, sources, check, pack}) {
  const byId = new Map(sources.map((s, i) => [String(s.id), {source: s, index: i}]));
  const seen = new Set();
  const rows = [];
  const dropped = [];
  const listed = Array.isArray(output?.[outputKey]) ? output[outputKey] : [];
  for (const row of listed) {
    const id = String(row?.id ?? '');
    if (!id || !byId.has(id)) {
      dropped.push({id: id || null, reason: 'id 不在输入里'});
      continue;
    }
    if (seen.has(id)) {
      dropped.push({id, reason: '同一个 id 出现了两次'});
      continue;
    }
    seen.add(id);
    const verdict = check(row, byId.get(id).source);
    if (verdict.error) {
      dropped.push({id, reason: verdict.error});
      continue;
    }
    rows.push({id, index: byId.get(id).index, ...verdict.value});
  }
  if (!rows.length) {
    return {ok: false, errors: ['没有一条输出通过校验', ...dropped.slice(0, 5).map((d) => `${d.id}: ${d.reason}`)]};
  }
  rows.sort((a, b) => a.index - b.index);
  const untagged = [...byId.keys()].filter((id) => !seen.has(id));
  return {ok: true, value: pack(rows, untagged), dropped};
}

/** 排序类任务共用：解析 order（非法 id/重复 id 记 dropped，缺的由调用方补末尾） */
export function parseRankOrder(output, input) {
  const ids = (input?.rows ?? []).map((r) => String(r.id));
  const idSet = new Set(ids);
  const dropped = [];
  const order = [];
  for (const raw of Array.isArray(output?.order) ? output.order : []) {
    const id = String(raw ?? '');
    if (!idSet.has(id)) {
      dropped.push({id: id || null, reason: 'id 不在输入里'});
      continue;
    }
    if (order.includes(id)) {
      dropped.push({id, reason: '同一个 id 出现了两次'});
      continue;
    }
    order.push(id);
  }
  return {ids, idSet, dropped, order};
}
