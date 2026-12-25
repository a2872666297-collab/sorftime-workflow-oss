// raw-log-store.mjs — 原始留痕的落点、读写与"按日 / 按 run 切分"（2026-12-14）
//
// 背景：留痕原来是一个 demo_raw.jsonl（2026-12-14 已 177MB），所有写入往同一份文件追加，
// 读取方各自 open 这个文件。问题有三个：单文件没有上限、读取要整份扫、没法按天/按轮取。
//
// 现在的规矩（行为不变的部分写在最前面）：
//   · 一行的内容与格式一个字没改：{"collectedAt","tool","args","response"}，写入方照旧逐条追加；
//   · 设了 SORFTIME_RAW_LOG（离线测试、临时落点）→ 仍写那一个文件，行为与以前完全一样；
//   · 没设 → 写到 demo_raw/<上海日期>/run-<时间戳>-<runId>.jsonl（按日、按 run）；
//     SORFTIME_RAW_LOG_MODE=legacy 可以把默认落点切回单文件（应急开关）。
//   · 读：先读遗留文件的"未迁移尾部"，再按（日期, 文件名）读切分文件——不重不漏，
//     顺序与写入顺序一致。
//
// 迁移（audit/raw-log-migrate.mjs）从不改、不删遗留文件：它只在 demo_raw/ 里写切分文件 +
// MANIFEST.json（记下遗留文件前多少字节已经搬走）。所以回滚就是删掉 demo_raw/ 目录，
// 读取方立刻退回"只读单文件"的老行为。
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {currentRunId} from '../platforms/core/run-scope.mjs';

const engineRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
export const REPO_ROOT = resolve(engineRoot, '..');
export const RAW_LOG_BASENAME = 'demo_raw.jsonl';
export const SPLIT_DIRNAME = 'demo_raw';
export const MANIFEST_NAME = 'MANIFEST.json';
/** 认不出日期的行（旧格式、坏行）放这一天，排序时自然排最前 */
export const UNKNOWN_DAY = '0000-unknown-date';
export const DEFAULT_RAW_LOG = join(REPO_ROOT, RAW_LOG_BASENAME);

const runStamps = new Map();

/** 上海时区日期（与 core/cli.mjs 的大回包分目录同一套算法：UTC+8） */
export function shanghaiDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 上海时区时间戳 YYYYMMDDTHHMMSS（文件名用，按名字排序即按时间排序） */
export function shanghaiStamp(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '00000000T000000';
  return new Date(t + 8 * 3600 * 1000).toISOString().replace(/[-:]/g, '').slice(0, 15);
}

export const splitDirFor = (rawPath = DEFAULT_RAW_LOG) => join(dirname(resolve(rawPath)), SPLIT_DIRNAME);

/** 默认切分目录；SORFTIME_RAW_LOG_DIR 可以整个换掉（离线测试、想把留痕放别处时用） */
export const defaultSplitDir = () => process.env.SORFTIME_RAW_LOG_DIR ?? splitDirFor(DEFAULT_RAW_LOG);

/** 落点解析：显式给了就照给；默认落点用 defaultSplitDir()，其它路径（测试注入）按它旁边的同名目录算 */
function resolveDirs({rawPath = DEFAULT_RAW_LOG, splitDir} = {}) {
  const raw = resolve(rawPath);
  const isDefault = raw.toLowerCase() === resolve(DEFAULT_RAW_LOG).toLowerCase();
  return {rawPath: raw, splitDir: splitDir ?? (isDefault ? defaultSplitDir() : splitDirFor(raw))};
}
export const manifestPathFor = (splitDir) => join(splitDir, MANIFEST_NAME);

export function readManifest(splitDir) {
  try {
    const doc = JSON.parse(readFileSync(manifestPathFor(splitDir), 'utf8'));
    return doc && typeof doc === 'object' ? doc : null;
  } catch {
    return null;
  }
}

/** 切分文件清单：demo_raw/<日期>/*.jsonl，按（日期, 文件名）排；点目录（迁移暂存区）不读 */
export function listSplitFiles(splitDir) {
  if (!existsSync(splitDir)) return [];
  const out = [];
  for (const day of readdirSync(splitDir, {withFileTypes: true})) {
    if (!day.isDirectory() || day.name.startsWith('.')) continue;
    const dayDir = join(splitDir, day.name);
    for (const f of readdirSync(dayDir, {withFileTypes: true})) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      out.push({day: day.name, name: f.name, rel: `${day.name}/${f.name}`, file: join(dayDir, f.name)});
    }
  }
  return out.sort((a, b) =>
    a.day === b.day ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.day < b.day ? -1 : 1,
  );
}

/**
 * 读取顺序里的切分文件：清单里记过的按清单顺序（就是它们在原文件里的先后），
 * 清单之后新写的按（日期, 文件名）排在后面。
 */
export function orderedSplitFiles(splitDir) {
  const files = listSplitFiles(splitDir);
  const manifest = readManifest(splitDir);
  const order = new Map((manifest?.files ?? []).map((f, i) => [String(f.file).replace(/\\/g, '/'), i]));
  const listed = [];
  const rest = [];
  for (const f of files) {
    const hit = order.has(f.rel);
    (hit ? listed : rest).push({...f, fromManifest: hit});
  }
  listed.sort((a, b) => order.get(a.rel) - order.get(b.rel));
  return [...listed, ...rest];
}

/**
 * 全部留痕来源，按读取顺序：迁移过的切分文件（清单顺序）→ 遗留文件的未迁移尾部 → 清单之后新写的切分文件。
 * 没迁移过时清单里没有文件，遗留文件自然排最前（它就是全部历史）。
 * @returns {Array<{kind:'legacy'|'split', file:string, start:number, bytes:number, day?:string, fromManifest?:boolean}>}
 */
export function rawLogSources(opts = {}) {
  const {rawPath, splitDir} = resolveDirs(opts);
  const manifest = readManifest(splitDir);
  const files = orderedSplitFiles(splitDir)
    .map((f) => ({
      kind: 'split',
      file: f.file,
      start: 0,
      bytes: statSync(f.file).size,
      day: f.day,
      fromManifest: f.fromManifest,
    }))
    .filter((f) => f.bytes > 0);

  let legacy = null;
  if (existsSync(rawPath)) {
    const size = statSync(rawPath).size;
    let start = 0;
    if (manifest && Number.isFinite(manifest.sourceBytes) && manifest.sourceBytes > 0) {
      // 遗留文件被截断或重写（比迁移时短）→ 只能整份读，可能与切分文件重复，读方自己判断
      start = size >= manifest.sourceBytes ? manifest.sourceBytes : 0;
    }
    if (start < size) legacy = {kind: 'legacy', file: rawPath, start, bytes: size - start};
  }

  return [...files.filter((f) => f.fromManifest), ...(legacy ? [legacy] : []), ...files.filter((f) => !f.fromManifest)];
}

/** 留痕现状（不读内容，只看文件大小与清单） */
export function rawLogStatus(opts = {}) {
  const {rawPath, splitDir} = resolveDirs(opts);
  const manifest = readManifest(splitDir);
  const legacyBytes = existsSync(rawPath) ? statSync(rawPath).size : 0;
  const migratedBytes =
    manifest && Number.isFinite(manifest.sourceBytes) ? Math.min(manifest.sourceBytes, legacyBytes) : 0;
  const files = listSplitFiles(splitDir);
  return {
    rawPath,
    splitDir,
    legacyBytes,
    migratedBytes,
    tailBytes: Math.max(0, legacyBytes - migratedBytes),
    splitFiles: files.length,
    splitBytes: files.reduce((n, f) => n + statSync(f.file).size, 0),
    manifest: manifest
      ? {migratedAt: manifest.migratedAt ?? null, lines: manifest.lines ?? null, files: (manifest.files ?? []).length}
      : null,
    // 遗留文件比迁移时短：说明它被截断/重写过，读取方会整份读，可能与切分文件重复
    skew: Boolean(manifest && Number.isFinite(manifest.sourceBytes) && legacyBytes < manifest.sourceBytes),
  };
}

/**
 * 按顺序逐行读全部留痕行（跳过空行；行内容原样，不改一个字节）。
 *
 * 2026-12-24：异步版收口到同步版同一实现，不再各自用 node:readline / 按字节两套断行口径。
 * 留痕是「一行一条 JSON」：只认 \n 为行尾，CRLF 只去掉行尾的 \r；JSON 字符串里允许出现
 * U+2028 / U+2029（接口回包的 description 里就有），它们不是行尾，不得把一条记录劈成两半；
 * 孤立的 \r 也不算行尾（旧 readline 会当行尾）。收口后异步 / 同步 / 计数（countLinesInFile）一致。
 *
 * 保留 async 生成器签名只为兼容既有 for await 调用方，内部是同步遍历（不把整份文件读进内存）。
 */
export async function* readRawLines(opts = {}) {
  yield* readRawLinesSync(opts);
}

/**
 * 同步版逐行读（给必须保持同步签名的读取方用，如 tool-usage.mjs 的 callCounts）。
 * 口径与 readRawLines 一致：按来源顺序、跳过空行、CRLF 只留行内容。
 */
export function* readRawLinesSync(opts = {}) {
  const sources = opts.sources ?? rawLogSources(opts);
  const buf = Buffer.allocUnsafe(1 << 20);
  for (const src of sources) {
    if (!(src.bytes > 0)) continue;
    const fd = openSync(src.file, 'r');
    try {
      let pos = Number(src.start) || 0;
      let pending = [];
      let pendingLen = 0;
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, pos);
        if (n <= 0) break;
        pos += n;
        // 只在本次读到的 n 个字节里找换行：缓冲区里可能还留着上一块的旧字节
        const view = buf.subarray(0, n);
        let idx = 0;
        for (;;) {
          const nl = view.indexOf(0x0a, idx);
          if (nl === -1) {
            if (idx < n) {
              pending.push(Buffer.from(view.subarray(idx)));
              pendingLen += n - idx;
            }
            break;
          }
          const part = view.subarray(idx, nl);
          const line = pending.length ? Buffer.concat([...pending, part], pendingLen + part.length) : part;
          const text = line.toString('utf8').replace(/\r$/, '');
          if (text.trim()) yield text;
          pending = [];
          pendingLen = 0;
          idx = nl + 1;
        }
      }
      if (pendingLen > 0) {
        const text = Buffer.concat(pending, pendingLen).toString('utf8').replace(/\r$/, '');
        if (text.trim()) yield text;
      }
    } finally {
      closeSync(fd);
    }
  }
}

/**
 * 同步数"非空行"（分块读，不把整份文件读进内存）。
 * 口径与旧的 readFileSync().split('\n').filter(l => l.trim()) 一致：空行不计。
 */
export function countLinesInFile(file, start = 0) {
  if (!existsSync(file)) return 0;
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let pos = start;
    let count = 0;
    let lineHasContent = false;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      for (let i = 0; i < n; i += 1) {
        const b = buf[i];
        if (b === 0x0a) {
          if (lineHasContent) count += 1;
          lineHasContent = false;
        } else if (b > 0x20) {
          lineHasContent = true;
        }
      }
    }
    if (lineHasContent) count += 1;
    return count;
  } finally {
    closeSync(fd);
  }
}

export function countRawLines(opts = {}) {
  return rawLogSources(opts).reduce((n, s) => n + countLinesInFile(s.file, s.start), 0);
}

/** 每个 run 的第一笔时间戳（决定这一轮的文件名）；只给测试用 */
export function resetWriteTargets() {
  runStamps.clear();
}

/**
 * 这次写入落在哪：遗留单文件（设了 SORFTIME_RAW_LOG / 显式给了 rawPath / MODE=legacy）
 * 或切分目录（默认）。base 是 rawRef 这类相对路径该以谁为基准（见 core/cli.mjs）。
 */
export function resolveWriteTarget({rawPath, splitDir, runId, at} = {}) {
  const envPath = process.env.SORFTIME_RAW_LOG;
  if (rawPath || envPath || process.env.SORFTIME_RAW_LOG_MODE === 'legacy') {
    const file = resolve(rawPath ?? envPath ?? DEFAULT_RAW_LOG);
    return {mode: 'legacy', file, base: dirname(file)};
  }
  const dir = splitDir ?? defaultSplitDir();
  const iso = at ?? new Date().toISOString();
  const day = shanghaiDay(iso) ?? UNKNOWN_DAY;
  const safeRun =
    String(runId ?? currentRunId())
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .slice(0, 64) || 'run';
  // 同一轮（同一 run、同一天）落同一个文件：文件名里的时间戳取这一轮的第一笔，不是每笔都换
  const key = `${dir}|${day}|${safeRun}`;
  if (!runStamps.has(key)) runStamps.set(key, shanghaiStamp(iso));
  const file = join(dir, day, `run-${runStamps.get(key)}-${safeRun}.jsonl`);
  return {mode: 'split', file, base: REPO_ROOT, dir, day};
}

/** 追加一行原文（调用方自己拼好换行） */
export function appendRawLine(line, opts = {}) {
  const target = resolveWriteTarget(opts);
  // 遗留模式保持老行为：不建目录（以前写不进去就是写不进去）
  if (target.mode === 'split') mkdirSync(dirname(target.file), {recursive: true});
  appendFileSync(target.file, line);
  return target;
}

/** 追加一条留痕（与旧写法逐字节相同：JSON.stringify(entry) + '\n'） */
export function appendRawLog(entry, opts = {}) {
  return appendRawLine(`${JSON.stringify(entry)}\n`, opts);
}

/** 逐条读原始留痕里某个 tool 的 JSON 记录（坏行/非目标跳过，不中断读取） */
export async function* readRawToolRecords(tool) {
  const needle = String(tool);
  for await (const line of readRawLines()) {
    if (!line.includes(needle)) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.tool !== needle) continue;
    yield row;
  }
}
