// selection-engine/validation/ledger.mjs — 验证账本 v0（append-only；不调用接口、不改选品门槛）
//
// 为什么：之前的 5 类目回测只是“一次性报告”，没有为每个候选留下决策时的快照、规则版本、
// 人工复核、90/180 天结果。这个账本只负责记录/复盘：append-only、哈希链、快照按内容寻址。
// 设计见 docs/archive/蓝海验证-阶段2-新验证架构-2026-12-16.md 第 11 节。
//
// 约定：
//   - ledger 一行一个 JSON 事件，prev_hash 链接上一条；改任何一条都会 verify 失败。
//   - 决策快照按内容 hash 存，文件名 <sha>.json；不覆盖。
//   - 事件里的 data_class 区分事实/估算/推断/假设/人工确认，不把 UNKNOWN 当 0。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const LEDGER_SCHEMA = 1;
export const GENESIS_HASH = '0'.repeat(64);

/** 有符号小数的贡献利润字段（USD，一个商品/一个汇总周期；按事先约定口径，不允许缺项默认 0） */
export const CONTRIBUTION_FIELDS = Object.freeze([
  'netRevenue',
  'landedCogs',
  'referralFees',
  'fulfillmentFees',
  'adSpend',
  'returnLoss',
  'storageFees',
  'otherVariableCosts',
]);

/** 稳定序列化：对象键排序，用于哈希（数组顺序保持）。 */
export function canonicalJson(value) {
  const walk = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
    if (Array.isArray(v)) return `[${v.map(walk).join(',')}]`;
    const keys = Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${walk(v[k])}`).join(',')}}`;
  };
  return walk(value);
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export function eventHash(event) {
  const rest = {...event};
  delete rest.hash;
  return sha256Hex(canonicalJson(rest));
}

/**
 * 贡献利润（先在实际数据前定死口径）：
 *   netRevenue（已扣折扣/退款的净销售收入）
 *     − landedCogs（到仓货品成本：货款 + 头程 + 关税）
 *     − referralFees（平台佣金）
 *     − fulfillmentFees（FBA 履约/仓储等）
 *     − adSpend（广告）
 *     − returnLoss（退货/退款造成的不可回收损失与处理费；不要把已从净收入扣掉的退款再扣一次）
 *     − storageFees（长期仓储等）
 *     − otherVariableCosts（其他可变费用）
 * 8 个字段都必须显式给出（0 要给 0）；缺任何一个返回 ok:false + missing，不补 0。
 */
export function contributionProfit(input = {}) {
  const nums = {};
  const missing = [];
  for (const f of CONTRIBUTION_FIELDS) {
    const raw = input?.[f];
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
      missing.push(f);
      continue;
    }
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) {
      missing.push(f);
      continue;
    }
    nums[f] = n;
  }
  if (missing.length) {
    return {
      ok: false,
      valueUsd: null,
      missing,
      formula:
        'netRevenue - landedCogs - referralFees - fulfillmentFees - adSpend - returnLoss - storageFees - otherVariableCosts',
    };
  }
  const value =
    nums.netRevenue -
    nums.landedCogs -
    nums.referralFees -
    nums.fulfillmentFees -
    nums.adSpend -
    nums.returnLoss -
    nums.storageFees -
    nums.otherVariableCosts;
  return {
    ok: true,
    valueUsd: Math.round(value * 100) / 100,
    missing: [],
    components: nums,
    formula:
      'netRevenue - landedCogs - referralFees - fulfillmentFees - adSpend - returnLoss - storageFees - otherVariableCosts',
  };
}

/** 读 JSONL；容忍文件不存在（返回 []） */
export function readLedger(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8').trim();
  if (!text) return [];
  return text.split('\n').map((line) => JSON.parse(line));
}

/** 校验哈希链：prev_hash 串起来 + 每条 hash 重算；不通过返回错误。 */
export function verifyLedger(events = []) {
  const errors = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (e.prev_hash !== prev) errors.push(`#${i + 1} prev_hash 不匹配（${e.event_id ?? '?'}）`);
    const want = eventHash(e);
    if (e.hash !== want) errors.push(`#${i + 1} hash 不匹配（${e.event_id ?? '?'}）`);
    prev = e.hash;
  }
  return {ok: errors.length === 0, count: events.length, errors};
}

/** 追加一条事件（不改旧行；哈希链在这里生成） */
export function appendEvent(ledgerFile, event = {}) {
  fs.mkdirSync(path.dirname(ledgerFile), {recursive: true});
  const prev = readLedger(ledgerFile).at(-1)?.hash ?? GENESIS_HASH;
  const base = {
    schema: LEDGER_SCHEMA,
    ts: new Date().toISOString(),
    actor: 'system',
    ...event,
    prev_hash: prev,
  };
  delete base.hash;
  base.event_id =
    base.event_id ??
    `evt_${sha256Hex(canonicalJson({type: base.type, asin: base.asin ?? null, ts: base.ts, data: base.data ?? null, prev_hash: prev})).slice(0, 16)}`;
  base.hash = eventHash(base);
  fs.appendFileSync(ledgerFile, `${JSON.stringify(base)}\n`, 'utf8');
  return base;
}

/** 内容寻址快照：<snapshot_dir>/<hash>.json；同内容只写一次，不覆盖（已存在则校验） */
export function writeSnapshot(snapshotDir, payload) {
  fs.mkdirSync(snapshotDir, {recursive: true});
  const canonical = canonicalJson(payload);
  const id = sha256Hex(canonical);
  const file = path.join(snapshotDir, `${id}.json`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 1)}\n`, 'utf8');
  }
  return {snapshot_id: id, file, bytes: Buffer.byteLength(canonical)};
}

/** 规则版本清单：每个 rule_version 落一份不可被覆盖的 manifest（便于回放当时规则） */
export function writeRuleVersionManifest(dir, payload) {
  fs.mkdirSync(dir, {recursive: true});
  const id = String(payload.rule_version ?? '');
  if (!id) throw new Error('writeRuleVersionManifest 需要 rule_version');
  const file = path.join(dir, `${id}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, `${JSON.stringify(payload, null, 1)}\n`, 'utf8');
  return file;
}

/** 某个 ASIN 的事件（顺序保持）；用于报告/回放 */
export function eventsFor(events = [], asin) {
  return events.filter((e) => String(e.asin ?? '') === String(asin));
}

/** 从账本简单折叠出候选人当前状态（只用于报告，不是新的选品评分） */
export function foldCandidates(events = []) {
  const by = new Map();
  const get = (asin) => {
    if (!by.has(asin))
      by.set(asin, {
        asin,
        firstSeen: null,
        snapshotId: null,
        recommendation: null,
        reviews: [],
        outcomes: {},
        events: 0,
      });
    return by.get(asin);
  };
  for (const e of events) {
    const asin = String(e.asin ?? '');
    if (!asin) continue;
    const c = get(asin);
    c.events += 1;
    if (e.type === 'candidate_first_seen' && !c.firstSeen) c.firstSeen = e.ts;
    if (e.type === 'decision_snapshot') c.snapshotId = e.snapshot_id ?? e.data?.snapshot_id ?? c.snapshotId;
    if (e.type === 'recommendation') c.recommendation = e.data ?? null;
    if (e.type === 'human_review') c.reviews.push(e.data ?? {});
    if (e.type === 'outcome') {
      const h = Number(e.data?.horizon);
      if (Number.isFinite(h)) c.outcomes[h] = e.data ?? null;
    }
  }
  return [...by.values()];
}

/** 从目录下最新的 5 类目 v2 报告里读规则诊断（不改数据，零调用）；找不到就返回 null。 */
export function readBacktestDiagnostics(backtestDir, fsMod = fs) {
  try {
    if (!fsMod.existsSync(backtestDir)) return null;
    const files = fsMod
      .readdirSync(backtestDir)
      .filter((f) => f.endsWith('.json') && f.includes('blueocean-close-loop-v2'));
    if (!files.length) return null;
    const rows = [];
    for (const f of files) {
      const j = JSON.parse(fsMod.readFileSync(path.join(backtestDir, f), 'utf8'));
      if (!j.hit?.current || !j.hit?.salesTop) continue;
      rows.push({
        node: String(j.params?.nodeId ?? '?'),
        n: j.sample?.total ?? null,
        outcomeN: j.hit?.current?.n + j.hit?.rejected?.n,
        up: {pass: j.hit.current.upRate, fail: j.hit.rejected?.upRate ?? null, baseline: j.hit.salesTop.upRate},
        beat: {
          pass: j.beat.current.beatRate,
          fail: j.beat.rejected?.beatRate ?? null,
          baseline: j.beat.salesTop.beatRate,
        },
      });
    }
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}
