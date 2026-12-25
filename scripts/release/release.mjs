// @ts-check
// scripts/release/release.mjs — 发版草稿的版本校验与本地工件生成。
//
// 只做草稿发布前的事实检查：tag 必须和 package.json 版本一致、CHANGELOG 要有同版本段落、
// [未发布] 必须清空、工作区不能有未提交的已跟踪改动。--build 会生成源码 zip、
// SHA256SUMS、CycloneDX SBOM、release-notes.md 和 manifest.json；不创建 tag、不发布。
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

import {isMainModule} from '../../selection-engine/platforms/core/is-main.mjs';
import {printHelpIfRequested} from '../../selection-engine/platforms/core/entry-runner.mjs';

const TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** @param {string} tag */
export function versionFromTag(tag) {
  const m = TAG_RE.exec(tag);
  if (!m) throw new Error(`tag 必须是 vX.Y.Z（可带预发布后缀），收到：${tag}`);
  return m[1];
}

/**
 * 取 CHANGELOG 中某个版本的完整段落（含标题）。
 * @param {string} changelog
 * @param {string} version
 */
export function changelogSection(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^## \\[${escaped}\\](?:\\s.*)?$`, 'm').exec(changelog);
  if (!m) return null;
  const start = m.index;
  const rest = changelog.slice(start + m[0].length);
  const next = rest.search(/\n## \[/);
  const end = next === -1 ? changelog.length : start + m[0].length + next;
  return changelog.slice(start, end).trimEnd();
}

/** @param {string} section */
export function hasUnreleasedContent(section) {
  const body = section
    .replace(/^## \[未发布\][^\n]*\n?/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  return body.length > 0;
}

/**
 * 只做文件级检查；不碰 git、不写文件。
 * @param {{root?:string, tag:string}} [opts]
 */
export function verifyReleaseReady(opts = /** @type {any} */ ({})) {
  const {root = process.cwd(), tag} = opts;
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  if (typeof version !== 'string') throw new Error('package.json 缺少 version');
  const tagVersion = versionFromTag(tag);
  if (tagVersion !== version) {
    throw new Error(`tag ${tag} 的版本 ${tagVersion} 和 package.json 的 ${version} 不一致`);
  }
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const notes = changelogSection(changelog, version);
  if (!notes) throw new Error(`CHANGELOG.md 里没有 [${version}] 的发布段落`);
  const pending = changelogSection(changelog, '未发布');
  if (pending && hasUnreleasedContent(pending)) {
    throw new Error('CHANGELOG 的 [未发布] 还有内容；先升版本并把未发布内容移到新版本段落，再发版');
  }
  return {tag, version, notes};
}

/**
 * @param {string} root
 * @param {string[]} args
 */
function git(root, args) {
  const res = spawnSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024});
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} 失败：${String(res.stderr ?? '')
        .trim()
        .slice(-500)}`,
    );
  }
  return String(res.stdout ?? '').trim();
}

/**
 * 确认 tag 指向当前 HEAD；strict 时不允许 HEAD 比 tag 新。
 * @param {string} root
 * @param {string} tag
 */
export function assertTagAtHead(root, tag) {
  const head = git(root, ['rev-parse', 'HEAD']);
  let tagCommit;
  try {
    tagCommit = git(root, ['rev-parse', `${tag}^{commit}`]);
  } catch {
    throw new Error(`本地找不到 tag ${tag}；先打 tag 并推到远端，或本地用 --tag 验证`);
  }
  if (tagCommit !== head) {
    throw new Error(`tag ${tag} 指向 ${tagCommit}，不是当前 HEAD ${head}；发版必须从 tag 的内容构建`);
  }
  return head;
}

/** @param {string} root */
function ensureCleanTrackedWorktree(root) {
  const dirty = git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty) throw new Error(`工作区有未提交的已跟踪改动：\n${dirty}\n先提交，再构建发布工件`);
}

/** @param {string} root @param {string} tag @param {string} outFile @param {string} version */
function gitArchive(root, tag, outFile, version) {
  const res = spawnSync(
    'git',
    ['archive', '--format=zip', `--prefix=sorftime-workflow-${version}/`, `--output=${outFile}`, tag],
    {cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024},
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `git archive 失败：${String(res.stderr ?? '')
        .trim()
        .slice(-500)}`,
    );
  }
  if (!existsSync(outFile)) throw new Error(`git archive 没生成 ${outFile}`);
}

/** @param {string} file */
export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** @param {string} root @returns {string} */
export function generateSbom(root) {
  const args = ['sbom', '--sbom-format=cyclonedx', '--sbom-type=application'];
  // Windows 上直接 spawn npm.cmd 需要 shell，Node 25 会提示 DEP0190。
  // 标准 Node 安装旁边有 npm-cli.js 时用 node 直接跑它；Linux/其他环境走 PATH 里的 npm。
  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const useNpmCli = existsSync(npmCli);
  const command = useNpmCli ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const spawnArgs = useNpmCli ? [npmCli, ...args] : args;
  const res = spawnSync(command, spawnArgs, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: !useNpmCli && process.platform === 'win32',
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `npm sbom 失败（exit=${res.status}）：${String(res.stderr ?? '')
        .trim()
        .slice(-500)}`,
    );
  }
  const raw = String(res.stdout ?? '').trimEnd();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('npm sbom 的输出不是 JSON；把 npm 升级到支持 sbom 的版本');
  }
  if (!parsed || parsed.bomFormat !== 'CycloneDX') throw new Error('npm sbom 没有返回 CycloneDX 格式');
  return `${raw}\n`;
}

/** @param {string} version */
export function defaultTag(version) {
  return `v${version}`;
}

/**
 * @param {{root?:string, tag:string, outRoot?:string, strictTag?:boolean, sbomRunner?:typeof generateSbom, now?:Date}} opts
 */
export function buildRelease({
  root = process.cwd(),
  tag,
  outRoot = join(root, 'out', 'release'),
  strictTag = true,
  sbomRunner = generateSbom,
  now = new Date(),
}) {
  const info = verifyReleaseReady({root, tag});
  const head = git(root, ['rev-parse', 'HEAD']);
  let tagCommit;
  try {
    tagCommit = git(root, ['rev-parse', `${tag}^{commit}`]);
  } catch {
    throw new Error(`本地找不到 tag ${tag}；先打 tag，或只在 CI 的 tag checkout 里跑构建`);
  }
  if (strictTag && tagCommit !== head) {
    throw new Error(`tag ${tag} 指向 ${tagCommit}，不是当前 HEAD ${head}；发版必须从 tag 的内容构建`);
  }
  ensureCleanTrackedWorktree(root);

  const outDir = resolve(outRoot, tag);
  rmSync(outDir, {recursive: true, force: true});
  mkdirSync(outDir, {recursive: true});

  const archiveName = `sorftime-workflow-${info.version}.zip`;
  const archivePath = join(outDir, archiveName);
  gitArchive(root, tag, archivePath, info.version);
  const archiveSha256 = sha256File(archivePath);

  writeFileSync(join(outDir, 'sbom.cdx.json'), sbomRunner(root));
  writeFileSync(join(outDir, 'release-notes.md'), `${info.notes}\n`);
  const sums = [archiveName, 'sbom.cdx.json', 'release-notes.md']
    .map((name) => `${sha256File(join(outDir, name))}  ${name}`)
    .join('\n');
  writeFileSync(join(outDir, 'SHA256SUMS'), `${sums}\n`);

  const manifest = {
    name: 'sorftime-workflow',
    version: info.version,
    tag: info.tag,
    commit: head,
    generatedAt: now.toISOString(),
    archive: archiveName,
    archiveSha256,
    sbom: 'sbom.cdx.json',
    notes: 'release-notes.md',
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return {
    ...info,
    outDir,
    archive: archiveName,
    archiveSha256,
    files: [archiveName, 'sbom.cdx.json', 'release-notes.md', 'SHA256SUMS', 'manifest.json'],
  };
}

const HELP = `发版校验与工件生成（只生成草稿用的本地文件，不创建 tag、不发布）
  node scripts/release/release.mjs [--tag=v1.2.3] [--strict-tag]   # 校验版本 / CHANGELOG / tag
  node scripts/release/release.mjs --tag=v1.2.3 --strict-tag --build [--out=out/release]

校验：tag 必须形如 vX.Y.Z、和 package.json version 一致；CHANGELOG 要有同版本段落；
      [未发布] 必须清空；--strict-tag 时 tag 必须指向当前 HEAD。
构建：out/release/<tag>/ 下生成源码 zip（git archive，只含已跟踪文件）、SHA256SUMS、
      CycloneDX SBOM、release-notes.md、manifest.json。构建前要求已跟踪工作区干净。
正式流程见 README 的“发版（草稿 Release）”一节；CI 的 release workflow 只建草稿。`;

/** @param {string[]} argv @param {string} name */
function flagValue(argv, name) {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/** @param {string[]} argv */
export function main(argv = process.argv.slice(2)) {
  if (printHelpIfRequested(argv, HELP)) return 0;
  for (const arg of argv) {
    if (!arg.startsWith('--tag=') && !arg.startsWith('--out=') && arg !== '--build' && arg !== '--strict-tag') {
      throw new Error(`不认识的参数：${arg}`);
    }
  }
  const root = process.cwd();
  let tag = flagValue(argv, 'tag');
  if (!tag) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    tag = defaultTag(pkg.version);
  }
  const strict = argv.includes('--strict-tag');
  if (argv.includes('--build')) {
    const outRoot = flagValue(argv, 'out') ?? join(root, 'out', 'release');
    const res = buildRelease({root, tag, outRoot, strictTag: strict});
    console.log(`发布工件已生成：${res.outDir}`);
    console.log(`  源码包 ${res.archive}（sha256 ${res.archiveSha256}）`);
    console.log('  另见 SHA256SUMS、sbom.cdx.json、release-notes.md、manifest.json');
    return 0;
  }
  const info = verifyReleaseReady({root, tag});
  if (strict) assertTagAtHead(root, tag);
  console.log(`发布校验通过：${info.tag}（package.json ${info.version}；CHANGELOG 段落存在，[未发布] 已清空）`);
  return 0;
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`发布检查/构建失败：${String(e instanceof Error ? e.message : e)}`);
    process.exitCode = 1;
  }
}
