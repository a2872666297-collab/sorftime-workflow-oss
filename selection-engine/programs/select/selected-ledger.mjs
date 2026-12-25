// selected-ledger.mjs — 跨轮已选台账（去重 + 运营状态）
//
// 为什么需要：同一个细分类目、同一张榜，每天跑出来的前几名是同一批品。用户要的是
// "每轮能给出一批新的、能做的品"，所以必须记住过去选过谁，下一轮把它们排到后面。
//
// 2026-11-30 扩展：台账从"选过谁"升级成"这些品现在在哪个阶段"。
// 真实卖家管的是组合，不是单次结论：一批品进来是候选，试销后有升有砍。
// 追加写、不覆盖；状态变化靠新行表达，读的时候按 id 取最新一行。
//
// 一行一个 JSON，老字段照旧：
//   {day, runId, seed, id, title, market, nodeId, verdict}
// 新增字段（都可缺，缺了按老语义读）：
//   stage   'candidate' | 'trial' | 'scale' | 'watch' | 'exit'
//   layer   'test' | 'secondary' | 'core'
//   action  {kind, reason}
//   note    人工以外的程序备注（规则命中了什么）
//
// 这里只放纯函数与两个极薄的读写：解析、追加、按集合标记。

import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

/** 合法阶段；老记录没有 stage 一律当候选 */
export const LEDGER_STAGES = Object.freeze(['candidate', 'trial', 'scale', 'watch', 'exit']);
export const STAGE_LABELS = Object.freeze({
  candidate: '候选',
  trial: '试销',
  scale: '加注',
  watch: '观察',
  exit: '清退',
});

/** 老行没有 stage，或写了个不认识的词，都归到候选：不认识的阶段不能悄悄当清退 */
export function normalizeStage(stage) {
  return LEDGER_STAGES.includes(stage) ? stage : 'candidate';
}

/** 一行 JSON 一条；坏行跳过并计数，不让一条脏数据毁掉整份台账 */
export function parseLedger(text) {
  const entries = [];
  let bad = 0;
  for (const line of String(text ?? '').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const rec = JSON.parse(s);
      const id =
        rec &&
        (typeof rec.id === 'string' && rec.id ? rec.id : typeof rec.asin === 'string' && rec.asin ? rec.asin : null);
      if (id) entries.push(rec);
      else bad += 1;
    } catch {
      bad += 1;
    }
  }
  return {entries, bad};
}

/** 台账里的商品 id 集合（大小写统一），带上第一次被选的日期 */
export function ledgerIndex(entries) {
  const map = new Map();
  for (const e of entries) {
    const id = String(e.id ?? e.asin ?? '').toUpperCase();
    if (!id) continue;
    const hit = map.get(id);
    if (hit) hit.times += 1;
    else map.set(id, {id, firstDay: e.day ?? null, market: e.market ?? null, times: 1});
  }
  return map;
}

/**
 * 每个品的最新一条记录（按出现顺序，后写的覆盖先写的）。
 * 台账是追加写的：同一个 id 后面再出现，就代表这一轮重新判了它的阶段。
 * @returns {Map<string, object>} key 为大写 id
 */
export function latestByProduct(entries) {
  const map = new Map();
  for (const e of entries ?? []) {
    const id = String(e?.id ?? e?.asin ?? '').toUpperCase();
    if (!id) continue;
    map.set(id, {...e, id, stage: normalizeStage(e.stage)});
  }
  return map;
}

/**
 * 还在组合里的品：最新状态不是"组合视图判的清退"。
 * 只认 --portfolio 写的清退（source='portfolio'）：选品轮自己写进去的旧阶段不算决定，
 * 否则一次跑批的中间状态会把品永久踢出组合。
 */
export function activeProducts(entries) {
  return [...latestByProduct(entries).values()].filter(
    (e) => !(normalizeStage(e.stage) === 'exit' && e.source === 'portfolio'),
  );
}

/** 各阶段各几个；给报告和组合视图用 */
export function stageCounts(entries) {
  const counts = Object.fromEntries(LEDGER_STAGES.map((s) => [s, 0]));
  for (const e of latestByProduct(entries).values()) counts[normalizeStage(e.stage)] += 1;
  return counts;
}

export function readLedger(file) {
  if (!existsSync(file)) return {entries: [], bad: 0};
  return parseLedger(readFileSync(file, 'utf8'));
}

export function appendLedger(file, entries) {
  if (!entries?.length) return 0;
  mkdirSync(join(file, '..'), {recursive: true});
  appendFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return entries.length;
}

/** 给行打"往轮选过"的标；不动原行 */
export function markSeen(rows, index) {
  return (rows ?? []).map((r) => {
    const hit = index?.get(String(r.id).toUpperCase());
    return hit ? {...r, seenBefore: {firstDay: hit.firstDay, times: hit.times}} : r;
  });
}
