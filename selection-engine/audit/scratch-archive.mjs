// @ts-check
// audit/scratch-archive.mjs — 一次性脚本、失败过程稿、空结果的统一归档。
//
// 不是回收站，也不是业务证据库：只有明确属于“临时调试物”的文件才会被扫描到。
//   · 默认只扫描、只打印，不改文件；
//   · --run 才把它们移到 out/archive/scratch/<batchId>/files/，并写 manifest；
//   · --verify 校验归档内容；--restore 恢复到全新的目录；
//   · out/backup、out/audit/run-evidence、out/audit/traces、out/audit/_archive、out/cache
//     和所有 runs manifest 引用的路径永远不在扫描范围。

import {isMainModule} from '../platforms/core/is-main.mjs';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

// @ts-check
export const SCRATCH_ARCHIVE_SCHEMA = 'sorftime.scratch-archive/v1';
export const SCRATCH_ARCHIVE_INDEX_SCHEMA = 'sorftime.scratch-archive-index/v1';
export const SCRATCH_POLICY_VERSION = 1;
export const SCRATCH_ARCHIVE_ROOT_REL = 'out/archive/scratch';
export const BATCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;
// 文件名本身明确是一次性东西。只扫 out/ 的直接文件 + out/audit/ 下（排除受保护子目录）。
export const SCRATCH_NAME_RE =
  /^(?:probe(?:[-_.\d].*)?|debug[-_].*|_(?:dbg|probe|pref|tmp|temp).*)\.(?:mjs|cjs|js|log|txt)$/i;
export const SUPPLY_PLACEHOLDER_RE = /^supply-(?:candidate|retry\d*)-\d+\.json$/;
export const SKIP_AUDIT_DIRS = new Set(['_archive', 'run-evidence', 'traces', 'evals']);
export const PLACEHOLDER_TEXT = '暂无相关数据';
/** @param {string|Buffer} value */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
/** @param {string} file */
export function sha256File(file) {
  return sha256(readFileSync(file));
}
/**
 * @param {string} root
 * @param {string} abs
 */
export function relOf(root, abs) {
  const rel = relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`scratch archive：路径跑出了仓库：${abs}`);
  return rel.split(sep).join('/');
}
/** @param {string} id */
export function assertBatchId(id) {
  if (!BATCH_ID_RE.test(id) || id.includes('..')) throw new Error(`scratch archive：批次名不合法：${id}`);
  return id;
}
/** @param {Date} now */
export function defaultBatchId(now) {
  const compact = `${now.toISOString().slice(0, 10)}T${now.toISOString().slice(11, 19).replace(/:/g, '')}Z`;
  return `${compact}-scratch`;
}
/** @param {string} root */
export function archiveRootAbs(root) {
  return join(root, ...SCRATCH_ARCHIVE_ROOT_REL.split('/'));
}
/**
 * 当前所有 run manifest 引用的产出/证据路径：绝不能被当成临时物。
 * @param {string} root
 */
export function manifestReferencedPaths(root) {
  /** @type {Set<string>} */
  const refs = new Set();
  const runsDir = join(root, 'runs');
  if (!existsSync(runsDir)) return refs;
  for (const ent of readdirSync(runsDir, {withFileTypes: true})) {
    if (!ent.isDirectory()) continue;
    const file = join(runsDir, ent.name, 'manifest.json');
    if (!existsSync(file)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`scratch archive：manifest 不是合法 JSON，先修它再扫：${relOf(root, file)}`);
    }
    for (const item of [...(manifest.artifacts ?? []), ...(manifest.evidence ?? [])]) {
      if (typeof item?.path === 'string') refs.add(item.path.replace(/\\/g, '/'));
    }
  }
  return refs;
}
/**
 * @param {string} root
 * @param {string} path
 * @param {string} reason
 * @param {Set<string>} refs
 * @param {Map<string, any>} items
 * @param {any[]} skipped
 */
export function addCandidate(root, path, reason, refs, items, skipped) {
  const rel = path.replace(/\\/g, '/');
  if (refs.has(rel)) {
    skipped.push({path: rel, reason: '被 run manifest 引用，受保护'});
    return;
  }
  const abs = join(root, ...rel.split('/'));
  let st;
  try {
    st = statSync(abs);
  } catch {
    return;
  }
  if (!st.isFile()) return;
  items.set(rel, {
    path: rel,
    reason,
    bytes: st.size,
    sha256: sha256File(abs),
    mtime: new Date(st.mtimeMs).toISOString(),
  });
}
/**
 * 只扫描：报出会被归档的文件，不动磁盘。
 * @param {string} root
 */
export function scanScratch(root) {
  const refs = manifestReferencedPaths(root);
  /** @type {Map<string, any>} */
  const items = new Map();
  /** @type {any[]} */
  const skipped = [];
  const outDir = join(root, 'out');
  if (existsSync(outDir)) {
    for (const ent of readdirSync(outDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (ent.isFile() && SCRATCH_NAME_RE.test(ent.name))
        addCandidate(root, `out/${ent.name}`, 'one-off-debug-or-probe', refs, items, skipped);
    }
  }

  const auditDir = join(outDir, 'audit');
  /** @param {string} dir */
  const walkAudit = (dir) => {
    for (const ent of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_AUDIT_DIRS.has(ent.name)) walkAudit(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = relOf(root, abs);
      const st = statSync(abs);
      if (SCRATCH_NAME_RE.test(ent.name)) {
        addCandidate(root, rel, 'one-off-debug-or-probe', refs, items, skipped);
      } else if (st.size === 0 && /\.(?:log|txt)$/i.test(ent.name)) {
        addCandidate(root, rel, 'zero-byte-log', refs, items, skipped);
      } else if (SUPPLY_PLACEHOLDER_RE.test(ent.name)) {
        try {
          const parsed = JSON.parse(readFileSync(abs, 'utf8'));
          if (parsed === PLACEHOLDER_TEXT) addCandidate(root, rel, 'empty-supply-placeholder', refs, items, skipped);
        } catch {
          // 不是合法 JSON 就留给人看，绝不因为“看起来像”而归档。
        }
      }
    }
  };
  if (existsSync(auditDir)) walkAudit(auditDir);

  const attemptsDir = join(auditDir, 'evals', '_attempts');
  if (existsSync(attemptsDir)) {
    /** @param {string} dir */
    const walkAttempts = (dir) => {
      for (const ent of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        const abs = join(dir, ent.name);
        if (ent.isDirectory()) walkAttempts(abs);
        else if (ent.isFile()) addCandidate(root, relOf(root, abs), 'failed-eval-attempt', refs, items, skipped);
      }
    };
    walkAttempts(attemptsDir);
  }

  const list = [...items.values()].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  return {
    root: resolve(root),
    policyVersion: SCRATCH_POLICY_VERSION,
    items: list,
    skipped,
    count: list.length,
    bytes: list.reduce((sum, x) => sum + x.bytes, 0),
  };
}
/**
 * 列出已有归档批次（逐个读 manifest；不依赖中心目录文件）。
 * @param {string} root
 * @returns {any[]}
 */
export function listScratchBatches(root) {
  const dir = archiveRootAbs(root);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const ent of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!ent.isDirectory()) continue;
    const manifestPath = join(dir, ent.name, 'manifest.json');
    if (!existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      throw new Error(`scratch archive：批次 ${ent.name} 的 manifest 不是合法 JSON`);
    }
    if (manifest.schema !== SCRATCH_ARCHIVE_SCHEMA || manifest.batchId !== ent.name)
      throw new Error(`scratch archive：批次 ${ent.name} 的 manifest schema/batchId 不对`);
    out.push({
      batchId: ent.name,
      manifestPath: relOf(root, manifestPath),
      manifestSha256: sha256File(manifestPath),
      manifest,
    });
  }
  return out;
}
/**
 * 重建 out/archive/scratch/INDEX.json（纯派生索引，不手改）。
 * @param {string} root
 * @param {{now?: Date}} [options]
 */
export function writeScratchArchiveIndex(root, {now = new Date()} = {}) {
  const batches = listScratchBatches(root).map((b) => ({
    batchId: b.batchId,
    createdAt: b.manifest.createdAt,
    count: b.manifest.total?.count ?? 0,
    bytes: b.manifest.total?.bytes ?? 0,
    manifestPath: b.manifestPath,
    manifestSha256: b.manifestSha256,
  }));
  const dir = archiveRootAbs(root);
  mkdirSync(dir, {recursive: true});
  const index = {schema: SCRATCH_ARCHIVE_INDEX_SCHEMA, generatedAt: now.toISOString(), batches};
  const file = join(dir, 'INDEX.json');
  writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  return index;
}
/** @param {string} root @param {string} abs @param {string} stopAt */
export function removeEmptyParents(root, abs, stopAt) {
  let dir = dirname(abs);
  while (dir !== stopAt && dir.startsWith(root + sep)) {
    try {
      if (readdirSync(dir).length) break;
      rmdirSync(dir);
    } catch {
      break;
    }
    dir = dirname(dir);
  }
}
/**
 * 执行归档：复制→逐文件校验→写 manifest→删原件→重建索引。
 * 不覆盖已有批次；默认同一秒重复批次自动加 -2 / -3。
 * @param {string} root
 * @param {{now?: Date, batchId?: string|null}} [options]
 */
export function archiveScratch(root, {now = new Date(), batchId = null} = {}) {
  const plan = scanScratch(root);
  if (!plan.items.length) {
    return {changed: false, batchId: null, count: 0, bytes: 0, archiveDir: null, manifestPath: null, items: []};
  }
  let id = batchId === null ? defaultBatchId(now) : assertBatchId(batchId);
  const rootDir = archiveRootAbs(root);
  if (batchId === null) {
    let attempt = 2;
    const base = id;
    while (existsSync(join(rootDir, id))) id = `${base}-${attempt++}`;
  }
  const batchDir = join(rootDir, id);
  if (existsSync(batchDir)) throw new Error(`scratch archive：批次已存在，拒绝覆盖：${id}`);
  mkdirSync(join(batchDir, 'files'), {recursive: true});
  /** @type {any[]} */
  const archived = [];
  let deletingOriginals = false;
  try {
    for (const item of plan.items) {
      const src = join(root, ...item.path.split('/'));
      const dest = join(batchDir, 'files', ...item.path.split('/'));
      mkdirSync(dirname(dest), {recursive: true});
      copyFileSync(src, dest);
      const st = statSync(dest);
      if (st.size !== item.bytes || sha256File(dest) !== item.sha256)
        throw new Error(`scratch archive：复制后哈希不一致：${item.path}`);
      archived.push({
        path: item.path,
        reason: item.reason,
        bytes: item.bytes,
        sha256: item.sha256,
        mtime: item.mtime,
      });
    }
    const manifest = {
      schema: SCRATCH_ARCHIVE_SCHEMA,
      policyVersion: SCRATCH_POLICY_VERSION,
      batchId: id,
      createdAt: now.toISOString(),
      note: '一次性调试物/失败过程稿/空结果；不属于业务证据链。默认只由 scan 规则命中，可用 restore 还原，不覆盖现有目录。',
      total: {count: archived.length, bytes: archived.reduce((sum, x) => sum + x.bytes, 0)},
      items: archived,
    };
    const manifestPath = join(batchDir, 'manifest.json');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    deletingOriginals = true;
    for (const item of archived) {
      const src = join(root, ...item.path.split('/'));
      unlinkSync(src);
      removeEmptyParents(root, src, outDirAbs(root));
    }
    const index = writeScratchArchiveIndex(root, {now});
    return {
      changed: true,
      batchId: id,
      count: archived.length,
      bytes: manifest.total.bytes,
      archiveDir: batchDir,
      manifestPath,
      items: archived,
      index,
    };
  } catch (err) {
    // 复制/校验/写 manifest 阶段失败：清掉半成品，原件没动。
    // 一旦开始删原件就不能回滚批次，否则会出现“原件删了、归档也没了”。
    if (!deletingOriginals && existsSync(join(batchDir, 'files'))) rmSync(batchDir, {recursive: true, force: true});
    throw err;
  }
}
/** @param {string} root */
export function outDirAbs(root) {
  return join(root, 'out');
}
/**
 * 验归档批次：manifest 里的每条都要在 files/ 下、字节和 sha256 对得上。
 * @param {string} root
 * @param {{batchId?: string|null}} [options]
 */
export function verifyScratchArchive(root, {batchId = null} = {}) {
  const batches = listScratchBatches(root).filter((b) => !batchId || b.batchId === batchId);
  if (batchId && !batches.length) return {ok: false, errors: [`没有这个归档批次：${batchId}`], checked: 0, batches: 0};
  /** @type {string[]} */
  const errors = [];
  let checked = 0;
  for (const b of batches) {
    const m = b.manifest;
    const items = Array.isArray(m.items) ? m.items : [];
    const sumBytes = items.reduce((sum, x) => sum + Number(x.bytes || 0), 0);
    if (m.total?.count !== items.length || m.total?.bytes !== sumBytes)
      errors.push(`${b.batchId}: total 与 items 之和不一致`);
    for (const item of items) {
      const rel = String(item.path ?? '');
      if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.split('/').includes('..')) {
        errors.push(`${b.batchId}: 非法归档路径 ${rel}`);
        continue;
      }
      const file = join(root, ...b.manifestPath.split('/').slice(0, -1), 'files', ...rel.split('/'));
      if (!existsSync(file)) {
        errors.push(`${b.batchId}: 缺归档文件 ${rel}`);
        continue;
      }
      const st = statSync(file);
      checked += 1;
      if (st.size !== item.bytes) errors.push(`${b.batchId}: 字节数不一致 ${rel}`);
      if (sha256File(file) !== item.sha256) errors.push(`${b.batchId}: sha256 不一致 ${rel}`);
    }
  }
  return {ok: errors.length === 0, errors, checked, batches: batches.length};
}

// @ts-check

/**
 * 恢复到全新目录（必须是调用时还不存在的位置）；不删归档、不覆盖原工作区。
 * @param {string} root
 * @param {{batchId: string, to: string}} options
 */
export function restoreScratchArchive(root, {batchId, to}) {
  const v = verifyScratchArchive(root, {batchId});
  if (!v.ok) throw new Error(`scratch archive：批次校验没过：${v.errors.join('；')}`);
  const batch = listScratchBatches(root).find((b) => b.batchId === batchId);
  if (!batch) throw new Error(`scratch archive：没有这个归档批次：${batchId}`);
  if (typeof to !== 'string' || !to.trim()) throw new Error('scratch archive：restore 必须给 --to=<全新目录>');
  const target = isAbsolute(to) ? resolve(to) : resolve(root, to);
  if (existsSync(target)) throw new Error(`scratch archive：恢复目标必须不存在，拒绝覆盖：${target}`);
  const batchDir = dirname(join(root, ...batch.manifestPath.split('/')));
  /** @type {string[]} */
  const restored = [];
  try {
    for (const item of batch.manifest.items) {
      const src = join(batchDir, 'files', ...String(item.path).split('/'));
      const dest = join(target, ...String(item.path).split('/'));
      mkdirSync(dirname(dest), {recursive: true});
      copyFileSync(src, dest);
      if (statSync(dest).size !== item.bytes || sha256File(dest) !== item.sha256)
        throw new Error(`scratch archive：恢复后哈希不一致：${item.path}`);
      restored.push(item.path);
    }
  } catch (err) {
    rmSync(target, {recursive: true, force: true});
    throw err;
  }
  return {ok: true, batchId, targetDir: target, count: restored.length, restored};
}
export const HELP = `临时物归档（out/archive/scratch）
  node selection-engine/audit/scratch-archive.mjs                    # 只扫描计划，不改文件
  node selection-engine/audit/scratch-archive.mjs --run [--batch=<id>] # 真归档并删活跃副本
  node selection-engine/audit/scratch-archive.mjs --list             # 看已有归档批次
  node selection-engine/audit/scratch-archive.mjs --verify [--batch=<id>] # 验归档 sha256
  node selection-engine/audit/scratch-archive.mjs --restore=<batchId> --to=<全新目录>

只扫 out/ 根下直接的一次性脚本，以及 out/audit/ 下的 probe*/debug-*/_pref*、空日志、
“暂无相关数据”的空货源结果、evals/_attempts/*。被 run manifest 引用的路径永远不扫；
out/backup、out/archive、out/audit/run-evidence、out/audit/traces、out/audit/_archive、out/cache 不碰。`;
/**
 * @param {string[]} argv
 * @param {{root?: string, now?: Date}} [opts]
 */
export function main(argv = process.argv.slice(2), {root = process.cwd(), now = new Date()} = {}) {
  const valueOf = (/** @type {string} */ name) => {
    const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
  };
  if (argv.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const restore = valueOf('restore');
  if (restore) {
    const to = valueOf('to');
    if (!to) throw new Error('scratch archive：--restore 要同时给 --to=<全新目录>');
    const r = restoreScratchArchive(root, {batchId: restore, to});
    console.log(`已恢复批次 ${r.batchId}：${r.count} 个文件 → ${r.targetDir}`);
    return 0;
  }
  if (argv.includes('--list')) {
    const batches = listScratchBatches(root);
    if (!batches.length) console.log('（还没有 scratch 归档批次）');
    for (const b of batches)
      console.log(
        `${b.batchId}｜${b.manifest.total?.count ?? 0} 文件 / ${b.manifest.total?.bytes ?? 0} 字节｜${b.manifestPath}`,
      );
    return 0;
  }
  if (argv.includes('--verify')) {
    const r = verifyScratchArchive(root, {batchId: valueOf('batch')});
    console.log(`scratch 归档校验：${r.ok ? '通过' : '失败'}｜${r.batches} 个批次 / ${r.checked} 个文件`);
    for (const e of r.errors) console.log(`  ✗ ${e}`);
    return r.ok ? 0 : 1;
  }
  if (argv.includes('--run')) {
    const r = archiveScratch(root, {now, batchId: valueOf('batch')});
    if (!r.changed) {
      console.log('没有要归档的临时物；没改文件。');
      return 0;
    }
    console.log(`已归档 ${r.count} 个文件 / ${r.bytes} 字节 → ${relOf(root, /** @type {string} */ (r.archiveDir))}`);
    console.log(`manifest：${relOf(root, /** @type {string} */ (r.manifestPath))}`);
    return 0;
  }
  const plan = scanScratch(root);
  console.log(`scratch 扫描：命中 ${plan.count} 个 / ${plan.bytes} 字节（计划，未改文件）`);
  for (const item of plan.items) console.log(`- ${item.path}｜${item.reason}｜${item.bytes} B`);
  for (const s of plan.skipped) console.log(`  · 跳过 ${s.path}：${s.reason}`);
  if (plan.count) console.log('确认后加 --run 归档；会先复制校验，再移走活跃副本。');
  return 0;
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
