// CLI 客户端测试（离线）—— 用桩程序模拟 sorftime 的 stdout，不消耗额度
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

// 台账先指到临时目录再加载 cli.mjs（2026-12-03 修）：桩程序的假回包以前每次跑测试都写进真实 call-ledger.jsonl
// （runId boot_*、label unnamed 的 cli:ProductRequest / EchoParams / CoinQuery 各一条），调用台账是"某结论用没用某接口"的凭据，不能混进桩数据
offlineEnv();
const {domainFor, resolveCliEntry, cliAvailable, currentProfile, cliCall, cliBalance, DEFAULT_PROFILE} =
  await import('../platforms/core/cli.mjs');
const {startRun, stats} = await import('../platforms/core/budget.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const stub = join(here, 'fixtures', 'stub-cli.cjs');

// 把 CLI 入口指向桩程序（resolveCliEntry 在调用时读环境变量）
process.env.SORFTIME_CLI_ENTRY = stub;
// 这个文件测的就是 CLI 客户端：入口已经指到桩程序，所以显式放开"离线测试不许起 CLI"的闸（offlineEnv 默认关着）
delete process.env.SORFTIME_OFFLINE;

test('domain 表：各平台编号必须对（省略或传错会直接 401/404）', () => {
  assert.equal(domainFor('amazon', 'US'), 1);
  assert.equal(domainFor('amazon', 'DE'), 5);
  assert.equal(domainFor('walmart', 'US'), 21);
  assert.equal(domainFor('temu', 'US'), 701);
  assert.equal(domainFor('temu', 'EU'), 705);
  assert.equal(domainFor('ali1688', 'CN'), 601);
  assert.equal(domainFor('tiktok', 'US'), 301);
  assert.equal(domainFor('tiktok', 'GB'), 309);
  assert.equal(domainFor('tiktok', 'JP'), 312);
  assert.equal(domainFor('tiktok', 'MY'), 303);
  assert.equal(domainFor('shopee', 'VN'), 201);
  assert.equal(domainFor('shopee', 'SG'), 203);
  assert.equal(domainFor('shopee', 'BR'), 208);
  assert.equal(domainFor('social', 'reddit'), 801);
  assert.equal(domainFor('social', 'quora'), 802);
});

test('domain 表：未知平台/未知站点必须抛错，不许默认成 1', () => {
  assert.throws(() => domainFor('nope', 'US'), /不支持的平台/);
  assert.throws(() => domainFor('amazon', 'XX'), /不支持 site=XX/);
  assert.throws(() => domainFor('social'), /不支持 site/);
});

test('CLI 可用性与 profile 探测', () => {
  assert.equal(cliAvailable(), true, '桩程序存在即应视为可用');
  assert.ok(resolveCliEntry());
  // currentProfile 读的是用户真实 config；存在则应是字符串，不存在则 null
  const p = currentProfile();
  assert.ok(p === null || typeof p === 'string');
  assert.equal(typeof DEFAULT_PROFILE, 'string');
});

test('cliCall：Code=0 视为成功并返回 Data', () => {
  const body = cliCall('ProductRequest', {asin: 'B0TEST'}, {platform: 'amazon', site: 'US', log: false});
  assert.equal(body.Code, 0);
  assert.equal(body.Data.SalesPrice, 1189);
  assert.equal(body.Data.ListingSalesVolumeOfMonth, 46296);
});

test('cliCall：参数是数组时不被拆坏（走 node 直传，不经 shell）', () => {
  const body = cliCall('EchoParams', {asin: 'B0A,B0B', queryDate: '2026-11-24'}, {domain: 1, log: false});
  assert.deepEqual(body.Data, {asin: 'B0A,B0B', queryDate: '2026-11-24'});
});

test('cliCall：小写 code 的业务错误必须抛出，且带 code 与 message', () => {
  assert.throws(
    () => cliCall('BusinessError', {}, {domain: 1, log: false}),
    (err) => /code=10/.test(err.message) && /invalid parameter/.test(err.message),
  );
});

test('cliCall：stdout 不是 JSON 时报错，不许静默返回空', () => {
  assert.throws(() => cliCall('NotJson', {}, {domain: 1, log: false}), /不是 JSON/);
});

test('cliCall：未知端点（401 endpoint not open）要抛错', () => {
  assert.throws(() => cliCall('NoSuchEndpoint', {}, {domain: 1, log: false}), /code=401/);
});

test('cliBalance：余额查询不写调用台账', () => {
  const b = cliBalance();
  assert.equal(b.left, 4321);
  assert.equal(b.consumed, 7);
});

const fsRaw = await import('node:fs');
// 离线测试里留痕文件被指到临时目录（offlineEnv），这里读的就是它
const RAW_LOG = process.env.SORFTIME_RAW_LOG;
const rawLines = () =>
  fsRaw.existsSync(RAW_LOG)
    ? fsRaw
        .readFileSync(RAW_LOG, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

test('原始留痕（铁律 6，2026-12-09）：直接走命令行的调用在出口上写留痕——成功、业务报错都写；标了 log:false（查余额）的不写；大回包写单独文件留引用', () => {
  const before = rawLines().length;
  cliCall('AsinSalesVolume', {asin: 'B0TEST'}, {platform: 'amazon', site: 'US'});
  assert.throws(() => cliCall('BusinessError', {x: 1}, {domain: 1}), /code=10/);
  cliCall('ProductRequest', {asin: 'B0TEST'}, {platform: 'amazon', site: 'US', log: false});
  const lines = rawLines().slice(before);
  assert.deepEqual(
    lines.map((l) => l.tool),
    ['cli:AsinSalesVolume', 'cli:BusinessError'],
    '查余额那类标了 log:false 的不写，和台账一个规矩',
  );
  assert.deepEqual(lines[0].args, {asin: 'B0TEST'});
  assert.equal(lines[0].domain, 1);
  assert.deepEqual(lines[0].response.Data, [
    ['2026-11-23', '20000', '2'],
    ['2026-11-22', '19999', '1'],
  ]);
  assert.equal(lines[1].response.code, 10, '业务报错的回包也写：留痕不能因为报错就断');
  assert.ok(lines.every((l) => /^\d{4}-\d{2}-\d{2}T/.test(l.collectedAt)));
  // 大回包（超过 2MB）：写单独文件，留痕里放引用；文件跟着留痕文件走（离线测试里就是临时目录），不落进仓库的数据目录
  const big = cliCall('BigData', {}, {domain: 1});
  assert.equal(big.Data.blob.length, 2_100_000);
  const last = rawLines().at(-1);
  assert.equal(last.tool, 'cli:BigData');
  assert.ok(last.response.rawRef, JSON.stringify(last).slice(0, 200));
  assert.ok(last.response.bytes > 2_000_000);
  const refFile = join(dirname(RAW_LOG), last.response.rawRef);
  assert.ok(refFile.startsWith(dirname(RAW_LOG)), '大文件在留痕文件旁边');
  assert.equal(JSON.parse(fsRaw.readFileSync(refFile, 'utf8')).Data.blob.length, 2_100_000);
});

test('cliCall：业务错误把业务码和回包挂在错误上（异步任务"采集中"的 code=99 回包里带着任务号，调用方接得住）', () => {
  assert.throws(
    () => cliCall('BusinessError', {x: 1}, {domain: 1, log: false}),
    (err) => err.code === 10 && err.body?.code === 10 && err.body?.message === 'invalid parameter',
  );
});

test('cliCall："采集中"的 code=99 照样抛给调用方（带得上业务码和回包），但台账里不算失败——等一轮异步任务不该"失败十几次"', () => {
  const ledger = process.env.SORFTIME_CLI_LEDGER;
  const before = fsRaw.existsSync(ledger) ? fsRaw.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).length : 0;
  assert.throws(
    () => cliCall('Collecting', {asin: 'B0TEST'}, {domain: 1}),
    (err) => /code=99/.test(err.message) && err.code === 99 && err.body?.code === 99,
  );
  const lines = fsRaw
    .readFileSync(ledger, 'utf8')
    .split('\n')
    .filter(Boolean)
    .slice(before)
    .map((l) => JSON.parse(l));
  const entry = lines.find((l) => l.endpoint === 'Collecting');
  assert.equal(entry.ok, true, '在途不是失败');
  assert.equal(entry.code, 99);
});

test('演练模式（--dry）：账上只记 planned、绝不起 CLI 进程（2026-12-09 补：以前 MCP 认 dryRun、命令行照样发请求）', () => {
  startRun({label: 'dry-run-cli', maxCalls: 5, dryRun: true, approveCredits: true});
  // NotJson 在真跑里必抛：dry-run 没起进程，所以这里必须不抛
  const body = cliCall('NotJson', {}, {domain: 1});
  assert.equal(body.__dryRun, true);
  assert.equal(stats().calls, 0, '演练不算真调用');
  assert.equal(stats().planned, 1, '演练只登记计划');
  startRun({label: 'after-dry', maxCalls: 50, dryRun: false, approveCredits: true});
});

test('CLI 额度不足标成 QuotaExceeded（和 MCP 一个语义），不许被下游读成"这个品没数据"', () => {
  assert.throws(
    () => cliCall('QuotaError', {}, {domain: 1, log: false}),
    (err) => err.name === 'QuotaExceeded' && err.quota === true && err.code === 4,
  );
});

test('CLI 进程级失败进连续失败熔断（以前只写台账：MCP 连续挂会熔断，命令行连续挂不会）', () => {
  startRun({label: 'cli-crash', maxCalls: 10, maxConsecutiveFailures: 1, dryRun: false, approveCredits: true});
  assert.throws(() => cliCall('Crash', {}, {domain: 1, log: false}), /CLI 调用失败 Crash/);
  assert.equal(stats().failed, 1);
  assert.equal(stats().consecutiveFailures, 1);
  // 再调一次：守卫在起进程之前就熔断，不再空烧时间
  assert.throws(() => cliCall('Crash', {}, {domain: 1, log: false}), /连续失败|熔断/);
  startRun({label: 'after-crash', maxCalls: 50, dryRun: false, approveCredits: true});
});
