// _f009-cli.mjs — F-009 覆盖测试的公共小工具（不是测试文件，node --test 不会跑它）。
// 作用：起子进程跑 CLI 脚本、拼一份"绝不联网 / 不写仓库真实文件"的离线环境、建临时镜像（把仓库脚本复制到临时目录里跑）。
import {spawnSync} from 'node:child_process';
import {copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tempDir} from './_tmpdir.mjs';
import {stripVisionEnv} from './_vision-env.mjs';

/** 仓库根目录（绝对路径） */
export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** selection-engine 目录（绝对路径） */
export const ENGINE_ROOT = join(REPO_ROOT, 'selection-engine');

/** 仓库内相对路径 → 绝对路径 */
export const repoPath = (...parts) => join(REPO_ROOT, ...parts);

/**
 * 子进程用的离线环境：关掉网络 / 本地模型 / 汇率联网 / CLI 兜底，台账与留痕全部指到临时目录。
 * 同时去掉 NODE_TEST_CONTEXT，避免嵌套的 node --test 子进程被父测试进程的上下文影响。
 * @param {Record<string, string | undefined>} extra
 * @returns {Record<string, string | undefined>}
 */
export function offlineCliEnv(extra = {}) {
  const dir = tempDir('f009-cli-');
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  // 2026-12-23：测试子进程的 NODE_V8_COVERAGE 指外层覆盖率目录，孙进程继承后会把临时镜像脚本覆盖率写进去污染汇总；
  // 嵌套 node --test 也必须用自己的覆盖率目录，不能共用父测试进程的。
  delete env.NODE_V8_COVERAGE;
  delete env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  delete env.OTEL_EXPORTER_OTLP_ENDPOINT;
  delete env.TRACEPARENT; // 2026-12-23：同 _offline.mjs，清宿主继承的父 span
  delete env.NPM_AUDIT_REGISTRY;
  delete env.GITLEAKS_BIN;
  // 视觉模型配置也要清掉（2026-12-23）：开发机/harness 里常设 VISION_API_URL / VISION_MODEL，
  // 不清就会被 vision-review 之类脚本当成"配了模型"，离线测试既跑不到"没有视觉模型"那条分支，
  // 还可能真的往外发请求。要测有模型的路径由调用方 envExtra 显式给（spread 在后面，仍可覆盖）。
  stripVisionEnv(env);
  return {
    ...env,
    SORFTIME_OFFLINE: '1',
    SORFTIME_LOCAL_DISABLED: '1',
    SORFTIME_WEB_DISABLED: '1',
    SORFTIME_FX: 'off',
    SORFTIME_CLOUD_FALLBACK: 'off',
    SORFTIME_APPROVE_CREDITS: '1',
    SORFTIME_WORD_BANK: 'off',
    SORFTIME_RAW_LOG: join(dir, 'demo_raw.jsonl'),
    SORFTIME_CALL_LEDGER: join(dir, 'call-ledger.jsonl'),
    SORFTIME_CLI_LEDGER: join(dir, 'cli-ledger.jsonl'),
    SORFTIME_LOCAL_LEDGER: join(dir, 'local-ledger.jsonl'),
    SORFTIME_LOCAL_CACHE_DIR: join(dir, 'local-cache'),
    SORFTIME_TRACE_DIR: join(dir, 'traces'),
    SORFTIME_STATE_DIR: join(dir, 'state'),
    SORFTIME_SELLER_LEDGER: join(dir, 'seller-lens-ledger.jsonl'),
    ...extra,
  };
}

/**
 * 起一个 node 子进程跑脚本（默认用离线环境，cwd 用新的空临时目录）。
 * @param {string} script 绝对路径
 * @param {string[]} [args]
 * @param {{cwd?: string, env?: Record<string, string | undefined>, envExtra?: Record<string, string | undefined>, timeout?: number}} [opts]
 */
export function runNode(script, args = [], opts = {}) {
  const cwd = opts.cwd ?? tempDir('f009-cwd-');
  const env = opts.env ?? offlineCliEnv(opts.envExtra ?? {});
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: opts.timeout ?? 90000,
    maxBuffer: 32 * 1024 * 1024,
  });
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  return {status: res.status, stdout, stderr, out: `${stdout}${stderr}`, error: res.error};
}

/**
 * 在临时目录里复制仓库文件，得到与原目录结构一致的镜像。
 * @param {string} tmp 临时根目录
 * @param {string[]} rels 仓库相对路径（用 / 分隔）
 */
export function mirrorFiles(tmp, rels) {
  for (const rel of rels) {
    const dest = join(tmp, ...rel.split('/'));
    mkdirSync(dirname(dest), {recursive: true});
    copyFileSync(repoPath(...rel.split('/')), dest);
  }
  return tmp;
}

/**
 * 在临时镜像里建一个指向仓库目录的 junction（Windows 用 junction 不需要管理员权限）。
 * @param {string} tmp 临时镜像根
 * @param {string} rel 镜像内的相对路径（用 / 分隔）
 * @param {string} [targetRel] 指向的仓库相对目录，默认同 rel
 */
export function linkRepoDir(tmp, rel, targetRel = rel) {
  const link = join(tmp, ...rel.split('/'));
  mkdirSync(dirname(link), {recursive: true});
  const target = repoPath(...targetRel.split('/'));
  if (!existsSync(link)) symlinkSync(target, link, 'junction');
  return link;
}

/**
 * 造一份隔离的仓库镜像给 audit CLI 脚本跑：
 *   · selection-engine/audit/*.mjs 整个目录复制成真实文件（入口脚本的 import.meta.url 落在 tmp，默认 out/docs 也写 tmp）；
 *   · 其余 selection-engine/* 子目录、scripts、node_modules 用 junction 借仓库只读依赖；
 *   · out/、docs/、demo_raw/ 是新的空目录（脚本写产物只落在 tmp；docs 不 junction，避免写回仓库文档）。
 * @param {string} [prefix]
 */
export function makeSelectionMirror(prefix = 'f009-mirror-') {
  const tmp = tempDir(prefix);
  const sel = join(tmp, 'selection-engine');
  mkdirSync(join(sel, 'audit'), {recursive: true});
  mkdirSync(join(tmp, 'out'), {recursive: true});
  mkdirSync(join(tmp, 'docs'), {recursive: true});
  mkdirSync(join(tmp, 'demo_raw'), {recursive: true});
  for (const name of readdirSync(repoPath('selection-engine', 'audit'))) {
    const src = repoPath('selection-engine', 'audit', name);
    if (statSync(src).isFile() && name.endsWith('.mjs')) copyFileSync(src, join(sel, 'audit', name));
  }
  for (const name of readdirSync(repoPath('selection-engine'))) {
    if (name === 'audit' || name === 'tests') continue;
    const src = repoPath('selection-engine', name);
    if (name === 'platforms') {
      // platforms/core 复制成真实文件：mcp.mjs 的 repoRoot 按自身 import.meta.url 算，
      // 用 junction 借过去会解析回仓库根，tool-usage 就会把 docs/接口总表.md 写回仓库。
      const dst = join(sel, 'platforms');
      mkdirSync(dst, {recursive: true});
      for (const sub of readdirSync(src)) {
        const subSrc = join(src, sub);
        if (sub === 'core' && statSync(subSrc).isDirectory()) cpSync(subSrc, join(dst, sub), {recursive: true});
        else if (statSync(subSrc).isDirectory()) linkRepoDir(tmp, `selection-engine/platforms/${sub}`);
        else copyFileSync(subSrc, join(dst, sub));
      }
      continue;
    }
    if (statSync(src).isDirectory()) linkRepoDir(tmp, `selection-engine/${name}`);
  }
  for (const rel of ['scripts', 'node_modules']) {
    if (existsSync(repoPath(rel))) linkRepoDir(tmp, rel);
  }
  for (const name of ['package.json', 'workflows.json', 'eslint.security.config.mjs']) {
    if (existsSync(repoPath(name))) copyFileSync(repoPath(name), join(tmp, name));
  }
  // tool-usage 读 docs/mcp-tools-snapshot.json（只读快照）；接口总表.md 是它重新生成的产物，不复制。
  const snapshot = repoPath('docs', 'mcp-tools-snapshot.json');
  if (existsSync(snapshot)) copyFileSync(snapshot, join(tmp, 'docs', 'mcp-tools-snapshot.json'));
  return tmp;
}

/** 把对象写成 JSON 文件（自动建目录） */
export function writeJson(file, value) {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`, 'utf8');
  return file;
}

/** 写文本文件（自动建目录） */
export function writeText(file, text) {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text, 'utf8');
  return file;
}
