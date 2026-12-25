// raw-log-migrate.mjs — 把单文件原始留痕切成"按日 / 按 run"的多份文件（2026-12-14）
//
// 用法（仓库根）：
//   node selection-engine/audit/raw-log-migrate.mjs --status            看现状：遗留文件多大、搬走了多少、还剩多少
//   node selection-engine/audit/raw-log-migrate.mjs --dry               只出计划（每天几个文件、多少行），不写任何东西
//   node selection-engine/audit/raw-log-migrate.mjs --run               真搬：写 demo_raw/ + MANIFEST.json，搬完自检
//   node selection-engine/audit/raw-log-migrate.mjs --verify            事后复核：切分文件与遗留文件前缀逐字节对得上
//   可选：--raw=<遗留文件>  --split-dir=<切分目录>  --gap-minutes=30
//
// 三条硬规矩：
//   1. 不改、不删遗留文件 demo_raw.jsonl —— 它是回滚的底气，搬完也原样留着；
//   2. 不丢一个字节：每一行按原样（连空行、连坏行）写进切分文件，搬完把切分文件按顺序拼起来
//      与遗留文件已搬走的前缀做 sha256 比对，对不上就不发布（清单不写、文件留在暂存区）；
//   3. 可重入：再跑一次只搬"上次之后新追加的尾部"，已经搬过的部分一个字不重写。
//
// 历史数据的 run 边界是启发式：同一天里相邻两条间隔超过 --gap-minutes（默认 30 分钟）就算新的一轮。
// 新写入的留痕不靠猜——落盘时就带着真实 runId（见 raw-log-store.mjs）。
import {createHash} from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import {dirname, join, sep} from 'node:path';
import {
  DEFAULT_RAW_LOG,
  UNKNOWN_DAY,
  manifestPathFor,
  rawLogStatus,
  readManifest,
  shanghaiDay,
  shanghaiStamp,
  splitDirFor,
} from './raw-log-store.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

const NEWLINE = Buffer.from('\n');

/**
 * 按字节逐行读一个文件（不吞 \r、不改一个字节），回调里给出行内容与它在文件里的起点。
 * @param {string} file
 * @param {(line:{buf:Buffer, start:number, bytes:number, hasNewline:boolean}) => (void|Promise<void>)} onLine
 * @returns {Promise<number>} 读到的总字节数
 */
export async function forEachLine(file, onLine) {
  const stream = createReadStream(file);
  let pending = [];
  let pendingLen = 0;
  let consumed = 0;
  for await (const chunk of stream) {
    let idx = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, idx);
      if (nl === -1) {
        if (idx < chunk.length) {
          pending.push(chunk.subarray(idx));
          pendingLen += chunk.length - idx;
        }
        break;
      }
      const part = chunk.subarray(idx, nl);
      const buf = pending.length ? Buffer.concat([...pending, part], pendingLen + part.length) : Buffer.from(part);
      const bytes = buf.length + 1;
      await onLine({buf, start: consumed, bytes, hasNewline: true});
      consumed += bytes;
      pending = [];
      pendingLen = 0;
      idx = nl + 1;
    }
  }
  if (pendingLen > 0) {
    const buf = Buffer.concat(pending, pendingLen);
    await onLine({buf, start: consumed, bytes: buf.length, hasNewline: false});
    consumed += buf.length;
  }
  return consumed;
}

function collectedAtOf(buf) {
  const text = buf.toString('utf8');
  if (!text.trim()) return null;
  try {
    const rec = JSON.parse(text);
    return typeof rec?.collectedAt === 'string' ? rec.collectedAt : null;
  } catch {
    return null; // 坏行照样搬走，只是不参与分日/分轮
  }
}

async function hashPrefix(file, bytes) {
  const hash = createHash('sha256');
  if (bytes <= 0) return hash.digest('hex');
  const stream = createReadStream(file, {start: 0, end: bytes - 1});
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * 迁移（或只出计划）。
 * @returns {Promise<{ok:boolean, reason?:string, dryRun?:boolean, from:number, to:number, lines:number, bytes:number, segments:Array<object>, manifestFile?:string, stagingDir?:string}>}
 */
export async function migrate({
  rawPath = DEFAULT_RAW_LOG,
  splitDir = splitDirFor(rawPath),
  gapMinutes = 30,
  dryRun = false,
} = {}) {
  if (!existsSync(rawPath))
    return {ok: false, reason: 'source-missing', from: 0, to: 0, lines: 0, bytes: 0, segments: []};
  const size = statSync(rawPath).size;
  const prev = readManifest(splitDir);
  const prevBytes = prev && Number.isFinite(prev.sourceBytes) ? prev.sourceBytes : 0;
  if (prevBytes > size) {
    return {ok: false, reason: 'source-shrank', from: prevBytes, to: size, lines: 0, bytes: 0, segments: []};
  }
  const from = prevBytes;
  const gapMs = Math.max(0, Number(gapMinutes) || 0) * 60_000;
  const stamp = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, '')
    .slice(0, 14);
  const staging = join(splitDir, `.staging-${stamp}`);

  const fullHash = createHash('sha256');
  const rangeHash = createHash('sha256');
  const segments = [];
  const daySeq = new Map();
  let seg = null;
  let lastHadNewline = true;

  const openSegment = (day, at) => {
    const n = (daySeq.get(day) ?? 0) + 1;
    daySeq.set(day, n);
    const rel = `${day}/run-${shanghaiStamp(at)}-${stamp}-migrated-${String(n).padStart(3, '0')}.jsonl`;
    const file = join(staging, rel);
    let fd = null;
    if (!dryRun) {
      mkdirSync(dirname(file), {recursive: true});
      fd = openSync(file, 'a');
    }
    seg = {
      day,
      rel,
      file,
      fd,
      lines: 0,
      bytes: 0,
      firstAt: at ?? null,
      lastAt: at ?? null,
      lastAtMs: at ? Date.parse(at) : null,
    };
    segments.push(seg);
    return seg;
  };

  await forEachLine(rawPath, async ({buf, start, bytes, hasNewline}) => {
    fullHash.update(buf);
    if (hasNewline) fullHash.update(NEWLINE);
    if (start < from) return; // 已搬过的部分：只参与整份哈希，不重写
    rangeHash.update(buf);
    if (hasNewline) rangeHash.update(NEWLINE);
    lastHadNewline = hasNewline;
    const at = collectedAtOf(buf);
    const day = at ? (shanghaiDay(at) ?? UNKNOWN_DAY) : UNKNOWN_DAY;
    const atMs = at ? Date.parse(at) : null;
    // 只有"认得出时间"的行才可能开启新的一段：换了一天，或与上一条隔得太久。
    // 认不出时间的行（旧格式、坏行、空行）跟着当前这一段走，保证原顺序、也不为一行单开一个文件。
    const boundary =
      !seg || (at !== null && (seg.day !== day || (seg.lastAtMs !== null && atMs - seg.lastAtMs > gapMs)));
    if (boundary) openSegment(day, at);
    if (seg.fd !== null) {
      writeSync(seg.fd, buf);
      if (hasNewline) writeSync(seg.fd, NEWLINE);
    }
    seg.lines += 1;
    seg.bytes += bytes;
    if (at) {
      seg.lastAt = at;
      seg.lastAtMs = atMs;
    }
  });
  for (const s of segments) if (s.fd !== null) closeSync(s.fd);

  const lines = segments.reduce((n, s) => n + s.lines, 0);
  const bytes = segments.reduce((n, s) => n + s.bytes, 0);
  const plan = {
    ok: true,
    dryRun,
    from,
    to: size,
    lines,
    bytes,
    segments: segments.map((s) => ({
      day: s.day,
      file: s.rel,
      lines: s.lines,
      bytes: s.bytes,
      firstAt: s.firstAt,
      lastAt: s.lastAt,
    })),
  };
  if (dryRun) return plan;

  // 发布前自检：暂存区里的文件按顺序拼起来，必须与遗留文件 [from, size) 逐字节相同
  const writtenHash = createHash('sha256');
  let writtenBytes = 0;
  for (const s of segments) {
    const buf = readFileSync(s.file);
    writtenHash.update(buf);
    writtenBytes += buf.length;
  }
  const expected = rangeHash.digest('hex');
  if (writtenBytes !== size - from || writtenHash.digest('hex') !== expected) {
    return {...plan, ok: false, reason: 'verify-failed', stagingDir: staging};
  }

  // 发布：逐个搬进正式位置（目标已存在就停手，绝不覆盖）
  for (const s of segments) {
    const target = join(splitDir, s.rel);
    if (existsSync(target)) return {...plan, ok: false, reason: 'target-exists', stagingDir: staging};
  }
  for (const s of segments) {
    const target = join(splitDir, s.rel);
    mkdirSync(dirname(target), {recursive: true});
    renameSync(s.file, target);
  }

  const manifest = {
    version: 1,
    migratedAt: new Date().toISOString(),
    sourceFile: rawPath.split(/[\\/]/).pop(),
    sourceBytes: size,
    sourceSha256: fullHash.digest('hex'),
    sourceTrailingNewline: lastHadNewline,
    gapMinutes: Number(gapMinutes) || 0,
    lines: (prev?.lines ?? 0) + lines,
    files: [...(prev?.files ?? []), ...plan.segments],
  };
  const manifestFile = manifestPathFor(splitDir);
  const tmp = `${manifestFile}.tmp-${stamp}`;
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 1)}\n`);
  renameSync(tmp, manifestFile);
  try {
    rmSync(staging, {recursive: true, force: true});
  } catch {
    // 暂存区清不掉不影响结果：读取方不读点目录
  }
  return {...plan, manifestFile, sourceSha256: manifest.sourceSha256};
}

/** 复核：清单里记的文件与遗留文件已搬走的前缀逐字节一致 */
export async function verify({rawPath = DEFAULT_RAW_LOG, splitDir = splitDirFor(rawPath)} = {}) {
  const manifest = readManifest(splitDir);
  if (!manifest) return {ok: false, reason: 'no-manifest', problems: ['没有 MANIFEST.json：还没迁移过，或已回滚']};
  const problems = [];
  const sourceBytes = Number(manifest.sourceBytes);
  if (!Number.isFinite(sourceBytes) || sourceBytes < 0) problems.push('清单里 sourceBytes 不合法');
  const size = existsSync(rawPath) ? statSync(rawPath).size : -1;
  if (size < 0) problems.push(`遗留文件不见了：${rawPath}`);
  else if (size < sourceBytes) problems.push(`遗留文件比迁移时短（${size} < ${sourceBytes}）：被截断或重写过`);

  const filesHash = createHash('sha256');
  let filesBytes = 0;
  for (const f of manifest.files ?? []) {
    const file = join(splitDir, String(f.file).replace(/\//g, sep));
    if (!existsSync(file)) {
      problems.push(`切分文件不见了：${f.file}`);
      continue;
    }
    const buf = readFileSync(file);
    if (Number(f.bytes) !== buf.length) problems.push(`${f.file} 字节数对不上：清单 ${f.bytes}，实际 ${buf.length}`);
    filesHash.update(buf);
    filesBytes += buf.length;
  }
  const filesSha = filesHash.digest('hex');
  let sourceSha = null;
  if (size >= sourceBytes && problems.length === 0) sourceSha = await hashPrefix(rawPath, sourceBytes);
  if (filesBytes !== sourceBytes)
    problems.push(`切分文件合计 ${filesBytes} 字节 ≠ 遗留文件已搬走的 ${sourceBytes} 字节`);
  if (sourceSha && sourceSha !== filesSha) problems.push('切分文件与遗留文件前缀的 sha256 对不上');
  if (manifest.sourceSha256 && filesSha !== manifest.sourceSha256) problems.push('切分文件与清单里记的 sha256 对不上');
  return {
    ok: problems.length === 0,
    reason: problems.length ? 'mismatch' : undefined,
    problems,
    sourceBytes,
    filesBytes,
    filesSha,
    sourceSha,
    tailBytes: Math.max(0, size - sourceBytes),
  };
}

export function status({rawPath = DEFAULT_RAW_LOG, splitDir = splitDirFor(rawPath)} = {}) {
  const s = rawLogStatus({rawPath, splitDir});
  const manifest = readManifest(splitDir);
  return {
    ...s,
    migratedLines: manifest?.lines ?? 0,
    files: (manifest?.files ?? []).map((f) => ({file: f.file, lines: f.lines, bytes: f.bytes})),
  };
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name, dflt) => {
    const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!hit) return dflt;
    return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
  };
  const opts = {
    rawPath: flag('raw', DEFAULT_RAW_LOG),
    splitDir: flag('split-dir', undefined),
    gapMinutes: Number(flag('gap-minutes', 30)),
  };
  if (!opts.splitDir) opts.splitDir = splitDirFor(opts.rawPath);
  const run = async () => {
    if (args.includes('--status') || args.length === 0) {
      const s = status(opts);
      console.log(`遗留文件：${s.rawPath}（${s.legacyBytes} 字节）`);
      console.log(`切分目录：${s.splitDir}（${s.splitFiles} 个文件 / ${s.splitBytes} 字节）`);
      console.log(`已搬走：${s.migratedBytes} 字节 / ${s.migratedLines} 行；未搬走的尾部：${s.tailBytes} 字节`);
      if (s.skew) console.log('⚠️ 遗留文件比迁移时短：读取方会整份读它，可能与切分文件重复');
      return 0;
    }
    if (args.includes('--verify')) {
      const r = await verify(opts);
      console.log(
        r.ok
          ? `✅ 复核通过：切分文件与遗留文件前缀一致（${r.filesBytes} 字节）；尾部还有 ${r.tailBytes} 字节没搬`
          : `❌ 复核不过：${r.problems.join('；')}`,
      );
      return r.ok ? 0 : 1;
    }
    const dryRun = args.includes('--dry');
    if (!dryRun && !args.includes('--run')) {
      console.log('用法：--status | --dry | --run | --verify（可选 --raw= --split-dir= --gap-minutes=）');
      return 2;
    }
    const r = await migrate({...opts, dryRun});
    if (!r.ok) {
      console.log(`❌ 没搬：${r.reason}${r.stagingDir ? `（暂存区留在 ${r.stagingDir}，清单没写）` : ''}`);
      return 1;
    }
    console.log(
      `${dryRun ? '计划' : '已搬'}：${r.from} → ${r.to} 字节，${r.lines} 行，分成 ${r.segments.length} 个文件`,
    );
    for (const s of r.segments.slice(0, 12)) console.log(`  ${s.file}（${s.lines} 行 / ${s.bytes} 字节）`);
    if (r.segments.length > 12) console.log(`  … 另外 ${r.segments.length - 12} 个`);
    if (dryRun) return 0;
    const v = await verify(opts);
    console.log(
      v.ok
        ? `✅ 自检通过：切分文件与遗留文件前缀逐字节一致（sha256 ${v.filesSha.slice(0, 16)}…）`
        : `❌ 自检不过：${v.problems.join('；')}`,
    );
    console.log('回滚：删掉整个切分目录即可（遗留文件一个字没动）；遗留文件在复核通过前请保留。');
    return v.ok ? 0 : 1;
  };
  run().then((code) => {
    process.exitCode = code;
  });
}
