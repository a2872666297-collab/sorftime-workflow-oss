// release.test.mjs — 发版校验：tag/版本/CHANGELOG 对齐，[未发布] 有内容就拦；构建只生成本地草稿工件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  buildRelease,
  changelogSection,
  hasUnreleasedContent,
  sha256File,
  verifyReleaseReady,
  versionFromTag,
} from '../../scripts/release/release.mjs';

const CHANGELOG = `# 变更记录

## [未发布]

<!-- 暂无 -->

## [1.2.3] — 2026-12-16

### 新增

- fixture entry

## [1.2.2] — 2026-12-15

- old entry
`;

function writeReleaseFiles(root, changelog = CHANGELOG) {
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({name: 'fixture', version: '1.2.3'}, null, 2)}\n`);
  writeFileSync(join(root, 'CHANGELOG.md'), changelog);
  writeFileSync(join(root, 'hello.txt'), 'hello release\n');
}

function git(root, args) {
  const res = spawnSync('git', args, {cwd: root, encoding: 'utf8'});
  assert.equal(res.status, 0, `git ${args.join(' ')} 失败：${res.stderr}`);
  return String(res.stdout ?? '').trim();
}

test('发版校验：tag 与 package 版本一致，取出该版本说明；[未发布] 有内容或版本缺失就拦', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-release-check-'));
  try {
    writeReleaseFiles(root);
    const ok = verifyReleaseReady({root, tag: 'v1.2.3'});
    assert.equal(ok.version, '1.2.3');
    assert.match(ok.notes, /fixture entry/);
    assert.doesNotMatch(ok.notes, /old entry/);
    assert.throws(() => verifyReleaseReady({root, tag: 'v1.2.4'}), /不一致/);
    assert.throws(() => versionFromTag('1.2.3'), /vX\.Y\.Z/);
    const pending = changelogSection(CHANGELOG, '未发布');
    assert.ok(pending);
    assert.equal(hasUnreleasedContent(pending), false, '只有注释的未发布段算清空');

    writeFileSync(join(root, 'CHANGELOG.md'), CHANGELOG.replace('<!-- 暂无 -->', '- 还没发'));
    assert.throws(() => verifyReleaseReady({root, tag: 'v1.2.3'}), /未发布/);
    writeFileSync(join(root, 'CHANGELOG.md'), '# 变更记录\n\n## [未发布]\n');
    assert.throws(() => verifyReleaseReady({root, tag: 'v1.2.3'}), /没有 \[1\.2\.3\]/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('buildRelease 在临时 git 仓库生成 zip、校验和、SBOM、说明与 manifest；tag 不比 HEAD 新会被拦', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-release-build-'));
  const outRoot = mkdtempSync(join(tmpdir(), 'sf-release-out-'));
  try {
    writeReleaseFiles(root);
    git(root, ['init', '-q']);
    git(root, ['config', 'user.email', 'fixture@example.invalid']);
    git(root, ['config', 'user.name', 'fixture']);
    git(root, ['add', 'package.json', 'CHANGELOG.md', 'hello.txt']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']);
    git(root, ['tag', 'v1.2.3']);
    const head = git(root, ['rev-parse', 'HEAD']);
    const sbomText = `${JSON.stringify({bomFormat: 'CycloneDX', specVersion: '1.5', components: []}, null, 2)}\n`;
    const res = buildRelease({
      root,
      tag: 'v1.2.3',
      outRoot,
      sbomRunner: () => sbomText,
      now: new Date('2026-12-16T00:00:00Z'),
    });
    assert.equal(res.version, '1.2.3');
    for (const name of res.files) assert.ok(existsSync(join(res.outDir, name)), name);
    const manifest = JSON.parse(readFileSync(join(res.outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.tag, 'v1.2.3');
    assert.equal(manifest.commit, head);
    assert.equal(manifest.archiveSha256, sha256File(join(res.outDir, manifest.archive)));
    const archiveHead = readFileSync(join(res.outDir, manifest.archive)).subarray(0, 2).toString();
    assert.equal(archiveHead, 'PK');
    const sums = readFileSync(join(res.outDir, 'SHA256SUMS'), 'utf8');
    assert.match(sums, new RegExp(`${manifest.archiveSha256}  ${manifest.archive}`));
    assert.match(readFileSync(join(res.outDir, 'release-notes.md'), 'utf8'), /fixture entry/);
    assert.equal(readFileSync(join(res.outDir, 'sbom.cdx.json'), 'utf8'), sbomText);

    writeFileSync(join(root, 'later.txt'), 'one commit after the tag\n');
    git(root, ['add', 'later.txt']);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'after tag']);
    assert.throws(() => buildRelease({root, tag: 'v1.2.3', outRoot, sbomRunner: () => sbomText}), /不是当前 HEAD/);
  } finally {
    rmSync(root, {recursive: true, force: true});
    rmSync(outRoot, {recursive: true, force: true});
  }
});

test('release workflow 由 v* tag 触发，建草稿而非自动发布', () => {
  const wf = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(wf, /tags:\s*\['v\*'\]/);
  assert.match(wf, /contents:\s*write/);
  assert.match(wf, /gh release create[\s\S]*--draft/);
  assert.match(wf, /scripts\/release\/release\.mjs/);
  assert.match(wf, /npm test/);
});
