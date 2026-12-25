// setup.test.mjs — 新手向导（setup.mjs）与 MCP 本地凭证文件的离线测试（不发请求、不花积分、不打印 key）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const setup = await import('../programs/setup.mjs');
const mcp = await import('../platforms/core/mcp.mjs');
const budget = await import('../platforms/core/budget.mjs');

const withTmp = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'sorftime-setup-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
};

test('readMcpAuth：环境变量优先，其次 config.toml，再其次 ~/.sorftime/mcp.json', () =>
  withTmp((dir) => {
    const envOnly = mcp.readMcpAuth({env: {SORFTIME_MCP_AUTH: 'env-secret'}, home: dir});
    assert.deepEqual(envOnly, {auth: 'env-secret', source: 'env'});

    mkdirSync(join(dir, '.codex'), {recursive: true});
    writeFileSync(
      join(dir, '.codex', 'config.toml'),
      '[mcp_servers.sorftime.http_headers]\nAuthorization = "Bearer codex-secret"\n',
    );
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir}), {auth: 'Bearer codex-secret', source: 'codex'});

    mkdirSync(join(dir, '.sorftime'), {recursive: true});
    writeFileSync(join(dir, '.sorftime', 'mcp.json'), JSON.stringify({authorization: 'file-secret'}));
    // codex 在的时候 codex 优先
    assert.equal(mcp.readMcpAuth({env: {}, home: dir}).source, 'codex');
    // 换一个没有 codex 配置的 home，文件才生效
    const dir2 = join(dir, 'home2');
    mkdirSync(join(dir2, '.sorftime'), {recursive: true});
    writeFileSync(join(dir2, '.sorftime', 'mcp.json'), JSON.stringify({authorization: 'file-secret'}));
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir2}), {auth: 'file-secret', source: 'file'});
    // 都没有 → 没配置
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: join(dir, 'nothing')}), {auth: null, source: null});
  }));

test('readMcpAuth：坏的 mcp.json / 缺 authorization 字段不会炸，一律当作没配置', () =>
  withTmp((dir) => {
    mkdirSync(join(dir, '.sorftime'), {recursive: true});
    writeFileSync(join(dir, '.sorftime', 'mcp.json'), '{not json');
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir}), {auth: null, source: null});
    writeFileSync(join(dir, '.sorftime', 'mcp.json'), JSON.stringify({other: 'x'}));
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir}), {auth: null, source: null});
    writeFileSync(join(dir, '.sorftime', 'mcp.json'), JSON.stringify({authorization: '  spaced-token  '}));
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir}), {auth: 'spaced-token', source: 'file'});
  }));

test('writeMcpConfig：写到 ~/.sorftime/mcp.json，能被 readMcpAuth 读回；空值/换行拒绝', () =>
  withTmp((dir) => {
    const file = mcp.writeMcpConfig({authorization: ' my-secret ', env: {}, home: dir});
    assert.equal(file, join(dir, '.sorftime', 'mcp.json'));
    const body = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(body.authorization, 'my-secret');
    assert.deepEqual(mcp.readMcpAuth({env: {}, home: dir}), {auth: 'my-secret', source: 'file'});
    assert.throws(() => mcp.writeMcpConfig({authorization: '  ', env: {}, home: dir}), /空的/);
    assert.throws(() => mcp.writeMcpConfig({authorization: 'a\nb', env: {}, home: dir}), /换行/);
  }));

test('writeAiConfig：写 base_url / api_key / model；地址或 key 不合法就拒绝、不写文件', () =>
  withTmp((dir) => {
    const file = setup.writeAiConfig({
      baseUrl: 'https://api.example.test/v1/',
      model: 'demo-model',
      apiKey: 'sk-test-secret',
      env: {USERPROFILE: dir, HOME: dir},
      home: dir,
    });
    assert.equal(file, join(dir, '.sorftime', 'ai.json'));
    const body = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(body, {base_url: 'https://api.example.test/v1', api_key: 'sk-test-secret', model: 'demo-model'});
    assert.throws(() => setup.writeAiConfig({baseUrl: 'ftp://x', model: 'm', apiKey: 'k', env: {}, home: dir}), /http/);
    assert.throws(() => setup.writeAiConfig({baseUrl: 'https://x', model: 'm', apiKey: '', env: {}, home: dir}), /key/);
  }));

test('nodeCheck：版本一致算正常，不一致只提醒不冒充正常', () => {
  const ok = setup.nodeCheck({version: '25.8.1', required: '25.8.1'});
  assert.equal(ok.ok, true);
  assert.equal(ok.status, '正常');
  const warn = setup.nodeCheck({version: '22.1.0', required: '25.8.1'});
  assert.equal(warn.ok, false);
  assert.match(warn.detail, /25\.8\.1/);
});

test('collectStatus：不泄露凭证值；缺依赖不影响探测；本地模型状态照实传', async () => {
  const secret = 'super-secret-mcp-value-123';
  const dir = mkdtempSync(join(tmpdir(), 'sorftime-setup-status-'));
  try {
    const status = await setup.collectStatus({
      env: {SORFTIME_MCP_AUTH: secret, SORFTIME_AI_CONFIG: join(dir, 'no-ai.json'), USERPROFILE: dir, HOME: dir},
      home: dir,
      root: dir,
      localProbe: async () => ({available: true, modelInstalled: true, model: 'demo-model'}),
    });
    assert.equal(status.mcp.configured, true);
    assert.equal(status.mcp.source, 'env');
    assert.equal(status.local.available, true);
    assert.equal(status.local.modelInstalled, true);
    assert.equal(status.deps, false);
    const asText = JSON.stringify(status);
    assert.equal(asText.includes(secret), false, '状态对象里不许带出凭证值');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('renderSetup：说清能干什么/去哪拿秘钥/积分与结局，不出现任何秘钥值', () => {
  const status = {
    node: {ok: true, status: '正常', detail: 'Node v25.8.1'},
    deps: true,
    mcp: {configured: false, source: null},
    cli: {installed: false, profile: null},
    local: {available: false, modelInstalled: false, model: 'qwen4', reason: '连不上'},
    cloud: {configured: false, model: null, source: null, off: false},
    bridge: {enabled: true},
  };
  const out = setup.renderSetup(status, {
    costs: [
      {scene: '日常选品初筛（Amazon 默认档）', cmd: 'daily.mjs', credits: '以 --dry 现算为准', where: '真实取数'},
    ],
    units: [{name: '类目走势', tool: 'category_trend', price: 25}],
  });
  assert.match(out, /这个项目能做什么/);
  assert.match(out, /sorftime\.com/);
  assert.match(out, /Sorftime Enterprise Solutions/);
  assert.match(out, /本地 AI 模型（可选）/);
  assert.match(out, /harness 里的 AI 补做/);
  assert.match(out, /不保证/);
  assert.match(out, /积分/);
  assert.match(out, /以 --dry 现算为准/);
  assert.match(out, /category_trend/);
  assert.equal(out.includes('super-secret'), false);
  const ready = setup.renderSetup({...status, mcp: {configured: true, source: 'file'}}, {});
  assert.match(ready, /都配好了/);
  // 本地模型服务在但模型没装：要告诉用户怎么让模型名对上（--alias / SORFTIME_LOCAL_MODEL），不能指去一个不存在的“下面步骤”
  const noModel = setup.renderSetup(
    {
      ...status,
      mcp: {configured: true, source: 'file'},
      local: {available: true, modelInstalled: false, model: 'demo-model'},
      cloud: {configured: true, model: 'm', source: 'env', off: false},
    },
    {},
  );
  assert.match(noModel, /没找到模型 demo-model/);
  assert.match(noModel, /--alias demo-model/);
  assert.equal(noModel.includes('可按下面步骤拉取'), false);
  // 全部配好：不要只打标题下面空着，也不要说还有可选没配
  const allGreen = setup.renderSetup(
    {
      node: {ok: true, status: '正常', detail: 'Node v25.8.1'},
      deps: true,
      mcp: {configured: true, source: 'file'},
      cli: {installed: true, profile: 'myaccount'},
      local: {available: true, modelInstalled: true, model: 'demo-model'},
      cloud: {configured: true, model: 'm', source: 'env', off: false},
      bridge: {enabled: true},
    },
    {},
  );
  assert.match(allGreen, /都配好了，没有要补的/);
  assert.equal(allGreen.includes('下面只是还没配的可选项'), false);
});

test('parseSetupArgs：认识的参数照解析；不认识的参数与秘钥值都先脱敏，不回显秘钥', () => {
  assert.deepEqual(setup.parseSetupArgs(['--help']), {
    help: true,
    ai: false,
    interactive: true,
    mcpAuth: null,
    aiBaseUrl: null,
    aiModel: null,
    aiKey: null,
    unknown: [],
  });
  const p = setup.parseSetupArgs(['--mcp-auth=abc', '--ai', '--no-interactive', '--bogus']);
  assert.equal(p.mcpAuth, 'abc');
  assert.equal(p.ai, true);
  assert.equal(p.interactive, false);
  assert.deepEqual(p.unknown, ['--bogus']);
  // 常见笔误：--mcp-auth 后面空格跟秘钥（程序不认识这种写法）；报错里绝不能出现秘钥
  const bad = setup.parseSetupArgs(['--mcp-auth', 'SECRETVALUE123', '--ai-key=sk-SECRET999', '--bogus']);
  const shown = bad.unknown.join(' ');
  assert.equal(shown.includes('SECRETVALUE123'), false);
  assert.equal(shown.includes('sk-SECRET999'), false);
  assert.match(shown, /--bogus/);
  // 写错参数名的 key、或秘钥本身长得像开关，也不许回显
  const typo = setup.parseSetupArgs(['--api-key=SECRET123']);
  assert.equal(typo.unknown.join(' ').includes('SECRET123'), false);
  assert.deepEqual(typo.unknown, ['--api-key=<已隐藏>']);
  const dashed = setup.parseSetupArgs(['--mcp-auth', '--SECRET123']);
  assert.equal(dashed.unknown.join(' ').includes('SECRET123'), false);
});

test('main：不认识的 --mcp-auth 空格写法报错时不回显秘钥（不回显、不写配置）', async () => {
  await assert.rejects(
    () => setup.main(['--mcp-auth', 'SECRETVALUE123-plain']),
    (err) => {
      assert.match(String(err.message), /不认识/);
      assert.equal(String(err.message).includes('SECRETVALUE123-plain'), false);
      return true;
    },
  );
});

test('costRows / unitPriceRows：现算或指向 --dry，单价直接来自 budget.mjs 的表（不手写死）', async () => {
  const costs = await setup.costRows();
  assert.ok(costs.some((r) => r.credits === '0'));
  assert.ok(costs.length >= 3);
  // dive 的 --budget 是库存资金预算，不是调用上限；示例必须用 --max
  const diveRow = costs.find((r) => r.scene.includes('单品深挖'));
  assert.match(diveRow.cmd, /--max=40/);
  assert.equal(diveRow.cmd.includes('--budget='), false);
  assert.match(diveRow.credits, /调用上限/);
  const units = await setup.unitPriceRows();
  const trend = units.find((u) => u.tool === 'category_trend');
  assert.ok(trend, '要有类目走势的单价行');
  assert.equal(trend.price, budget.CREDIT_PER_TOOL.category_trend);
  const patent = units.find((u) => u.tool === 'patent_request');
  assert.equal(patent.price, budget.CREDIT_PER_TOOL_MANIFEST.patent_request);
});

test('textTable：返回表头 + 分隔线 + 每行一条，中文列不会把表格撑乱', () => {
  const t = setup.textTable(
    ['项', '状态'],
    [
      ['本地模型', '没用'],
      ['Node.js', '正常'],
    ],
  );
  const lines = t.split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /项/);
  assert.match(lines[1], /^\|[-|]+\|$/);
  assert.ok(lines.every((l) => l.startsWith('|') && l.endsWith('|')));
});
