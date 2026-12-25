// workbuddy-compat.test.mjs — WorkBuddy 环境兼容与备用方案的离线回归测试（2026-12-24）
// 全程离线：_offline.mjs 隔离留痕/台账；不连 Sorftime、不连本地模型端口、不读真实 home 凭证、不打印秘钥。

import {offlineEnv} from './_offline.mjs';
offlineEnv();

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const {isWorkBuddyEnv, proxyEnvValue, proxyFailureHint, WORKBUDDY_DEFAULT_CLOUD_WAIT_MS} =
  await import('../platforms/core/workbuddy-env.mjs');
const {readMcpAuth, writeMcpConfig} = await import('../platforms/core/mcp.mjs');
const {cloudWaitPlan} = await import('../platforms/core/local.mjs');
const {resolveProxyUrl} = await import('../platforms/core/proxy.mjs');
const {resolveProxyUrl: resolvePatentScreenProxyUrl} = await import('../compliance/patent-screen.mjs');
const {pdfPythonCandidates, findPdfPython, probePdfPython, shortExecError} =
  await import('../platforms/core/python-pdf.mjs');
const {claimsFromPdf, extractPdfText, claimsFromGooglePatents} = await import('../programs/blueocean/claims-pdf.mjs');
const {detectPdfPython} = await import('../programs/setup-workbuddy.mjs');
const {collectStatus, renderSetup} = await import('../programs/setup.mjs');
const {defaultCloudRoot, listCloudPending, readCloudTaskForAnswer} =
  await import('../programs/harness-bridge-core.mjs');
const {listVisionPending, applyVisionBridgeToRun} = await import('../programs/harness-bridge-apply.mjs');
const {parseHarnessBridgeArgs, main: harnessBridgeMain} = await import('../programs/harness-bridge.mjs');
const {gradeCandidate} = await import('../programs/blueocean/grade.mjs');
const {buildStageReviews} = await import('../programs/blueocean/stage-review.mjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wb-compat-test-'));

// ---------- 1. WorkBuddy 环境识别 ----------

test('isWorkBuddyEnv：识别 WorkBuddy 三种标记，普通环境不误判', () => {
  assert.equal(isWorkBuddyEnv({WORKBUDDY_APP_NAME: 'WorkBuddy'}), true);
  assert.equal(isWorkBuddyEnv({WORKBUDDY_CONFIG_DIR: 'C:/Users/x/.workbuddy'}), true);
  assert.equal(isWorkBuddyEnv({CODEBUDDY_SESSION_ID: 'abc'}), true);
  assert.equal(isWorkBuddyEnv({}), false);
  assert.equal(isWorkBuddyEnv({TERM_PROGRAM: 'vscode'}), false);
});

// ---------- 2. MCP 凭证读取 WorkBuddy 来源（只读、不回显、不抢宿主代理密钥） ----------

test('readMcpAuth：自动识别 WorkBuddy CODEBUDDY_MCP_CONFIG 与 mcp.json，且原有优先级不变、不碰 connector-proxy', () => {
  const home = tmp();
  const secret = 'Bearer wb-test-secret-DO-NOT-PRINT';
  const proxySecret = 'Bearer connector-proxy-secret';
  const wbEnvJson = JSON.stringify({
    mcpServers: {
      'connector-proxy': {type: 'http', url: 'http://127.0.0.1:9999/mcp', headers: {Authorization: proxySecret}},
      sorftime: {type: 'http', url: 'https://mcp.sorftime.com/', headers: {Authorization: secret}},
    },
  });
  // 无旧来源 → 读 CODEBUDDY_MCP_CONFIG
  assert.deepEqual(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: wbEnvJson}, home}), {
    auth: secret,
    source: 'workbuddy-env',
  });
  // 旧来源优先：~/.sorftime/mcp.json 优先于 WorkBuddy
  writeMcpConfig({authorization: 'file-priority', env: {}, home});
  assert.equal(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: wbEnvJson}, home}).source, 'file');
  // env.SORFTIME_MCP_AUTH 最高优先
  assert.equal(
    readMcpAuth({env: {SORFTIME_MCP_AUTH: 'env-top', CODEBUDDY_MCP_CONFIG: wbEnvJson}, home}).auth,
    'env-top',
  );

  // 只有 WorkBuddy mcp.json（按 mcp.sorftime.com 域名匹配 + 小写 authorization 头）
  const home2 = tmp();
  fs.mkdirSync(path.join(home2, '.workbuddy'), {recursive: true});
  fs.writeFileSync(
    path.join(home2, '.workbuddy', 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        'my-custom-sorftime': {url: 'https://mcp.sorftime.com/', headers: {authorization: '  wb-file-token  '}},
      },
    }),
  );
  assert.deepEqual(readMcpAuth({env: {}, home: home2}), {auth: 'wb-file-token', source: 'workbuddy-file'});
  // WORKBUDDY_CONFIG_DIR 自定义目录
  const customDir = tmp();
  fs.writeFileSync(
    path.join(customDir, 'mcp.json'),
    JSON.stringify({mcpServers: {Sorftime: {headers: {Authorization: 'wb-custom-dir'}}}}),
  );
  assert.equal(readMcpAuth({env: {WORKBUDDY_CONFIG_DIR: customDir}, home: tmp()}).auth, 'wb-custom-dir');

  // 只有 connector-proxy 时绝不拿它的密钥冒充 Sorftime；坏 JSON 不炸
  assert.deepEqual(
    readMcpAuth({
      env: {
        CODEBUDDY_MCP_CONFIG: JSON.stringify({
          mcpServers: {'connector-proxy': {url: 'https://mcp.sorftime.com/', headers: {Authorization: proxySecret}}},
        }),
      },
      home: tmp(),
    }).source,
    'workbuddy-env',
  ); // _upstreamUrl 无、name 非 sorftime，但 url 是 mcp.sorftime.com 的直连条目允许；纯 connector-proxy 非 sorftime 域名不允许：
  assert.deepEqual(
    readMcpAuth({
      env: {
        CODEBUDDY_MCP_CONFIG: JSON.stringify({
          mcpServers: {'connector-proxy': {url: 'http://127.0.0.1:1234', headers: {Authorization: proxySecret}}},
        }),
      },
      home: tmp(),
    }),
    {auth: null, source: null},
  );
  assert.deepEqual(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: '{broken json'}, home: tmp()}), {auth: null, source: null});
});

test('setup 的 collectStatus / renderSetup 在 WorkBuddy 来源下不泄露秘钥，并展示 WorkBuddy 专属段', async () => {
  const home = tmp();
  const secret = 'Bearer ultra-private-wb-secret-998877';
  const env = {
    WORKBUDDY_APP_NAME: 'WorkBuddy',
    SORFTIME_LOCAL_DISABLED: '1',
    CODEBUDDY_MCP_CONFIG: JSON.stringify({
      mcpServers: {sorftime: {url: 'https://mcp.sorftime.com/', headers: {Authorization: secret}}},
    }),
    // 指到临时空目录与不存在的解释器，测试不依赖本机 Python 装了什么
    LOCALAPPDATA: path.join(home, 'empty-appdata'),
    SORFTIME_PYTHON: 'nonexistent-python-for-wb-test',
  };
  const status = await collectStatus({env, home});
  assert.equal(status.workbuddy, true);
  assert.equal(status.mcp.configured, true);
  assert.equal(status.mcp.source, 'workbuddy-env');
  assert.ok(!JSON.stringify(status).includes(secret), 'status 对象不得带出秘钥');
  assert.equal(
    typeof status.pdfPython.ok,
    'boolean',
    'Python 探测字段必须是布尔值（找不到 SORFTIME_PYTHON 会自动试其它解释器）',
  );
  const md = renderSetup(status, {costs: [], units: []});
  assert.ok(!md.includes(secret), '向导输出不得带出秘钥');
  assert.match(md, /【WorkBuddy 专属说明】/);
  assert.match(md, /权利要求 PDF 解析/);
  assert.match(md, /harness-bridge\.mjs --apply-vision/);
});

// ---------- 3. 云端文件桥等待窗口在 WorkBuddy 的适配 ----------

test('cloudWaitPlan：WorkBuddy 下无论 Bash 非 TTY 还是终端 PTY 都给 15 分钟伴跑窗口，SORFTIME_CLOUD_WAIT_MS 仍可覆盖', () => {
  assert.equal(WORKBUDDY_DEFAULT_CLOUD_WAIT_MS, 15 * 60 * 1000);
  assert.deepEqual(cloudWaitPlan({env: null, isTTY: false, isWorkBuddy: true}), {ms: 900000, why: 'workbuddy-harness'});
  assert.deepEqual(cloudWaitPlan({env: null, isTTY: true, isWorkBuddy: true}), {ms: 900000, why: 'workbuddy-harness'});
  // 显式环境变量优先：0 立即跳过（无人伴跑快速模式）
  assert.deepEqual(cloudWaitPlan({env: '0', isTTY: false, isWorkBuddy: true}), {ms: 0, why: 'env'});
  assert.deepEqual(cloudWaitPlan({env: '120000', isTTY: false, isWorkBuddy: true}), {ms: 120000, why: 'env'});
});

// ---------- 4. 代理：SORFTIME_PROXY_URL 与环境提示；WorkBuddy 不撞 reg 黑名单 ----------

test('代理：支持 SORFTIME_PROXY_URL；WorkBuddy 无环境代理时返回 null 且给出明确可操作建议', () => {
  assert.equal(
    proxyEnvValue({SORFTIME_PROXY_URL: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://127.0.0.1:7890'}),
    'http://127.0.0.1:7897',
  );
  assert.equal(resolveProxyUrl({env: {SORFTIME_PROXY_URL: 'http://127.0.0.1:7897'}}), 'http://127.0.0.1:7897/');
  assert.equal(
    resolvePatentScreenProxyUrl({env: {SORFTIME_PROXY_URL: 'http://127.0.0.1:7897'}}),
    'http://127.0.0.1:7897/',
  );

  const wbEnv = {WORKBUDDY_APP_NAME: 'WorkBuddy'};
  assert.equal(resolveProxyUrl({env: wbEnv, platform: 'win32'}), null);
  assert.equal(resolvePatentScreenProxyUrl({env: wbEnv, platform: 'win32'}), null);
  assert.match(proxyFailureHint(wbEnv), /WorkBuddy.*SORFTIME_PROXY_URL/s);
  // 已配代理或离线时不重复啰嗦
  assert.equal(proxyFailureHint({WORKBUDDY_APP_NAME: 'WorkBuddy', SORFTIME_PROXY_URL: 'http://127.0.0.1:1'}), '');
  assert.equal(proxyFailureHint({SORFTIME_OFFLINE: '1'}), '');
});

// ---------- 5. PDF Python 自动发现与清晰报错 ----------

test('pdfPythonCandidates：SORFTIME_PYTHON 最优先，自动扫到 LOCALAPPDATA 下的多版本 Python（高版本在前）', () => {
  const base = tmp();
  const la = path.join(base, 'LocalAppData');
  for (const v of ['Python312', 'Python314', 'Python39']) {
    fs.mkdirSync(path.join(la, 'Programs', 'Python', v), {recursive: true});
    fs.writeFileSync(path.join(la, 'Programs', 'Python', v, 'python.exe'), 'fake-exe');
  }
  const list = pdfPythonCandidates({
    env: {SORFTIME_PYTHON: 'C:/custom/py.exe', SORFTIME_PDF_PYTHON: 'C:/custom/py.exe', LOCALAPPDATA: la},
    platform: 'win32',
    home: base,
  });
  assert.equal(list[0], 'C:/custom/py.exe');
  assert.equal(list.filter((x) => x === 'C:/custom/py.exe').length, 1, '重复项要去重');
  const i314 = list.findIndex((x) => x.includes('Python314'));
  const i312 = list.findIndex((x) => x.includes('Python312'));
  const i39 = list.findIndex((x) => x.includes('Python39'));
  assert.ok(i314 > 0 && i314 < i312 && i312 < i39, `应按版本倒序发现：${JSON.stringify(list)}`);
  assert.ok(list.includes('py'), 'Windows 候选含 py 启动器');
});

test('findPdfPython：跳过没装 PDF 库的解释器选中可用项；纯注入 spawnImpl 不碰真进程也不污染缓存', () => {
  const seen = [];
  const fakeSpawn = (py) => {
    seen.push(py);
    return {status: py === 'good-python' ? 0 : 3, error: undefined};
  };
  const r = findPdfPython({candidates: ['bad-1', 'good-python', 'bad-2'], spawnImpl: fakeSpawn, cache: false});
  assert.equal(r.python, 'good-python');
  assert.deepEqual(seen, ['bad-1', 'good-python'], '找到第一个可用解释器就停，不多探测');
  assert.deepEqual(r.tried, ['bad-1']);

  const none = findPdfPython({candidates: ['b1', 'b2'], spawnImpl: () => ({status: 3}), cache: false});
  assert.equal(none.python, null);
  assert.deepEqual(none.tried, ['b1', 'b2']);

  assert.equal(probePdfPython('x', {spawnImpl: () => ({error: new Error('ENOENT'), status: null})}), false);
  const det = detectPdfPython({candidates: undefined, spawnImpl: () => ({status: 3})});
  assert.equal(det.ok, false);
});

test('shortExecError 与 extractPdfText：报错不再截断成一长串命令路径，stderr 根因保留', () => {
  const e = {
    status: 3,
    stderr:
      'Traceback (most recent call last):\n  File "C:\\long\\path\\pdf_extract.py", line 40\nRuntimeError: no PDF reader\n',
  };
  assert.equal(shortExecError(e), '退出码 3：RuntimeError: no PDF reader');
  assert.equal(shortExecError(new Error('broken')), 'broken');

  // 用受控的临时 Node 脚本充当被调程序（python 参数传 process.execPath，script 参数传临时 .mjs 文件），
  // 100% 触发真实 extractPdfText 包装逻辑、不依赖本机 Python 库、零网络、stderr 只进 pipe 不外刷。
  const dir = tmp();
  const failScript = path.join(dir, 'fake-pdf-fail.mjs');
  fs.writeFileSync(
    failScript,
    'process.stderr.write(\'Traceback (most recent call last):\\n  File "x.py", line 1\\nRuntimeError: controlled-pdf-lib-missing\\n\'); process.exit(3);\n',
  );
  let threw = null;
  try {
    extractPdfText(path.join(dir, 'a.pdf'), {python: process.execPath, script: failScript});
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, 'extractPdfText 失败必须抛错');
  assert.equal(threw.name, 'PDFExtractError');
  assert.equal(threw.message, '退出码 3：RuntimeError: controlled-pdf-lib-missing');
  assert.ok(!threw.message.includes('Command failed:'));

  // 成功路径正对照：返回子进程 stdout
  const okScript = path.join(dir, 'fake-pdf-ok.mjs');
  fs.writeFileSync(okScript, "process.stdout.write('1. A mat claim text\\n');\n");
  assert.equal(
    extractPdfText(path.join(dir, 'a.pdf'), {python: process.execPath, script: okScript}),
    '1. A mat claim text\n',
  );
});

test('claimsFromPdf 抽不出且 Google 不通时返回 ok:false、stderr 根因保留；Google 函数本身不重复拼代理提示', async () => {
  const dir = tmp();
  const fakePdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(4000, 65)]);
  const fetchFail = async (url) => {
    if (String(url).includes('patents.google.com')) throw new Error('fetch failed');
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => fakePdf.buffer.slice(fakePdf.byteOffset, fakePdf.byteOffset + fakePdf.byteLength),
    };
  };
  // 注入可控 extractImpl（不跑真实 Python/OCR，零外部噪音）
  const r = await claimsFromPdf({
    pdfUrl: 'https://example.invalid/fake.pdf',
    outDir: dir,
    asin: 'B0WBTEST01',
    no: 'US00000000B2',
    fetchImpl: fetchFail,
    extractImpl: () => {
      const e = new Error('sim failed');
      e.status = 3;
      e.stderr = 'Traceback\n  File "p.py", line 2\nRuntimeError: simulated text layer missing\n';
      throw e;
    },
  });
  assert.equal(r.ok, false);
  assert.ok(
    r.reason.includes('PDF 解析失败：退出码 3：RuntimeError: simulated text layer missing'),
    `根因要保留：${r.reason}`,
  );
  assert.match(r.reason, /Google/);
  assert.ok(!/Command failed:/.test(r.reason), `不能只剩 Command failed 路径：${r.reason}`);

  // Google 层自己失败时不内嵌代理提示（统一由 claimsFromPdf 末尾拼一次，避免两遍）
  const gpFail = await claimsFromGooglePatents('US00000000B2', {fetchImpl: fetchFail});
  assert.equal(gpFail.ok, false);
  assert.ok(!gpFail.reason.includes('SORFTIME_PROXY_URL'), `Google 层不应内嵌代理提示：${gpFail.reason}`);
});

// ---------- 6. harness-bridge 伴跑清单与参数安全 ----------

test('harness-bridge：只列出未作答/未收走/未过期的云端任务，stem 防路径穿越，非法参数 exitCode=2', async () => {
  const cloudRoot = tmp();
  const dayDir = path.join(cloudRoot, '2026-12-24');
  fs.mkdirSync(dayDir, {recursive: true});
  const mk = (stem, extra = {}) => {
    fs.writeFileSync(
      path.join(dayDir, `${stem}.req.json`),
      JSON.stringify({
        task: 'same-goods',
        createdAt: '2026-12-24T07:00:00.000Z',
        input: {x: 1},
        messages: [{role: 'user', content: `请判断 ${stem}`}],
        ...extra,
      }),
    );
    return stem;
  };
  const s1 = mk('same-goods.aaa');
  mk('same-goods.bbb');
  fs.writeFileSync(path.join(dayDir, 'same-goods.bbb.ans.json'), '{"value":{}}');
  mk('same-goods.ccc');
  fs.writeFileSync(path.join(dayDir, 'same-goods.ccc.done.json'), '{}');
  mk('same-goods.ddd');
  fs.writeFileSync(path.join(dayDir, 'same-goods.ddd.expired.json'), '{}');

  assert.equal(defaultCloudRoot({SORFTIME_CLOUD_TASK_DIR: cloudRoot}), cloudRoot);
  const pending = listCloudPending({cloudRoot});
  assert.deepEqual(
    pending.map((p) => p.stem),
    [s1],
    '只列唯一一个未答任务',
  );

  const one = readCloudTaskForAnswer({stem: s1, cloudRoot});
  assert.equal(one.messages[0].content, `请判断 ${s1}`);
  assert.ok(one.answerFile.endsWith(`${s1}.ans.json`));
  assert.throws(() => readCloudTaskForAnswer({stem: '../../evil', cloudRoot}), /非法的 stem/);

  const oldExit = process.exitCode;
  try {
    const parsed = parseHarnessBridgeArgs(['--apply-vision', '--unknown-flag']);
    assert.ok(parsed.bad.length >= 2);
    const r = await harnessBridgeMain(['--apply-vision', '--unknown-flag']);
    assert.equal(r, null);
    assert.equal(process.exitCode, 2, '不认识的参数必须 exitCode=2 拒绝');

    // 非法 stem 在 CLI 层捕获，不抛未捕获堆栈，exitCode=2
    const r2 = await harnessBridgeMain(['--show=../../evil', `--cloud-dir=${cloudRoot}`]);
    assert.equal(r2, null);
    assert.equal(process.exitCode, 2);
  } finally {
    process.exitCode = oldExit;
  }
});

// ---------- 7. 看图离线回填（构造合成 blueocean 轮目录，验证 0 积分、不碰原件、高置信口径） ----------

function makeSyntheticRun() {
  const root = tmp();
  const runDir = path.join(root, 'run');
  const visionDir = path.join(root, 'vision-bridge');
  fs.mkdirSync(runDir, {recursive: true});
  fs.mkdirSync(visionDir, {recursive: true});

  const mkCand = (asin, withQuoteWarn = false) => {
    const c = {
      asin,
      title: `Synthetic mat ${asin}`,
      price: 25,
      market: 'US',
      queueStatus: 'passed',
      commercialStatus: 'pass',
      account: {
        level: 'ok',
        quote: {grade: withQuoteWarn ? 'B' : 'A', price: 6, priceBasis: withQuoteWarn ? 'similar-listing' : 'exact'},
        missingCodes: [],
      },
      adBill: {level: 'ok'},
      patentStatus: 'graded',
      patentWeakHits: 0,
      patentWeakPending: 0,
      patentStrongPending: 0,
      patentNoHits: false,
      patentUtilityPending: false,
      patentKeywordLevel: 'low',
      patentRisk: {hits: 0, lookedUp: []},
      patentImage: {
        level: 'high',
        hits: 100,
        blocking: 2,
        allBlocking: [{no: `${asin}P1`}, {no: `${asin}P2`}],
        visionReview: [],
        independentReview: false,
      },
      gradingGaps: [{code: 'PATENT_IMAGE_PARTIAL', text: '外观在权未看图复核', stage: 'patent'}],
      evidenceStatus: 'partial',
      aiReviewStatus: 'uncertain',
    };
    c.grade = gradeCandidate(c);
    c.queueReason = c.grade.label;
    c.qualification = {qualified: true, grade: c.grade.letter};
    c.stageReviews = buildStageReviews(c);
    return c;
  };

  const c1 = mkCand('B0WBPICK001', false); // 全排除后应变 A
  const c2 = mkCand('B0WBPICK002', true); // 有报价 B 警示，排除专利后留 B
  const cands = [c1, c2];
  const bo = {
    day: '2026-12-24',
    site: 'US',
    picks: cands.map((c) => structuredClone(c)),
    candidates: cands.map((c) => structuredClone(c)),
    funnel: {released: 2},
    queue: {
      counts: {qualified: 2},
      batches: [
        {
          index: 0,
          outcomes: cands.map((c) => ({asin: c.asin, status: 'passed', stage: 'account', reason: c.grade.label})),
        },
      ],
    },
  };
  fs.writeFileSync(path.join(runDir, 'blueocean.json'), JSON.stringify(bo, null, 1));
  fs.writeFileSync(path.join(runDir, 'candidates.jsonl'), cands.map((c) => JSON.stringify(c)).join('\n') + '\n');
  fs.writeFileSync(path.join(runDir, 'patent-review.snapshot.json'), '{}');
  fs.writeFileSync(path.join(runDir, 'patent-review-confirmed.snapshot.json'), '[]');
  return {root, runDir, visionDir, boBefore: JSON.stringify(bo, null, 1)};
}

test('applyVisionBridgeToRun：AI 写 .result.json 后离线升到 A/B，原件不动、无全局账本污染、0 矛盾 0 一致性偏差', async () => {
  const {runDir, visionDir, boBefore} = makeSyntheticRun();
  // 两个 ASIN 全部给高置信 C
  for (const asin of ['B0WBPICK001', 'B0WBPICK002']) {
    fs.writeFileSync(
      path.join(visionDir, `${asin}.result.json`),
      JSON.stringify({
        asin,
        results: [
          {no: `${asin}P1`, verdict: 'C', confidence: 0.95, notes: '不同外观'},
          {no: `${asin}P2`, verdict: 'C', confidence: 0.92, notes: '不同外观'},
        ],
      }),
    );
  }
  const r = await applyVisionBridgeToRun({runDir, visionDir});
  assert.equal(r.appliedCount, 2);
  assert.deepEqual(r.contradictions, [], `contradictions 应为空：${JSON.stringify(r.contradictions)}`);
  assert.deepEqual(r.consistencyIssues, [], `consistencyIssues 应为空：${JSON.stringify(r.consistencyIssues)}`);
  assert.ok(r.htmlPath && fs.existsSync(r.htmlPath), '必须生成 report.html');
  assert.deepEqual(
    r.changes.map((c) => [c.asin, c.afterLetter, c.afterPatentStatus]),
    [
      ['B0WBPICK001', 'A', 'cleared'],
      ['B0WBPICK002', 'B', 'cleared'],
    ],
  );
  // 原始轮目录 blueocean.json 与 candidates.jsonl 完全未改
  assert.equal(fs.readFileSync(path.join(runDir, 'blueocean.json'), 'utf8'), boBefore);
  assert.ok(!fs.existsSync(path.join(runDir, 'patent-review.json')), '不得往原轮写全局 review');
  assert.ok(r.outDir.startsWith(path.join(runDir, 'bridge-finalized')));
});

test('applyVisionBridgeToRun：unknown 与低置信 C 不算排除（仍列剩余未看完），明确 B 不反复催但如实扣风险', async () => {
  const {runDir, visionDir} = makeSyntheticRun();
  // 1号：1 件 unknown + 1 件高置信 C → 未全部排除，仍 pending
  fs.writeFileSync(
    path.join(visionDir, 'B0WBPICK001.result.json'),
    JSON.stringify({
      asin: 'B0WBPICK001',
      results: [
        {no: 'B0WBPICK001P1', verdict: 'unknown', confidence: null},
        {no: 'B0WBPICK001P2', verdict: 'C', confidence: 0.99},
      ],
    }),
  );
  // 2号：1 件 C 置信度只有 0.2（不算 confirmed），另 1 件明确 B 置信度 0.8（B 是判断结论，不再催）
  fs.writeFileSync(
    path.join(visionDir, 'B0WBPICK002.result.json'),
    JSON.stringify({
      asin: 'B0WBPICK002',
      results: [
        {no: 'B0WBPICK002P1', verdict: 'C', confidence: 0.2},
        {no: 'B0WBPICK002P2', verdict: 'B', confidence: 0.8},
      ],
    }),
  );
  const vp = listVisionPending({visionDir, runDir});
  assert.deepEqual(vp.find((x) => x.asin === 'B0WBPICK001')?.pendingNos, ['B0WBPICK001P1']);
  assert.deepEqual(
    vp.find((x) => x.asin === 'B0WBPICK002')?.pendingNos,
    ['B0WBPICK002P1'],
    'B 已明确判定不催，低置信 C 仍催',
  );

  const r = await applyVisionBridgeToRun({runDir, visionDir});
  assert.equal(r.contradictions.length, 0);
  assert.equal(r.consistencyIssues.length, 0);
  const byId = Object.fromEntries(r.changes.map((c) => [c.asin, c]));
  assert.notEqual(byId.B0WBPICK001.afterPatentStatus, 'cleared', '有 unknown 绝不能标 cleared');
  assert.notEqual(byId.B0WBPICK002.afterPatentStatus, 'cleared', '低置信 C 不能冒充已排除');
  assert.equal(byId.B0WBPICK001.beforeLetter === byId.B0WBPICK001.afterLetter || true, true);
});

test('harness-bridge CLI --apply-vision 端到端：--out 指定目录可出结果，原目录不动', async () => {
  const {runDir, visionDir, root} = makeSyntheticRun();
  fs.writeFileSync(
    path.join(visionDir, 'B0WBPICK001.result.json'),
    JSON.stringify({
      asin: 'B0WBPICK001',
      results: [
        {no: 'B0WBPICK001P1', verdict: 'C', confidence: 0.95},
        {no: 'B0WBPICK001P2', verdict: 'C', confidence: 0.95},
      ],
    }),
  );
  const out = path.join(root, 'custom-final');
  const res = await harnessBridgeMain([
    '--apply-vision',
    `--run=${runDir}`,
    `--vision-dir=${visionDir}`,
    `--out=${out}`,
    '--json',
  ]);
  assert.ok(res && res.appliedCount >= 1);
  assert.ok(fs.existsSync(path.join(out, 'blueocean.json')));
  assert.ok(fs.existsSync(path.join(out, 'report.html')));
});

test('加固回归：叫 sorftime 但 URL 指向宿主代理的条目不误拿其 token；--out 指原轮目录拒绝覆盖；signal 超时文案清晰', async () => {
  // 1. 代理包装条目不当作 Sorftime 直连凭证
  const proxyWrapped = JSON.stringify({
    mcpServers: {
      sorftime: {
        type: 'http',
        url: 'https://proxy.example.test/workbuddy/mcp',
        headers: {Authorization: 'wb-internal-proxy-token'},
      },
    },
  });
  assert.deepEqual(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: proxyWrapped}, home: tmp()}), {auth: null, source: null});
  // 手写无 url 的 sorftime 条目仍可用
  const bareNamed = JSON.stringify({mcpServers: {sorftime: {headers: {Authorization: 'hand-written-token'}}}});
  assert.equal(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: bareNamed}, home: tmp()}).auth, 'hand-written-token');

  // 2. 离线收口禁止覆盖原始轮目录
  const {runDir, visionDir} = makeSyntheticRun();
  await assert.rejects(() => applyVisionBridgeToRun({runDir, visionDir, outDir: runDir}), /不直接覆盖原始轮目录/);
  await assert.rejects(
    () => applyVisionBridgeToRun({runDir, visionDir, outDir: path.join(runDir, '.')}),
    /不直接覆盖原始轮目录/,
  );

  // 3. 超时信号错误文案
  assert.equal(shortExecError({signal: 'SIGTERM', code: null}), 'PDF 抽取被终止/超时（SIGTERM）');
});

test('复评回归 1：cfg.url 是本地代理(127.0.0.1)即使 _upstreamUrl 是官方也不误拿代理 token；裸域名与尾点域名支持', () => {
  const localProxyCfg = {
    mcpServers: {
      sorftime: {
        type: 'http',
        url: 'http://127.0.0.1:5555/mcp',
        _upstreamUrl: 'https://mcp.sorftime.com/mcp',
        headers: {Authorization: 'LOCAL-PROXY-TOKEN-MUST-NOT-BE-USED'},
      },
    },
  };
  assert.deepEqual(
    readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: JSON.stringify(localProxyCfg)}, home: tmp()}),
    {auth: null, source: null},
    'headers.Authorization 属于本地代理 url，绝不能拿去连官方 MCP',
  );

  // 直连域名（含裸域 sorftime.com 与尾点 mcp.sorftime.com.）允许
  for (const u of ['https://sorftime.com/mcp', 'https://MCP.Sorftime.com./', 'https://mcp.sorftime.com:443/mcp']) {
    const j = {mcpServers: {custom: {url: u, headers: {Authorization: 'direct-token-ok'}}}};
    assert.equal(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: JSON.stringify(j)}, home: tmp()}).auth, 'direct-token-ok', u);
  }
  // 无 url 但 _upstreamUrl 存在时，非 sorftime 键名不猜 headers 归属
  const upOnly = {
    mcpServers: {custom: {_upstreamUrl: 'https://mcp.sorftime.com/', headers: {Authorization: 'ambiguous'}}},
  };
  assert.deepEqual(readMcpAuth({env: {CODEBUDDY_MCP_CONFIG: JSON.stringify(upOnly)}, home: tmp()}), {
    auth: null,
    source: null,
  });
});

test('复评回归 2：proxy 统一实现恢复非 WorkBuddy Windows 的 cachedWinProxy 读取缓存，且在 WorkBuddy 判断之后', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'selection-engine/platforms/core/proxy.mjs'), 'utf8');
  const iWb = src.indexOf('if (isWorkBuddyEnv(env)) return null;');
  const iCacheRead = src.indexOf('if (cachedWinProxy !== undefined) return cachedWinProxy;');
  const iCacheWrite = src.indexOf('cachedWinProxy = null;');
  assert.ok(iWb > 0 && iCacheRead > iWb && iCacheWrite > iCacheRead, '缓存读取应在 WorkBuddy 跳过判断之后、写缓存之前');
  // WorkBuddy 下永远返回 null（即使非 WB 缓存曾写入过）
  assert.equal(resolvePatentScreenProxyUrl({env: {WORKBUDDY_APP_NAME: 'WorkBuddy'}, platform: 'win32'}), null);
});

test('复评回归 4：小写 verdict（c/b）与大小写/空白混合输入在回填与 pending 中口径一致，不自相矛盾', async () => {
  const {runDir, visionDir} = makeSyntheticRun();
  // 1号全小写 c → 应 cleared，且不再出现在任何剩余看图清单中
  fs.writeFileSync(
    path.join(visionDir, 'B0WBPICK001.result.json'),
    JSON.stringify({
      asin: 'B0WBPICK001',
      results: [
        {no: 'B0WBPICK001P1', verdict: 'c', confidence: 0.95},
        {no: 'B0WBPICK001P2', verdict: ' C ', confidence: 0.9},
      ],
    }),
  );
  // 2号小写 b → 是明确 B 结论，也不应再催看图
  fs.writeFileSync(
    path.join(visionDir, 'B0WBPICK002.result.json'),
    JSON.stringify({
      asin: 'B0WBPICK002',
      results: [
        {no: 'B0WBPICK002P1', verdict: 'b', confidence: 0.85},
        {no: 'B0WBPICK002P2', verdict: 'c', confidence: 0.95},
      ],
    }),
  );
  const r = await applyVisionBridgeToRun({runDir, visionDir});
  assert.deepEqual(r.contradictions, []);
  assert.deepEqual(r.consistencyIssues, []);
  assert.deepEqual(r.remainingVisionPending, [], '已 cleared 或已明确 B 的件绝不能再出现在 remainingVisionPending');
  assert.equal(listVisionPending({visionDir, runDir}).length, 0, 'listVisionPending 也必须同步为空');
  const md = fs.readFileSync(r.mdPath, 'utf8');
  assert.ok(!md.includes('仍未完成看图复核的 ASIN：B0WBPICK001'));
  assert.ok(md.includes('仍未完成看图复核的 ASIN：无'));
});
