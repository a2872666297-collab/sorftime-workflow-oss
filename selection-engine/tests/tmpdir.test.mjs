// tmpdir.test.mjs — 测试专用的临时目录：跑成功即清、跑失败留着。
// 起的是真的 node 子进程（验证"进程退出时"的行为只能这么测；起的是 node 本身，不是 sorftime-cli），全程离线、不发请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const helperUrl = pathToFileURL(fileURLToPath(new URL('./_tmpdir.mjs', import.meta.url))).href;

/** 起一个子进程：建一个 tempDir、往里写一个文件、把路径打出来，再按 code 退出 */
function run(code) {
  const script = [
    `import {tempDir} from ${JSON.stringify(helperUrl)};`,
    `import {writeFileSync} from 'node:fs';`,
    `import {join} from 'node:path';`,
    `const d = tempDir('sorftime-tt-');`,
    `writeFileSync(join(d, 'x.txt'), 'x');`,
    `console.log(d);`,
    `process.exit(${code});`,
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8'});
  assert.equal(r.status, code, `子进程应按 ${code} 退出；stderr: ${r.stderr}`);
  const dir = r.stdout.trim().split(/\r?\n/).at(-1);
  assert.match(dir, /sorftime-tt-/, `子进程应打印出临时目录路径，收到：${r.stdout}`);
  return dir;
}

test('tempDir：进程以 0 退出时目录被删掉；以非 0 退出时留着（方便查失败的测试）', () => {
  const ok = run(0);
  assert.equal(existsSync(ok), false, '跑成功的：退出时目录已经清掉');

  const failed = run(1);
  assert.equal(existsSync(join(failed, 'x.txt')), true, '跑失败的：目录和里面的文件都留着');
  // 这条测试自己留下的那一个，自己收拾
  rmSync(failed, {recursive: true, force: true});
});
