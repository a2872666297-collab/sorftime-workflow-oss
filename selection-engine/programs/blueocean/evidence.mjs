// evidence.mjs — 专利调查证据账本（2026-12-11 第十五阶段 PR-A）
//
// 目的：同轮续接不重复购买；新一轮只复核"该过期"的证据。
// - 每个 ASIN 一个目录：out/patent-evidence/<ASIN>/
//   - <key>.json      原始响应（内容寻址，key = hash(tool+args)）
//   - ledger.jsonl    每次调用的记录：tool/args/at/cost/runId/hash/freshness
// - 证据时效：专利文本/附图 30 天；法律状态 7 天（状态会变，不能拿去年的一直用）。
// 这里只做"存取"，不改变任何判定；判定仍由 screening/patentStateOf 负责。
import fs from 'node:fs';
import {join} from 'node:path';
import crypto from 'node:crypto';

export const EVIDENCE_ROOT = process.env.SORFTIME_EVIDENCE_DIR ?? 'out/patent-evidence';
export const EVIDENCE_FRESHNESS_DAYS = Object.freeze({patentText: 30, figures: 30, legalStatus: 7, default: 30});
const LEGAL_TOOLS = new Set(['patent_request']);
// 广告账会变；同一周内重复查同一个品价值有限：7 天内可复用，报告要标明"缓存、非本次实测"
const AD_TOOLS = new Set(['ad_bill']);

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** 证据键：同一工具 + 同一参数 → 同一个 key（与调用时间无关） */
export function evidenceKey(tool, args = {}) {
  return crypto
    .createHash('sha256')
    .update(`${tool}\n${stable(args)}`)
    .digest('hex')
    .slice(0, 24);
}

export function evidenceDir(asin, {root = EVIDENCE_ROOT} = {}) {
  return join(root, String(asin ?? 'unknown').replace(/[^A-Za-z0-9_-]/g, '_'));
}

export function freshnessDaysFor(tool) {
  if (LEGAL_TOOLS.has(tool)) return EVIDENCE_FRESHNESS_DAYS.legalStatus;
  if (AD_TOOLS.has(tool)) return 7;
  return EVIDENCE_FRESHNESS_DAYS.default;
}

/**
 * 记录一次证据。raw 内容按 key 去重；同一 key 内容不同则加 hash 后缀另存。
 * @returns {{key:string, rawPath:string|null, record:object, reused:boolean}}
 */
export function recordEvidence({
  asin,
  tool,
  args = {},
  response,
  cost = 0,
  at = new Date(),
  runId = null,
  root = EVIDENCE_ROOT,
  note = null,
} = {}) {
  const dir = evidenceDir(asin, {root});
  fs.mkdirSync(dir, {recursive: true});
  const key = evidenceKey(tool, args);
  const rawText = JSON.stringify(response ?? null);
  const rawHash = crypto.createHash('sha256').update(rawText).digest('hex').slice(0, 16);
  let rawPath = join(dir, `${key}.json`);
  let reused = false;
  if (fs.existsSync(rawPath)) {
    const old = fs.readFileSync(rawPath, 'utf8');
    if (old === rawText) reused = true;
    else rawPath = join(dir, `${key}.${rawHash}.json`);
  }
  if (!fs.existsSync(rawPath)) fs.writeFileSync(rawPath, rawText, 'utf8');
  const record = {
    key,
    asin: String(asin ?? ''),
    tool,
    args,
    at: new Date(at).toISOString(),
    cost: Number(cost) || 0,
    runId: runId ?? null,
    rawPath,
    rawHash,
    freshnessDays: freshnessDaysFor(tool),
    note: note ?? null,
  };
  fs.appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify(record)}\n`, 'utf8');
  return {key, rawPath, record, reused};
}

/** 查最近一条匹配证据；fresh 表示还在有效期内 */
export function findEvidence({
  asin,
  tool,
  args = {},
  now = new Date(),
  root = EVIDENCE_ROOT,
  freshnessDays = null,
} = {}) {
  const dir = evidenceDir(asin, {root});
  const ledger = join(dir, 'ledger.jsonl');
  if (!fs.existsSync(ledger)) return {found: false, reason: '没有证据账本'};
  const key = evidenceKey(tool, args);
  const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (rec.key !== key) continue;
    const ageDays = (now.getTime() - new Date(rec.at).getTime()) / 864e5;
    const limit = freshnessDays ?? rec.freshnessDays ?? freshnessDaysFor(tool);
    let response;
    try {
      response = JSON.parse(fs.readFileSync(rec.rawPath, 'utf8'));
    } catch {
      return {found: false, reason: '证据文件坏了', record: rec};
    }
    return {found: true, response, record: rec, ageDays: Math.round(ageDays * 100) / 100, fresh: ageDays <= limit};
  }
  return {found: false, reason: '没有匹配的证据'};
}

/** 某 ASIN 的证据摘要（报告/预检用） */
export function evidenceSummary(asin, {root = EVIDENCE_ROOT} = {}) {
  const dir = evidenceDir(asin, {root});
  const ledger = join(dir, 'ledger.jsonl');
  if (!fs.existsSync(ledger)) return {asin: String(asin), calls: 0, cost: 0, tools: {}};
  const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean);
  const tools = {};
  let cost = 0;
  for (const line of lines) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    tools[r.tool] = (tools[r.tool] ?? 0) + 1;
    cost += Number(r.cost) || 0;
  }
  return {asin: String(asin), calls: lines.length, cost: Math.round(cost * 100) / 100, tools};
}
