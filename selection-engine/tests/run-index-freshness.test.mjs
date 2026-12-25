// run-index-freshness.test.mjs — 最新蓝海轮次必须已登记进 runs/current.json（gate delivery 步检查）的离线测试
// 临时目录里构造小仓库：最新一轮产物出现在 current 索引某个 manifest 的 artifacts/evidence/outputs 里才算登记。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tempDir} from './_tmpdir.mjs';
import {latestBlueoceanIndexIssues} from '../audit/run-index-freshness.mjs';

function makeRepo({withCurrent = true, manifest = null} = {}) {
  const root = tempDir('sorftime-index-fresh-');
  const latest = join(root, 'out', 'blueocean', '2026-12-24-US-1798130091775');
  mkdirSync(latest, {recursive: true});
  writeFileSync(join(latest, 'blueocean.json'), '{}');
  writeFileSync(join(latest, 'blueocean.md'), '# x');
  if (withCurrent) {
    mkdirSync(join(root, 'runs', '2026-12-24-run'), {recursive: true});
    writeFileSync(join(root, 'runs', '2026-12-24-run', 'manifest.json'), JSON.stringify(manifest ?? {}));
    writeFileSync(
      join(root, 'runs', 'current.json'),
      JSON.stringify({
        schema: 'sorftime.current-runs/v1',
        generatedAt: '2026-12-25T00:00:00.000Z',
        topics: {
          'us-blueocean-2026-12-24': {
            runId: '2026-12-24-run',
            manifestPath: 'runs/2026-12-24-run/manifest.json',
            manifestSha256: 'x',
          },
        },
      }),
    );
  }
  return {root, latest, tag: '2026-12-24-US-1798130091775'};
}

test('最新轮已登记：current 索引的 manifest artifacts 指向该轮报告 → 无问题', () => {
  const {root, latest} = makeRepo({
    manifest: {
      artifacts: [{id: 'md', path: 'out/blueocean/2026-12-24-US-1798130091775/blueocean.md'}],
    },
  });
  assert.deepEqual(latestBlueoceanIndexIssues(root, latest), []);
});

test('最新轮已登记：只出现在 outputs / evidence（相对路径或反斜杠）也算', () => {
  const out = makeRepo({manifest: {outputs: [{id: 'dir', path: 'out/blueocean/2026-12-24-US-1798130091775'}]}});
  assert.deepEqual(latestBlueoceanIndexIssues(out.root, out.latest), []);
  const ev = makeRepo({
    manifest: {evidence: [{id: 'j', path: 'out\\blueocean\\2026-12-24-US-1798130091775\\blueocean.json'}]},
  });
  assert.deepEqual(latestBlueoceanIndexIssues(ev.root, ev.latest), []);
});

test('最新轮没登记：索引只指向旧轮（12-17）→ 报未登记，并提示补 spec 的命令', () => {
  const {root, latest, tag} = makeRepo({
    manifest: {artifacts: [{id: 'md', path: 'out/blueocean/2026-12-17-US-2026-12-18-r1/blueocean.md'}]},
  });
  const issues = latestBlueoceanIndexIssues(root, latest);
  assert.equal(issues.length, 1);
  assert.match(issues[0], new RegExp(tag));
  assert.match(issues[0], /未登记进 runs\/current\.json/);
  assert.match(issues[0], /run-bundle\.mjs build/);
});

test('前缀不能误命中：同前缀的另一轮（-2 后缀）不算把最新轮登记了', () => {
  const {root, latest, tag} = makeRepo({
    manifest: {artifacts: [{id: 'md', path: 'out/blueocean/2026-12-24-US-1798130091775-2/blueocean.md'}]},
  });
  const issues = latestBlueoceanIndexIssues(root, latest);
  assert.equal(issues.length, 1, JSON.stringify(issues));
  assert.match(issues[0], new RegExp(tag));
});

test('缺 runs/current.json 或索引不是合法 JSON → 报问题而不是放行', () => {
  const a = makeRepo({withCurrent: false});
  assert.match(latestBlueoceanIndexIssues(a.root, a.latest)[0], /缺 runs\/current\.json/);
  const b = makeRepo();
  writeFileSync(join(b.root, 'runs', 'current.json'), '{bad json');
  assert.match(latestBlueoceanIndexIssues(b.root, b.latest)[0], /不是合法 JSON/);
});

test('没有最新轮（null）或目录不在仓库内：前者跳过，后者报问题', () => {
  const {root} = makeRepo();
  assert.deepEqual(latestBlueoceanIndexIssues(root, null), []);
  assert.match(
    latestBlueoceanIndexIssues(root, join(tempDir('sorftime-outside-'), 'out', 'blueocean', 'x'))[0],
    /不在仓库内/,
  );
});
