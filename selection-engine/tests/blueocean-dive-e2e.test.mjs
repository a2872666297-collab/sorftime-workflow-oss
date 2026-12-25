// tests/blueocean-dive-e2e.test.mjs — 蓝海 --dive=N 自动算账的行为级端到端（离线，0 积分）
//
// 在临时复制的仓库里跑真实 programs/blueocean-dive.mjs，只把它 spawn 的
// selection-engine/programs/run.mjs 换成假脚本（记录参数、直接退出 0，不发任何请求）。
// 验证 2026-12-17 评审延期项：
//   · 代表子体档案缺失时不回退读父体/榜单 ASIN 的旧档案（哪怕父体旧档案更新更晚、看起来有结果）；
//   · 汇总表在 ASIN 列标注（代表子体 X）；单规格候选照旧不标注；
//   · 调 dive 的 --id 用代表子体 ASIN。
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const SOURCE_ROOT = fileURLToPath(new URL('..', import.meta.url));

const FAKE_RUN = `import {appendFileSync} from 'node:fs';
import {join} from 'node:path';
appendFileSync(join(process.cwd(), 'fake-run-calls.jsonl'), \`\${JSON.stringify({args: process.argv.slice(2)})}\\n\`);
process.exit(0);
`;

function makeWorkspace() {
  const temp = mkdtempSync(join(tmpdir(), 'sorftime-blueocean-dive-e2e-'));
  const copy = join(temp, 'selection-engine');
  cpSync(SOURCE_ROOT, copy, {recursive: true});
  // 假 run.mjs：只记录被怎么调起来，不发任何网络请求、直接退出 0
  writeFileSync(join(copy, 'programs', 'run.mjs'), FAKE_RUN, 'utf8');
  return {temp};
}

function writePicks(temp, picks, runId = '2026-12-17-US-dive-e2e') {
  const dir = join(temp, 'out', 'blueocean', runId);
  mkdirSync(dir, {recursive: true});
  const file = join(dir, 'blueocean.json');
  writeFileSync(file, JSON.stringify({picks}, null, 1), 'utf8');
  return {dir, file};
}

// 日期只是目录名：blueocean-dive.mjs 的 latestDiveFile() 扫 out/dive 下所有日期目录、按 mtime 挑最新，不依赖“今天”。
function writeDiveFile(temp, asin, body, day = '2026-12-17') {
  const dir = join(temp, 'out', 'dive', day);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, `amazon-US-${asin}.md`), body, 'utf8');
}

function runDive(ws, picksFile, extraArgs = []) {
  const script = join(ws.temp, 'selection-engine', 'programs', 'blueocean-dive.mjs');
  const run = spawnSync(process.execPath, [script, `--picks=${picksFile}`, ...extraArgs], {
    cwd: ws.temp,
    encoding: 'utf8',
    timeout: 60000,
    env: {...process.env, SORFTIME_OFFLINE: '1'},
  });
  const callsPath = join(ws.temp, 'fake-run-calls.jsonl');
  const calls = existsSync(callsPath)
    ? readFileSync(callsPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  return {status: run.status, stdout: String(run.stdout ?? ''), stderr: String(run.stderr ?? ''), calls};
}

const multiPick = (title) => ({
  asin: 'B0PARENT0001',
  title,
  market: 'Probe Market',
  price: 29.99,
  patentKeyword: 'probe keyword',
  sales: 400,
  salesFrom: 'variation_sales_trend',
  salesChild: {asin: 'B0CHILD0002', property: 'Color:Blue', monthlySales: 400},
});

test('--dive=N 端到端：代表子体档案缺失时不回退读父体旧档案，汇总表标代表子体', () => {
  const ws = makeWorkspace();
  try {
    const {dir, file} = writePicks(ws.temp, [multiPick('多子体候选（代表子体档案缺失）')]);
    // 父体/榜单 ASIN 有一份看起来能用的旧档案，而且故意写得更晚（mtime 更新）：回退的话一定会被读到
    writeDiveFile(
      ws.temp,
      'B0PARENT0001',
      '# 父体旧档案\n判定：通过\n| 毛利 | 毛利 $9.99（33.3%） |\n| 履约费 | 履约费 $4.00 占 13.3% |\n',
      '2099-01-01',
    );
    const run = runDive(ws, file);
    assert.equal(run.status, 0, `子进程失败 status=${run.status}\n${run.stdout}\n${run.stderr}`);
    assert.equal(run.calls.length, 1, '应只调一次假 run.mjs');
    assert.deepEqual(
      run.calls[0].args,
      ['single-listing-deep-dive', '--id=B0CHILD0002', '--keyword=probe keyword'],
      '调 dive 必须用代表子体 ASIN，不是父体/榜单 ASIN',
    );
    const md = readFileSync(join(dir, 'blueocean-dive.md'), 'utf8');
    const row = md.split('\n').find((line) => line.startsWith('| B0PARENT0001'));
    assert.ok(row, `汇总表缺少该候选行：\n${md}`);
    assert.match(row, /B0PARENT0001（代表子体 B0CHILD0002）/, '汇总表 ASIN 列要标代表子体');
    assert.match(row, /\| 没有档案 \|/, '代表子体档案缺失就照实判“没有档案”');
    assert.doesNotMatch(md, /\$9\.99|33\.3%|13\.3%/, '不能把父体旧档案里的毛利/履约/判定挂到这一行');
    assert.doesNotMatch(row, /\| 通过 \|/, '不能回退读到父体旧档案的判定');
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});

test('--dive=N 端到端：代表子体档案存在时读子体档案；单规格候选照旧读自己 ASIN 的档案、不标代表子体', () => {
  const ws = makeWorkspace();
  try {
    const single = {
      asin: 'B0SINGLE0001',
      title: '单规格候选',
      market: 'Probe Market',
      price: 19.99,
      patentKeyword: 'single keyword',
      sales: 150,
    };
    const {dir, file} = writePicks(ws.temp, [multiPick('多子体候选（代表子体档案存在）'), single]);
    writeDiveFile(
      ws.temp,
      'B0CHILD0002',
      '# 代表子体档案\n判定：通过\n| 毛利 | 毛利 $3.21（28.4%） |\n| 履约费 | 履约费 $4.56 占 15.2% |\n',
    );
    writeDiveFile(
      ws.temp,
      'B0SINGLE0001',
      '# 单规格档案\n判定：待核\n| 毛利 | 毛利 $1.25（6.3%） |\n| 履约费 | 履约费 $2.00 占 10.0% |\n| 库存 | 待核 |\n',
    );
    // 父体旧档案故意更晚、数值不同：多子体这一行也不能读它
    writeDiveFile(
      ws.temp,
      'B0PARENT0001',
      '# 父体旧档案\n判定：不通过\n| 毛利 | 毛利 $9.99（33.3%） |\n| 履约费 | 履约费 $4.00 占 13.3% |\n',
      '2099-01-01',
    );
    const run = runDive(ws, file, ['--limit=5']);
    assert.equal(run.status, 0, `子进程失败 status=${run.status}\n${run.stdout}\n${run.stderr}`);
    assert.deepEqual(
      run.calls.map((x) => x.args[1]),
      ['--id=B0CHILD0002', '--id=B0SINGLE0001'],
      '多子体走代表子体 ASIN；单规格照旧走自己的 ASIN',
    );
    const md = readFileSync(join(dir, 'blueocean-dive.md'), 'utf8');
    const lines = md.split('\n');
    const multiRow = lines.find((line) => line.startsWith('| B0PARENT0001'));
    assert.ok(multiRow, `汇总表缺少多子体行：\n${md}`);
    assert.match(multiRow, /B0PARENT0001（代表子体 B0CHILD0002）/);
    assert.match(multiRow, /28\.4%（\$3\.21）/);
    assert.match(multiRow, /\| 15\.2% \|/);
    assert.match(multiRow, /\| 通过 \|/);
    assert.doesNotMatch(multiRow, /\$9\.99|33\.3%|不通过/, '多子体行读的是子体档案，不是父体旧档案');

    const singleRow = lines.find((line) => line.startsWith('| B0SINGLE0001'));
    assert.ok(singleRow, `汇总表缺少单规格行：\n${md}`);
    assert.doesNotMatch(singleRow, /代表子体/, '单规格候选没有代表子体，不标注');
    assert.match(singleRow, /6\.3%（\$1\.25）/);
    assert.match(singleRow, /\| 待核 \|/);
    assert.match(singleRow, /库存：待核/, '单规格候选照旧读自己 ASIN 的档案（含卡在哪）');
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});
