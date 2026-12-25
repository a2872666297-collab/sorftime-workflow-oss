// blueocean-data-stage1.test.mjs — 阶段 0（口径字典/四态/缺失语义）+ 阶段 1（月销额双轨、变体分布、漏斗行、月销序列留存）
// 全离线：纯函数 + 读仓库源码，不发请求、不写文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DATA_DICTIONARY,
  RESULT_STATES,
  assertResultState,
  dictionaryMarkdown,
  metricSpec,
  missingKind,
} from '../programs/blueocean/data-dictionary.mjs';
import {
  REVENUE_DIFF_FLAG_PCT,
  revenueCell,
  revenueFootnote,
  variantDistributionLines,
} from '../programs/blueocean/revenue-view.mjs';
import {funnelLines} from '../programs/blueocean/funnel.mjs';
import {pickQualification, qualificationLines} from '../programs/blueocean/qualification-states.mjs';
import {keywordRankingLines} from '../programs/blueocean/revenue-view.mjs';
import {blueoceanReferenceRankInput} from '../local/tasks.mjs';
import {blueoceanWeightRankInput} from '../local/tasks.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const src = (rel) => readFileSync(join(REPO, rel), 'utf8');

test('口径字典：字段齐全、关键词粒度与原始/推算分开写死', () => {
  assert.ok(DATA_DICTIONARY.length >= 20);
  const keys = new Set();
  for (const m of DATA_DICTIONARY) {
    assert.ok(m.key && m.label && m.entity && m.source?.tool && m.window && m.unit && m.kind && m.missing, m.key);
    assert.ok(['category', 'parent_asin', 'child_asin', 'keyword', 'variant', 'listing'].includes(m.entity), m.key);
    assert.ok(['raw', 'derived', 'estimate'].includes(m.kind), m.key);
    assert.ok(!keys.has(m.key), '指标 key 不重复：' + m.key);
    keys.add(m.key);
  }
  assert.equal(metricSpec('keyword.salesVolume90d').entity, 'keyword', '关键词 90 天购买量属于关键词粒度');
  assert.equal(metricSpec('keyword.purchaseCvr').entity, 'keyword', '关键词转化率属于关键词粒度');
  assert.equal(metricSpec('revenueRaw').kind, 'raw');
  assert.equal(metricSpec('revenueDerived').kind, 'derived', '推算月销额不得写成原始值');
  const md = dictionaryMarkdown();
  assert.match(md, /蓝海数据字典/);
  assert.match(md, /\| revenueRaw \|/);
  assert.equal(md.trim().split('\n').at(-1), '- `unavailable`：接口失败/数据不可得');
});

test('四态与缺失语义：0 是真零，-1 / -9999 是哨兵，null 是没取到', () => {
  assert.deepEqual(Object.keys(RESULT_STATES).sort(), ['dropped', 'passed', 'pending', 'unavailable']);
  assert.equal(assertResultState('passed'), 'passed');
  assert.throws(() => assertResultState('ok'), /未知结论状态/);
  assert.equal(missingKind(0), 'value');
  assert.equal(missingKind('0'), 'value');
  assert.equal(missingKind(null), 'missing');
  assert.equal(missingKind(undefined), 'missing');
  assert.equal(missingKind(''), 'missing');
  assert.equal(missingKind(-1), 'sentinel');
  assert.equal(missingKind(-9999), 'sentinel');
});

test('月销额双轨展示：推算值、原值差异 ≥15% 打 ⚠，缺失写缺', () => {
  assert.equal(REVENUE_DIFF_FLAG_PCT, 15);
  // 单子体一致：不标警
  assert.equal(
    revenueCell({revenue: 3810.7, revenueRaw: 3810.7, revenueDerived: 3810.7, revenueDiffPct: 0}),
    '$3810.7',
  );
  // 多子体：B0GY4FRWT1 真实样本（推算 1299.5 vs 原值 4600.23，差 ~71.8%）→ 打 ⚠
  const p2 = {asin: 'B0GY4FRWT1', revenue: 1299.5, revenueRaw: 4600.23, revenueDerived: 1299.5, revenueDiffPct: 71.8};
  assert.match(revenueCell(p2), /^\$1299\.5 ⚠$/);
  const foot = revenueFootnote([p2]);
  assert.ok(foot.some((l) => /月销额 = 实际月销/.test(l)));
  assert.ok(foot.some((l) => /不设独立硬门/.test(l)));
  assert.ok(
    foot.some((l) => /差 71\.8%/.test(l)),
    '差异要写进脚注',
  );
  assert.equal(revenueCell({revenue: null}), '缺');
  // 原值/推算都在但缺 revenueDiffPct 字段：脚注必须自己算出来，不能写 undefined%
  const noPct = {asin: 'B0NP', revenueRaw: 100, revenueDerived: 129.95, revenueDiffPct: undefined};
  assert.ok(revenueFootnote([noPct]).some((l) => /差 29\.9%/.test(l)));
  assert.ok(!revenueFootnote([noPct]).some((l) => /undefined/.test(l)));
  // 没有推算值、只剩接口原值：必须标出（接口原值），不能冒充"月销额=实际月销×售价"
  assert.equal(
    revenueCell({revenue: 4600.23, revenueBasis: 'listing_row', revenueRaw: 4600.23}),
    '$4600.23（接口原值）',
  );
  // 脚注的 flagged 与单元格同一判定：raw/derived 缺一不算差异
  assert.deepEqual(revenueFootnote([{asin: 'B0N', revenueRaw: 100, revenueDerived: null, revenueDiffPct: 50}]), [
    '> 月销额 = 实际月销（多子体取代表子体）× 售价（推算值）；接口原值另存 `revenueRaw`，不互相覆盖。',
    '> 月销额只做展示与交叉核对、排序参考，不设独立硬门（与月销线重复）。',
  ]);
  assert.doesNotMatch(revenueFootnote([p2]).join('\n'), /undefined|NaN/);
});

test('变体销量分布：用已存 checked 渲染，代表子体标"是"，父体不做相加', () => {
  const pick = {
    asin: 'B0GY4FRWT1',
    salesChild: {
      asin: 'B0GY47DK6C',
      monthlySales: 50,
      caliberLabel: '近 3 个完整月均值',
      parentCheck: 'detail_parent_asin',
      childrenChecked: 2,
      childrenTotal: 2,
      childrenOmitted: 0,
      checked: [
        {asin: 'B0G58WXDK8', ok: true, monthlySales: 16.7, property: 'Color:Pink,Style:Bow'},
        {asin: 'B0GY47DK6C', ok: true, monthlySales: 50, property: 'Color:Purple,Style:Butterfly'},
      ],
    },
  };
  const lines = variantDistributionLines([pick]);
  const text = lines.join('\n');
  assert.match(text, /父体合计不做相加/);
  assert.match(text, /\| B0GY4FRWT1 \| B0G58WXDK8 \| Color:Pink,Style:Bow \| 16\.7 \| 否 \| 已查 \|/);
  assert.match(text, /\| B0GY4FRWT1 \| B0GY47DK6C \| Color:Purple,Style:Butterfly \| 50 \| 是 \| 已查 \|/);
  assert.match(text, /查了 2\/2 个子体/);
  assert.deepEqual(variantDistributionLines([{asin: 'B0X'}]), [], '没有变体数据就不渲染');
});

test('漏斗表补齐便宜闸淘汰行，且 47 = 26 + 8 + 13 能对上', () => {
  const c = {
    rows: 360,
    gatePassed: 47,
    deepChecked: 26,
    cheapDrops: 8,
    skipped: 13,
    keywordBlocked: 0,
    imageChecked: 3,
    imagePaused: 0,
    imageGraded: 3,
    released: 3,
  };
  const text = funnelLines(c).join('\n');
  assert.match(text, /\| 便宜闸淘汰 \| 8 \|/);
  assert.match(text, /\| 过品级线 \| 47 \|/);
  assert.equal(c.gatePassed, c.deepChecked + c.cheapDrops + c.skipped, '过品级线 = 深检查 + 便宜闸 + 没轮到');
});

test('接线：候选带双轨月销额与月销序列；报告两处都带月销额列', () => {
  const pick = src('selection-engine/programs/blueocean/run-entry-pick.mjs');
  assert.match(pick, /revenueRaw/);
  // 缺月销不能 Number(null)→0（否则 revenueDerived=0 / $0 推算）
  assert.match(
    pick,
    /effectiveSales === null \|\| effectiveSales === undefined \|\| effectiveSales === '' \? null : num\(effectiveSales\)/,
  );
  assert.match(pick, /revenueDerived/);
  assert.match(pick, /trendPoints: Array\.isArray\(trendPoints\) \? trendPoints : \[\]/);
  const cand = src('selection-engine/programs/blueocean/run-entry-candidate.mjs');
  const candHelper = src('selection-engine/programs/blueocean/run-entry-helpers.mjs');
  assert.match(candHelper, /trendPoints = Array\.isArray\(parsed\.seriesPoints\)/);
  assert.match(cand, /trendPoints,/);
  const shared = src('selection-engine/programs/blueocean/candidate-table-parts.mjs');
  assert.ok(shared.includes('| 售价 | 月销 | 月销额 | 评论 |'), '共享表头缺月销额列');
  assert.ok(shared.includes('revenueFootnote(picks)'), '共享段缺口径脚注');
  for (const rel of [
    'selection-engine/programs/blueocean/run-report-candidates.mjs',
    'selection-engine/programs/blueocean/markdown-sections.mjs',
  ]) {
    const s = src(rel);
    assert.ok(s.includes('...CANDIDATE_TABLE_HEADER_LINES'), rel + ' 未展开使用共享表头');
    assert.ok(s.includes('${revenueCell(p, CUR)}'), rel + ' 缺月销额单元格');
    assert.ok(s.includes('variantDistributionLines(picks)'), rel + ' 缺变体分布表');
    assert.ok(s.includes('candidateDetailLines(picks)'), rel + ' 缺共用口径脚注段');
  }
});

test('三状态：需求按 100/300 线判；商业看预算；专利/视觉/商标未解决 = 上架待核不得算可执行', () => {
  assert.equal(pickQualification({sales: 50}).demand.state, 'fail');
  assert.equal(pickQualification({sales: 150}).demand.state, 'pass');
  assert.match(pickQualification({sales: 150}).demand.why, /100–299/);
  assert.match(pickQualification({sales: 500}).demand.why, /优先参考档/);
  assert.equal(pickQualification({}).demand.state, 'pending', '缺月销是待核不是淘汰/通过');

  const bizOk = {commercialStatus: 'pass', commercialBudget: {pass: true, status: 'passed'}};
  assert.equal(pickQualification({sales: 200, ...bizOk}).business.state, 'pass');
  assert.equal(
    pickQualification({sales: 200, commercialBudget: {pass: false, status: 'pending'}}).business.state,
    'pending',
  );
  assert.equal(pickQualification({sales: 200, commercialStatus: 'fail'}).business.state, 'fail');

  // 真实样本形态：专利在权命中阻塞、商标版权未核 → 上架待核，且不得 executable
  const p = {
    sales: 150,
    ...bizOk,
    patentImage: {blocking: 3},
    ipManual: {cleared: false, missing: ['trademark', 'copyright']},
    evidenceStatus: 'partial',
  };
  const q = pickQualification(p);
  assert.equal(q.listing.state, 'pending');
  assert.match(q.listing.why, /外观在权命中 3 件未核实/);
  assert.equal(q.executable, false);
  // 缺专利/证据状态 → 上架待核（缺证据不等于通过）
  const noPatent = {sales: 150, ...bizOk, ipManual: {cleared: true}};
  assert.equal(pickQualification(noPatent).listing.state, 'pending');
  assert.match(pickQualification(noPatent).listing.why, /未查不等于通过|缺失/);
  assert.equal(pickQualification(noPatent).executable, false);
  // 视觉复核失败真实字段 visionFailures（不是 visionFailed）
  const visFail = {
    sales: 150,
    ...bizOk,
    ipManual: {cleared: true},
    evidenceStatus: 'complete',
    patentImage: {blocking: 0, visionFailures: [{no: 1, error: '402'}]},
  };
  assert.equal(pickQualification(visFail).listing.state, 'pending');
  assert.match(pickQualification(visFail).listing.why, /视觉复核/);
  // 需求门槛跟随本轮实际 policy.salesMin（显式 --sales-min=50 时不把 80 判成淘汰）
  assert.equal(pickQualification({sales: 80}, {salesMin: 50}).demand.state, 'pass');
  assert.match(pickQualification({sales: 80}, {salesMin: 50}).demand.why, /50–299/);
  assert.equal(pickQualification({sales: 80}, {salesMin: 100}).demand.state, 'fail');
  // 三项齐全且证据完整、专利已查且无阻断才可执行
  const clean = {
    sales: 150,
    ...bizOk,
    ipManual: {cleared: true},
    evidenceStatus: 'complete',
    patentImage: {blocking: 0},
  };
  assert.equal(pickQualification(clean).executable, true);
  const lines = qualificationLines([{asin: 'B0X', ...p}]).join('\n');
  assert.match(lines, /\| B0X \| 通过 \| 通过 \| 待核实 \| 否 \|/);
  assert.match(lines, /不得标上架合格/);
  assert.deepEqual(qualificationLines([]), []);
});

test('自然关键词排名轨迹：从 adBill.ranking 渲染，缺/失败都能看，不冒充全词库', () => {
  const pick = {
    asin: 'B0X',
    adBill: {
      ranking: [
        {
          keyword: 'bone folder',
          summary: {
            total: 5,
            organic: 4,
            ad: 1,
            bestOrganic: {page: 1, position: 7, time: '2026-12-20 10:00'},
            latestTime: '2026-12-20 10:00',
          },
        },
        {keyword: 'paper scorer', error: '无数据'},
      ],
    },
  };
  const text = keywordRankingLines([pick]).join('\n');
  assert.match(text, /只覆盖广告账已查的主词/);
  assert.match(text, /\| B0X \| bone folder \| 第 1 页第 7 位 \| 2026-12-20 10:00 \| 5（自然 4 \/ 广告 1） \|/);
  assert.match(text, /\| B0X \| paper scorer \| 判不了 \|/);
  assert.deepEqual(keywordRankingLines([{asin: 'B0Y'}]), [], '没有排名数据就不渲染');
  assert.match(src('selection-engine/programs/blueocean/run-ads-screen.mjs'), /ranking: bill\.ranking \?\? \[\]/);
});

test('综合排序输入：月销额、BSR、券、原价差、需求档位进入两处排序模型输入', () => {
  const pick = {
    title: 'x',
    market: 'm',
    price: 30,
    sales: 320,
    revenueDerived: 9600,
    revenue: 9600,
    salesTier: 'priority',
    signals: {rank: 120, coupon: '10%', listPriceGapPct: 35},
  };
  for (const rel of ['selection-engine/local/tasks.mjs']) {
    const s = src(rel);
    assert.match(s, /'monthly_revenue_usd', p\?\.revenueDerived\]/);
    assert.match(s, /'bsr_rank', p\?\.signals\?\.rank/);
    assert.match(s, /'list_price_gap_pct', p\?\.signals\?\.listPriceGapPct/);
    assert.match(s, /'priority_demand'/);
    assert.match(s, /monthly_revenue_usd.*are better|higher monthly_revenue_usd/);
  }
  const ref = blueoceanReferenceRankInput([pick]).rows[0];
  assert.equal(ref.monthly_revenue_usd, 9600);
  assert.equal(ref.bsr_rank, 120);
  assert.equal(ref.list_price_gap_pct, 35);
  assert.equal(ref.priority_demand, 1);
  const wt = blueoceanWeightRankInput([pick]).rows[0];
  assert.equal(wt.monthly_revenue_usd, 9600);
  assert.equal(wt.priority_demand, 1);
});

test('月销带展示不出现 "100–null"：画像门槛文本与表格用 ≥ 100', () => {
  const src1 = src('selection-engine/programs/blueocean/entry-policy.mjs');
  assert.match(src1, /const bandText = \(lo, hi\) =>/);
  assert.match(src1, /bandText\(g\.value\.min, g\.value\.max\)/);
  assert.doesNotMatch(src1, /`\$\{g\.value\.min\}–\$\{g\.value\.max\}`/);
  assert.match(src1, /max === null \? `≥ \$\{min \?\? '\?'\}`/);
});
