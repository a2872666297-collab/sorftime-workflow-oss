// blueocean-sales-history.test.mjs — 阶段 2（实测后定稿）：ASIN 销量窗口 30/90/180 天由趋势月序列推
// 背景：CLI AsinSalesVolume 实测是近 21–29 天的逐日"月销披露快照"，不能相加当窗口销量（详见 docs/蓝海数据升级-阶段2-实测记录.md）。
// 全离线：纯函数 + 渲染 + 落盘顺序行为验证（含负面对照）+ 源码接线断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';

offlineEnv();
const {attachSalesHistory, salesHistoryLines, salesHistoryOf, seriesOfPick} =
  await import('../programs/blueocean/sales-history.mjs');
const {attachQualificationStates} = await import('../programs/blueocean/qualification-states.mjs');
const {writePreCandidateFiles} = await import('../programs/blueocean/run-output-stage.mjs');
const {blueoceanConsistencyIssues} = await import('../programs/blueocean/consistency.mjs');
const {dictionaryMarkdown, metricSpec} = await import('../programs/blueocean/data-dictionary.mjs');

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const src = (rel) => readFileSync(REPO + '/' + rel, 'utf8');
const AS_OF = '2026-12-23';
/** 显式按 {YYYY-MM: sales} 构造月点，避免数组下标与日历月对错位 */
const mp = (obj) => Object.entries(obj).map(([period, sales]) => ({period, sales}));

test('30/90/180 窗口：只取日历月连续完整月，最近完整月=观察月前一月，近90=前1–3月，近180=前1–6月', () => {
  const p = {
    trendPoints: mp({
      '2026-06': 10,
      '2026-07': 20,
      '2026-08': 30,
      '2026-09': 40,
      '2026-10': 50,
      '2026-11': 60,
      '2026-12': 999,
    }),
  };
  const h = salesHistoryOf(p, {asOf: AS_OF});
  assert.equal(h.ok, true);
  assert.equal(h.source, 'product_trend');
  assert.equal(h.months, 7);
  assert.equal(h.fullMonths, 6, '当月那一格（滚动30天）不当完整月');
  assert.deepEqual(h.latestFull, {period: '2026-11', sales: 60});
  assert.equal(h.w30.ok, true);
  assert.equal(h.w30.sum, 60);
  assert.equal(h.w30.period, '2026-11');
  assert.equal(h.w90.ok, true);
  assert.equal(h.w90.sum, 150, '40+50+60');
  assert.equal(h.w90.avg, 50);
  assert.deepEqual(h.w90.periods, ['2026-09', '2026-10', '2026-11']);
  assert.equal(h.w180.ok, true);
  assert.equal(h.w180.sum, 210);
  assert.equal(h.w180.avg, 35);
  assert.equal(h.trendPct, 150, '近 3 月合计 150 vs 前 3 月合计 60 → +150%');
  assert.equal(h.trendWhy, null);
});

test('不足完整月写缺（不算部分合计）；只有当月滚动格不算完整月', () => {
  const h3 = salesHistoryOf({trendPoints: mp({'2026-09': 50, '2026-10': 50, '2026-11': 50})}, {asOf: AS_OF});
  assert.equal(h3.ok, true);
  assert.equal(h3.w30.ok, true);
  assert.equal(h3.w90.ok, true);
  assert.equal(h3.w180.ok, false);
  assert.equal(h3.w180.sum, null, '缺月时不给部分合计，防止把 3 个月合计误读成半年合计');
  assert.equal(h3.w180.avg, null);
  assert.deepEqual(h3.w180.periods, ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(h3.w180.missingPeriods, ['2026-06', '2026-07', '2026-08']);
  assert.match(h3.w180.why, /只有 3\/6 个完整月/);
  assert.equal(h3.trendPct, null);
  assert.match(h3.trendWhy, /窗口内只有 3\/6 个/);

  const onlyCurrent = salesHistoryOf({trendPoints: mp({'2026-12': 88})}, {asOf: AS_OF});
  assert.equal(onlyCurrent.fullMonths, 0);
  assert.equal(onlyCurrent.latestFull, null);
  assert.equal(onlyCurrent.w30.ok, false);
  assert.equal(onlyCurrent.w90.ok, false);
  assert.match(
    salesHistoryLines([{asin: 'B0C', salesHistory: onlyCurrent}]).join('\n'),
    /\| B0C \| 单品月销序列 \| 0 \| 缺（最近完整月 2026-11 无数据）/,
  );
});

test('重要 2：多子体双源时优先代表子体 salesChild.trend.points 且 label 带子体 ASIN；子体序列缺失不拿父体顶替', () => {
  const p = {
    asin: 'B0PARENT',
    trendPoints: mp({'2026-06': 900, '2026-07': 900, '2026-08': 900, '2026-09': 900, '2026-10': 900, '2026-11': 900}),
    salesChild: {
      asin: 'B0KID',
      monthlySales: 60,
      trend: {
        asin: 'B0KID',
        points: mp({'2026-06': 10, '2026-07': 20, '2026-08': 30, '2026-09': 40, '2026-10': 50, '2026-11': 60}),
      },
    },
  };
  assert.equal(seriesOfPick(p).source, 'variation_sales_trend');
  assert.match(seriesOfPick(p).label, /B0KID/);
  const h = salesHistoryOf(p, {asOf: AS_OF});
  assert.equal(h.source, 'variation_sales_trend');
  assert.equal(h.w30.sum, 60);
  assert.equal(h.w90.sum, 150, '取代表子体 40+50+60，不取父体 trendPoints');
  assert.equal(h.w180.sum, 210);
  const text = salesHistoryLines([{asin: 'B0PARENT', salesHistory: h}]).join('\n');
  assert.match(text, /\| B0PARENT \| 代表子体月销序列（B0KID） \|/);

  const noChildTrend = salesHistoryOf({...p, salesChild: {asin: 'B0KID', trend: null}}, {asOf: AS_OF});
  assert.equal(noChildTrend.ok, false);
  assert.equal(noChildTrend.source, 'variation_sales_trend');
  assert.match(noChildTrend.missing, /代表子体月销序列未落盘/);
  const noChildAsin = salesHistoryOf({asin: 'B0P', salesChild: {trend: null}}, {asOf: AS_OF});
  assert.match(noChildAsin.missing, /代表子体月销序列未落盘/, 'salesChild 极端缺 asin 时也写明代表子体序列未落盘');
  assert.match(
    salesHistoryLines([{asin: 'B0PARENT', salesHistory: noChildTrend}]).join('\n'),
    /代表子体月销序列（B0KID）.*代表子体月销序列未落盘/,
  );

  const old = salesHistoryOf({asin: 'B0OLD'}, {asOf: AS_OF});
  assert.equal(old.ok, false);
  assert.match(old.missing, /没有月销序列/);
  assert.equal(old.w30, null);
  assert.deepEqual(salesHistoryLines([{asin: 'B0OLD'}]), []);
});

test('重要 3：trendPct 文案分开写——前 3 月合计为 0 不写「不足 6 个完整月」；不足 6 月写实际月数', () => {
  const h = salesHistoryOf(
    {trendPoints: mp({'2026-06': 0, '2026-07': 0, '2026-08': 0, '2026-09': 10, '2026-10': 20, '2026-11': 30})},
    {asOf: AS_OF},
  );
  assert.equal(h.fullMonths, 6);
  assert.equal(h.trendPct, null);
  assert.match(h.trendWhy, /前 3 个完整月销量合计为 0，涨幅算不出/);
  assert.doesNotMatch(h.trendWhy, /不足 6 个完整月/);
  const row = salesHistoryLines([{asin: 'B0ZERO', salesHistory: h}]).find((l) => l.startsWith('| B0ZERO |'));
  assert.ok(row.includes('缺（前 3 个完整月销量合计为 0，涨幅算不出）'));
  assert.doesNotMatch(row, /不足 6 个完整月/);

  const h4 = salesHistoryOf(
    {trendPoints: mp({'2026-08': 10, '2026-09': 20, '2026-10': 30, '2026-11': 40})},
    {asOf: AS_OF},
  );
  assert.equal(h4.trendPct, null);
  assert.match(h4.trendWhy, /窗口内只有 4\/6 个/);
});

test('重要 4：按日历月回溯校验连续与时效——缺口不串月、窗口内缺月列出 periods、序列过旧标缺', () => {
  // 有 1 月但近 3 月（9/10/11）齐全：w90 只算 9–11 月，不把 1 月算进来；w180 因缺 6–8 月写缺
  const gapEarly = salesHistoryOf(
    {trendPoints: mp({'2026-01': 999, '2026-09': 10, '2026-10': 20, '2026-11': 30})},
    {asOf: AS_OF},
  );
  assert.equal(gapEarly.w90.ok, true);
  assert.equal(gapEarly.w90.sum, 60);
  assert.deepEqual(gapEarly.w90.periods, ['2026-09', '2026-10', '2026-11']);
  assert.equal(gapEarly.w180.ok, false);
  assert.deepEqual(gapEarly.w180.periods, ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(gapEarly.w180.missingPeriods, ['2026-06', '2026-07', '2026-08']);
  assert.equal(gapEarly.trendPct, null);

  // 近 90 天窗口内部缺 10 月：w90 必须写缺并列出 periods 与缺月（w30 只看 11 月自身齐全，仍为通过）
  const gapInside = salesHistoryOf({trendPoints: mp({'2026-09': 10, '2026-11': 30})}, {asOf: AS_OF});
  assert.equal(gapInside.w30.ok, true);
  assert.equal(gapInside.w90.ok, false);
  assert.equal(gapInside.w90.sum, null);
  assert.deepEqual(gapInside.w90.periods, ['2026-09', '2026-11']);
  assert.deepEqual(gapInside.w90.missingPeriods, ['2026-10']);
  assert.match(gapInside.w90.why, /缺 2026-10/);
  assert.match(
    salesHistoryLines([{asin: 'B0GAP', salesHistory: gapInside}]).join('\n'),
    /缺（2026-09–2026-11 只有 2\/3 个完整月，缺 2026-10）/,
  );

  // 序列止于 2026-06，观察月 2026-12：最近完整月不能拿 6 月冒充 ≈30 天
  const stale = salesHistoryOf({trendPoints: mp({'2026-05': 50, '2026-06': 60})}, {asOf: AS_OF});
  assert.equal(stale.w30.ok, false);
  assert.match(stale.w30.why, /最近完整月 2026-11 无数据，序列止于 2026-06/);
  assert.equal(stale.w90.ok, false);
  assert.match(stale.w90.why, /序列止于 2026-06/);
  assert.match(
    salesHistoryLines([{asin: 'B0STALE', salesHistory: stale}]).join('\n'),
    /\| B0STALE \| 单品月销序列 \| 2 \| 缺（最近完整月 2026-11 无数据，序列止于 2026-06） \|/,
  );

  // 跨年回溯（观察月 2026-03 → 近 3 月 2025-12/2026-01/2026-02，前 3 月 2025-09/10/11）
  const crossYear = salesHistoryOf(
    {trendPoints: mp({'2025-09': 1, '2025-10': 1, '2025-11': 2, '2025-12': 10, '2026-01': 20, '2026-02': 30})},
    {asOf: '2026-03-05'},
  );
  assert.deepEqual(crossYear.w90.periods, ['2025-12', '2026-01', '2026-02']);
  assert.equal(crossYear.w90.sum, 60);
  assert.equal(crossYear.w180.sum, 64);
  assert.equal(crossYear.trendPct, 1400, '(60-4)/4*100');
});

test('小 8 / 小 9：asOf 非法（含 13 月）全部窗口写缺不当完整月；负值与哨兵剔除，全哨兵写缺', () => {
  for (const bad of ['not-a-date', '2026-13-01', '']) {
    const h = salesHistoryOf({trendPoints: mp({'2026-11': 50, '2026-12': 88})}, {asOf: bad});
    assert.equal(h.ok, false, `asOf=${JSON.stringify(bad)} 应判无效`);
    assert.equal(h.fullMonths, 0);
    assert.equal(h.w30, null);
    assert.equal(h.w90, null);
    assert.match(h.missing, /观察日 asOf 无效/);
    assert.match(salesHistoryLines([{asin: 'B0BAD', salesHistory: h}]).join('\n'), /缺（观察日 asOf 无效/);
  }

  const sentinelPart = salesHistoryOf(
    {trendPoints: mp({'2026-09': 10, '2026-10': -1, '2026-11': 30, '2026-08': -9999})},
    {asOf: AS_OF},
  );
  assert.equal(sentinelPart.droppedPoints, 2, '-1 与 -9999 都剔除');
  assert.equal(sentinelPart.w90.ok, false, '10 月原是 -1 哨兵，剔除后该月算缺，不当 0 凑满 3 个月');
  assert.deepEqual(sentinelPart.w90.missingPeriods, ['2026-10']);

  const allSentinel = salesHistoryOf({trendPoints: mp({'2026-10': -1, '2026-11': -9999})}, {asOf: AS_OF});
  assert.equal(allSentinel.ok, false);
  assert.match(allSentinel.missing, /已剔除负值\/哨兵 2 个点/);

  const zeroReal = salesHistoryOf({trendPoints: mp({'2026-09': 0, '2026-10': 0, '2026-11': 0})}, {asOf: AS_OF});
  assert.equal(zeroReal.w90.ok, true, '真 0 保留，不当缺数');
  assert.equal(zeroReal.w90.sum, 0);
});

test('小 7 / 小 11：w30 与 w90/w180 字段形状一致；新旧混合时脚注写「略过 N 个无序列候选」', () => {
  const fullH = salesHistoryOf(
    {trendPoints: mp({'2026-06': 1, '2026-07': 1, '2026-08': 1, '2026-09': 1, '2026-10': 1, '2026-11': 1})},
    {asOf: AS_OF},
  );
  const keys = ['avg', 'have', 'missingPeriods', 'need', 'ok', 'period', 'periods', 'sum', 'why'];
  assert.deepEqual(Object.keys(fullH.w30).sort(), keys);
  assert.deepEqual(Object.keys(fullH.w90).sort(), keys);
  assert.deepEqual(Object.keys(fullH.w180).sort(), keys);

  const partialH = salesHistoryOf({trendPoints: mp({'2026-11': 9})}, {asOf: AS_OF});
  assert.deepEqual(Object.keys(partialH.w90).sort(), Object.keys(partialH.w30).sort());

  const picks = [
    {asin: 'B0A', trendPoints: mp({'2026-09': 10, '2026-10': 20, '2026-11': 30})},
    {
      asin: 'B0B',
      trendPoints: mp({'2026-06': 10, '2026-07': 20, '2026-08': 30, '2026-09': 40, '2026-10': 50, '2026-11': 60}),
    },
    {asin: 'B0OLD1'},
    {asin: 'B0OLD2'},
  ];
  attachSalesHistory(picks, {asOf: AS_OF});
  assert.equal(picks[1].salesHistory.w180.sum, 210);
  const text = salesHistoryLines(picks).join('\n');
  assert.match(text, /ASIN 销量窗口（由趋势月序列推算，自定口径；非平台官方日销；仅展示参考，不进门槛\/排序）/);
  assert.match(text, /\| B0A \| 单品月销序列 \| 3 \| 30 件（2026-11） \| 60 件（月均 20） \|/);
  assert.doesNotMatch(text, /\| B0OLD1 \|/);
  assert.doesNotMatch(text, /\| B0OLD2 \|/);
  assert.match(text, /另有 2 个候选未落盘月销序列（多为旧轮数据），已略过未列入上表，其销量窗口为「缺」而非 0/);
  assert.match(text, /CLI `AsinSalesVolume` 经 2026-12-23 实测是逐日的"月销披露快照"（5 积分\/次），不可相加/);
});

/** 造两个候选（带同一个 1688 offer 以覆盖 writePreCandidateFiles 内部改写 account 的分支） */
function makeStage2Fixture() {
  const trend = mp({'2026-06': 10, '2026-07': 20, '2026-08': 30, '2026-09': 40, '2026-10': 50, '2026-11': 60});
  const mk = (asin, quoteId) => ({
    asin,
    title: `${asin} title`,
    sales: 150,
    commercialStatus: 'pass',
    evidenceStatus: 'complete',
    patentHits: 0,
    ipManual: {cleared: true},
    trendPoints: trend.map((x) => ({...x})),
    account: {quote: {id: quoteId}, supplyGaps: []},
  });
  const candidateData = [mk('B0CANDA', 'offer-shared'), mk('B0CANDB', 'offer-shared')];
  const picks = [mk('B0CANDA', 'offer-shared'), mk('B0CANDB', 'offer-shared')];
  return {candidateData, picks, DROP_LOG: []};
}

function writeFakeResultAndMd(dir, picks, candidateData) {
  writeFileSync(
    join(dir, 'blueocean.json'),
    JSON.stringify({picks, candidates: candidateData, funnel: {released: picks.length}}),
    'utf8',
  );
  writeFileSync(
    join(dir, 'blueocean.md'),
    `# 测试轮次\n\n合格候选 ${picks.length} 个\n\n${picks.map((p) => p.asin).join('、')}\n`,
    'utf8',
  );
}

test('阻断 1 行为验证：attach 在 writePreCandidateFiles 前 → candidates.jsonl 带三状态与窗口且 consistency 通过', () => {
  const ctx = makeStage2Fixture();
  const outDir = tempDir('stage2-order-ok-');
  const asOf = AS_OF;
  attachQualificationStates(ctx.picks, {salesMin: 100});
  attachQualificationStates(ctx.candidateData, {salesMin: 100});
  attachSalesHistory(ctx.picks, {asOf});
  attachSalesHistory(ctx.candidateData, {asOf});
  writePreCandidateFiles(ctx, {outDir});
  writeFakeResultAndMd(outDir, ctx.picks, ctx.candidateData);

  const rows = readFileSync(join(outDir, 'candidates.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.ok(
      r.qualificationStates && r.qualificationStates.demand.state === 'pass',
      'candidates.jsonl 必须带 qualificationStates',
    );
    assert.ok(r.salesHistory && r.salesHistory.w90.sum === 150, 'candidates.jsonl 必须带 salesHistory');
  }
  assert.deepEqual(
    blueoceanConsistencyIssues(outDir),
    [],
    '修好的顺序下 candidates.jsonl 与 blueocean.json 必须零矛盾',
  );
});

test('阻断 1 负面对照（能抓到原 bug）：先 writePreCandidateFiles 再 attach → candidates.jsonl 与 blueocean.json 不一致', () => {
  const ctx = makeStage2Fixture();
  const outDir = tempDir('stage2-order-buggy-');
  // 原打回代码的顺序：先落 candidates.jsonl，后挂三状态与销量窗口，再写 blueocean.json
  writePreCandidateFiles(ctx, {outDir});
  attachQualificationStates(ctx.picks, {salesMin: 100});
  attachQualificationStates(ctx.candidateData, {salesMin: 100});
  attachSalesHistory(ctx.picks, {asOf: AS_OF});
  attachSalesHistory(ctx.candidateData, {asOf: AS_OF});
  writeFakeResultAndMd(outDir, ctx.picks, ctx.candidateData);

  const issues = blueoceanConsistencyIssues(outDir);
  assert.ok(
    issues.some((s) => /candidates\.jsonl 第 1 条/.test(s) && /与 blueocean\.json 的 candidates 不一致/.test(s)),
    `原顺序必须被 consistency 抓到不一致：${JSON.stringify(issues)}`,
  );
});

test('阻断 1 + 重要 5 + 接线：源码顺序断言（attach 早于 pre-candidate 落盘）、两份报告模板渲染、字典 rank:false 且文档一致', () => {
  const main = src('selection-engine/programs/blueocean.mjs');
  const idxPre = main.indexOf('\n  writePreCandidateFiles(ctx, {outDir});');
  const idxRes = main.indexOf('\n  writeResultFiles(ctx, {outDir,');
  assert.ok(idxPre > 0 && idxRes > idxPre, 'blueocean.mjs 应先 writePreCandidateFiles 再 writeResultFiles');
  for (const call of [
    'attachQualificationStates(picks, qualOpts)',
    'attachQualificationStates(candidateData, qualOpts)',
    'attachSalesHistory(picks, {asOf})',
    'attachSalesHistory(candidateData, {asOf})',
  ]) {
    const idx = main.indexOf(call);
    assert.ok(
      idx > 0 && idx < idxPre,
      `${call} 必须在 writePreCandidateFiles 之前（当前 idx=${idx}, idxPre=${idxPre}）`,
    );
  }
  assert.ok(main.indexOf('attachSalesHistory(picks') < main.indexOf('writeResultFiles('));

  for (const rel of [
    'selection-engine/programs/blueocean/run-report-candidates.mjs',
    'selection-engine/programs/blueocean/markdown-sections.mjs',
  ]) {
    assert.match(src(rel), /import \{salesHistoryLines\} from '\.\/sales-history\.mjs';/, rel);
    assert.match(src(rel), /L\.push\(\.\.\.salesHistoryLines\(picks\)\);/, rel);
  }

  const spec = metricSpec('sales.window30_90_180');
  assert.deepEqual(spec.usedIn, {gate: false, rank: false, report: true}, '未接排序输入，字典不得标 rank:true');
  assert.deepEqual(metricSpec('sales.asinSalesVolumeCli').usedIn, {gate: false, rank: false, report: false});

  const md = dictionaryMarkdown();
  assert.equal(
    md,
    readFileSync(REPO + '/docs/蓝海数据字典.md', 'utf8'),
    'docs/蓝海数据字典.md 必须由代码重新生成、保持一致',
  );
  const line = md.split('\n').find((l) => l.includes('sales.window30_90_180'));
  assert.ok(line.endsWith('| — | — | ✓ |'), `销量窗口在字典中应为门槛—/排序—/报告✓：${line}`);
  assert.match(md, /sales\.asinSalesVolumeCli/);
  assert.match(md, /不可相加/);

  assert.match(src('docs/蓝海选品.md'), /不进门槛\/排序/);
  assert.doesNotMatch(src('docs/蓝海选品.md'), /sales\.window30_90_180`（推算，展示\/排序参考）/);
  assert.match(src('docs/蓝海数据升级-阶段2-实测记录.md'), /不进硬门\/排序/);
});
