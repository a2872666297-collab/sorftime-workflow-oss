// 测试用 CLI 桩：模拟 `sorftime api <Endpoint> <json> --domain N` 的 stdout 行为
// 目的：让 cli.mjs 的解析与错误处理可以离线测试，不花额度。
// 用法：SORFTIME_CLI_ENTRY=<本文件>，然后调 cliCall()
const [, , cmd, endpoint, paramsJson] = process.argv;

if (cmd !== 'api') {
  process.stderr.write('stub: expected "api" as first arg\n');
  process.exit(2);
}

let params = {};
try {
  params = JSON.parse(paramsJson ?? '{}');
} catch {
  process.stderr.write('stub: bad json\n');
  process.exit(3);
}

const ok = (data) => {
  process.stdout.write(JSON.stringify({RequestLeft: 1000, RequestConsumed: 1, Code: 0, Message: 'ok', Data: data}));
};
const fail = (code, message) => {
  process.stdout.write(JSON.stringify({RequestLeft: 1000, RequestConsumed: 0, code, message}));
};

switch (endpoint) {
  case 'CoinQuery':
    process.stdout.write(JSON.stringify({RequestLeft: 4321, RequestConsumed: 7}));
    break;
  case 'ProductRequest':
    // 真实形状：Data 是对象；SalesPrice 单位是分
    ok({Title: 'Stub Product', SalesPrice: 1189, Ratings: 4.6, ListingSalesVolumeOfMonth: 46296});
    break;
  case 'AsinSalesVolume':
    // 真实形状：[[date, value, value], ...]
    ok([['2026-11-23', '20000', '2'], ['2026-11-22', '19999', '1']]);
    break;
  case 'EchoParams':
    ok(params);
    break;
  case 'BigData':
    // 超过 2MB 的回包：留痕要写单独文件、留引用（铁律 6 的大回包口径）
    ok({blob: 'x'.repeat(2_100_000)});
    break;
  case 'BusinessError':
    fail(10, 'invalid parameter');
    break;
  case 'Collecting':
    // 异步任务还在采：真实形状是业务码 99
    fail(99, '正在实时抓取该产品信息，预计耗时5分钟');
    break;
  case 'QuotaError':
    // 额度不足：真实回包是业务码 + 文案，没有固定码（2026-11 覆盖里实测 "Insufficient request quota"）
    fail(4, 'Insufficient request quota, please upgrade');
    break;
  case 'Crash':
    // 进程级失败：CLI 自己崩了（超时 / 起不来的那类）
    process.stderr.write('stub: crash\n');
    process.exit(5);
    break;
  case 'NotJson':
    process.stdout.write('这不是 JSON');
    break;
  default:
    fail(401, 'endpoint not open');
}
