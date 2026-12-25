// store.mjs — 快照仓库：按平台分目录、按天存放、只追加不改写，任何一天都能回放
//
// 目录：
//   series/<platform>/data/snapshots/<yyyy-MM-dd>/{markets,products,keywords}.jsonl + manifest.json
//   series/<platform>/data/raw/<yyyy-MM-dd>/<tool>-<key>.json        ← 原始响应，供事后复核
//
// TikTok 沿用历史目录 series/tiktok-niche-blue-ocean/（279 个商品行、90 个类目行和 290 个历史面板都在那里）。
// 这里用"平台目录映射"而不是搬数据：tiktok → tiktok-niche-blue-ocean，一行旧数据都不动。
//
// 写入纪律：
//   1. 同一 (platform, id, date) 只写一次：先读当天已有 id 去重。
//   2. 写入前过 schema.validateMarket：-1 / NaN / 缺 platform 直接拒写，并且整批 0 行落盘（不做半截写入）。
//   3. 每条记录带 provenance（工具、参数、时间、原始文件），事后能回答"这数从哪来"。
//
// 读的时候注意：一天里通常只采了某几类数据（2026-11-26 的 TikTok 就只有商品）。要"某平台某类数据最新的一天"，
// 用 latestSnapshot——它一类一类往前找，不按天整包取；按天整包取会让前一天采到的类目凭空消失。
//
// 这个文件只管"放在哪、怎么写、怎么读"，不发请求；行从哪来、读出来怎么看，见 rows.mjs；
// 唯一会发请求的是 collect.mjs。
import {mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, appendFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateMarket, PLATFORMS} from '../../platforms/core/schema.mjs';

export const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const seriesRoot = join(root, 'series');

/** TikTok 的历史系列目录名：保留它，旧数据才不用搬 */
const LEGACY_TIKTOK_SERIES = 'tiktok-niche-blue-ocean';

/** 快照记录种类。typo 直接报错，避免写出一份没人读的 day 目录 */
export const SNAPSHOT_KINDS = ['markets', 'products', 'keywords'];

function assertPlatform(platform) {
  if (!PLATFORMS.includes(platform)) throw new Error(`未知平台: ${platform}（合法值：${PLATFORMS.join('/')}）`);
  return platform;
}

function assertKind(kind) {
  if (!SNAPSHOT_KINDS.includes(kind)) throw new Error(`未知快照种类: ${kind}（合法值：${SNAPSHOT_KINDS.join('/')}）`);
  return kind;
}

function platformSeriesName(platform) {
  return platform === 'tiktok' ? LEGACY_TIKTOK_SERIES : assertPlatform(platform);
}

/** series/<platform>（TikTok 为 series/tiktok-niche-blue-ocean） */
export function platformSeriesDir(platform, {series = seriesRoot} = {}) {
  return join(series, platformSeriesName(platform));
}

/** series/<platform>/data/snapshots */
export function platformSnapDir(platform, {series = seriesRoot} = {}) {
  return join(platformSeriesDir(platform, {series}), 'data/snapshots');
}

/** series/<platform>/data/raw/<date>：原始响应落盘位置 */
export function platformRawDir(platform, date, {series = seriesRoot} = {}) {
  return join(platformSeriesDir(platform, {series}), 'data/raw', date);
}

/** 当天快照目录；create=false 时不建目录（写入前体检失败就不该留下空目录） */
function snapshotDayDir(platform, date, {series = seriesRoot, create = true} = {}) {
  const dir = join(platformSnapDir(platform, {series}), date);
  if (create) mkdirSync(dir, {recursive: true});
  return dir;
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch {
        throw new Error(`快照文件损坏（第 ${i + 1} 行不是 JSON）：${file}`);
      }
    });
}

function existingIdSet(file) {
  return new Set(
    readJsonl(file)
      .map((r) => r?.id)
      .filter(Boolean)
      .map(String),
  );
}

/** 某平台某天某类的全部快照行（原样读，不去重、不挑日子） */
export function readSnapshotDay(platform, kind, date, {series = seriesRoot} = {}) {
  assertPlatform(platform);
  assertKind(kind);
  return readJsonl(join(platformSnapDir(platform, {series}), date, `${kind}.jsonl`));
}

/** 该平台所有快照日期（升序）。只看目录名，不解析文件。 */
export function snapshotDatesFor(platform, {series = seriesRoot} = {}) {
  assertPlatform(platform);
  const base = platformSnapDir(platform, {series});
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
}

/** 某天的 manifest（没有或读不了返回 null） */
function readSnapshotManifest(platform, date, {series = seriesRoot} = {}) {
  const file = join(platformSnapDir(platform, {series}), date, 'manifest.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 某平台某类数据"最新的一天"：<= date 的快照日里，从近往远找第一个该类有数据、且采完整的那一天。
 * 返回 {date, rows, partial, superseded}；一类数据都没有时 date 为 null。
 *
 * 为什么要挑"采完整的"：采集受额度上限约束，某一天可能采到一半就停了（manifest.partial 记着是哪几类）。
 * 拿半截数据当"最新状态"，前一天采完整的那些类目就会从日报里消失——和按天整包取是同一种错。
 * 所以半截的那天记进 superseded（日报据此说明"今天采到一半，没采用"），接着往前找；只有半截数据时才退而用它（partial=true）。
 */
export function latestSnapshot(platform, kind, {date = null, series = seriesRoot} = {}) {
  const days = snapshotDatesFor(platform, {series}).filter((d) => !date || d <= date);
  const superseded = []; // 比采用的那天更新、但采到一半的日子
  let newest = null; // 最新的一天（走到这里说明它采到一半）
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const rows = readSnapshotDay(platform, kind, days[i], {series});
    if (!rows.length) continue;
    // 同一天同一 id 只该有一行（写入时去重过）；万一有重复，保留最后写入的那行
    const unique = [...new Map(rows.map((row) => [String(row.id), row])).values()];
    const day = {
      date: days[i],
      rows: unique,
      partial: Boolean(readSnapshotManifest(platform, days[i], {series})?.partial?.includes(kind)),
    };
    if (!day.partial) return {...day, superseded};
    newest ??= day;
    superseded.push({date: day.date, count: unique.length});
  }
  // 只有半截数据时退而用它（partial=true），它自己不算"被取代的那天"
  return newest
    ? {...newest, superseded: superseded.filter((s) => s.date !== newest.date)}
    : {date: null, rows: [], partial: false, superseded: []};
}

/** 写入前体检：返回问题列表，空数组=通过 */
export function validateSnapshotRow(rec, kind) {
  const problems = [];
  if (!rec || typeof rec !== 'object') return ['记录不是对象'];
  if (!rec.platform) problems.push('platform 缺失');
  if (!rec.id) problems.push('id 缺失（无法做同一天去重）');
  if (kind === 'markets' && !rec.demand) problems.push('markets 记录缺少 demand 段（可能没走 marketRecord）');

  // 体检只看数据面，不看 provenance.args：参数里的 -1/-1 不代表数据脏，不能拿来拒写。
  const data = {...rec};
  delete data.provenance;
  // schema.validateMarket 是统一契约：逐层拦 -1 / NaN / 缺 platform，并校验百分比与 CPC 范围。
  for (const p of validateMarket(data)) problems.push(`validateMarket: ${p}`);
  // validateMarket 不递归数组（v && !Array.isArray(v)），而预测数组/价格数组恰恰最容易被 -1 污染，
  // 所以补一次含数组的深扫。两把扫帚扫的是同一个问题，不是两套口径。
  for (const p of deepSentinelProblems(data)) problems.push(`脏值: ${p}`);
  // 去重后仍重复的键会在 append 阶段跳过，不算错误。
  return [...new Set(problems)];
}

function deepSentinelProblems(value, path = '') {
  const out = [];
  if (value === null || value === undefined) return out;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) out.push(`${path || '(root)'}: NaN`);
    else if (value === -1) out.push(`${path || '(root)'}: 哨兵值 -1 未归一化`);
    return out;
  }
  if (typeof value === 'string') {
    if (value === '-1') out.push(`${path || '(root)'}: 字符串 "-1" 未归一化`);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...deepSentinelProblems(v, `${path}[${i}]`)));
    return out;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) out.push(...deepSentinelProblems(v, path ? `${path}.${k}` : k));
  }
  return out;
}

/** 拒写错误：带平台/日期/种类与逐行问题，调用方打印出来就能定位 */
export class SnapshotRejectedError extends Error {
  constructor({platform, date, kind, problems}) {
    const first = problems[0];
    super(
      `拒写 ${platform}/${kind}@${date}：${problems.length} 行未通过体检，0 行已落盘。` +
        (first
          ? ` 首个问题：第 ${first.index + 1} 行（id=${first.id ?? 'null'}）${first.problems.slice(0, 3).join('；')}`
          : ''),
    );
    this.name = 'SnapshotRejectedError';
    this.platform = platform;
    this.date = date;
    this.kind = kind;
    this.problems = problems;
  }
}

/**
 * 按平台追加一批快照行（守卫 = 去重 + 体检 + provenance）。
 * @param {string} platform
 * @param {'markets'|'products'|'keywords'} kind
 * @param {object[]} rows
 * @param {string} date  哪一天的快照；必须显式给，不默认"今天"（用哪个时区的今天由入口决定）
 * @param {{series?:string, provenance?:object, mode?:'live'|'replay'}} [opts]
 * @returns {{platform:string, kind:string, date:string, added:number, skipped:number, rejected:number, file:string}}
 */
export function appendSnapshot(platform, kind, rows, date, opts = {}) {
  assertPlatform(platform);
  assertKind(kind);
  const series = opts.series ?? seriesRoot;
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  const file = join(platformSnapDir(platform, {series}), date, `${kind}.jsonl`);

  // 先把平台/日期/provenance 补齐，再体检：体检对象必须是真正要落盘的那份
  const stamped = list.map((row) => {
    const next = {
      ...row,
      platform: row.platform ?? platform,
      provenance: row.provenance ?? opts.provenance ?? null,
      mode: row.mode ?? opts.mode ?? 'live',
    };
    // 原始响应不在快照里存第二份：data/raw/<date>/ 或夹具文件里已有，provenance.sourceFile 指得过去。
    // （没有 sourceFile 的裸记录保留 raw，宁可占空间也不丢原始数据）
    const rawRef = next.rawRef ?? next.provenance?.sourceFile ?? null;
    if (next.raw != null && rawRef) {
      next.rawRef = rawRef;
      delete next.raw;
    }
    return next;
  });

  const problems = [];
  for (const [index, row] of stamped.entries()) {
    const ps = validateSnapshotRow(row, kind);
    if (ps.length) problems.push({index, id: row.id ?? null, problems: ps});
  }
  if (problems.length) throw new SnapshotRejectedError({platform, date, kind, problems});

  if (!stamped.length) return {platform, kind, date, added: 0, skipped: 0, rejected: 0, file};

  // 体检通过才允许建目录/落盘：失败时不留半截文件，也不留空 day 目录
  const outFile = join(snapshotDayDir(platform, date, {series, create: true}), `${kind}.jsonl`);
  const seen = existingIdSet(outFile);
  const fresh = [];
  let skipped = 0;
  for (const row of stamped) {
    const id = String(row.id);
    if (seen.has(id)) {
      skipped += 1;
      continue;
    }
    seen.add(id);
    fresh.push(row);
  }
  if (fresh.length) {
    const stamp = new Date().toISOString();
    appendFileSync(
      outFile,
      fresh.map((r) => JSON.stringify({...r, fetchedAt: r.fetchedAt ?? stamp, date})).join('\n') + '\n',
    );
  }
  return {platform, kind, date, added: fresh.length, skipped, rejected: 0, file: outFile};
}

/**
 * day 目录的 manifest：记录这一天各类数据的口径、模式、条数与来源，日报据此解释"这批数据怎么来的、全不全"。
 * patch 里的 fields / partial 只描述"这一轮采了哪几类、哪几类没采完"：
 * 本轮采完整的那类从没采完名单里去掉，本轮没碰的那类原样保留——同一天分几次采时不互相抹掉。
 */
export function writeSnapshotManifest(platform, date, patch = {}, {series = seriesRoot} = {}) {
  assertPlatform(platform);
  const dir = snapshotDayDir(platform, date, {series, create: true});
  const file = join(dir, 'manifest.json');
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const kinds = {...(prev.kinds ?? {})};
  for (const kind of SNAPSHOT_KINDS) kinds[kind] = existingIdSet(join(dir, `${kind}.jsonl`)).size;
  const modes = [...new Set([...(prev.modes ?? []), ...(patch.mode ? [patch.mode] : [])])];
  const sources = [...(prev.sources ?? [])];
  for (const s of patch.sources ?? []) {
    if (!sources.some((x) => JSON.stringify(x) === JSON.stringify(s))) sources.push(s);
  }
  const touched = new Set(patch.fields ?? SNAPSHOT_KINDS);
  const partial = [
    ...new Set([...(prev.partial ?? []).filter((kind) => !touched.has(kind)), ...(patch.partial ?? [])]),
  ];
  const next = {
    ...prev,
    ...patch,
    platform,
    date,
    kinds,
    modes,
    sources,
    partial,
    updatedAt: new Date().toISOString(),
  };
  delete next.mode;
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  return next;
}
