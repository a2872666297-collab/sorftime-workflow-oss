// run-bundle.test.mjs — 运行记录（manifest / current 索引）的离线测试。
// 不碰真实 out/、不依赖网络或 git：临时目录里构造一个小仓库，验证哈希、唯一当前版、篡改能被抓住。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {
  CURRENT_RUNS_SCHEMA,
  RUN_MANIFEST_SCHEMA,
  RUN_SPEC_SCHEMA,
  buildRunManifest,
  digestRunPath,
  normalizeRunPath,
  verifyRepositoryRuns,
  writeRunBundle,
} from '../audit/run-bundle.mjs';

const NOW = new Date('2026-12-16T12:00:00.000Z');
const CODE = {vcs: 'git', commit: 'a'.repeat(40), branch: 'test', dirty: false};

function makeRepo() {
  const root = tempDir('sorftime-runbundle-');
  mkdirSync(join(root, 'docs'), {recursive: true});
  mkdirSync(join(root, 'out', 'evidence'), {recursive: true});
  writeFileSync(join(root, 'package.json'), JSON.stringify({version: '0.0.0-test'}));
  writeFileSync(join(root, 'docs', 'report.md'), '# 报告\n\n结论先行。\n');
  writeFileSync(join(root, 'out', 'round1.json'), JSON.stringify({calls: 10, credits: 20}));
  writeFileSync(join(root, 'out', 'round2.json'), JSON.stringify({calls: 5, credits: 7}));
  writeFileSync(join(root, 'out', 'evidence', 'a.txt'), 'evidence-a\n');
  writeFileSync(join(root, 'out', 'evidence', 'b.txt'), 'evidence-b\n');
  const spec = {
    schema: RUN_SPEC_SCHEMA,
    runId: '2026-12-16-demo-run',
    topicId: 'demo-topic',
    title: '演示运行',
    dataAsOf: '2026-12-16',
    lifecycle: 'current',
    summary: ['结论第一句。'],
    decision: {
      status: 'review',
      purchaseReady: false,
      summary: '证据还不够，先别下单。',
      nextStep: '补实物照片和包装重量。',
    },
    artifacts: [{id: 'report', role: 'decision-report', title: '报告', path: 'docs/report.md'}],
    evidence: [
      {id: 'round1', role: 'api-result', title: '第一轮原始结果', path: 'out/round1.json'},
      {id: 'round2', role: 'api-result', title: '第二轮原始结果', path: 'out/round2.json'},
      {id: 'bundle', role: 'evidence-dir', title: '证据目录', path: 'out/evidence'},
    ],
    cost: {
      calls: 15,
      credits: 27,
      scope: '两轮演示',
      sources: [
        {round: 'r1', path: 'out/round1.json', calls: 10, credits: 20},
        {round: 'r2', path: 'out/round2.json', calls: 5, credits: 7},
      ],
    },
    gates: [{id: 'purchase-ready', label: '是否可直接下单', status: 'fail', detail: '多子体销量归因未完成'}],
    verification: {
      checks: [{id: 'unit', label: '单测', status: 'pass', command: 'node --test', detail: '示例'}],
    },
    limitations: ['这是测试夹具，不是业务建议。'],
  };
  return {root, spec};
}

test('run manifest：构建后哈希、成本来源、README 与 current 索引互相对得上', () => {
  const {root, spec} = makeRepo();
  const res = writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  const manifest = res.manifest;
  assert.equal(manifest.schema, RUN_MANIFEST_SCHEMA);
  assert.equal(manifest.lifecycle, 'current');
  assert.equal(manifest.generatedAt, NOW.toISOString());
  const report = manifest.artifacts.find((x) => x.id === 'report');
  assert.equal(report.sha256, digestRunPath(root, 'docs/report.md').sha256);
  const bundle = manifest.evidence.find((x) => x.id === 'bundle');
  assert.equal(bundle.kind, 'directory');
  assert.equal(bundle.files, 2);
  assert.equal(manifest.cost.calls, 15);
  assert.equal(manifest.cost.credits, 27);
  assert.equal(manifest.cost.sources[0].sha256.length, 64);
  assert.equal(manifest.provenance.code.commit, CODE.commit);
  assert.equal(manifest.provenance.runtime.packageVersion, '0.0.0-test');
  const readme = readFileSync(res.readmePath, 'utf8');
  assert.match(readme, /演示运行/);
  assert.match(readme, /\[报告\]\(\.\.\/\.\.\/docs\/report\.md\)/);
  assert.match(readme, /不要手改/);

  const index = JSON.parse(readFileSync(join(root, 'runs', 'current.json'), 'utf8'));
  assert.equal(index.schema, CURRENT_RUNS_SCHEMA);
  assert.equal(index.topics['demo-topic'].runId, spec.runId);
  assert.equal(index.topics['demo-topic'].manifestPath, 'runs/2026-12-16-demo-run/manifest.json');
  assert.equal(index.topics['demo-topic'].purchaseReady, false);
  assert.equal(index.topics['demo-topic'].manifestSha256.length, 64);

  const verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, true, verdict.errors.join('\n'));
  assert.equal(verdict.runs.length, 1);
});

test('run manifest：产物被改一个字，verify 必须抓住 sha256 不一致', () => {
  const {root, spec} = makeRepo();
  writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  writeFileSync(join(root, 'docs', 'report.md'), '# 报告\n\n结论被偷改了。\n');
  const verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.errors.some((e) => /report/.test(e) && /sha256/.test(e)),
    verdict.errors.join('\n'),
  );
});

test('run manifest：目录证据里多塞/改一个文件也会被发现', () => {
  const {root, spec} = makeRepo();
  writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  writeFileSync(join(root, 'out', 'evidence', 'extra.txt'), 'unexpected\n');
  const verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.errors.some((e) => /bundle/.test(e) && /文件数|sha256/.test(e)),
    verdict.errors.join('\n'),
  );
});

test('current 索引：manifest 或索引哈希对不上、孤立的 current 都必须失败', () => {
  const {root, spec} = makeRepo();
  const res = writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  const indexFile = join(root, 'runs', 'current.json');
  const index = JSON.parse(readFileSync(indexFile, 'utf8'));
  index.topics['demo-topic'].manifestSha256 = '0'.repeat(64);
  writeFileSync(indexFile, JSON.stringify(index));
  let verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.errors.some((e) => /sha256 不一致/.test(e)),
    verdict.errors.join('\n'),
  );

  // 恢复索引，再偷改 manifest 正文：索引里存的哈希应不匹配
  writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  const raw = JSON.parse(readFileSync(res.manifestPath, 'utf8'));
  raw.title = '被改过的标题';
  writeFileSync(res.manifestPath, JSON.stringify(raw, null, 2));
  verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.errors.some((e) => /sha256 不一致/.test(e)),
    verdict.errors.join('\n'),
  );
});

test('同一主题两个 current：写入直接拒绝，不许悄悄让后一个覆盖前一个', () => {
  const {root, spec} = makeRepo();
  writeRunBundle(root, spec, {now: NOW, codeProvenance: CODE});
  assert.throws(
    () =>
      writeRunBundle(
        root,
        {...spec, runId: '2026-12-16-demo-run-b', title: '第二个当前版'},
        {now: NOW, codeProvenance: CODE},
      ),
    /同一个主题有两个 current/,
  );
});

test('run spec：只收仓库内路径，成本总数必须等于来源之和', () => {
  const {root, spec} = makeRepo();
  assert.throws(() => normalizeRunPath(root, '../outside.txt'), /跑出了仓库/);
  assert.throws(
    () => normalizeRunPath(root, process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd'),
    /绝对路径/,
  );
  assert.throws(
    () => buildRunManifest(root, {...spec, cost: {...spec.cost, credits: 999}}, {now: NOW, codeProvenance: CODE}),
    /不一致/,
  );
  assert.throws(
    () =>
      buildRunManifest(
        root,
        {...spec, decision: {...spec.decision, purchaseReady: true}},
        {
          now: NOW,
          codeProvenance: CODE,
        },
      ),
    /purchaseReady=true/,
  );
});

test('过程/归档输出：登记到 manifest.outputs，缺文件报错，内容变化只提示不锁哈希', () => {
  const {root, spec} = makeRepo();
  mkdirSync(join(root, 'out', 'archive', 'round1'), {recursive: true});
  writeFileSync(join(root, 'out', 'archive', 'round1', 'report.md'), '# 历史过程稿\n');
  writeFileSync(join(root, 'out', 'archive', 'note.md'), '# 单文件过程稿\n');
  const withArchive = {
    ...spec,
    archivedOutputs: [
      {id: 'archive-round', role: 'process-archive', title: '历史轮次目录', path: 'out/archive/round1'},
      {id: 'archive-note', role: 'process-archive', title: '单文件过程稿', path: 'out/archive/note.md'},
    ],
  };
  const res = writeRunBundle(root, withArchive, {now: NOW, codeProvenance: CODE});
  const outputs = res.manifest.outputs;
  assert.equal(outputs.length, 2);
  const dir = outputs.find((x) => x.id === 'archive-round');
  assert.equal(dir.kind, 'directory');
  assert.equal(dir.files, 1);
  assert.equal(dir.sha256, digestRunPath(root, 'out/archive/round1').sha256);
  const note = outputs.find((x) => x.id === 'archive-note');
  assert.equal(note.kind, 'file');
  assert.equal(note.sha256, digestRunPath(root, 'out/archive/note.md').sha256);
  const readme = readFileSync(res.readmePath, 'utf8');
  assert.match(readme, /过程与归档输出/);
  assert.match(readme, /不锁内容哈希/);
  let verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, true, verdict.errors.join('\n'));

  // 过程输出内容变化（如活文件追加）不是失败，但要给出提示
  writeFileSync(join(root, 'out', 'archive', 'note.md'), '# 单文件过程稿（追加）\n');
  writeFileSync(join(root, 'out', 'archive', 'round1', 'later.md'), '# 后续新文件\n');
  verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, true, verdict.errors.join('\n'));
  assert.ok(
    verdict.warnings.some((w) => /outputs archive-note/.test(w)),
    verdict.warnings.join('\n'),
  );

  // 登记过的路径被删掉必须失败，不能空转通过
  rmSync(join(root, 'out', 'archive', 'note.md'));
  rmSync(join(root, 'out', 'archive', 'round1'), {recursive: true, force: true});
  verdict = verifyRepositoryRuns(root, {checkGit: false});
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.errors.some((e) => /outputs archive-note/.test(e)),
    verdict.errors.join('\n'),
  );
  assert.ok(
    verdict.errors.some((e) => /outputs archive-round/.test(e)),
    verdict.errors.join('\n'),
  );
});

test('过程/归档输出：登记不存在的路径直接拒绝，不能与 artifacts/evidence 撞 id', () => {
  const {root, spec} = makeRepo();
  assert.throws(
    () =>
      buildRunManifest(
        root,
        {...spec, archivedOutputs: [{id: 'ghost', role: 'process-archive', path: 'out/not-there.md'}]},
        {now: NOW, codeProvenance: CODE},
      ),
    /文件不存在/,
  );
  assert.throws(
    () =>
      buildRunManifest(
        root,
        {...spec, archivedOutputs: [{id: 'report', role: 'process-archive', path: 'out/round1.json'}]},
        {now: NOW, codeProvenance: CODE},
      ),
    /id 不能重复/,
  );
});
