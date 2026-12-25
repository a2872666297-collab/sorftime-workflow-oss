// blueocean-stage34-output-wiring.test.mjs — 阶段 3/4 落盘顺序、报告渲染、接线与注册表（从 blueocean-stage34-integration.test.mjs 拆出）
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {offlineEnv} from './_offline.mjs';
import {tempDir} from './_tmpdir.mjs';
import {makeCtx, prodRow} from './_blueocean-stage34-helpers.mjs';

offlineEnv();

const {attachCompetitionStructure, syncStage34ToCandidateData} =
  await import('../programs/blueocean/stage34-competition.mjs');
const {attachFinalistVoicePack} = await import('../programs/blueocean/stage4-finalist-voice.mjs');
const {stage34ReportLines} = await import('../programs/blueocean/stage34-report.mjs');
const {competitionSummaryOf} = await import('../analyzers/competition-structure.mjs');
const {attachReferenceScores} = await import('../analyzers/reference-score.mjs');
const {writePreCandidateFiles} = await import('../programs/blueocean/run-output-stage.mjs');
const {blueoceanConsistencyIssues} = await import('../programs/blueocean/consistency.mjs');
const {metricSpec} = await import('../programs/blueocean/data-dictionary.mjs');

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const src = (rel) => readFileSync(join(REPO, rel), 'utf8');

function makePersistFixture() {
  const mk = (asin, nodeId, sales) => ({
    asin,
    title: `${asin} title`,
    marketNodeId: nodeId,
    market: `Cat-${nodeId}`,
    sales,
    direction: 'ruler',
    commercialStatus: 'pass',
    evidenceStatus: 'complete',
    patentHits: 0,
    ipManual: {cleared: true},
    account: {quote: {id: 'offer-shared'}, supplyGaps: []},
  });
  const items = [mk('B0P1', '101', 4200), mk('B0P2', '102', 160)];
  const candidateData = items.map((x) => ({...x}));
  return {picks: items, candidateData, DROP_LOG: []};
}

test('真实落盘顺序：阶段 3/4 字段 + sync 在 writePreCandidateFiles 前 → candidates.jsonl 与 blueocean.json 一致且 consistency 零问题', async () => {
  const ctx = makePersistFixture();
  const outDir = tempDir('stage34-persist-ok-');
  await attachCompetitionStructure(makeCtx(), ctx.picks, {
    cfg: {competitionEnabled: true, competitionMaxCats: 5},
    fetchCategoryProductsFn: async () => ({products: [prodRow(1, {asin: 'B0P1'}), prodRow(2), prodRow(3)]}),
  });
  attachReferenceScores(ctx.picks, {salesMin: 100});
  await attachFinalistVoicePack(
    makeCtx(),
    {picks: ctx.picks, candidateData: ctx.candidateData},
    {
      cfg: {voiceEnabled: true, voiceTop: 1, voiceFeatures: false, voiceQa: false},
      fetchReviewsFn: async () => ({reviews: [{star: 2, title: 'too soft', content: 'too soft'}]}),
      fetchCsFn: async () => ({summary: 'ok', topics: [{keyword: 'soft', mention: 20, positive: 5, negative: 15}]}),
    },
  );
  syncStage34ToCandidateData(ctx.picks, ctx.candidateData);
  writePreCandidateFiles({DROP_LOG: ctx.DROP_LOG, picks: ctx.picks, candidateData: ctx.candidateData}, {outDir});
  writeFileSync(
    join(outDir, 'blueocean.json'),
    JSON.stringify({
      picks: ctx.picks,
      candidates: ctx.candidateData,
      funnel: {released: ctx.picks.length},
      stage34: {ok: true},
    }),
    'utf8',
  );
  writeFileSync(
    join(outDir, 'blueocean.md'),
    `合格候选 ${ctx.picks.length} 个\n${ctx.picks.map((p) => p.asin).join(' ')}\n`,
    'utf8',
  );

  const rows = readFileSync(join(outDir, 'candidates.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  assert.ok(rows[0].competition && rows[0].competition.ok);
  assert.ok(rows[0].voicePack && rows[0].referenceScore);
  assert.deepEqual(blueoceanConsistencyIssues(outDir), []);
});

test('负面对照：先落 candidates.jsonl 后补 voicePack/competition 会被 consistency 抓到不一致', async () => {
  const ctx = makePersistFixture();
  const outDir = tempDir('stage34-persist-bad-');
  writePreCandidateFiles({DROP_LOG: [], picks: ctx.picks, candidateData: ctx.candidateData}, {outDir});
  ctx.picks[0].competition = competitionSummaryOf({ok: true, sampleSize: 100});
  ctx.picks[0].voicePack = {signal: {score: 0, level: 'neutral'}};
  ctx.candidateData[0].competition = ctx.picks[0].competition;
  ctx.candidateData[0].voicePack = ctx.picks[0].voicePack;
  writeFileSync(
    join(outDir, 'blueocean.json'),
    JSON.stringify({picks: ctx.picks, candidates: ctx.candidateData, funnel: {released: ctx.picks.length}}),
    'utf8',
  );
  writeFileSync(join(outDir, 'blueocean.md'), `合格候选 2 个\nB0P1 B0P2\n`, 'utf8');
  const issues = blueoceanConsistencyIssues(outDir);
  assert.ok(
    issues.some((s) => /candidates\.jsonl 第 1 条/.test(s)),
    `必须抓到先写后挂：${JSON.stringify(issues)}`,
  );
});

test('报告渲染：阶段 3/4 两节无 undefined/NaN、表格列数一致、>3000 回应与口碑风险标签可读', async () => {
  const picks = [
    {
      asin: 'HOT1',
      sales: 4200,
      salesOverHot: true,
      competition: competitionSummaryOf(
        {
          ok: true,
          nodeId: '9',
          categoryName: 'Bad|Cat\nName',
          sampleSize: 100,
          top3BrandSharePct: 70,
          candidatePositions: [{asin: 'HOT1', salesOverHot: true, candidateSales: 4200}],
          signals: [{level: 'caution', code: 'b', text: '品牌集中偏高'}],
        },
        {asin: 'HOT1'},
      ),
    },
  ];
  // 注意 analyzeCategoryCompetition 的 candidatePositions 字段名是 candidateSales，不是顶层 sales
  const md = stage34ReportLines({
    stage34: {
      competition: {
        enabled: true,
        maxCats: 8,
        candidatesConsidered: 1,
        nodesTotalDistinct: 1,
        nodesChecked: 1,
        nodesOk: 1,
        creditsEstimate: 10,
        nodes: [{ok: true, nodeId: '9', categoryName: 'Bad|Cat', sampleSize: 100, signals: []}],
      },
      voice: {
        enabled: true,
        topN: 1,
        checkedCount: 0,
        creditsEstimate: 0,
        voiceFeaturesEnabled: false,
        qaEnabled: false,
        notes: [],
      },
    },
    picks,
  }).join('\n');
  assert.doesNotMatch(md, /\b(undefined|NaN)\b/);
  assert.ok(md.includes('>3000') && md.includes('Bad／Cat'), '竖线转义且 >3000 回应出现');
  // 连续表块列数一致性校验
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('|')) continue;
    let j = i;
    while (j < lines.length && lines[j].startsWith('|')) j++;
    const cols = new Set(lines.slice(i, j).map((l) => l.split('|').length));
    assert.equal(cols.size, 1, `表块列数不一致：${lines.slice(i, j).join(' // ')}`);
    i = j - 1;
  }
});

test('接线与字典：blueocean.mjs 调用顺序正确、新参数都在 KNOWN_FLAGS 白名单、--help 与 CLI 白名单实测、字典 rank/gate 如实', () => {
  const s = src('selection-engine/programs/blueocean.mjs');
  const mainBody = s.slice(s.indexOf('export async function main()'));
  const iEntry = mainBody.indexOf('runEntryScreen(ctx)');
  const iComp = mainBody.indexOf('attachCompetitionStructure(ctx, ctx.picks');
  const iWeight = mainBody.indexOf('runWeightRank(ctx)');
  assert.ok(
    iEntry > 0 && iComp > iEntry && iWeight > iComp,
    '阶段 3 富化必须在 runEntryScreen 之后、runWeightRank 之前',
  );

  const iOut = mainBody.indexOf('await prepareOutput(ctx)');
  const iVoice = mainBody.indexOf('attachFinalistVoicePack(ctx, {picks, candidateData}');
  const iSync = mainBody.indexOf('syncStage34ToCandidateData(picks, candidateData)');
  const iPre = mainBody.indexOf('writePreCandidateFiles(ctx, {outDir})');
  const iQual = mainBody.indexOf('attachQualificationStates(picks');
  assert.ok(
    iOut > 0 && iVoice > iOut && iSync > iVoice && iQual > iSync && iPre > iQual,
    '口碑挂载与同步必须先于三状态挂载，且全部在 writePreCandidateFiles 落盘之前',
  );

  for (const key of [
    'competition.sampleShares',
    'competition.newEntrantWindows',
    'competition.reviewSellerPriceMix',
    'reference.programScore',
  ]) {
    const m = metricSpec(key);
    assert.ok(m, `字典缺 ${key}`);
    assert.equal(m.usedIn.gate, false);
    assert.equal(m.usedIn.rank, true, `${key} 已真实接入排序参考应标 rank:true`);
    assert.equal(m.usedIn.report, true);
  }
  for (const key of [
    'voice.reviewPainThemes',
    'voice.customersSayCleaned',
    'voice.similarFeaturesCoverage',
    'voice.buyerQuestionsPack',
  ]) {
    const m = metricSpec(key);
    assert.equal(m.usedIn.gate, false);
    assert.equal(m.usedIn.rank, false, `${key} 不改动排序顺序必须保持 rank:false`);
  }

  const env = {...process.env};
  delete env.NODE_V8_COVERAGE;
  delete env.NODE_TEST_CONTEXT;
  const help = spawnSync(process.execPath, ['selection-engine/programs/blueocean.mjs', '--help'], {
    cwd: REPO,
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(help.status, 0, `blueocean --help 失败：${help.stderr}`);
  assert.ok(help.stdout.includes('--no-competition-structure') && help.stdout.includes('--voice-top=3'));
  assert.ok(!help.stdout.includes('--sales-min=30 --sales-max=3000'), '帮助文本不能再写旧的 sales-min=30 默认');

  const bad = spawnSync(
    process.execPath,
    [
      'selection-engine/programs/blueocean.mjs',
      '--voice-top=3',
      '--competition-max-cats=2',
      '--voice-qa',
      '--not-a-real-flag-xyz',
    ],
    {cwd: REPO, env, encoding: 'utf8', timeout: 20000},
  );
  assert.equal(bad.status, 2, '未知参数必须拒绝退出 2');
  assert.ok(bad.stderr.includes('not-a-real-flag-xyz'));
  assert.ok(!bad.stderr.includes('voice-top'), '已登记的 --voice-top 不能被误判为未知参数');
  assert.ok(!bad.stderr.includes('competition-max-cats'));
  assert.ok(!bad.stderr.includes('voice-qa'));
});

test('平台注册表能力绑定：fn 严格等于真实导出函数（无包壳逻辑），且卖家入口 ask.json 参数表放行新开关', async () => {
  const {getAdapter} = await import('../platforms/index.mjs');
  const {capabilityOf, callCapability} = await import('../platforms/core/protocol.mjs');
  const catalogMod = await import('../platforms/amazon/catalog.mjs');
  const productMod = await import('../platforms/amazon/product.mjs');
  const cliMod = await import('../platforms/amazon/cli.mjs');
  const adapter = await getAdapter('amazon');
  const expected = {
    'market.categoryTopProducts': catalogMod.fetchCategoryProducts,
    'product.similarFeatures': catalogMod.fetchSimilarFeatures,
    'product.reviews': productMod.fetchProductReviews,
    'product.customersSay': productMod.fetchCustomersSay,
    'cli.buyerQuestions': cliMod.fetchBuyerQuestions,
  };
  for (const [capName, fn] of Object.entries(expected)) {
    const entry = capabilityOf(adapter, capName);
    assert.ok(entry, `能力 ${capName} 必须在 amazonAdapter 注册`);
    assert.equal(entry.fn, fn, `${capName} 必须直接引用原导出函数本身`);
    assert.equal(typeof callCapability, 'function');
  }

  const {validateAsk} = await import('../programs/ask.mjs');
  const ask1 = validateAsk({
    stages: [1],
    params: {'voice-top': 2, 'competition-max-cats': 5, 'no-competition-structure': true, 'no-voice-pack': true},
  });
  assert.equal(ask1.ok, true, `选品入口应放行合并后的蓝海新参数：${(ask1.errors ?? []).join('；')}`);

  // market 程序的 from-run / asins 也必须被参数表放行（通过 --from-run 跑 market structure/voice）
  const w = JSON.parse(readFileSync(join(REPO, 'workflows.json'), 'utf8'));
  const marketStage = w.stages.find((s) => s.program === 'market');
  if (marketStage?.num !== undefined) {
    const askM = validateAsk({
      stages: [marketStage.num],
      params: {'from-run': 'out/example', asins: 'B0A', node: '123'},
    });
    assert.equal(askM.ok, true, `market 视角参数 from-run/asins 不应被卖家入口拒掉：${(askM.errors ?? []).join('；')}`);
  }
});
