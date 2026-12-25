// @ts-check
// audit/backup.mjs — 本地数据快照：备份、校验、恢复验证。
//
// 背景：原始留痕只存在本机，out/audit、out/state、观察名单、调用台账也不入库。
// 以前只有"留痕变少才临时拷一份"的被动保护，换机或磁盘故障没有恢复路径。
//
// 每次备份在 out/backup/snapshots/<快照号>/ 下放一份完整清单和一个 files/ 目录。
// 没变过的文件用硬链接指向上一个快照，只有新增/变化的文件才占新空间；旧快照删掉后，
// 新快照里的硬链接仍保留数据。清单记每个文件的大小和 sha256，--verify 全量核对，
// --restore-test 真的恢复到一个临时目录并逐个核对哈希，验证完删除临时目录。
//
// 注意：默认备份目录在仓库 out/ 下，和原数据通常同一块盘；它防误删、误改和逻辑损坏，
// 不防整块盘坏。要防硬件损坏，用 --dir= 指到另一块盘或同步盘，别把凭证放进来。

import {runMainAsExitCode} from '../platforms/core/entry-runner.mjs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {shanghaiStamp} from './raw-log-store.mjs';
import {tmpdir} from 'node:os';

// @ts-check
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_BACKUP_DIR = join(repoRoot, 'out', 'backup');
export const DEFAULT_KEEP = 14;
export const BACKUP_FORMAT = 1;
export const SNAPSHOT_RE = /^snap-\d{8}T\d{6}(?:-\d+)?$/;
/** 固定文件；存在就备，不存在不算错（新机器还没这些文件）。 */
export const FIXED_FILES = Object.freeze([
  'demo_raw.jsonl',
  'out/selected-ledger.jsonl',
  'out/market-history.json',
  '.seller-profile.json',
]);
/** 固定目录；不在表里的 out/ 缓存和临时目录不备，能重算的不占备份空间。 */
export const FIXED_DIRS = Object.freeze([
  'demo_raw',
  'out/audit',
  'out/archive',
  'out/state',
  'out/boards',
  'out/heartbeat',
  'out/patent-evidence',
]);
/** 每个系列子项目的原始回包与需求快照。 */
export const SERIES_KINDS = Object.freeze(['raw', 'snapshots']);
/**
 * @param {string} file
 * @returns {Promise<string>}
 */
export async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
/** @param {string} root @param {string} abs */
export function relPath(root, abs) {
  const rel = relative(resolve(root), resolve(abs));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`备份源不在仓库根目录内：${abs}`);
  }
  return rel.split(sep).join('/');
}
/** @param {string} abs @param {string} dir */
export function isInside(abs, dir) {
  const rel = relative(resolve(dir), resolve(abs));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
/** @param {string} rel */
export function assertSafeRel(rel) {
  const parts = String(rel).split('/');
  if (
    !rel ||
    rel.includes('\\') ||
    rel.startsWith('/') ||
    /^[A-Za-z]:/.test(rel) ||
    parts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`快照清单里的路径不合法：${rel}`);
  }
}
/** @param {string} root @param {string[]} rels */
export function filesUnder(root, rels) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} dir */
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return;
      throw e;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) out.push(abs);
    }
  };
  for (const rel of rels) {
    const abs = join(root, ...rel.split('/'));
    if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
    walk(abs);
  }
  return out;
}
/**
 * 收集这次要备份的文件。不存在的数据源跳过；备份目录自己永远不进来。
 * @param {string} root
 * @param {string} backupDir
 * @returns {{rel:string, abs:string}[]}
 */
export function collectBackupSources(root, backupDir) {
  const resolvedRoot = resolve(root);
  const resolvedBackup = resolve(backupDir);
  /** @type {string[]} */
  const files = [];
  for (const rel of FIXED_FILES) {
    const abs = join(resolvedRoot, ...rel.split('/'));
    if (existsSync(abs) && statSync(abs).isFile()) files.push(abs);
  }
  for (const abs of filesUnder(resolvedRoot, [...FIXED_DIRS])) files.push(abs);
  const seriesRoot = join(resolvedRoot, 'series');
  if (existsSync(seriesRoot) && statSync(seriesRoot).isDirectory()) {
    for (const entry of readdirSync(seriesRoot, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const rels = SERIES_KINDS.map((kind) => `series/${entry.name}/data/${kind}`);
      for (const abs of filesUnder(resolvedRoot, rels)) files.push(abs);
    }
  }

  /** @type {Map<string,string>} */
  const byRel = new Map();
  for (const abs of files) {
    if (isInside(abs, resolvedBackup)) continue;
    try {
      const rel = relPath(resolvedRoot, abs);
      byRel.set(rel, resolve(abs));
    } catch {
      // 越界/链接等异常来源不进备份
    }
  }
  return [...byRel.keys()].sort().map((rel) => ({rel, abs: byRel.get(rel) ?? ''}));
}
/** @param {string} backupDir */
export function snapshotsRoot(backupDir) {
  return join(resolve(backupDir), 'snapshots');
}
/**
 * @param {string} backupDir
 * @returns {string[]} 按新到旧排序的合法快照号
 */
export function listSnapshots(backupDir = DEFAULT_BACKUP_DIR) {
  const root = snapshotsRoot(backupDir);
  if (!existsSync(root)) return [];
  return readdirSync(root, {withFileTypes: true})
    .filter((entry) => entry.isDirectory() && SNAPSHOT_RE.test(entry.name))
    .filter((entry) => existsSync(join(root, entry.name, 'manifest.json')))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}
/**
 * @param {string} backupDir
 * @param {string} snapshotId
 * @returns {{format:number, snapshotId:string, createdAt:string, files:Array<{path:string, bytes:number, sha256:string}>, totals:{files:number, bytes:number}}}
 */
export function readManifest(backupDir, snapshotId) {
  if (!SNAPSHOT_RE.test(snapshotId)) throw new Error(`快照号不合法：${snapshotId}`);
  const file = join(snapshotsRoot(backupDir), snapshotId, 'manifest.json');
  if (!existsSync(file)) throw new Error(`找不到快照：${snapshotId}`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`快照 ${snapshotId} 的清单不是合法 JSON：${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
    });
  }
  if (!manifest || manifest.format !== BACKUP_FORMAT || !Array.isArray(manifest.files)) {
    throw new Error(`快照 ${snapshotId} 的清单格式不认识：${manifest?.format}`);
  }
  for (const f of manifest.files) {
    assertSafeRel(f.path);
    if (!Number.isFinite(f.bytes) || typeof f.sha256 !== 'string') throw new Error(`快照 ${snapshotId} 清单有坏条目`);
  }
  return manifest;
}
/**
 * 快照体积统计（2026-12-18）：
 *   · logicalBytes = 每份快照清单大小直接相加（历史口径，不代表真实占盘）；
 *   · diskBytes = 按 dev:ino 去重后的真实占盘：没变的文件硬链接复用，只算一份；
 *   · perSnapshot.addedBytes = 相对上一份（更早那份）新增/变化的内容。
 * 硬链接在 Windows/POSIX 上都能用 st.ino 区分；拿不到 inode 的文件系统按 nlink 分摊。
 * @param {string} backupDir
 */
export function backupUsage(backupDir = DEFAULT_BACKUP_DIR) {
  const ids = listSnapshots(backupDir);
  const root = snapshotsRoot(backupDir);
  if (!ids.length) return {snapshots: 0, files: 0, logicalBytes: 0, diskBytes: 0, perSnapshot: []};
  const manifests = new Map(ids.map((id) => [id, readManifest(backupDir, id)]));
  const added = new Map();
  let prev = null;
  for (const id of [...ids].reverse()) {
    const m = manifests.get(id);
    const prevSha = prev ? new Map(prev.files.map((f) => [f.path, f.sha256])) : null;
    let addedBytes = 0;
    let addedFiles = 0;
    for (const f of m.files) {
      if (!prevSha || prevSha.get(f.path) !== f.sha256) {
        addedBytes += f.bytes;
        addedFiles += 1;
      }
    }
    added.set(id, {addedBytes, addedFiles});
    prev = m;
  }
  const seen = new Map();
  let diskBytes = 0;
  const countDisk = (abs) => {
    const st = statSync(abs);
    if (st.ino) {
      const key = `${st.dev}:${st.ino}`;
      if (seen.has(key)) return;
      seen.set(key, true);
      diskBytes += st.size;
    } else {
      diskBytes += st.size / Math.max(1, st.nlink || 1);
    }
  };
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) countDisk(abs);
    }
  };
  // 只统计 files/（manifest.json 每份才几 KB，和清单里的 totals 口径一致）
  for (const id of ids) walk(join(root, id, 'files'));
  const perSnapshot = ids.map((id) => {
    const m = manifests.get(id);
    const a = added.get(id) ?? {addedBytes: 0, addedFiles: 0};
    return {
      id,
      createdAt: m.createdAt,
      files: m.totals?.files ?? m.files.length,
      bytes: m.totals?.bytes ?? m.files.reduce((s, f) => s + f.bytes, 0),
      addedFiles: a.addedFiles,
      addedBytes: a.addedBytes,
    };
  });
  return {
    snapshots: perSnapshot.length,
    files: perSnapshot.reduce((s, x) => s + x.files, 0),
    logicalBytes: perSnapshot.reduce((s, x) => s + x.bytes, 0),
    diskBytes,
    perSnapshot,
  };
}
/**
 * @param {string} backupDir
 * @param {number} keep
 * @param {string} currentId
 * @returns {string[]}
 */
export function pruneSnapshots(backupDir, keep, currentId) {
  const all = listSnapshots(backupDir);
  const keepSet = new Set(all.slice(0, keep));
  keepSet.add(currentId);
  const removed = [];
  for (const id of all) {
    if (keepSet.has(id)) continue;
    rmSync(join(snapshotsRoot(backupDir), id), {recursive: true, force: true});
    removed.push(id);
  }
  return removed;
}

// @ts-check

/**
 * 建一份完整快照。没变化的大文件硬链接到上一份，变化或新增的才复制。
 * @param {{root?:string, backupDir?:string, keep?:number, now?:Date, log?:(msg:string)=>void}} [opts]
 */
export async function createBackup({
  root = repoRoot,
  backupDir = undefined,
  keep = DEFAULT_KEEP,
  now = new Date(),
  log = () => {},
} = {}) {
  const resolvedRoot = resolve(root);
  const resolvedBackup = resolve(backupDir ?? join(resolvedRoot, 'out', 'backup'));
  if (!Number.isInteger(keep) || keep < 1) throw new Error(`保留份数必须是 ≥1 的整数，收到：${keep}`);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('备份时间不是合法 Date');

  const snapshotsDir = snapshotsRoot(resolvedBackup);
  mkdirSync(snapshotsDir, {recursive: true});
  const sources = collectBackupSources(resolvedRoot, resolvedBackup);
  if (!sources.length) {
    const message = '没有可备份的本地数据（目录和文件都还不存在）';
    log(message);
    return {ok: true, skipped: true, message, files: 0, bytes: 0, keep};
  }

  const previous = listSnapshots(resolvedBackup)[0] ?? null;
  const previousManifest = previous ? readManifest(resolvedBackup, previous) : null;
  const previousFiles = new Map((previousManifest?.files ?? []).map((f) => [f.path, f]));

  const baseId = `snap-${shanghaiStamp(now.toISOString())}`;
  let snapshotId = baseId;
  let suffix = 2;
  while (existsSync(join(snapshotsDir, snapshotId))) snapshotId = `${baseId}-${suffix++}`;

  const finalDir = join(snapshotsDir, snapshotId);
  const tmpDir = join(snapshotsDir, `.tmp-${snapshotId}-${process.pid}`);
  rmSync(tmpDir, {recursive: true, force: true});
  mkdirSync(join(tmpDir, 'files'), {recursive: true});

  /** @type {Array<{path:string, bytes:number, sha256:string}>} */
  const entries = [];
  let totalBytes = 0;
  let linked = 0;
  let copied = 0;
  let rejectedLinks = 0;

  try {
    for (const {rel, abs} of sources) {
      const before = statSync(abs);
      const sha256 = await sha256File(abs);
      const after = statSync(abs);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        throw new Error(`备份过程中源文件发生变化：${rel}（请等任务跑完后重试）`);
      }

      const prev = previousFiles.get(rel);
      const prevFile = previous && prev ? join(snapshotsDir, previous, 'files', ...rel.split('/')) : null;
      const dest = join(tmpDir, 'files', ...rel.split('/'));
      mkdirSync(dirname(dest), {recursive: true});

      let useLink = false;
      if (
        prev &&
        prevFile &&
        prev.bytes === after.size &&
        prev.sha256 === sha256 &&
        existsSync(prevFile) &&
        statSync(prevFile).size === after.size
      ) {
        try {
          // 增量快照会硬链接上一份的文件。上一份可能已被静默改坏（大小没变、哈希变了），
          // 这时绝不能把它再链进新快照，否则坏文件会一代代传下去。必须读一遍上一份再决定。
          const prevSha256 = await sha256File(prevFile);
          if (prevSha256 === prev.sha256) {
            linkSync(prevFile, dest);
            useLink = true;
            linked += 1;
          } else {
            rejectedLinks += 1;
            log(`上一快照 ${previous} 的 ${rel} 哈希对不上，已改为从源文件重新复制（旧快照保留不动）`);
          }
        } catch {
          // 跨盘/不支持硬链接时退回复制
        }
      }
      if (!useLink) {
        copyFileSync(abs, dest);
        const copiedSha = await sha256File(dest);
        if (copiedSha !== sha256) {
          throw new Error(`复制后哈希对不上，源文件可能在备份过程中被改写：${rel}`);
        }
        copied += 1;
      }

      entries.push({path: rel, bytes: after.size, sha256});
      totalBytes += after.size;
    }

    const manifest = {
      format: BACKUP_FORMAT,
      snapshotId,
      createdAt: now.toISOString(),
      sources: {fixedFiles: FIXED_FILES, fixedDirs: FIXED_DIRS, seriesKinds: SERIES_KINDS},
      files: entries,
      totals: {files: entries.length, bytes: totalBytes},
    };
    writeFileSync(join(tmpDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(tmpDir, finalDir);
    const pruned = pruneSnapshots(resolvedBackup, keep, snapshotId);
    return {
      ok: true,
      snapshotId,
      createdAt: manifest.createdAt,
      files: entries.length,
      bytes: totalBytes,
      linked,
      copied,
      rejectedLinks,
      keep,
      pruned,
      backupDir: resolvedBackup,
    };
  } catch (e) {
    rmSync(tmpDir, {recursive: true, force: true});
    throw e;
  }
}
/**
 * 核对一个文件的明细目录与清单：缺文件、大小/哈希不对、清单外的多余文件都算问题。
 * @param {string} filesDir
 * @param {{files:Array<{path:string, bytes:number, sha256:string}>}} manifest
 */
export async function verifyFiles(filesDir, manifest) {
  const problems = [];
  let checked = 0;
  let bytes = 0;
  const listed = new Set();
  for (const entry of manifest.files) {
    listed.add(entry.path);
    const file = join(filesDir, ...entry.path.split('/'));
    if (!existsSync(file)) {
      problems.push(`缺少文件：${entry.path}`);
      continue;
    }
    const st = statSync(file);
    if (!st.isFile()) {
      problems.push(`不是普通文件：${entry.path}`);
      continue;
    }
    if (st.size !== entry.bytes) {
      problems.push(`大小不符：${entry.path}（清单 ${entry.bytes}，实际 ${st.size}）`);
      continue;
    }
    const actual = await sha256File(file);
    if (actual !== entry.sha256) {
      problems.push(`哈希不符：${entry.path}`);
      continue;
    }
    checked += 1;
    bytes += st.size;
  }
  if (existsSync(filesDir) && statSync(filesDir).isDirectory()) {
    for (const abs of filesUnder(filesDir, [''])) {
      const rel = relative(resolve(filesDir), abs).split(sep).join('/');
      if (!listed.has(rel)) problems.push(`清单外的文件：${rel}`);
    }
  }
  return {ok: problems.length === 0, checked, bytes, problems};
}
/**
 * @param {{backupDir?:string, snapshotId?:string}} [opts]
 */
export async function verifySnapshot({backupDir = DEFAULT_BACKUP_DIR, snapshotId = undefined} = {}) {
  const id = snapshotId ?? listSnapshots(backupDir)[0];
  if (!id) throw new Error(`没有可校验的快照：${backupDir}`);
  const manifest = readManifest(backupDir, id);
  const filesDir = join(snapshotsRoot(backupDir), id, 'files');
  const result = await verifyFiles(filesDir, manifest);
  return {snapshotId: id, ...result};
}
/**
 * 恢复必须写到一个不存在的目录，绝不直接覆盖现有数据。
 * @param {{backupDir?:string, snapshotId?:string, targetDir:string}} opts
 */
export async function restoreSnapshot({backupDir = DEFAULT_BACKUP_DIR, snapshotId = undefined, targetDir}) {
  const id = snapshotId ?? listSnapshots(backupDir)[0];
  if (!id) throw new Error(`没有可恢复的快照：${backupDir}`);
  if (!targetDir) throw new Error('restoreSnapshot 需要 targetDir');
  const target = resolve(targetDir);
  if (existsSync(target)) throw new Error(`恢复目标必须不存在，避免覆盖现有数据：${target}`);
  const manifest = readManifest(backupDir, id);
  const filesDir = join(snapshotsRoot(backupDir), id, 'files');
  const snapshotCheck = await verifyFiles(filesDir, manifest);
  if (!snapshotCheck.ok) {
    throw new Error(`快照 ${id} 自身校验不过，拒绝恢复：${snapshotCheck.problems.slice(0, 3).join('；')}`);
  }

  mkdirSync(target, {recursive: true});
  try {
    for (const entry of manifest.files) {
      const src = join(filesDir, ...entry.path.split('/'));
      const dest = join(target, ...entry.path.split('/'));
      mkdirSync(dirname(dest), {recursive: true});
      copyFileSync(src, dest);
    }
    const restored = await verifyFiles(target, manifest);
    if (!restored.ok) {
      throw new Error(`恢复后校验不过：${restored.problems.slice(0, 3).join('；')}`);
    }
    return {ok: true, snapshotId: id, targetDir: target, files: restored.checked, bytes: restored.bytes};
  } catch (e) {
    rmSync(target, {recursive: true, force: true});
    throw e;
  }
}
/**
 * 恢复演练：恢复最新（或指定）快照到临时目录，校验通过后删除临时目录。
 * @param {{backupDir?:string, snapshotId?:string}} [opts]
 */
export async function restoreTest({backupDir = DEFAULT_BACKUP_DIR, snapshotId = undefined} = {}) {
  const id = snapshotId ?? listSnapshots(backupDir)[0];
  if (!id) throw new Error(`没有可做恢复演练的快照：${backupDir}`);
  const parent = join(tmpdir(), `sorftime-restore-${process.pid}-${Date.now()}`);
  mkdirSync(parent, {recursive: true});
  try {
    return await restoreSnapshot({backupDir, snapshotId: id, targetDir: join(parent, 'restored')});
  } finally {
    rmSync(parent, {recursive: true, force: true});
  }
}
export const HELP = `本地数据备份
  node selection-engine/audit/backup.mjs --run [--keep=14] [--dir=<备份目录>]
  node selection-engine/audit/backup.mjs --status [--dir=<备份目录>]
  node selection-engine/audit/backup.mjs --verify [--snapshot=<快照号>] [--dir=<备份目录>]
  node selection-engine/audit/backup.mjs --restore-test [--snapshot=<快照号>] [--dir=<备份目录>]
  node selection-engine/audit/backup.mjs --restore=<快照号> --to=<新目录> [--dir=<备份目录>]

默认备份目录：${DEFAULT_BACKUP_DIR}
备份内容：${[...FIXED_FILES, ...FIXED_DIRS, 'series/*/data/{' + SERIES_KINDS.join(',') + '}'].join('、')}
不备份：凭证、node_modules、out/cache、out/local-cache 等可重算内容。
默认保留 ${DEFAULT_KEEP} 份；新快照里没变的文件用硬链接复用上一份，旧快照删除后数据仍在新快照里。
--status 会同时报“逻辑合计”和“硬链接去重后的实际占盘”（逻辑合计只是各份相加，会虚高）。
--restore 只恢复到一个不存在的新目录，绝不覆盖现有数据；--restore-test 恢复后自动清理。`;
/** @param {string[]} argv */
export function argValue(argv, name) {
  const prefix = `--${name}=`;
  const found = argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}
/** @param {string} msg */
export function printLine(msg) {
  console.log(msg);
}
/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || !argv.length) {
    printLine(HELP);
    return 0;
  }
  const backupDir = resolve(argValue(argv, 'dir') ?? DEFAULT_BACKUP_DIR);
  const snapshotArg = argValue(argv, 'snapshot') ?? undefined;
  const actions = ['--run', '--status', '--verify', '--restore-test', '--restore'].filter(
    (flag) => argv.includes(flag) || argv.some((arg) => arg.startsWith(`${flag}=`)),
  );
  if (actions.length !== 1) throw new Error(`一次只能做一个动作，收到：${actions.join(' ') || '无'}`);
  const action = actions[0];

  if (action === '--run') {
    const keepArg = argValue(argv, 'keep');
    const keep = keepArg === null ? DEFAULT_KEEP : Number(keepArg);
    const r = await createBackup({backupDir, keep, log: printLine});
    if (r.skipped) {
      printLine(`备份跳过：${r.message}`);
      return 0;
    }
    printLine(
      `备份完成 ${r.snapshotId}：${r.files} 个文件 / ${r.bytes} 字节（硬链接 ${r.linked}，复制 ${r.copied}），保留最近 ${r.keep} 份${r.pruned.length ? `，清掉 ${r.pruned.length} 份旧快照` : ''}`,
    );
    printLine(`目录：${join(r.backupDir, 'snapshots', r.snapshotId)}`);
    return 0;
  }

  if (action === '--status') {
    const ids = listSnapshots(backupDir);
    if (!ids.length) {
      printLine(`还没有快照：${backupDir}`);
      return 0;
    }
    const latest = readManifest(backupDir, ids[0]);
    const usage = backupUsage(backupDir);
    const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
    printLine(`备份目录：${backupDir}`);
    printLine(`快照数：${ids.length}（默认保留最近 ${DEFAULT_KEEP} 份）`);
    printLine(
      `最新：${ids[0]}（${latest.createdAt}，${latest.totals.files} 个文件 / ${mb(latest.totals.bytes)} 逻辑大小）`,
    );
    printLine(
      `实际占盘（硬链接去重）：约 ${mb(usage.diskBytes)}（逻辑合计 ${mb(usage.logicalBytes)} 是各份相加，会虚高；没变的文件只存一份）`,
    );
    printLine('每份快照（逻辑大小 / 相对上一份新增）：');
    for (const s of usage.perSnapshot) {
      printLine(`  ${s.id}  ${mb(s.bytes)}  /  新增 ${mb(s.addedBytes)}（${s.addedFiles} 个文件）`);
    }
    return 0;
  }

  if (action === '--verify') {
    const r = await verifySnapshot({backupDir, snapshotId: snapshotArg});
    printLine(
      `校验 ${r.snapshotId}：${r.ok ? '通过' : '失败'}，核对 ${r.checked}/${r.checked + r.problems.length} 项，${r.bytes} 字节`,
    );
    for (const problem of r.problems.slice(0, 20)) printLine(`  - ${problem}`);
    return r.ok ? 0 : 1;
  }

  if (action === '--restore-test') {
    const r = await restoreTest({backupDir, snapshotId: snapshotArg});
    printLine(`恢复演练通过：${r.snapshotId} → 临时目录，${r.files} 个文件 / ${r.bytes} 字节；临时目录已清理`);
    return 0;
  }

  const snapshotId = argValue(argv, 'restore') ?? snapshotArg;
  const to = argValue(argv, 'to');
  if (!snapshotId || !to) throw new Error('--restore=<快照号> 需要同时给 --to=<新目录>');
  const r = await restoreSnapshot({backupDir, snapshotId, targetDir: to});
  printLine(`恢复完成：${r.snapshotId} → ${r.targetDir}，${r.files} 个文件 / ${r.bytes} 字节`);
  return 0;
}

runMainAsExitCode(import.meta.url, main, {
  formatError: (e) => `备份命令失败：${e instanceof Error ? e.message : String(e)}`,
});
