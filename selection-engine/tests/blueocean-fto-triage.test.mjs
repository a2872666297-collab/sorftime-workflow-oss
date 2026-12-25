// tests/blueocean-fto-triage.test.mjs — FTO triage 底稿（离线，0 积分）
import test from 'node:test';
import {readBlueoceanSourceSync} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildFtoTriage, renderFtoTriageMarkdown, writeFtoTriage} from '../programs/blueocean/fto-triage.mjs';

const base = {
  asin: 'B0TEST0001',
  title: 'The Coaster Library',
  brand: 'PEGSORIX',
  market: 'Bar Coasters',
  price: 34.99,
  patentKeyword: 'coaster library',
  patentHits: 30,
  patentStatus: 'cleared',
  patentKeywordLevel: 'low',
  patentWeakHits: 0,
  patentStrongPending: 0,
  patentRelevanceReview: {
    applied: true,
    judged: 30,
    same: 0,
    related: 3,
    unrelated: 27,
    at: '2026-12-17T19:04:25.002Z',
    rows: [
      {
        no: 'US5823334A',
        title: 'Compact disc high friction bottom coaster',
        verdict: 'related',
        status: 'expired',
        reason: '光盘杯垫',
      },
      {
        no: 'US8983088B2',
        title: 'Set of interactive coasters',
        verdict: 'related',
        status: 'expired',
        reason: '互动杯垫',
      },
      {
        no: 'US20120250876A1',
        title: 'Set of interactive coasters',
        verdict: 'related',
        status: 'expired',
        reason: '同族',
      },
    ],
  },
  patentImage: {
    checkedAt: '2026-12-17T18:08:59.886Z',
    level: 'high',
    hits: 100,
    blocking: 5,
    verified: 5,
    failures: 0,
    independentReview: true,
    allBlocking: ['USD845075S', 'USD776979S', 'USD1071663S', 'USD878159S', 'USD811821S'].map((no) => ({
      no,
      title: 'Cup',
    })),
    visionReview: ['USD845075S', 'USD776979S', 'USD1071663S', 'USD878159S', 'USD811821S'].map((no) => ({
      no,
      verdict: 'C',
      confidence: 0.99,
      notes: '玻璃杯，错配',
    })),
  },
};

test('FTO triage：必须声明不是法律意见，含 TRO 证据表/外观缺口/商标/待律师问题', () => {
  const t = buildFtoTriage(base, {generatedAt: '2026-12-18T00:00:00.000Z'});
  assert.equal(t.kind, 'fto-triage-first-pass');
  assert.equal(t.notLegalOpinion, true);
  assert.equal(t.result.level, 'YELLOW', '有覆盖缺口不能判 GREEN');
  assert.ok(t.gaps.some((g) => g.includes('外观图搜命中 100 条') && g.includes('95 条未核')));
  assert.ok(t.gaps.some((g) => g.includes('单遍')));
  assert.ok(t.gaps.some((g) => g.includes('未拆实物')));
  assert.ok(t.gaps.some((g) => g.includes('拟用自有品牌')));
  assert.equal(t.utility.activeRelated.length, 0);
  assert.equal(t.design.blocking, 5);
  assert.equal(t.design.visionC, 5);
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /NOT AN OPINION/);
  assert.match(md, /这不是自由实施（FTO）法律意见/);
  assert.match(md, /TRO \/ 临时禁令风险证据表/);
  assert.match(md, /外观覆盖缺口/);
  assert.match(md, /商标排查/);
  assert.match(md, /Open questions（待律师问题清单）/);
  assert.match(md, /未检索（没有可用诉讼\/TRO 数据源/);
  assert.ok(!/已清权|保证安全|不侵权证明/.test(md.replace('不是“不侵权/安全”证明', '')));
  assert.ok(!/没有发现明显阻断项/.test(md), '免责声明不能与 RED 矛盾，也不能暗示已清');
  assert.match(md, /关键词 2026-12-18/);
  assert.match(md, /外观 2026-12-18/);
});

test('FTO triage：在权相关命中/视觉判 A/自有品牌同名都转 RED', () => {
  const active = buildFtoTriage({
    ...base,
    patentRelevanceReview: {
      ...base.patentRelevanceReview,
      rows: [{no: 'US1', title: 'Coaster', verdict: 'same', status: 'blocking'}],
    },
  });
  assert.equal(active.result.level, 'RED');
  assert.match(active.result.reason, /相关在权命中/);
  const activeMd = renderFtoTriageMarkdown(active);
  assert.match(activeMd, /Triage result: RED/);
  assert.ok(!/没有发现明显阻断项/.test(activeMd), 'RED 场景不得再写没有发现明显阻断项');

  const visionA = buildFtoTriage({
    ...base,
    patentImage: {...base.patentImage, visionReview: [{no: 'USD845075S', verdict: 'A', confidence: 0.9}]},
  });
  assert.equal(visionA.result.level, 'RED');
  assert.match(visionA.result.reason, /外观视觉判 A/);

  const brand = buildFtoTriage(base, {
    ownBrands: [{ok: true, brand: 'MyBrand', liveCount: 1, exactLive: [{wordmark: 'MYBRAND'}]}],
  });
  assert.equal(brand.result.level, 'RED');
  assert.ok(brand.gaps.some((g) => g.includes('同名在册商标')));

  const sameName = buildFtoTriage(base, {
    ownBrands: [{ok: false, brand: 'PEGSORIX', error: '与竞品列表品牌同名：私标不能沿用竞品品牌'}],
  });
  assert.ok(sameName.gaps.some((g) => g.includes('私标必须换名')));
  assert.match(renderFtoTriageMarkdown(sameName), /同名冲突，未查/);
});

test('FTO triage：ai.rows 没带状态时从 patentRisk.lookedUp 补真实法律状态，已核完的不能再说未核', () => {
  const rows = base.patentRelevanceReview.rows.map((r) => {
    const row = {...r};
    delete row.status;
    return row;
  });
  const lookedUp = rows.map((r) => ({no: r.no, status: 'expired', legalStatus: {bucket: 'expired'}}));
  const t = buildFtoTriage({
    ...base,
    patentRelevanceReview: {...base.patentRelevanceReview, rows},
    patentRisk: {verified: 3, failures: 0, lookedUp},
  });
  assert.equal(t.utility.activeRelated.length, 0);
  assert.equal(t.utility.expiredRelated.length, 3);
  assert.equal(
    t.gaps.some((g) => /关键词有 \d+ 条相关命中状态未核/.test(g)),
    false,
  );
  assert.equal(
    t.gaps.some((g) => /关键词专利未核清/.test(g)),
    false,
  );
});

test('FTO triage：不同商品与件数不串用写死的 B0 文案', () => {
  const t = buildFtoTriage({
    ...base,
    asin: 'B0OTHER001',
    title: 'Bamboo Drawer Organizer',
    market: 'Drawer Organizers',
    patentKeyword: 'bamboo drawer organizer',
    patentRelevanceReview: {
      applied: true,
      judged: 12,
      same: 0,
      related: 0,
      unrelated: 12,
      rows: [],
      at: '2026-12-17T19:04:25.002Z',
    },
    patentImage: {
      checkedAt: '2026-12-15T10:00:00.000Z',
      level: 'high',
      hits: 20,
      verified: 3,
      blocking: 2,
      failures: 0,
      allBlocking: [
        {no: 'USD1', title: 'Box'},
        {no: 'USD2', title: 'Tray'},
      ],
      visionReview: [
        {no: 'USD1', verdict: 'C', confidence: 0.9},
        {no: 'USD2', verdict: 'C', confidence: 0.9},
      ],
    },
  });
  const md = renderFtoTriageMarkdown(t);
  assert.ok(!md.includes('95 条'), '不能出现写死的 95 条');
  assert.ok(!md.includes('书本造型木质杯垫'), '不能出现 B0 商品名');
  assert.ok(!md.includes('外观在权 5 件'), '不能写死 5 件');
  assert.ok(!md.includes('外观 100 条'));
  assert.match(md, /命中 20 条/);
  assert.match(md, /17 条未核/);
  assert.match(md, /在权 2 件/);
  assert.match(md, /关键词 2026-12-18/);
  assert.match(md, /外观 2026-12-15/);
});

test('FTO triage：自有品牌已查且无同名时不再挂“未提供品牌”缺口', () => {
  const t = buildFtoTriage(base, {
    ownBrands: [
      {ok: true, brand: 'MyBrand', liveCount: 0, exactLive: [], note: '未检出同名在册商标（不是 clearance）'},
    ],
  });
  assert.ok(!t.gaps.some((g) => g.includes('拟用自有品牌')));
  assert.equal(t.trademark.ownBrandChecked, true);
  assert.match(renderFtoTriageMarkdown(t), /MyBrand/);
});

test('FTO triage：没有专利记录时也生成，缺口写清没查≠没风险，不声称用过检索工具', () => {
  const t = buildFtoTriage({asin: 'B0NOPAT', title: 'X', brand: 'B'}, {generatedAt: '2026-12-18T00:00:00.000Z'});
  assert.equal(t.result.level, 'YELLOW');
  assert.ok(t.gaps.some((g) => g.includes('没有专利检索记录')));
  assert.ok(t.gaps.some((g) => g.includes('没有外观图搜记录')));
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /没查 ≠ 没风险/);
  assert.match(md, /未做专利检索（没有检索记录）/);
  assert.match(md, /未检索（无日期记录）/);
  assert.ok(!md.includes('Sorftime patent_search_from_keyword'), '没检索不能声称用过检索工具');
  assert.ok(!md.includes('Sorftime patent_search_from_image'));
  assert.ok(!md.includes('USPTO'));
});

test('FTO triage：图搜失败占位对象不算做过图搜，不能判 GREEN', () => {
  const t = buildFtoTriage(
    {...base, patentImage: {level: 'unknown', reason: '没有主图，图搜不了'}, ftoStructureConfirmed: true},
    {ownBrands: [{ok: true, brand: 'MyBrand', liveCount: 0, exactLive: []}]},
  );
  assert.equal(t.result.level, 'YELLOW');
  assert.ok(t.gaps.some((g) => g.includes('没有外观图搜记录') && g.includes('没有主图')));
  assert.ok(!t.searchScope.tools.includes('patent_search_from_image'));
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /没有外观图搜记录（没查 ≠ 没风险）：没有主图/);
  assert.ok(!md.includes('命中 ? 条'));
  assert.ok(!md.includes('Sorftime patent_search_from_image'));
});

test('FTO triage：patentKeyword/patentStatus 本身不算检索证据', () => {
  const t = buildFtoTriage(
    {
      asin: 'B0NOSEARCH',
      title: 'X',
      brand: 'B',
      patentStatus: 'manual',
      patentKeyword: 'x',
      ftoStructureConfirmed: true,
    },
    {ownBrands: [{ok: true, brand: 'MyBrand', liveCount: 0, exactLive: []}]},
  );
  assert.equal(t.result.level, 'YELLOW');
  assert.match(t.searchScope.tools, /未做专利检索/);
  assert.equal(t.searchScope.keyword, null);
  assert.ok(t.gaps.some((g) => g.includes('没有专利检索记录')));
  assert.ok(t.gaps.some((g) => g.includes('专利状态为 manual')));
  assert.ok(t.gaps.some((g) => g.includes('没有外观图搜记录')));
  const md = renderFtoTriageMarkdown(t);
  assert.ok(!md.includes('Sorftime patent_search_from_keyword'));
  assert.match(md, /未检索（无日期记录）/);
});

test('FTO triage：有检索记录时不得误报“没有专利检索记录”，不能因拆分被降级', () => {
  const t = buildFtoTriage(
    {
      ...base,
      ftoStructureConfirmed: true,
      patentRelevanceReview: {...base.patentRelevanceReview, rows: [], related: 0, same: 0, unrelated: 30, judged: 30},
      patentImage: {
        checkedAt: '2026-12-17T18:08:59.886Z',
        level: 'low',
        hits: 5,
        blocking: 0,
        verified: 5,
        failures: 0,
        allBlocking: [],
        visionReview: [],
      },
    },
    {ownBrands: [{ok: true, brand: 'MyBrand', liveCount: 0, exactLive: []}]},
  );
  assert.match(t.searchScope.tools, /patent_search_from_keyword/);
  assert.equal(
    t.gaps.some((g) => g.includes('没有专利检索记录')),
    false,
  );
  assert.equal(t.result.level, 'GREEN');
});

test('blueocean 主流程把 FTO triage 固化进合格候选输出', () => {
  const src = readBlueoceanSourceSync();
  const runner = fs.readFileSync(new URL('../programs/blueocean/fto-run.mjs', import.meta.url), 'utf8');
  assert.match(src, /generateRunFtoTriages\(\{picks, candidateData, outDir, log\}\)/);
  assert.match(runner, /for \(const p of picks\) \{[\s\S]{0,500}writeFtoTriage\(\{outDir, candidate: p/);
  assert.match(src, /ftoTriage: \{dir: 'fto-triage', generated:/);
  assert.match(runner, /## FTO triage 底稿（自动生成，不是法律意见）/);
});

test('writeFtoTriage：写 fto-triage/<ASIN>.md 与 .json，摘要带文件与缺口数', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fto-triage-'));
  const r = writeFtoTriage({outDir: dir, candidate: base, generatedAt: '2026-12-18T00:00:00.000Z'});
  assert.equal(r.summary.result, 'YELLOW');
  assert.equal(r.summary.file, 'fto-triage/B0TEST0001.md');
  assert.ok(fs.existsSync(path.join(dir, 'fto-triage', 'B0TEST0001.md')));
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'fto-triage', 'B0TEST0001.json'), 'utf8'));
  assert.equal(j.notLegalOpinion, true);
  assert.equal(j.design.blocking, 5);
  assert.ok(Array.isArray(j.openQuestions) && j.openQuestions.length >= 3);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('FTO 底稿：自动第二遍无对应特征仍保留真实在权命中并写“待律师核”，不抹成未发现', () => {
  const rows = [{no: 'USACTIVE1', title: 'Container assembly', verdict: 'same', status: 'blocking'}];
  const t = buildFtoTriage({
    ...base,
    patentRelevanceReview: {...base.patentRelevanceReview, judged: 1, same: 1, related: 0, unrelated: 0, rows},
    patentUtilityClaims: [
      {
        no: 'USACTIVE1',
        claimsAnalyzed: true,
        autoReview: {
          verdict: 'no_corresponding_features',
          confidence: 1,
          reason: '商品是卡扣箱，不具备螺纹环',
          missingFeatures: ['带内螺纹的环'],
        },
      },
    ],
  });
  assert.equal(t.utility.activeRelated.length, 1, '自动复核不是律师意见，FTO 不能把在权命中删掉');
  assert.equal(t.utility.autoClaimReviews[0].no, 'USACTIVE1');
  assert.equal(t.result.level, 'RED');
  assert.ok(t.gaps.some((g) => /自动第二遍暂判.*无对应技术特征.*待律师核/.test(g)));
  const md = renderFtoTriageMarkdown(t);
  assert.match(md, /USACTIVE1/);
  assert.match(md, /自动第二遍暂判/);
});
