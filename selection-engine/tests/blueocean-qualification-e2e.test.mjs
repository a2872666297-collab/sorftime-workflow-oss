// 端到端回归（离线，0 积分）：在临时复制的仓库里跑真实 blueocean 主流程。
// 只把网络换成 fakeMcp，同时跑两个方向：
//   1. price=0 的坏样本在第一次单品付费调用前被入口硬门拦下；
//   2. price=25 过入口的正样本能把凭证交到新建的 pick，不触发“入口资格不变量破坏”。
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const SOURCE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CANDIDATE_LEVEL_PAID_TOOLS = new Set([
  'product_detail',
  'product_traffic_terms',
  'product_search_from_name',
  'product_trend',
  'product_sp_ad_structure',
  'patent_search_from_keyword',
  'product_search',
]);

function makeWorkspace() {
  const temp = mkdtempSync(join(tmpdir(), 'sorftime-blueocean-e2e-'));
  const copy = join(temp, 'selection-engine');
  cpSync(SOURCE_ROOT, copy, {recursive: true});
  return {temp, copy, runner: join(copy, 'tests', '_blueocean-qualification-e2e-runner.mjs')};
}

function runInWorkspace(
  ws,
  scenario,
  seed,
  extraArgs = [],
  {withoutDirections = false, fxRate = null, overrideArgs = null, balance = null} = {},
) {
  const {temp, runner} = ws;
  const callsPath = join(temp, 'fake-mcp-calls.json');
  const directionArgs = withoutDirections ? [] : ['--directions=qualification gate probe', `--seed=${seed}`];
  let args = overrideArgs
    ? [runner, ...overrideArgs]
    : [
        runner,
        '--seeds=1',
        '--markets=1',
        '--want=1',
        '--candidate-pool=1',
        // 扫描阶段会为候选检查留 120 次调用；上限太小会直接跳过入口，测不到真正的门。
        '--max=300',
        ...directionArgs,
        '--no-seller-sense',
        '--no-patent',
        '--no-same-goods-gate',
        '--account=0',
        '--ad-audit=0',
        '--patent-image-gate=0',
      ];
  if (!overrideArgs) {
    for (const extra of extraArgs) {
      const name = extra.replace(/^--/, '').split('=')[0];
      args = args.filter((a) => a !== `--${name}` && !a.startsWith(`--${name}=`));
      args.push(extra);
    }
  }
  const run = spawnSync(process.execPath, args, {
    cwd: temp,
    env: {
      ...process.env,
      BLUEO_QUALIFICATION_CALLS_OUT: callsPath,
      BLUEO_QUALIFICATION_SCENARIO: scenario,
      ...(fxRate === null ? {} : {BLUEO_QUALIFICATION_FX_RATE: String(fxRate)}),
      ...(balance === null ? {} : {BLUEO_QUALIFICATION_BALANCE: String(balance)}),
    },
    encoding: 'utf8',
    timeout: 110000,
  });
  const stdout = String(run.stdout ?? '');
  const stderr = String(run.stderr ?? '');
  const calls = existsSync(callsPath) ? JSON.parse(readFileSync(callsPath, 'utf8')) : [];
  let result = null;
  let md = null;
  const drops = [];
  const outBase = join(temp, 'out', 'blueocean');
  if (existsSync(outBase)) {
    const dirs = readdirSync(outBase, {withFileTypes: true})
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    if (dirs.length) {
      const runDir = join(outBase, dirs.at(-1));
      const resultPath = join(runDir, 'blueocean.json');
      if (existsSync(resultPath)) result = JSON.parse(readFileSync(resultPath, 'utf8'));
      const mdPath = join(runDir, 'blueocean.md');
      if (existsSync(mdPath)) md = readFileSync(mdPath, 'utf8');
      const dropsPath = join(runDir, 'drops.jsonl');
      if (existsSync(dropsPath)) {
        for (const line of readFileSync(dropsPath, 'utf8').trim().split('\n').filter(Boolean)) {
          drops.push(JSON.parse(line));
        }
      }
    }
  }
  return {status: run.status, signal: run.signal, stdout, stderr, calls, result, drops, md};
}

function runScenario(scenario, seed, extraArgs = [], options = {}) {
  const ws = makeWorkspace();
  try {
    return runInWorkspace(ws, scenario, seed, extraArgs, options);
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}

test('fake-MCP 端到端：入口判不合格的候选，0 次单品付费调用，最终名单为空', {timeout: 120000}, (t) => {
  const seed = 'qualification-e2e-reject';
  const run = runScenario('reject-price', seed);
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  const tools = run.calls.map((x) => x.tool);
  assert.ok(tools.includes('potential_product'), '流程没走到隐赚榜');
  const ppCalls = run.calls.filter((x) => x.tool === 'potential_product');
  assert.ok(ppCalls.length > 0, '没记到隐赚榜调用参数');
  for (const c of ppCalls) {
    assert.equal(c.args.price_min, 25, '隐赚榜服务端价格下限要跟本轮生效售价带走');
    assert.equal(c.args.price_max, 60, '隐赚榜服务端价格上限要跟本轮生效售价带走');
    assert.equal(c.args.month_sales_volume_min, 100, '月销下限要真的传给 potential_product');
  }
  assert.equal(run.result.indexFilters?.salesMin, 100, '报告要写实际传给隐赚榜的服务端筛选');
  assert.match(
    run.md ?? '',
    /隐赚榜服务端筛选（potential_product 实传）：价格 \$25–\$60、月销 ≥ 100/,
    '首次落盘的 md 要把实传的服务端筛选写对，不能写成没传',
  );
  assert.doesNotMatch(run.md ?? '', /隐赚榜服务端筛选：这一轮没传/);
  assert.ok(tools.includes('category_report'), '流程没走到类目体检（前置铺路没到位）');
  assert.ok(tools.includes('category_trend'), '流程没走到类目走势（前置铺路没到位）');
  assert.ok(!tools.includes('product_search'), '入口禁用了类目列表补货，不该调用 product_search');

  // 必须确认流程已经走到入口筛查，并留下 price=0 的淘汰记录；不是中途异常退出冒充“0 调用”。
  assert.ok(run.result, '没有找到这次离线运行的产物');
  assert.equal(run.result.funnel.rows, 1, '坏样本没进入入口筛查');
  assert.equal(run.result.queue.poolSize, 0, '坏样本不该过入口');
  assert.equal(run.result.queue.counts.qualified, 0, '坏样本不该进最终候选');
  assert.ok(
    run.drops.some((d) => d.asin === 'B0QUALFAKE1'),
    JSON.stringify(run.drops),
  );
  assert.ok(
    run.drops.some((d) => /有效售价|价格|报价/.test(JSON.stringify(d))),
    `淘汰原因没写明是价格问题：${JSON.stringify(run.drops)}`,
  );

  const forbidden = run.calls.filter((x) => CANDIDATE_LEVEL_PAID_TOOLS.has(x.tool));
  assert.deepEqual(forbidden, [], `入口不合格的候选竟触发了单品核查：${JSON.stringify(forbidden)}`);
  t.diagnostic(`坏样本 e2e 日志末段：${run.stdout.trim().split('\n').slice(-2).join(' | ')}`);
});

test('fake-MCP 端到端：正样本过入口后凭证能交到新建 pick，不抛“入口资格不变量破坏”', {timeout: 120000}, (t) => {
  const seed = 'qualification-e2e-pass';
  const run = runScenario('pass-entry', seed);
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, /入口资格不变量破坏/, '就是本次被复评打回的对象身份 bug');
  const tools = run.calls.map((x) => x.tool);
  assert.ok(tools.includes('product_detail'), '正样本没进入单品详情核查');
  assert.ok(tools.includes('product_traffic_terms'), '正样本没进入流量词核查');
  assert.ok(tools.includes('product_trend'), '正样本没进入单品走势核查');
  assert.ok(run.result, `正样本没有写出本轮产物\n${run.stdout}\n${run.stderr}`);
  assert.equal(run.result.funnel.rows, 1);
  assert.equal(run.result.funnel.gatePassed, 1, '正样本应该过了品级线');
  assert.equal(run.result.queue.poolSize, 1, '正样本应进入候选池');
  // 这轮故意 --account=0 --ad-audit=0 --no-patent：证据缺项不能停在“待人工”或一刀切淘汰，
  // 必须带 D 级缺口进入候选（只说明证据少，不是已证明能做）。
  assert.equal(run.result.queue.counts.qualified, 1);
  assert.equal(run.result.queue.counts.manual, 0);
  assert.match(run.stdout, /B0QUALGOOD1=passed/, '正样本没有走到批次核查并按等级放行');
  const graded = run.result.picks?.find((p) => p.asin === 'B0QUALGOOD1');
  assert.equal(graded?.weightKg, 0.3, '候选快照要留入口实重');
  assert.equal(graded?.dimWeightKg, 0.167, '候选快照要留入口体积重');
  assert.equal(graded?.chargeableWeightKg, 0.3, '候选快照要留入口计费重');
  assert.deepEqual(graded?.dimsCm, [10, 10, 10], '候选快照要留包装三围');
  const gradedData = (run.result.candidates ?? []).find((p) => p.asin === 'B0QUALGOOD1');
  assert.equal(gradedData?.chargeableWeightKg, 0.3, 'candidateData 也要留入口计费重');
  assert.equal(gradedData?.dimWeightKg, 0.167, 'candidateData 也要留入口体积重');
  assert.match(run.md ?? '', /入口计费重：实重 0\.3kg \/ 体积重 0\.167kg \/ 计费重 0\.3kg/);
  assert.match(run.md ?? '', /- B0QUALGOOD1：实重 0\.3kg \/ 体积重 0\.167kg \/ 计费重 0\.3kg/);
  assert.equal(graded?.grade?.letter, 'D');
  assert.ok(graded?.grade?.gaps?.some((g) => g.code === 'ACCOUNT_NOT_RUN'));
  assert.ok(graded?.grade?.gaps?.some((g) => g.code === 'PATENT_REVIEW_REQUIRED'));
  assert.ok(graded?.grade?.gaps?.some((g) => g.code === 'AD_AUDIT_DISABLED'));
  assert.equal(graded?.stageReviews?.length, 4);
  assert.ok(graded.stageReviews.every((r) => r.result === 'gap'));
  assert.match(graded.stageReviews.find((r) => r.stage === 'account')?.missing?.join('；'), /算账没开/);
  // FTO triage 钩子必须随流程跑：D 级候选也生成底稿，不是空摘要
  assert.equal(run.result.ftoTriage?.dir, 'fto-triage');
  assert.equal(run.result.ftoTriage?.items?.length, 1);
  t.diagnostic(`正样本 e2e 日志末段：${run.stdout.trim().split('\n').slice(-2).join(' | ')}`);
});

test('fake-MCP 端到端：称重 0.3kg 但包装 40×30×20cm → 体积重 4kg，入口按计费重超重淘汰', {timeout: 120000}, (t) => {
  const run = runScenario('volume-over', 'qualification-e2e-volume-over');
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  const tools = run.calls.map((x) => x.tool);
  assert.ok(tools.includes('product_detail'), '没有查详情就无从算体积重');
  assert.ok(!tools.includes('product_traffic_terms'), '计费重超线后不该再花流量词的钱');
  assert.equal(run.result.queue.poolSize, 0, '计费重超限的品不该进候选池');
  assert.equal(run.result.queue.counts.qualified, 0);
  const drop = run.drops.find((d) => d.asin === 'B0QUALGOOD1' && d.gate === '超重');
  assert.ok(drop, `没有记超重淘汰：${JSON.stringify(run.drops)}`);
  assert.ok(drop.tags.includes('weightKg=0.3'), JSON.stringify(drop.tags));
  assert.ok(drop.tags.includes('dimWeightKg=4'), JSON.stringify(drop.tags));
  assert.ok(drop.tags.includes('chargeableWeightKg=4'), JSON.stringify(drop.tags));
  t.diagnostic(`计费重 e2e 淘汰记录：${JSON.stringify(drop.tags)}`);
});

test('fake-MCP 端到端：缺 package_size_cm → DIMS_UNKNOWN 待核，不按超重淘汰、不进候选池', {timeout: 120000}, (t) => {
  const run = runScenario('dims-missing', 'qualification-e2e-dims-missing');
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  const tools = run.calls.map((x) => x.tool);
  assert.ok(tools.includes('product_detail'));
  assert.ok(!tools.includes('product_traffic_terms'), '缺包装尺寸待核后不该再花流量词的钱');
  assert.equal(run.result.queue.poolSize, 0);
  assert.equal(run.result.queue.counts.qualified, 0);
  assert.equal(run.result.queue.counts.earlyPending, 1);
  assert.ok(!run.drops.some((d) => d.asin === 'B0QUALGOOD1' && d.gate === '超重'), '缺尺寸是待核，不能写成超重淘汰');
  const pending = (run.result.evidencePending ?? []).find((x) => x.asin === 'B0QUALGOOD1');
  assert.ok(pending, '找不到入口待核记录');
  assert.deepEqual(pending.reasonCodes, ['DIMS_UNKNOWN']);
  assert.equal(pending.queueStage, 'weight');
  assert.match(pending.queueReason, /缺包装尺寸/);
  assert.match(run.md ?? '', /入口证据待核 1 条（缺变体数、重量、包装尺寸或上架月数）/);
  t.diagnostic(`缺尺寸待核记录：${JSON.stringify(pending.reasonCodes)} ${pending.queueReason}`);
});

test('fake-MCP 端到端：类目新品占比 2.7% + 老候选 → 新面孔淘汰，且没花详情/流量词的钱', {timeout: 120000}, (t) => {
  const run = runScenario('fresh-stale', 'qualification-e2e-fresh-stale');
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  const tools = run.calls.map((x) => x.tool);
  assert.ok(tools.includes('category_search_from_product_name'), '类目信号没补进来，门根本没有数据');
  assert.ok(!tools.includes('product_detail'), '新面孔判定不需要详情，不能先花 1 积分');
  assert.ok(!tools.includes('product_traffic_terms'));
  assert.equal(run.result.queue.poolSize, 0);
  const drop = run.drops.find((d) => d.asin === 'B0QUALGOOD1' && d.gate === '新面孔');
  assert.ok(drop, `没有记新面孔淘汰：${JSON.stringify(run.drops)}`);
  assert.ok(
    drop.tags.some((x) => /newProduct3mShare=2\.7%/.test(x)),
    JSON.stringify(drop.tags),
  );
  t.diagnostic(`新面孔淘汰记录：${JSON.stringify(drop.tags)}`);
});

test(
  'fake-MCP 端到端：类目新品占比 2.7% 但榜单缺上架日期 → AGE_UNKNOWN 待核，不淘汰也不进池',
  {timeout: 120000},
  (t) => {
    const run = runScenario('fresh-no-age', 'qualification-e2e-fresh-no-age');
    assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
    const tools = run.calls.map((x) => x.tool);
    assert.ok(!tools.includes('product_detail'), '缺上架月数转待核，不该再花详情钱');
    assert.equal(run.result.queue.counts.earlyPending, 1);
    assert.ok(!run.drops.some((d) => d.asin === 'B0QUALGOOD1' && d.gate === '新面孔'), '缺上架月数是待核，不能当淘汰');
    const pending = (run.result.evidencePending ?? []).find((x) => x.asin === 'B0QUALGOOD1');
    assert.deepEqual(pending.reasonCodes, ['AGE_UNKNOWN']);
    assert.equal(pending.queueStage, 'freshface');
    t.diagnostic(`缺上架月数待核：${pending.queueReason}`);
  },
);

test('fake-MCP 端到端：死水类目（平均评论 3000 + 新品 0%）在类目闸被淘汰，不进候选池', {timeout: 120000}, (t) => {
  const run = runScenario('dead-water', 'qualification-e2e-dead-water');
  assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
  const blocked = (run.result.blockedMarkets ?? []).find((m) => m.name === 'Qualification Probe Category');
  assert.ok(blocked, `死水类目没被拦：${JSON.stringify(run.result.blockedMarkets)}`);
  assert.ok(
    (blocked.why ?? []).some((w) => /老链接焊死/.test(w)),
    JSON.stringify(blocked.why),
  );
  assert.equal(run.result.queue.poolSize, 0);
  assert.equal(run.result.funnel.rows, 0, '类目被拦后不该再进入口扫描');
  t.diagnostic(`死水类目拦截原因：${(blocked.why ?? []).join('；')}`);
});

test(
  'fake-MCP 端到端：多子体候选延后月销带 → 列子体 → 查子体最高月销（2026-12-26 起子体趋势在流量词之后、单品走势之前）',
  {timeout: 120000},
  (t) => {
    const run = runScenario('multi-child-sales', 'qualification-e2e-multi-child');
    assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
    assert.ok(run.result, '没有找到这次离线运行的产物');
    const trendCalls = run.calls.filter((x) => x.tool === 'variation_sales_trend');
    assert.deepEqual(
      trendCalls.map((x) => x.args.asin),
      ['B0QUALCH001', 'B0QUALCH002'],
      '只查子体 ASIN，不查父体 ASIN / 榜单 ASIN',
    );
    assert.equal(run.calls.filter((x) => x.tool === 'product_variations').length, 1);
    const firstTrend = run.calls.findIndex((x) => x.tool === 'variation_sales_trend');
    const firstTraffic = run.calls.findIndex((x) => x.tool === 'product_traffic_terms');
    const firstWordTrend = run.calls.findIndex((x) => x.tool === 'product_trend');
    assert.ok(
      firstTrend > firstTraffic && firstTraffic > 0 && firstWordTrend > firstTrend,
      `2026-12-26 起子体月销排在流量词/经济预检/同款焊死之后、单品走势之前；实际顺序：${run.calls
        .map((x) => `${x.tool}${x.tool === 'variation_sales_trend' ? `(${x.args.asin})` : ''}`)
        .join(' → ')}\n淘汰：${JSON.stringify(run.drops)}`,
    );
    const cd = (run.result.candidates ?? []).find((x) => x.asin === 'B0QUALMULTI1');
    assert.ok(cd, '多子体候选应进入候选快照');
    assert.equal(cd.sales, 400, '取子体最高月销 400，不是榜单父体合计 5000');
    assert.equal(cd.salesFrom, 'variation_sales_trend');
    assert.equal(cd.salesChild?.asin, 'B0QUALCH002');
    assert.equal(cd.salesChild?.childrenTotal, 2);
    assert.equal(cd.salesChild?.childrenChecked, 2);
    assert.ok(
      !run.drops.some((d) => d.asin === 'B0QUALMULTI1'),
      `多子体合格候选不该被淘汰：${JSON.stringify(run.drops)}`,
    );
    t.diagnostic(`多子体 e2e：子体月销 ${cd.sales}（代表子体 ${cd.salesChild.asin}）`);
  },
);

test(
  'fake-MCP 端到端：详情缺 parent_asin、变体表把父体也列进来（空 Property）→ 父体不查不放行，仍选子体最高月销',
  {timeout: 120000},
  () => {
    const run = runScenario('multi-child-no-parent-asin', 'qualification-e2e-multi-child-fallback');
    assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
    assert.ok(run.result, '没有找到这次离线运行的产物');
    const trendAsins = run.calls.filter((x) => x.tool === 'variation_sales_trend').map((x) => x.args.asin);
    assert.deepEqual(
      trendAsins,
      ['B0QUALCH001', 'B0QUALCH002'],
      '父体 B0QUALMULTI1 虽出现在变体表里，也不能查它的趋势',
    );
    const cd = (run.result.candidates ?? []).find((x) => x.asin === 'B0QUALMULTI1');
    assert.ok(cd, '多子体候选应进入候选快照');
    assert.equal(cd.sales, 400);
    assert.equal(cd.salesFrom, 'variation_sales_trend');
    assert.equal(cd.salesChild?.asin, 'B0QUALCH002');
    assert.equal(cd.salesChild?.parentCheck, 'query_row_without_property', '要写清父/子判定依据');
    assert.ok(!run.drops.some((d) => d.asin === 'B0QUALMULTI1'), `不该被淘汰：${JSON.stringify(run.drops)}`);
  },
);

test(
  'fake-MCP 端到端：查询 ASIN 是子体、变体表仍列父体空 Property 行 → 父体不查不选（复评回归）',
  {timeout: 120000},
  () => {
    const run = runScenario('multi-child-child-query', 'qualification-e2e-multi-child-child-query');
    assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
    assert.ok(run.result, '没有找到这次离线运行的产物');
    const trendAsins = run.calls.filter((x) => x.tool === 'variation_sales_trend').map((x) => x.args.asin);
    assert.deepEqual(
      trendAsins,
      ['B0QUALCH001', 'B0QUALCH002'],
      '查询 ASIN 是子体 B0QUALCH001 时，也不能查变体表里的父体行 B0QUALMULTI1（空 Property）',
    );
    const cd = (run.result.candidates ?? []).find((x) => x.asin === 'B0QUALCH001');
    assert.ok(cd, '多子体候选应进入候选快照');
    assert.equal(cd.sales, 400, '不能选到父体（桩里父体趋势是 9999）');
    assert.equal(cd.salesChild?.asin, 'B0QUALCH002');
    assert.equal(cd.salesChild?.parentCheck, 'query_row_has_property');
    assert.ok(!run.drops.some((d) => d.asin === 'B0QUALCH001'), `不该被淘汰：${JSON.stringify(run.drops)}`);
  },
);

test(
  'fake-MCP 端到端：多子体拿不到子体月销 → 记 drop 且不再花单品走势的钱（流量词已在更早一步取过）',
  {timeout: 120000},
  () => {
    const run = runScenario('multi-child-no-trend', 'qualification-e2e-multi-child-none');
    assert.equal(run.status, 0, `子进程失败 status=${run.status} signal=${run.signal}\n${run.stdout}\n${run.stderr}`);
    assert.ok(run.result, '没有找到这次离线运行的产物');
    const drop = run.drops.find((d) => d.asin === 'B0QUALMULTI1');
    assert.ok(drop && drop.gate === '子体月销', `没拿到子体月销要记 drop 子体月销：${JSON.stringify(run.drops)}`);
    const tools = run.calls.map((x) => x.tool);
    assert.ok(tools.includes('product_variations'));
    assert.equal(tools.filter((x) => x === 'variation_sales_trend').length, 2, '两个子体都查过，空月点不放行');
    assert.ok(
      tools.includes('product_traffic_terms'),
      '2026-12-26 起流量词（5 分）在子体月销之前取：经济预检/同款焊死更便宜，先过它们',
    );
    assert.ok(!tools.includes('product_trend'), '子体月销没过就不该再花单品走势的钱');
    assert.equal(run.result.queue.poolSize, 0, '拿不到子体月销的候选不能进候选池');
  },
);

test('fake-MCP 端到端：品级/类目硬门不通过时，生产调用链真的停，不只测纯函数', {timeout: 120000}, (t) => {
  const productGate = runScenario('product-gate-fail', 'qualification-e2e-product-gate-fail');
  assert.equal(productGate.status, 0, `品级失败场景子进程失败\n${productGate.stdout}\n${productGate.stderr}`);
  assert.ok(productGate.result, '品级失败场景没有产物');
  assert.equal(productGate.result.funnel.rows, 1, '样本应走到入口筛查');
  assert.equal(productGate.result.funnel.gatePassed, 0, '品级闸说不过就不能计为过闸');
  assert.equal(productGate.result.queue.poolSize, 0, '品级闸说不过不能进候选池');
  assert.ok(
    productGate.drops.some(
      (d) => d.asin === 'B0QUALGATEF1' && d.gate === '品级' && /月销 20 < 100/.test(JSON.stringify(d)),
    ),
    `品级失败没写进淘汰记录：${JSON.stringify(productGate.drops)}`,
  );
  const productGateForbidden = productGate.calls.filter((x) => CANDIDATE_LEVEL_PAID_TOOLS.has(x.tool));
  assert.deepEqual(productGateForbidden, [], '品级闸说不过仍进入单品付费核查');

  const marketGate = runScenario('market-gate-fail', 'qualification-e2e-market-gate-fail');
  assert.equal(marketGate.status, 0, `类目失败场景子进程失败\n${marketGate.stdout}\n${marketGate.stderr}`);
  assert.ok(marketGate.result, '类目失败场景没有产物');
  assert.equal(marketGate.result.funnel.rows, 0, '类目闸说不过不该进入此类的入口筛查');
  assert.equal(marketGate.result.queue.poolSize, 0);
  assert.equal(marketGate.result.passedMarkets.length, 0, '类目闸说不过不能进 passedMarkets');
  assert.equal(marketGate.result.blockedMarkets.length, 1);
  assert.match(JSON.stringify(marketGate.result.blockedMarkets[0].why), /前三份额 60% > 50%/);
  const marketGateForbidden = marketGate.calls.filter((x) => CANDIDATE_LEVEL_PAID_TOOLS.has(x.tool));
  assert.deepEqual(marketGateForbidden, [], '类目闸说不过仍进入单品付费核查');
  t.diagnostic('品级/类目闸失败场景都停在付费前，0 次单品级付费工具调用');
});

test('fake-MCP 端到端：逆势类目小配额只放仅同比没过的类目并标 contrarian，配额 0 可关', {timeout: 120000}, (t) => {
  const on = runScenario('market-trend-quota', 'qualification-e2e-trend-quota');
  assert.equal(on.status, 0, `逆势配额场景子进程失败\n${on.stdout}\n${on.stderr}`);
  assert.ok(on.result, '逆势配额场景没有产物');
  assert.equal(on.result.passedMarkets.length, 1, '仅类目同比没过的类目要走小配额进 passed');
  assert.equal(on.result.passedMarkets[0].contrarian, true, '逆势放行的类目必须打 contrarian 标记');
  assert.equal(on.result.passedMarkets[0].contrarianCheapRows, 1, '记录便宜字段达标行数供核对');
  assert.equal(on.result.blockedMarkets.length, 0, '被配额放行的类目不再算 blocked');
  assert.match(on.md ?? '', /逆势类目小配额/);
  assert.match(on.md ?? '', /（逆势配额）/, '写回后的 md 类目表也要标出逆势配额');
  assert.ok(
    on.calls.some((x) => x.tool === 'product_detail'),
    '放行后要真的进到品级核查',
  );

  const off = runScenario('market-trend-quota', 'qualification-e2e-trend-quota-off', ['--contrarian-quota=0']);
  assert.equal(off.status, 0, `配额 0 场景子进程失败\n${off.stdout}\n${off.stderr}`);
  assert.ok(off.result, '配额 0 场景没有产物');
  assert.equal(off.result.passedMarkets.length, 0, '配额 0 时不能放行');
  assert.equal(off.result.blockedMarkets.length, 1);
  assert.ok(off.result.blockedMarkets[0].why.some((x) => /同比/.test(x)));
  assert.ok(!off.calls.some((x) => x.tool === 'product_detail'), '没放行不能进单品付费核查');
  t.diagnostic('逆势配额开/关都在 e2e 走通');
});

test('fake-MCP 端到端：逆势类目有预留名额，主通道填满候选池也会轮到', {timeout: 120000}, (t) => {
  const run = runScenario('contrarian-reserve', 'qualification-e2e-contrarian-reserve', [
    '--markets=2',
    '--candidate-pool=1',
    '--want=1',
  ]);
  assert.equal(run.status, 0, `预留名额场景子进程失败\n${run.stdout}\n${run.stderr}`);
  assert.ok(run.result, '预留名额场景没有产物');
  assert.equal(run.result.passedMarkets.length, 2, '一个正常类目 + 一个逆势类目都过了类目层');
  assert.equal(run.result.passedMarkets.filter((m) => m.contrarian === true).length, 1);
  const detailAsins = run.calls.filter((x) => x.tool === 'product_detail').map((x) => x.args.asin);
  assert.ok(detailAsins.includes('B0QUALQUOTA1'), '候选池只有 1 个名额时也要给逆势类目预留、轮到它');
  t.diagnostic(`预留名额场景 product_detail 查了：${detailAsins.join(', ')}`);
});

test('无进展重复闸：同方案上轮 0 合格，第二轮在发接口前被拦；--new-evidence 才放行', {timeout: 120000}, () => {
  const ws = makeWorkspace();
  const seed = 'progress-guard-e2e';
  const ledgerPath = join(ws.temp, 'out', 'audit', 'blueocean-attempts.jsonl');
  const readRecords = () =>
    readFileSync(ledgerPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  try {
    const first = runInWorkspace(ws, 'reject-price', seed);
    assert.equal(first.status, 0, `第一轮应正常跑完\n${first.stdout}\n${first.stderr}`);
    assert.ok(existsSync(ledgerPath), '跑完应写无进展试验账本');
    const records1 = readRecords();
    assert.equal(records1.length, 2);
    assert.deepEqual(
      records1.map((x) => x.state),
      ['started', 'completed'],
      '开工先记 started，结果和报告落盘后才记 completed',
    );
    assert.equal(records1[1].progressed, false);
    assert.equal(records1[1].qualified, 0);
    assert.ok(records1[1].keys.length >= 1);
    for (const k of records1[1].keys) assert.match(k, /^[a-f0-9]{64}$/);

    const second = runInWorkspace(ws, 'reject-price', seed);
    assert.equal(second.status, 1, '同方案第二轮应在开工前退出');
    assert.match(second.stderr, /无进展重复试验被拦截/);
    assert.match(second.stderr, /0 个合格候选/);
    assert.equal(second.calls.length, 0, '被拦截时一次接口工具都不能调');
    assert.equal(readRecords().length, 2, '被拦的那次不能写账本');

    const allowed = runInWorkspace(ws, 'reject-price', seed, [
      '--new-evidence=复验：上一轮修复完成后同一方案需要重新验证',
    ]);
    assert.equal(allowed.status, 0, `--new-evidence 应放行\n${allowed.stdout}\n${allowed.stderr}`);
    assert.ok(allowed.calls.length > 0, '放行后应真的执行');
    const records2 = readRecords();
    assert.equal(records2.length, 4);
    assert.equal(records2[3].state, 'completed');
    assert.equal(records2[3].progressed, false);
    assert.match(records2[3].newEvidence, /修复完成后/);

    const fourth = runInWorkspace(ws, 'reject-price', seed);
    assert.equal(fourth.status, 1, '带着声明重跑后仍 0 合格，下一次同方案还要拦');
    assert.equal(fourth.calls.length, 0);
    assert.equal(readRecords().length, 4, '再次被拦也不能写账本');

    const changedPlan = runInWorkspace(ws, 'reject-price', seed, ['--sales-min=90']);
    assert.equal(changedPlan.status, 0, `改了阈值就是新方案，不应被旧方案拦\n${changedPlan.stderr}`);
    assert.ok(changedPlan.calls.length > 0, '改阈值后的新方案应正常执行');
    assert.equal(readRecords().length, 6, '新方案应另记 started+completed 两笔');
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});

test('无进展重复闸：默认不传 --seed/--directions 的同一命令，第二轮同样会被拦', {timeout: 120000}, () => {
  const ws = makeWorkspace();
  const ledgerPath = join(ws.temp, 'out', 'audit', 'blueocean-attempts.jsonl');
  try {
    const first = runInWorkspace(ws, 'reject-price', 'unused', [], {withoutDirections: true});
    assert.equal(first.status, 0, `默认随机种子第一轮应正常跑完\n${first.stdout}\n${first.stderr}`);
    assert.ok(first.calls.length > 0);
    const afterFirst = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(afterFirst.length, 2);
    const second = runInWorkspace(ws, 'reject-price', 'unused', [], {withoutDirections: true});
    assert.equal(second.status, 1, '不带 seed 的同一条命令第二轮也要被拦');
    assert.match(second.stderr, /无进展重复试验被拦截/);
    assert.equal(second.calls.length, 0, '被拦截时一次接口工具都不能调');
    assert.equal(readFileSync(ledgerPath, 'utf8').trim().split('\n').length, 2, '被拦时不记新账');
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});

test(
  '无进展重复闸：--capital-cap 不随汇率变指纹；markets/candidate-pool/no-season/want/max/credit-budget 变了要放行',
  {timeout: 120000},
  () => {
    const ws = makeWorkspace();
    const seed = 'progress-guard-variants';
    try {
      const first = runInWorkspace(ws, 'reject-price', seed, ['--capital-cap=3000'], {fxRate: 7.0});
      assert.equal(first.status, 0, `--capital-cap 首轮应正常跑完\n${first.stderr}`);
      assert.ok(first.calls.length > 0);
      const sameAtNewFx = runInWorkspace(ws, 'reject-price', seed, ['--capital-cap=3000'], {fxRate: 7.1});
      assert.equal(sameAtNewFx.status, 1, '同一 --capital-cap 命令换了汇率也还是同方案，应被拦');
      assert.equal(sameAtNewFx.calls.length, 0);

      const baseline = runInWorkspace(ws, 'reject-price', seed);
      assert.equal(baseline.status, 0);
      for (const [label, args] of [
        ['markets', ['--markets=2']],
        ['candidate pool', ['--candidate-pool=2']],
        ['season switch', ['--no-season-gate']],
        ['want', ['--want=2']],
        ['max calls', ['--max=301']],
        ['credit budget', ['--credit-budget=15001']],
      ]) {
        const changed = runInWorkspace(ws, 'reject-price', seed, args);
        assert.equal(changed.status, 0, `改 ${label} 是另一个方案，不该被误拦\n${changed.stderr}`);
        assert.ok(changed.calls.length > 0, `改 ${label} 后应正常执行`);
      }
    } finally {
      rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    }
  },
);

function runIncidentArgs(ws, extraArgs = []) {
  let args = [
    '--site=US',
    '--seed=2026-12-17-r1',
    '--seeds=20',
    '--markets=30',
    '--want=3',
    '--candidate-pool=20',
    '--per-market-deep=8',
    '--patent-batch=5',
    '--credit-budget=10000',
    '--max=1200',
    // 事故当时外观法律状态默认核 5 件；2026-12-26 默认改成 3 件后，只有显式给 5 才是同一个旧方案。
    '--patent-image-lookups=5',
    // 事故当时默认只核 3 件；2026-12-21 默认改成 all 后，只有显式给 3 才是同一个旧方案。
    '--patent-legal-lookups=3',
    // 事故那一轮变体默认上限是 1（单规格）；2026-12-17 晚默认改成 3 后，
    // 只有显式给 --max-variations=1 才是同一个旧方案（不写就是新方案，不该被旧种子拦）。
    '--max-variations=1',
    // 事故当时默认重量上限是 1kg；2026-12-24 用户批准重量兜底线调到 2kg（并随资金上浮）后，
    // 只有显式给 --max-weight-kg=1 才是同一个旧方案（与上面专利数/变体数显式复现同一惯例）。
    '--max-weight-kg=1',
    // 2026-12-24：隐赚榜服务端筛选默认改成跟生效品级线；显式给 0 才是当时「不传服务端筛选」的旧方案。
    '--index-price-min=0',
    '--index-price-max=0',
    // 2026-12-20 默认线按用户定调放宽后，这些显式参数用来复现事故当时（2026-12-17）的旧阈值，保持 v2 方案 key 不变
    '--review-max=300',
    '--sales-min=100',
    '--sales-max=3000',
    '--age-max-months=24',
    '--price-min=15',
    '--price-max=40',
    '--rating-min=4',
    '--fee-share-max=30',
    '--ad-share-max=35',
    '--profile-text=个人卖家，10万元资金，没有供应链，不能做认证，毛利20%以上',
  ];
  for (const extra of extraArgs) {
    const name = extra.replace(/^--/, '').split('=')[0];
    args = args.filter((a) => a !== `--${name}` && !a.startsWith(`--${name}=`));
    args.push(extra);
  }
  return runInWorkspace(ws, 'reject-price', 'unused', [], {overrideArgs: args});
}

test(
  '无进展重复闸：同一 directions 重复跑仍被拦（2026-12-23 起手写方向词全用，不再有"没被取用的词"）',
  {timeout: 120000},
  () => {
    const ws = makeWorkspace();
    try {
      const first = runInWorkspace(ws, 'reject-price', 'progress-guard-dir-slice');
      assert.equal(first.status, 0, `首轮应正常跑完\n${first.stderr}`);
      const ledgerPath = join(ws.temp, 'out', 'audit', 'blueocean-attempts.jsonl');
      const completed = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
      assert.equal(completed.directions, 1, '手写的方向词全部生效');
      const second = runInWorkspace(ws, 'reject-price', 'progress-guard-dir-slice');
      assert.equal(second.status, 1, '同一方案重复跑应仍被拦');
      assert.match(second.stderr, /无进展重复试验被拦截/);
      assert.equal(second.calls.length, 0);
    } finally {
      rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    }
  },
);

test('显式 --seeds 非数字：真实入口直接报错，不静默回落默认值（评审 N2）', {timeout: 120000}, () => {
  const ws = makeWorkspace();
  try {
    const r = runInWorkspace(ws, 'reject-price', 'scan-bad-seeds', ['--seeds=abc']);
    assert.notEqual(r.status, 0, '应报错退出');
    assert.match(r.stderr, /--seeds 要正整数/);
  } finally {
    rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
});

test(
  '无进展重复闸：真实事故旧参数按 v2 种子拦住；只改 markets/candidate-pool/season/want 各自放行',
  {timeout: 120000},
  () => {
    const ws = makeWorkspace();
    try {
      const original = runIncidentArgs(ws);
      assert.equal(original.status, 1, '事故旧参数应被随库 v2 种子拦住');
      assert.match(original.stderr, /无进展重复试验被拦截/);
      assert.equal(original.calls.length, 0);
      for (const [label, args] of [
        ['markets', ['--markets=2']],
        ['candidate pool', ['--candidate-pool=2']],
        ['season switch', ['--no-season-gate']],
        ['want', ['--want=2']],
      ]) {
        const changed = runIncidentArgs(ws, args);
        assert.equal(
          changed.status,
          0,
          `事故旧方案只改 ${label} 应放行，不能再被旧 legacy 签名误拦\n${changed.stderr}`,
        );
        assert.ok(changed.calls.length > 0, `事故旧方案改 ${label} 后应接受新方案并执行`);
        assert.doesNotMatch(changed.stderr, /无进展重复试验被拦截/);
      }
    } finally {
      rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    }
  },
);

test(
  '无进展重复闸：同一条命令换余额（封顶后预算/词数不同）仍是同一方案——余额 9031 首轮 0 合格，余额降到 5000 第二轮仍被拦且 0 次接口调用',
  {timeout: 120000},
  () => {
    const ws = makeWorkspace();
    const seed = 'progress-guard-balance-cap';
    try {
      const first = runInWorkspace(ws, 'reject-price', seed, [], {balance: 9031});
      assert.equal(first.status, 0, `余额 9031 首轮应正常跑完\n${first.stdout}\n${first.stderr}`);
      assert.match(first.stdout, /余额预检：账户剩 9031 积分 → 本轮预算封顶 8531 积分/);
      assert.ok(
        first.calls.some((c) => c.tool === 'common_usage_query'),
        '余额预检走本轮内的免费查询',
      );
      const second = runInWorkspace(ws, 'reject-price', seed, [], {balance: 5000});
      assert.equal(second.status, 1, '同命令换余额也必须被无进展闸拦住（指纹按请求预算意图口径）');
      assert.match(second.stderr, /无进展重复试验被拦截/);
      assert.equal(second.calls.length, 0, '被拦时一次接口调用都不能有（余额预检在闸之后）');
    } finally {
      rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    }
  },
);

test(
  '余额封顶后前段即受预算守卫：余额 2000 → 预算 1500 起跑即打印生效上限，闭包按余额封顶口径不抬回 15000',
  {timeout: 120000},
  () => {
    const ws = makeWorkspace();
    try {
      const r = runInWorkspace(ws, 'reject-price', 'balance-cap-front-guard', [], {balance: 2000});
      assert.equal(r.status, 0, `余额 2000 应封顶到 1500 跑完\n${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /余额预检：账户剩 2000 积分 → 本轮预算封顶 1500 积分/);
      assert.match(r.stdout, /本轮积分硬预算上限：约 1500 积分/);
      assert.doesNotMatch(r.stdout, /本轮积分预算按核完需求自动配足/, '封顶后不得被闭包自动抬回 15000');
    } finally {
      rmSync(ws.temp, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    }
  },
);
