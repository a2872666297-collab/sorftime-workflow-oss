// @ts-check
// audit/run-bundle.mjs — 一次工作的运行记录：产出、证据、版本、成本、状态、验收放在一个 manifest 里。
//
// 这套记录解决三件事：
//   1. 每次工作有稳定目录 runs/<runId>/；人看 README.md，程序读 manifest.json。
//   2. 每条产出与证据都记 sha256 + 字节数；后来文件被改坏，verify 能抓出来。
//   3. runs/current.json 是按主题区分的唯一“当前有效版”索引；一个主题只能有一个 current。
//
// 用法：
//   node selection-engine/audit/run-bundle.mjs build --spec=runs/specs/<runId>.json
//   node selection-engine/audit/run-bundle.mjs verify [--no-git]
//   node selection-engine/audit/run-bundle.mjs current
//   node selection-engine/audit/run-bundle.mjs list

import {readFileSync, existsSync, readdirSync, statSync, mkdirSync, writeFileSync} from 'node:fs';
import {resolve, dirname, isAbsolute, join, relative, sep} from 'node:path';
import {isMainModule} from '../platforms/core/is-main.mjs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// @ts-check
export const RUN_SPEC_SCHEMA = 'sorftime.run-spec/v1';
export const RUN_MANIFEST_SCHEMA = 'sorftime.run-manifest/v1';
export const CURRENT_RUNS_SCHEMA = 'sorftime.current-runs/v1';
export const RUNS_DIR = 'runs';
export const CURRENT_FILE = 'runs/current.json';
export const LIFECYCLES = new Set(['draft', 'current', 'superseded']);
export const DECISION_STATUSES = new Set(['ready', 'review', 'blocked', 'rejected']);
export const GATE_STATUSES = new Set(['pass', 'fail', 'review', 'not-run']);
export const CHECK_STATUSES = new Set(['pass', 'fail', 'not-run']);
export const RUN_ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const TOPIC_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const STATUS_LABEL = {pass: '通过', fail: '失败', review: '待核', 'not-run': '未运行'};
export const LIFECYCLE_LABEL = {draft: '过程稿', current: '当前有效', superseded: '已被替代'};
/** @param {string|Buffer} value */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
/** @param {string} value */
export function assertString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`run manifest：${label} 必须是非空字符串`);
  return value.trim();
}
/**
 * 只允许仓库内的相对路径，并统一写正斜杠。杜绝 ../ 跳出仓库和绝对路径。
 * @param {string} root
 * @param {string} value
 */
export function normalizeRunPath(root, value) {
  assertString(value, '路径');
  if (isAbsolute(value)) throw new Error(`run manifest：路径必须是仓库内相对路径，不能是绝对路径：${value}`);
  const abs = resolve(root, value);
  const rel = relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`run manifest：路径跑出了仓库：${value}`);
  return rel.split(sep).join('/');
}
/**
 * 计算一个文件或目录的内容指纹。目录的指纹由“相对路径 + 文件 sha256 + 字节数”再哈希得到，按文件名排序。
 * @param {string} root
 * @param {string} value
 * @returns {{kind:'file'|'directory', sha256:string, bytes:number, files?:number}}
 */
export function digestRunPath(root, value) {
  const rel = normalizeRunPath(root, value);
  const abs = join(root, rel);
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new Error(`run manifest：文件不存在：${rel}`);
  }
  if (st.isFile()) return {kind: 'file', sha256: sha256(readFileSync(abs)), bytes: st.size};
  if (!st.isDirectory()) throw new Error(`run manifest：只接受普通文件或目录：${rel}`);

  /** @type {{file:string,sha256:string,bytes:number}[]} */
  const rows = [];
  /** @param {string} dir @param {string} prefix */
  const walk = (dir, prefix) => {
    const names = readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const ent of names) {
      const nextRel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const nextAbs = join(dir, ent.name);
      if (ent.isDirectory()) walk(nextAbs, nextRel);
      else if (ent.isFile()) {
        const data = readFileSync(nextAbs);
        rows.push({file: nextRel, sha256: sha256(data), bytes: data.length});
      }
    }
  };
  walk(abs, '');
  const h = createHash('sha256');
  let bytes = 0;
  for (const row of rows) {
    h.update(`${row.file}\0${row.sha256}\0${row.bytes}\n`);
    bytes += row.bytes;
  }
  return {kind: 'directory', sha256: h.digest('hex'), bytes, files: rows.length};
}
/** @param {string} root */
export function readCodeProvenance(root) {
  /** @param {string[]} args */
  const git = (args) =>
    execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  try {
    const commit = git(['rev-parse', 'HEAD']);
    const branch = git(['branch', '--show-current']);
    const dirty = git(['status', '--porcelain', '--untracked-files=no']).length > 0;
    return {vcs: 'git', commit, branch: branch || null, dirty};
  } catch {
    throw new Error('run manifest：读不到 git 版本信息；测试可在调用时显式传入 codeProvenance');
  }
}
/** @param {string} root @param {unknown[]} entries @param {string} label */
export function describeEntries(root, entries, label) {
  if (!Array.isArray(entries)) throw new Error(`run manifest：${label} 必须是数组`);
  const seen = new Set();
  return entries.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new Error(`run manifest：${label}[${index}] 不是对象`);
    const e = /** @type {Record<string, any>} */ (raw);
    const id = assertString(e.id, `${label}[${index}].id`);
    if (seen.has(id)) throw new Error(`run manifest：${label} 里 id 重复：${id}`);
    seen.add(id);
    const path = normalizeRunPath(root, e.path);
    const digest = digestRunPath(root, path);
    return {
      id,
      role: assertString(e.role, `${label}[${index}].role`),
      title: e.title ? String(e.title) : id,
      path,
      ...digest,
    };
  });
}
/** @param {string} root */
export function packageVersion(root) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}
/**
 * 由 spec 和当前仓库状态生成 manifest 对象（不写盘）。
 * @param {string} root
 * @param {Record<string, any>} spec
 * @param {{now?: Date, codeProvenance?: Record<string, any>}} [options]
 */
export function buildRunManifest(root, spec, {now = new Date(), codeProvenance = null} = {}) {
  if (!spec || spec.schema !== RUN_SPEC_SCHEMA) throw new Error(`run spec：schema 必须是 ${RUN_SPEC_SCHEMA}`);
  const runId = assertString(spec.runId, 'runId');
  const topicId = assertString(spec.topicId, 'topicId');
  if (!RUN_ID_RE.test(runId)) throw new Error(`run spec：runId 格式不对：${runId}`);
  if (!TOPIC_ID_RE.test(topicId)) throw new Error(`run spec：topicId 格式不对：${topicId}`);
  const lifecycle = String(spec.lifecycle ?? 'current');
  if (!LIFECYCLES.has(lifecycle)) throw new Error(`run spec：未知 lifecycle：${lifecycle}`);
  const supersedes = spec.supersedes ?? null;
  const supersededBy = spec.supersededBy ?? null;
  if (lifecycle === 'superseded' && !supersededBy) throw new Error('run spec：superseded 必须写 supersededBy');
  if (lifecycle !== 'superseded' && supersededBy) throw new Error('run spec：只有 superseded 才能写 supersededBy');
  if (supersedes && supersedes === runId) throw new Error('run spec：不能 supersede 自己');

  const decision = spec.decision ?? {};
  if (!DECISION_STATUSES.has(decision.status))
    throw new Error(`run spec：decision.status 必须是 ${[...DECISION_STATUSES].join('/')}`);
  if (typeof decision.purchaseReady !== 'boolean')
    throw new Error('run spec：decision.purchaseReady 必须是布尔值，别用“大概可以”含糊过去');
  const decisionOut = {
    status: decision.status,
    purchaseReady: decision.purchaseReady,
    summary: assertString(decision.summary, 'decision.summary'),
    ...(decision.nextStep ? {nextStep: String(decision.nextStep)} : {}),
  };
  if (decision.purchaseReady && decision.status !== 'ready')
    throw new Error('run spec：purchaseReady=true 时 decision.status 必须是 ready');

  const artifacts = describeEntries(root, spec.artifacts ?? [], 'artifacts');
  const evidence = describeEntries(root, spec.evidence ?? [], 'evidence');
  // 过程/归档输出登记：只登记路径、类型与登记时快照，不参与密封校验（见 verifyManifestObject）。
  const archivedOutputs = describeEntries(root, spec.archivedOutputs ?? [], 'archivedOutputs');
  const ids = new Set();
  for (const item of [...artifacts, ...evidence, ...archivedOutputs]) {
    if (ids.has(item.id))
      throw new Error(`run spec：artifacts / evidence / archivedOutputs 的 id 不能重复：${item.id}`);
    ids.add(item.id);
  }

  /** @type {Record<string, any>|null} */
  let cost = null;
  if (spec.cost) {
    const calls = Number(spec.cost.calls);
    const credits = Number(spec.cost.credits);
    if (!Number.isFinite(calls) || calls < 0 || !Number.isFinite(credits) || credits < 0)
      throw new Error('run spec：cost.calls / cost.credits 必须是非负数');
    if (!Array.isArray(spec.cost.sources) || !spec.cost.sources.length)
      throw new Error('run spec：有 cost 就必须列 sources，不能只写一个总数');
    const sources = spec.cost.sources.map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw new Error(`run spec：cost.sources[${i}] 不是对象`);
      const src = /** @type {Record<string, any>} */ (raw);
      const path = normalizeRunPath(root, src.path);
      const digest = digestRunPath(root, path);
      if (digest.kind !== 'file') throw new Error(`run spec：cost.sources[${i}] 必须是文件：${path}`);
      return {...src, path, sha256: digest.sha256, bytes: digest.bytes};
    });
    const callSum = sources.reduce((sum, item) => sum + Number(item.calls || 0), 0);
    const creditSum = sources.reduce((sum, item) => sum + Number(item.credits || 0), 0);
    if (callSum !== calls || creditSum !== credits)
      throw new Error(
        `run spec：cost 总数与 sources 之和不一致（调用 ${calls}/${callSum}，积分 ${credits}/${creditSum}）`,
      );
    cost = {...spec.cost, calls, credits, sources};
  }

  const gates = (Array.isArray(spec.gates) ? spec.gates : []).map((g, i) => {
    if (!g || typeof g !== 'object') throw new Error(`run spec：gates[${i}] 不是对象`);
    if (!GATE_STATUSES.has(g.status)) throw new Error(`run spec：gates[${i}].status 不合法：${g.status}`);
    return {
      id: assertString(g.id, `gates[${i}].id`),
      label: assertString(g.label, `gates[${i}].label`),
      status: g.status,
      detail: String(g.detail ?? ''),
    };
  });

  const verificationRaw = spec.verification ?? {};
  const checks = (Array.isArray(verificationRaw.checks) ? verificationRaw.checks : []).map((c, i) => {
    if (!c || typeof c !== 'object') throw new Error(`run spec：verification.checks[${i}] 不是对象`);
    if (!CHECK_STATUSES.has(c.status))
      throw new Error(`run spec：verification.checks[${i}].status 不合法：${c.status}`);
    return {
      id: assertString(c.id, `verification.checks[${i}].id`),
      label: assertString(c.label, `verification.checks[${i}].label`),
      status: c.status,
      ...(c.command ? {command: String(c.command)} : {}),
      detail: String(c.detail ?? ''),
    };
  });
  const verification = {
    recordedAt: verificationRaw.recordedAt ? String(verificationRaw.recordedAt) : now.toISOString(),
    checks,
  };

  const code = codeProvenance ?? readCodeProvenance(root);
  if (!code || typeof code.commit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(code.commit))
    throw new Error('run manifest：codeProvenance.commit 必须是 git 提交哈希');

  return {
    schema: RUN_MANIFEST_SCHEMA,
    runId,
    topicId,
    title: assertString(spec.title, 'title'),
    generatedAt: now.toISOString(),
    dataAsOf: assertString(spec.dataAsOf, 'dataAsOf'),
    lifecycle,
    supersedes,
    supersededBy,
    summary: (Array.isArray(spec.summary) ? spec.summary : []).map((x) => String(x)),
    decision: decisionOut,
    provenance: {
      recordedAt: now.toISOString(),
      code,
      runtime: {node: process.version, packageVersion: packageVersion(root)},
    },
    artifacts,
    evidence,
    // 交付索引审计会读 outputs 键里的 path；artifacts/evidence 仍是密封校验的产出与证据。
    outputs: archivedOutputs,
    cost,
    gates,
    verification,
    limitations: (Array.isArray(spec.limitations) ? spec.limitations : []).map((x) => String(x)),
  };
}
/**
 * @param {string} fromRel
 * @param {string} toRel
 */
export function markdownHref(fromRel, toRel) {
  const rel = relative(dirname(fromRel), toRel).split(sep).join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}
/**
 * 人读版：内容全部来自 manifest，不另立一套事实。
 * @param {Record<string, any>} manifest
 */
export function renderRunReadme(manifest) {
  const readmeRel = `${RUNS_DIR}/${manifest.runId}/README.md`;
  const link = (/** @type {string} */ path) => markdownHref(readmeRel, path);
  const L = [];
  L.push(`# ${manifest.title}`, '');
  L.push(`- 运行：\`${manifest.runId}\``);
  L.push(`- 数据截至：${manifest.dataAsOf}`);
  L.push(`- 生命周期：**${LIFECYCLE_LABEL[manifest.lifecycle] ?? manifest.lifecycle}**（\`${manifest.lifecycle}\`）`);
  L.push(
    `- 决策：**${STATUS_LABEL[manifest.decision.status] ?? manifest.decision.status}**｜可直接采购：${manifest.decision.purchaseReady ? '是' : '否'}`,
  );
  L.push(
    `- 代码版本：\`${manifest.provenance.code.commit}\`${manifest.provenance.code.branch ? `（${manifest.provenance.code.branch}）` : ''}`,
  );
  L.push('');
  if (manifest.summary.length) {
    L.push('## 结论', '');
    for (const line of manifest.summary) L.push(`- ${line}`);
    L.push('');
    L.push(manifest.decision.summary, '');
    if (manifest.decision.nextStep) L.push(`下一步：${manifest.decision.nextStep}`, '');
  }
  L.push('## 产出', '');
  for (const item of manifest.artifacts)
    L.push(`- [${item.title}](${link(item.path)})｜\`${item.role}\`｜sha256 \`${item.sha256.slice(0, 12)}…\``);
  L.push('');
  if (manifest.evidence.length) {
    L.push('## 证据与输入', '');
    for (const item of manifest.evidence) {
      const count = item.kind === 'directory' ? `，${item.files} 个文件` : '';
      L.push(
        `- [${item.title}](${link(item.path)})｜\`${item.role}\`｜${item.bytes} 字节${count}｜sha256 \`${item.sha256.slice(0, 12)}…\``,
      );
    }
    L.push('');
  }
  if (Array.isArray(manifest.outputs) && manifest.outputs.length) {
    L.push('## 过程与归档输出', '');
    L.push(
      '> 只登记路径存在与类型，不锁内容哈希：过程稿与活文件（如每日 heartbeat、evals/latest.md）允许后续合法追加或重算。',
    );
    for (const item of manifest.outputs) {
      const kind = item.kind === 'directory' ? `目录｜${item.files} 个文件` : '文件';
      L.push(`- [${item.title}](${link(item.path)})｜\`${item.role}\`｜${kind}｜登记时 ${item.bytes} 字节`);
    }
    L.push('');
  }
  if (manifest.cost) {
    L.push('## 成本', '');
    L.push(`- 调用 ${manifest.cost.calls} 次｜记 ${manifest.cost.credits} 积分`);
    if (manifest.cost.scope) L.push(`- 口径：${manifest.cost.scope}`);
    for (const src of manifest.cost.sources) L.push(`- 来源：${src.path}｜调用 ${src.calls}｜积分 ${src.credits}`);
    if (manifest.cost.note) L.push(`- 说明：${manifest.cost.note}`);
    L.push('');
  }
  if (manifest.gates.length) {
    L.push('## 闸门', '');
    for (const g of manifest.gates)
      L.push(`- [${STATUS_LABEL[g.status] ?? g.status}] ${g.label}${g.detail ? `：${g.detail}` : ''}`);
    L.push('');
  }
  if (manifest.verification.checks.length) {
    L.push('## 这次验收', '');
    for (const c of manifest.verification.checks) {
      const cmd = c.command ? `｜命令 \`${c.command}\`` : '';
      L.push(`- [${STATUS_LABEL[c.status] ?? c.status}] ${c.label}${cmd}${c.detail ? `：${c.detail}` : ''}`);
    }
    L.push('');
  }
  if (manifest.limitations.length) {
    L.push('## 已知边界', '');
    for (const item of manifest.limitations) L.push(`- ${item}`);
    L.push('');
  }
  L.push('---', '');
  L.push('本文件由 `node selection-engine/audit/run-bundle.mjs build --spec=<spec>` 生成，不要手改。');
  L.push(`程序入口：[runs/current.json](${link(CURRENT_FILE)})。`);
  return `${L.join('\n')}\n`;
}
/** @param {string} root */
export function listManifestFiles(root) {
  const dir = join(root, RUNS_DIR);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const ent of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!ent.isDirectory()) continue;
    const rel = `${RUNS_DIR}/${ent.name}/manifest.json`;
    if (existsSync(join(root, rel))) out.push(rel);
  }
  return out;
}

// @ts-check

/**
 * 重新扫描所有 current manifest，生成“每个主题只有一个当前版”的索引。
 * 同主题出现两个 current 直接报错，必须先显式把旧的标 superseded。
 * @param {string} root
 * @param {{now?: Date}} [options]
 */
export function writeCurrentIndex(root, {now = new Date()} = {}) {
  /** @type {Record<string, any>} */
  const topics = {};
  for (const rel of listManifestFiles(root)) {
    const manifestRaw = readFileSync(join(root, rel));
    let manifest;
    try {
      manifest = JSON.parse(manifestRaw.toString('utf8'));
    } catch {
      throw new Error(`runs/current.json：manifest 不是合法 JSON：${rel}`);
    }
    if (manifest.schema !== RUN_MANIFEST_SCHEMA) throw new Error(`runs/current.json：schema 不对：${rel}`);
    if (manifest.lifecycle !== 'current') continue;
    if (topics[manifest.topicId])
      throw new Error(
        `同一个主题有两个 current：${manifest.topicId}（${topics[manifest.topicId].runId} 与 ${manifest.runId}）。先把旧的标 superseded。`,
      );
    topics[manifest.topicId] = {
      runId: manifest.runId,
      title: manifest.title,
      dataAsOf: manifest.dataAsOf,
      decisionStatus: manifest.decision?.status ?? null,
      purchaseReady: manifest.decision?.purchaseReady ?? false,
      manifestPath: rel,
      manifestSha256: sha256(manifestRaw),
    };
  }
  const sorted = Object.fromEntries(Object.entries(topics).sort(([a], [b]) => a.localeCompare(b, 'en')));
  const index = {
    schema: CURRENT_RUNS_SCHEMA,
    generatedAt: now.toISOString(),
    topics: sorted,
  };
  const file = join(root, CURRENT_FILE);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  return index;
}
/**
 * 写一个 run 的 manifest + README，并重建 current 索引。
 * @param {string} root
 * @param {Record<string, any>} spec
 * @param {{now?: Date, codeProvenance?: Record<string, any>}} [options]
 */
export function writeRunBundle(root, spec, options = {}) {
  const manifest = buildRunManifest(root, spec, options);
  const runDir = join(root, RUNS_DIR, manifest.runId);
  mkdirSync(runDir, {recursive: true});
  const manifestPath = join(runDir, 'manifest.json');
  const readmePath = join(runDir, 'README.md');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(readmePath, renderRunReadme(manifest), 'utf8');
  const current = writeCurrentIndex(root, {now: options.now ?? new Date()});
  return {manifest, manifestPath, readmePath, current};
}
/**
 * 验一个 manifest 列出的每条内容是否还在、哈希是否对。
 * @param {string} root
 * @param {Record<string, any>} manifest
 * @param {{checkGit?: boolean}} [options]
 */
export function verifyManifestObject(root, manifest, {checkGit = false} = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  if (!manifest || manifest.schema !== RUN_MANIFEST_SCHEMA) errors.push(`manifest schema 不是 ${RUN_MANIFEST_SCHEMA}`);
  for (const key of ['runId', 'topicId', 'title', 'dataAsOf', 'generatedAt'])
    if (typeof manifest?.[key] !== 'string' || !manifest[key]) errors.push(`manifest 缺 ${key}`);
  if (!LIFECYCLES.has(manifest?.lifecycle)) errors.push(`lifecycle 不合法：${manifest?.lifecycle}`);
  if (manifest?.generatedAt && Number.isNaN(Date.parse(manifest.generatedAt))) errors.push('generatedAt 不是合法时间');
  if (!manifest?.decision || !DECISION_STATUSES.has(manifest.decision.status)) errors.push('decision.status 不合法');

  const checkEntry = (/** @type {Record<string, any>} */ item, /** @type {string} */ label) => {
    if (!item || typeof item !== 'object' || !item.path || !item.id) {
      errors.push(`${label} 有一项缺 id 或 path`);
      return;
    }
    try {
      const now = digestRunPath(root, item.path);
      if (now.kind !== item.kind) errors.push(`${label} ${item.id}: kind 变了（${item.kind} → ${now.kind}）`);
      if (now.sha256 !== item.sha256) errors.push(`${label} ${item.id}: sha256 不一致（${item.path}）`);
      if (now.bytes !== item.bytes) errors.push(`${label} ${item.id}: 字节数不一致（${item.bytes} → ${now.bytes}）`);
      if (now.kind === 'directory' && now.files !== item.files)
        errors.push(`${label} ${item.id}: 文件数不一致（${item.files} → ${now.files}）`);
    } catch (err) {
      errors.push(`${label} ${item.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  for (const item of Array.isArray(manifest?.artifacts) ? manifest.artifacts : []) checkEntry(item, 'artifacts');
  for (const item of Array.isArray(manifest?.evidence) ? manifest.evidence : []) checkEntry(item, 'evidence');
  // 过程/归档输出不锁哈希（目录会长大、活文件会追加），但必须真实存在且类型没变，缺文件同样报错。
  if (manifest?.outputs !== undefined && !Array.isArray(manifest.outputs)) errors.push('outputs 必须是数组');
  for (const item of Array.isArray(manifest?.outputs) ? manifest.outputs : []) {
    if (!item || typeof item !== 'object' || !item.path || !item.id) {
      errors.push('outputs 有一项缺 id 或 path');
      continue;
    }
    if (typeof item.sha256 !== 'string' || typeof item.bytes !== 'number' || !item.kind) {
      errors.push(`outputs ${item.id}: 缺登记时的 kind / sha256 / bytes`);
      continue;
    }
    try {
      const now = digestRunPath(root, item.path);
      if (now.kind !== item.kind) errors.push(`outputs ${item.id}: kind 变了（${item.kind} → ${now.kind}）`);
      else if (now.sha256 !== item.sha256)
        warnings.push(`outputs ${item.id}: 内容与登记时快照不同（过程输出不锁哈希）：${item.path}`);
    } catch (err) {
      errors.push(`outputs ${item.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const src of Array.isArray(manifest?.cost?.sources) ? manifest.cost.sources : []) {
    if (!src?.path || !src.sha256) {
      errors.push('cost.sources 有一项缺 path 或 sha256');
      continue;
    }
    try {
      const now = digestRunPath(root, src.path);
      if (now.kind !== 'file' || now.sha256 !== src.sha256 || now.bytes !== src.bytes)
        errors.push(`cost.source 内容变了：${src.path}`);
    } catch (err) {
      errors.push(`cost.source 读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const commit = manifest?.provenance?.code?.commit;
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/i.test(commit)) {
    errors.push('provenance.code.commit 不是 git 提交哈希');
  } else if (checkGit) {
    try {
      execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], {cwd: root, stdio: 'ignore'});
    } catch {
      errors.push(`代码提交在本地 git 里找不到：${commit}`);
    }
  }
  if (manifest?.provenance?.code?.dirty === true)
    warnings.push('记录时受版本控制的工作区是脏的（dirty=true）；结果仍可复核，但代码版本要人工确认。');
  return {ok: errors.length === 0, errors, warnings};
}
/**
 * 核对 current 索引：指向的 manifest 存在、哈希一致、该 manifest 确实是 current，并且没有漏登记的 current。
 * @param {string} root
 */
export function verifyCurrentIndex(root) {
  /** @type {string[]} */
  const errors = [];
  const file = join(root, CURRENT_FILE);
  if (!existsSync(file)) return {ok: false, errors: ['没有 runs/current.json']};
  let index;
  try {
    index = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return {ok: false, errors: [`runs/current.json 不是合法 JSON：${err instanceof Error ? err.message : err}`]};
  }
  if (index.schema !== CURRENT_RUNS_SCHEMA) errors.push(`current 索引 schema 不是 ${CURRENT_RUNS_SCHEMA}`);
  const topics = index.topics && typeof index.topics === 'object' ? index.topics : {};
  /** @type {Set<string>} */
  const referenced = new Set();
  for (const [topicId, ref] of Object.entries(topics)) {
    if (!ref || typeof ref !== 'object') {
      errors.push(`current 索引主题 ${topicId} 不是对象`);
      continue;
    }
    const item = /** @type {Record<string, any>} */ (ref);
    if (!item.manifestPath || !item.manifestSha256) {
      errors.push(`current 索引主题 ${topicId} 缺 manifestPath 或 manifestSha256`);
      continue;
    }
    const manifestFile = join(root, item.manifestPath);
    if (!existsSync(manifestFile)) {
      errors.push(`current 索引指向不存在的 manifest：${item.manifestPath}`);
      continue;
    }
    const raw = readFileSync(manifestFile);
    if (sha256(raw) !== item.manifestSha256) errors.push(`current 索引里的 manifest sha256 不一致：${topicId}`);
    try {
      const manifest = JSON.parse(raw.toString('utf8'));
      if (manifest.lifecycle !== 'current') errors.push(`current 索引指向的不是 current：${topicId}`);
      if (manifest.topicId !== topicId) errors.push(`current 索引 topic 不一致：${topicId} ≠ ${manifest.topicId}`);
      if (manifest.runId !== item.runId) errors.push(`current 索引 runId 不一致：${topicId}`);
      referenced.add(manifest.runId);
    } catch {
      errors.push(`current 索引指向坏 manifest：${item.manifestPath}`);
    }
  }
  for (const rel of listManifestFiles(root)) {
    try {
      const manifest = JSON.parse(readFileSync(join(root, rel), 'utf8'));
      if (manifest.lifecycle === 'current' && !referenced.has(manifest.runId))
        errors.push(`current manifest 没进 current 索引：${manifest.runId}`);
    } catch {
      errors.push(`扫描到坏 manifest：${rel}`);
    }
  }
  return {ok: errors.length === 0, errors};
}
/**
 * 验仓库里的全部 run manifest 与 current 索引。
 * @param {string} root
 * @param {{checkGit?: boolean}} [options]
 */
export function verifyRepositoryRuns(root, {checkGit = false} = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  const runs = [];
  for (const rel of listManifestFiles(root)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(root, rel), 'utf8'));
    } catch {
      errors.push(`manifest 不是合法 JSON：${rel}`);
      continue;
    }
    const verdict = verifyManifestObject(root, manifest, {checkGit});
    for (const e of verdict.errors) errors.push(`${rel}: ${e}`);
    for (const w of verdict.warnings) warnings.push(`${rel}: ${w}`);
    runs.push({runId: manifest.runId, path: rel, ok: verdict.ok});
  }
  errors.push(...verifyCurrentIndex(root).errors);
  return {ok: errors.length === 0, errors, warnings, runs};
}
/** @param {string[]} args @param {string} name */
export function argValue(args, name) {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}
/** @param {string} root */
export function printCurrent(root) {
  const file = join(root, CURRENT_FILE);
  if (!existsSync(file)) {
    console.error('没有 runs/current.json；先运行 build --spec=<spec>');
    return 1;
  }
  const index = JSON.parse(readFileSync(file, 'utf8'));
  const entries = Object.entries(index.topics ?? {});
  if (!entries.length) console.log('（当前没有标记为 current 的 run）');
  for (const [topicId, refAny] of entries) {
    const ref = /** @type {Record<string, any>} */ (refAny);
    console.log(
      `${topicId} → ${ref.runId}｜${STATUS_LABEL[ref.decisionStatus] ?? ref.decisionStatus}｜采购：${ref.purchaseReady ? '可' : '否'}｜${ref.manifestPath}`,
    );
  }
  return 0;
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  const root = process.cwd();
  const args = process.argv.slice(2);
  const command = args[0] && !args[0].startsWith('--') ? args[0] : 'verify';
  try {
    if (command === 'build') {
      const specFile = argValue(args, 'spec');
      if (!specFile) {
        console.error('用法：node selection-engine/audit/run-bundle.mjs build --spec=runs/specs/<runId>.json');
        process.exitCode = 2;
      } else {
        const spec = JSON.parse(readFileSync(resolve(root, specFile), 'utf8'));
        const res = writeRunBundle(root, spec);
        const current = res.current.topics?.[res.manifest.topicId];
        console.log(`已写 runs/${res.manifest.runId}/manifest.json + README.md`);
        console.log(
          `current 索引：${current ? `${res.manifest.topicId} → ${current.runId}` : '这个 run 不是 current，未进索引'}`,
        );
      }
    } else if (command === 'verify') {
      const res = verifyRepositoryRuns(root, {checkGit: !args.includes('--no-git')});
      console.log(`run manifest 校验：${res.ok ? '通过' : '失败'}｜${res.runs.length} 个 run`);
      for (const run of res.runs) console.log(`- [${run.ok ? 'PASS' : 'FAIL'}] ${run.runId}｜${run.path}`);
      for (const w of res.warnings) console.log(`  ! ${w}`);
      for (const e of res.errors) console.log(`  ✗ ${e}`);
      process.exitCode = res.ok ? 0 : 1;
    } else if (command === 'current') {
      process.exitCode = printCurrent(root);
    } else if (command === 'list') {
      for (const rel of listManifestFiles(root)) console.log(rel);
    } else {
      console.error('用法：run-bundle.mjs build --spec=<spec>｜verify｜current｜list');
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
