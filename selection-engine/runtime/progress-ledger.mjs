// @ts-check
// runtime/progress-ledger.mjs — 无进展重复试验的账本与判定（doom loop guard）。
//
// 同一个实验方案（站点、方向词意图、画像、阈值和实际开关）如果上一轮已经开始/完成却是 0 个合格，
// 就不能无脑再花积分跑同一方案。要重试必须换方案，或带 --new-evidence 说明新证据/新改动。
// 方案 key 是稳定 JSON 的 sha256；本模块只负责 key、账本读写和判定，不发任何接口。
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname} from 'node:path';

export const ATTEMPT_SCHEMA = 2;

/** 稳定 JSON：对象键排序，数组保持顺序。签名不依赖 JSON 键的书写顺序。 */
export function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function attemptSignature(plan) {
  return createHash('sha256').update(canonicalJson(plan)).digest('hex');
}

/** 一条记录必须证明自己是完整结构：2 版账本还要区分 started（未收尾）和 completed。 */
export function isValidAttemptRecord(row) {
  if (!row || typeof row !== 'object' || row.schema !== ATTEMPT_SCHEMA) return false;
  if (!Array.isArray(row.keys) || !row.keys.length) return false;
  if (row.keys.some((k) => typeof k !== 'string' || !/^[a-f0-9]{64}$/.test(k))) return false;
  if (row.state !== 'started' && row.state !== 'completed') return false;
  if (row.state === 'completed') {
    if (typeof row.progressed !== 'boolean') return false;
    if (!Number.isInteger(row.qualified) || row.qualified < 0) return false;
  }
  return true;
}

/** 读 JSONL 试验账本；不存在返回空数组；坏行或结构不完整的行跳过，不能覆盖之前的有效记录。 */
export function readAttemptLedger(file) {
  if (!file || !existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (isValidAttemptRecord(row)) rows.push(row);
    } catch {
      /* 坏行跳过 */
    }
  }
  return rows;
}

/** 随仓库走的历次事故试验种子（不依赖被 gitignore 的 out/），新克隆也能知道那轮 0 合格。 */
export function readAttemptSeeds() {
  try {
    const file = new URL('./progress-ledger-seeds.json', import.meta.url);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    return (Array.isArray(doc?.records) ? doc.records : []).filter(isValidAttemptRecord);
  } catch {
    return [];
  }
}

/** 追加一条试验记录；目录不存在会建。 */
export function appendAttemptLedger(file, record) {
  if (!file) throw new Error('缺少试验账本路径');
  if (!isValidAttemptRecord(record)) throw new Error('拒绝写入结构不完整的试验账本记录');
  mkdirSync(dirname(file), {recursive: true});
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

/** 开工前先确认账本可追加，写不进去就别开跑（不能花完钱才发现没有回执）。 */
export function ensureAttemptLedgerWritable(file) {
  if (!file) throw new Error('缺少试验账本路径');
  mkdirSync(dirname(file), {recursive: true});
  appendFileSync(file, '');
}

function wantedKeys(keys) {
  return new Set(
    (Array.isArray(keys) ? keys : [keys]).filter((k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)),
  );
}

/** 同一方案的最后一条**结构有效**的试验记录。key 可传一个或数组（方案 key/兼容旧签名）。 */
export function latestAttemptFor(attempts, keys) {
  const want = wantedKeys(keys);
  if (!want.size) return null;
  const list = Array.isArray(attempts) ? attempts : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const row = list[i];
    if (isValidAttemptRecord(row) && row.keys.some((k) => want.has(k))) return row;
  }
  return null;
}

/**
 * 返回需要拦下的上一轮记录：
 * - 同方案最后一条 completed 且 progressed=false（0 个合格候选）→ 拦；
 * - 同方案最后一条 started（上次中断没回执）→ 拦，避免每轮崩溃还重复花钱；
 * - 上一轮 completed 且 progressed=true → 不拦。
 */
export function blockingNoProgressAttempt(attempts, keys) {
  const last = latestAttemptFor(attempts, keys);
  if (!last) return null;
  if (last.state === 'completed' && last.progressed === true) return null;
  return last;
}

/** 同一方案从末尾往前数连续 started 的条数（首次崩溃为 1；发现阶段断点自动续跑只允许 1）。 */
export function trailingStartedCount(attempts, keys) {
  const want = wantedKeys(keys);
  if (!want.size) return 0;
  const rows = (Array.isArray(attempts) ? attempts : []).filter(
    (r) => isValidAttemptRecord(r) && r.keys.some((k) => want.has(k)),
  );
  let n = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].state === 'started') n += 1;
    else break;
  }
  return n;
}
