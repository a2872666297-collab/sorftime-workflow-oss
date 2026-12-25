// coverage-f009-audit.test.mjs — 审计发现 F-009：selection-engine/audit/ 下 44 个原本"无关联测试"目标的离线覆盖。
//
// 口径（全部离线、不写仓库任何真实文件、不调任何真实接口/付费通道）：
//   · 这 44 个都是顶层执行的 CLI 脚本（多数一加载就读 process.argv 或直接跑），不能安全 import；
//     每个脚本都复制到临时镜像（makeSelectionMirror）里用 node 子进程真实执行，读到的仓库依赖是只读 junction，
//     产生的 out/ 或 docs/ 都落在临时目录；
//   · 有参数校验的走缺参数/非法参数路径；离线可算的造最小夹具真跑到结果（退出码 + 输出/产物断言）；
//   · 需要真接口的（direction-words-check、verify-blue-ocean-chain）只走参数校验/不可达本地端点，绝不发外部请求；
//   · 变异关联方式：本文件在 AUDIT_REL 里列出全部 44 个仓库相对路径，并且本文件起 node 子进程执行它们，
//     scripts/evals/mutation-all.mjs 识别为 spawn 关联（不是 // import 注释伪造）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {makeSelectionMirror, runNode, writeJson, writeText} from './_f009-cli.mjs';
import {buildMutationPlan, stripComments} from '../../scripts/evals/mutation-all.mjs';
import {tempDir} from './_tmpdir.mjs';

/** 44 个目标（仓库相对路径） */
const AUDIT_REL = [
  'selection-engine/audit/ali1688-health.mjs',
  'selection-engine/audit/backtest-screen.mjs',
  'selection-engine/audit/blueocean-b-image-patent.mjs',
  'selection-engine/audit/blueocean-b-keyword-patent.mjs',
  'selection-engine/audit/blueocean-writeback.mjs',
  'selection-engine/audit/check-patent-image.mjs',
  'selection-engine/audit/cli-verify.mjs',
  'selection-engine/audit/compare-runs.mjs',
  'selection-engine/audit/competitors-by-word.mjs',
  'selection-engine/audit/deadweight.mjs',
  'selection-engine/audit/direction-words-check.mjs',
  'selection-engine/audit/dive-leads.mjs',
  'selection-engine/audit/entry-headroom-research.mjs',
  'selection-engine/audit/exclusion-power.mjs',
  'selection-engine/audit/fto-triage.mjs',
  'selection-engine/audit/index-price-holdout.mjs',
  'selection-engine/audit/index-profile-crosscheck.mjs',
  'selection-engine/audit/lead-evidence.mjs',
  'selection-engine/audit/legal-review.mjs',
  'selection-engine/audit/light-form-prior.mjs',
  'selection-engine/audit/monitor-probe.mjs',
  'selection-engine/audit/olddata-weight-backfill.mjs',
  'selection-engine/audit/olddata-weight-rank.mjs',
  'selection-engine/audit/patent-keyword-opt.mjs',
  'selection-engine/audit/physical-prior-build.mjs',
  'selection-engine/audit/picks-provenance.mjs',
  'selection-engine/audit/profile-preview.mjs',
  'selection-engine/audit/recheck-evidence.mjs',
  'selection-engine/audit/rival-word-eval.mjs',
  'selection-engine/audit/same-goods-eval.mjs',
  'selection-engine/audit/seller-lens-eval.mjs',
  'selection-engine/audit/seller-lens-gaps.mjs',
  'selection-engine/audit/tool-usage.mjs',
  'selection-engine/audit/trademark-check.mjs',
  'selection-engine/audit/trend-cache-from-raw.mjs',
  'selection-engine/audit/validation-human-kit.mjs',
  'selection-engine/audit/validation-ledger.mjs',
  'selection-engine/audit/validation-pilot-a.mjs',
  'selection-engine/audit/verify-blue-ocean-chain.mjs',
  'selection-engine/audit/verify-index-by-category.mjs',
  'selection-engine/audit/vision-bridge.mjs',
  'selection-engine/audit/vision-review.mjs',
  'selection-engine/audit/word-bank-build.mjs',
  'selection-engine/audit/yield-by-history.mjs',
];

const auditFile = (tmp, rel) => join(tmp, ...rel.split('/'));

/** 在临时镜像里用 node 子进程跑一个 audit 脚本；setup 可在跑之前往镜像里写夹具 */
function runAudit(rel, opts = {}) {
  const tmp = opts.tmp ?? makeSelectionMirror();
  if (opts.setup) opts.setup(tmp);
  const res = runNode(auditFile(tmp, rel), opts.args ?? [], {
    cwd: tmp,
    envExtra: opts.envExtra ?? {},
    timeout: opts.timeout ?? 60000,
  });
  return {...res, tmp};
}

test('audit 目标清单：44 个目标都在、路径唯一，且每个都能在临时镜像里找到对应脚本', () => {
  assert.equal(AUDIT_REL.length, 44);
  assert.equal(new Set(AUDIT_REL).size, 44);
  const tmp = makeSelectionMirror();
  for (const rel of AUDIT_REL) assert.equal(existsSync(auditFile(tmp, rel)), true, '缺少脚本：' + rel);
});

// ---------------------------------------------------------------------------
// 纯参数校验 / 用法出口（缺必填参数就退出，不进入取数/写文件）
// ---------------------------------------------------------------------------
const USAGE_CASES = [
  {
    rel: 'selection-engine/audit/backtest-screen.mjs',
    args: [],
    status: 1,
    pattern: /用法：node selection-engine\/audit\/backtest-screen\.mjs --month=2025-06 --outcome=2025-09/,
  },
  {
    rel: 'selection-engine/audit/blueocean-b-image-patent.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/blueocean-b-image-patent\.mjs --asin=<ASIN> \[--image-lookups=5\]/,
  },
  {
    rel: 'selection-engine/audit/blueocean-b-keyword-patent.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/blueocean-b-keyword-patent\.mjs --asin=<ASIN> \[--max-lookups=3\]/,
  },
  {
    rel: 'selection-engine/audit/blueocean-writeback.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/blueocean-writeback\.mjs --run=out\/blueocean\/<轮次目录>/,
  },
  {
    rel: 'selection-engine/audit/check-patent-image.mjs',
    args: [],
    status: 1,
    pattern: /缺 --asin=<ASIN>/,
  },
  {
    rel: 'selection-engine/audit/competitors-by-word.mjs',
    args: [],
    status: 1,
    pattern: /用法：node selection-engine\/audit\/competitors-by-word\.mjs --picks=/,
  },
  {
    rel: 'selection-engine/audit/dive-leads.mjs',
    args: [],
    status: 1,
    pattern: /用法：node selection-engine\/audit\/dive-leads\.mjs --picks=/,
  },
  {
    rel: 'selection-engine/audit/fto-triage.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/fto-triage\.mjs --asin=<ASIN> \[--run=<blueocean 目录>\]/,
  },
  {
    rel: 'selection-engine/audit/lead-evidence.mjs',
    args: [],
    status: 1,
    pattern: /用法：node selection-engine\/audit\/lead-evidence\.mjs --picks=/,
  },
  {
    rel: 'selection-engine/audit/legal-review.mjs',
    args: [],
    status: 2,
    pattern: /用法：--asin=<ASIN> \[--run=<blueocean 目录>\] \[--depth=quick\|standard\|deep\|max\]/,
  },
  {
    rel: 'selection-engine/audit/monitor-probe.mjs',
    args: [],
    status: 1,
    pattern: /用法：--family=keyword\|seller\|bestseller/,
  },
  {
    rel: 'selection-engine/audit/patent-keyword-opt.mjs',
    args: [],
    status: 2,
    pattern: /用法：--asin=<ASIN> \[--run=<blueocean 目录>\] \[--max-queries=6\]/,
  },
  {
    rel: 'selection-engine/audit/profile-preview.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/profile-preview\.mjs --text="卖家自述" 或 --json=profile\.json/,
  },
  {
    rel: 'selection-engine/audit/recheck-evidence.mjs',
    args: [],
    status: 2,
    pattern:
      /用法：node selection-engine\/audit\/recheck-evidence\.mjs --before=<旧 evidence-index\.json> --after=<新 evidence-index\.json>/,
  },
  {
    rel: 'selection-engine/audit/trademark-check.mjs',
    args: [],
    status: 2,
    pattern: /用法：--run=<blueocean 目录> 或 --mark=品牌名/,
  },
  {
    rel: 'selection-engine/audit/validation-ledger.mjs',
    args: [],
    status: 0,
    pattern: /用法：--seed --from=<candidates\.jsonl,\.\.\.> 或 --seed --run=<blueocean轮次目录>/,
  },
  {
    rel: 'selection-engine/audit/verify-index-by-category.mjs',
    args: [],
    status: 1,
    pattern: /缺 --node=<类目 node_id>/,
  },
  {
    rel: 'selection-engine/audit/vision-bridge.mjs',
    args: [],
    status: 2,
    pattern: /用法：node selection-engine\/audit\/vision-bridge\.mjs --pack=<blueocean 输出目录>/,
  },
];

for (const c of USAGE_CASES) {
  const name = c.rel.split('/').pop();
  test('audit spawn ' + name + '：缺必填参数时给出用法并退出 ' + c.status, () => {
    const res = runAudit(c.rel, {args: c.args});
    assert.equal(res.status, c.status, res.out);
    assert.match(res.out, c.pattern);
  });
}

test('audit spawn blueocean-writeback：--help 退出 0；--run 指向不存在的轮次目录报错退出 2', () => {
  const help = runAudit('selection-engine/audit/blueocean-writeback.mjs', {args: ['--help']});
  assert.equal(help.status, 0, help.out);
  assert.match(help.stdout, /--run=out\/blueocean\/<轮次目录>/);
  const missing = runAudit('selection-engine/audit/blueocean-writeback.mjs', {
    args: ['--run=out/blueocean/no-such-run'],
  });
  assert.equal(missing.status, 2, missing.out);
  assert.match(missing.stderr, /找不到轮次目录：.*out[\\/]blueocean[\\/]no-such-run/);
});

test('audit spawn legal-review：--list-depths 列出各深度档位并退出 0', () => {
  const help = runAudit('selection-engine/audit/legal-review.mjs', {args: ['--list-depths']});
  assert.equal(help.status, 0, help.out);
  assert.match(help.stdout, /用法：--asin=<ASIN> --depth=quick\|standard\|deep\|max/);
  assert.match(help.stdout, /quick/);
});

// ---------------------------------------------------------------------------
// 离线可算：造最小夹具，真跑到结果
// ---------------------------------------------------------------------------
test('audit spawn ali1688-health：没有留痕时仍输出完整统计 JSON（0 调用）', () => {
  const res = runAudit('selection-engine/audit/ali1688-health.mjs');
  assert.equal(res.status, 0, res.out);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.detailCalls, 0);
  assert.deepEqual(parsed.counts, {});
  assert.equal(parsed.completeness.okPct, null);
  assert.equal(parsed.completeness.stubAllZero, 0);
});

test('audit spawn cli-verify：--dry 只列端点核对计划，不写仓库产物', () => {
  const res = runAudit('selection-engine/audit/cli-verify.mjs', {args: ['--dry']});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /CLI 端点核对：\d+ 个（只列计划）/);
  assert.equal(existsSync(join(res.tmp, 'out', 'cli-verify.json')), false);
});

test('audit spawn compare-runs：两轮空目录也能对账并写产物到临时 out/audit', () => {
  const tmp = makeSelectionMirror();
  const a = join(tmp, 'runs', 'run-a');
  const b = join(tmp, 'runs', 'run-b');
  writeText(join(a, 'candidates.jsonl'), JSON.stringify({asin: 'B0AAA00001', title: 'A'}) + '\n');
  writeText(join(b, 'candidates.jsonl'), JSON.stringify({asin: 'B0AAA00001', title: 'A'}) + '\n');
  const res = runAudit('selection-engine/audit/compare-runs.mjs', {tmp, args: [a, b]});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /写入 out\/audit\/run-compare\.md（2 轮 \/ 1 个 ASIN）/);
  assert.equal(existsSync(join(tmp, 'out', 'audit', 'run-compare.json')), true);
  assert.match(readFileSync(join(tmp, 'out', 'audit', 'run-compare.md'), 'utf8'), /# 跨轮候选对账/);
});

test('audit spawn deadweight：扫描 selection-engine 源码并给出入口/孤儿统计', () => {
  const res = runAudit('selection-engine/audit/deadweight.mjs', {timeout: 120000});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /源码文件 \d+ 个：入口 \d+｜在用 \d+｜只有测试在用 \d+｜孤儿 \d+/);
});

test('audit spawn direction-words-check：不认识的平台、没有隐赚榜的站都在发请求前退出', () => {
  const badPlatform = runAudit('selection-engine/audit/direction-words-check.mjs', {
    args: ['--platform=bogus'],
  });
  assert.equal(badPlatform.status, 1, badPlatform.out);
  assert.match(badPlatform.out, /不认识的平台：bogus（可选 amazon \/ tiktok \/ temu \/ shopee \/ walmart \/ ali1688）/);

  const noIndex = runAudit('selection-engine/audit/direction-words-check.mjs', {args: ['--site=FR']});
  assert.equal(noIndex.status, 1, noIndex.out);
  assert.match(noIndex.out, /FR 没有隐赚榜，这个词表体检只对 US\/GB\/DE 有意义/);
  assert.equal(existsSync(join(noIndex.tmp, 'out', 'audit')), false);
});

test('audit spawn entry-headroom-research：空数据也输出统计并把 JSON 写到临时 out/', () => {
  const res = runAudit('selection-engine/audit/entry-headroom-research.mjs');
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /样本 0 个类目/);
  const outFile = join(res.tmp, 'out', 'entry-headroom-research.json');
  assert.equal(existsSync(outFile), true);
  const json = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(Array.isArray(json.categories ?? json.rows ?? []), true);
});

test('audit spawn exclusion-power：读 out/backtest 夹具，算每组跑赢率并标出使用少的线', () => {
  const tmp = makeSelectionMirror();
  writeJson(join(tmp, 'out', 'backtest', 'sample.json'), {
    detail: [
      {gatePass: true, gateFail: [], outcome: {ok: true, changePct: 12}},
      {gatePass: true, gateFail: [], outcome: {ok: true, changePct: 8}},
      {gatePass: true, gateFail: [], outcome: {ok: true, changePct: 5}},
      {gatePass: false, gateFail: ['售价低于下限'], outcome: {ok: true, changePct: -3}},
      {gatePass: false, gateFail: ['售价低于下限'], outcome: {ok: true, changePct: -8}},
      {gatePass: false, gateFail: ['评论超上限'], outcome: {ok: true, changePct: 1}},
    ],
  });
  const res = runAudit('selection-engine/audit/exclusion-power.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /# 排除法验得怎么样（离线，不花额度）/);
  assert.match(res.stdout, /数据源：out\/backtest 下 1 份回测样本/);
  assert.match(res.stdout, /\| sample \| 6 \|/);
  assert.match(res.stdout, /\| 售价低于下限（样本少） \| 2 \|/);
});

test('audit spawn index-price-holdout：空台账/空留痕走 0 调用分支并说明样本太少', () => {
  const tmp = makeSelectionMirror();
  writeText(join(tmp, 'out', 'audit', 'call-ledger.jsonl'), '');
  const res = runAudit('selection-engine/audit/index-price-holdout.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /当天「select:selection-low-barrier」美国站的详情调用 0 次/);
  assert.match(res.stdout, /能对上的类目 0 个/);
  assert.match(res.stdout, /类目太少，检验没有意义/);
});

test('audit spawn index-profile-crosscheck：没有留痕文件/留痕里没有潜力产品时如实报错退出 1', () => {
  const none = runAudit('selection-engine/audit/index-profile-crosscheck.mjs');
  assert.equal(none.status, 1, none.out);
  assert.match(none.out, /找不到留痕：.*demo_raw\.jsonl/);

  const tmp = makeSelectionMirror();
  writeText(join(tmp, 'demo_raw.jsonl'), '');
  const empty = runAudit('selection-engine/audit/index-profile-crosscheck.mjs', {tmp});
  assert.equal(empty.status, 1, empty.out);
  assert.match(empty.out, /留痕里没有可用的潜力产品（potential_product）回包/);
});

test('audit spawn light-form-prior：没有留痕文件时提示恢复路径退出 1', () => {
  const res = runAudit('selection-engine/audit/light-form-prior.mjs');
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /找不到留痕文件 demo_raw\.jsonl/);
});

test('audit spawn olddata-weight-backfill：--help 列出抽样/并发/apply 选项', () => {
  const res = runAudit('selection-engine/audit/olddata-weight-backfill.mjs', {args: ['--help']});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /旧五轮 ASIN 池 → 新入口重筛 → 小批补 product_detail 重量/);
  assert.match(res.stdout, /--apply/);
});

test('audit spawn olddata-weight-rank：--help 列出本地模型重量排序选项', () => {
  const res = runAudit('selection-engine/audit/olddata-weight-rank.mjs', {args: ['--help']});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /旧 1,680 个过重量\+变体 ASIN → 本地模型重量后排序/);
  assert.match(res.stdout, /--run/);
});

test('audit spawn physical-prior-build：空台账/空留痕时说明能判的详情 0 次并退出 1', () => {
  const tmp = makeSelectionMirror();
  writeText(join(tmp, 'out', 'audit', 'call-ledger.jsonl'), '');
  const res = runAudit('selection-engine/audit/physical-prior-build.mjs', {tmp});
  assert.equal(res.status, 1, res.out);
  assert.match(res.stdout, /「select:selection-low-barrier」的详情调用 0 次/);
  assert.match(res.stdout, /其中能判过没过的详情 0 次/);
});

test('audit spawn picks-provenance：清单 ASIN 在隐赚榜原始回包里找到 1/1（100%）', () => {
  const tmp = makeSelectionMirror();
  writeText(
    join(tmp, 'out', 'boards', '2026-12-04', 'hidden-profit-picks.md'),
    '| ASIN | 标题 |\n| --- | --- |\n| B0TEST1234 | T |\n',
  );
  writeText(
    join(tmp, 'demo_raw.jsonl'),
    JSON.stringify({tool: 'potential_product', response: {data: [{asin: 'B0TEST1234'}]}}) + '\n',
  );
  const res = runAudit('selection-engine/audit/picks-provenance.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /清单里 1 个 ASIN；原始留痕里隐赚榜回包 1 条/);
  assert.match(res.stdout, /在隐赚榜回包里找到：1 个（100%）/);
  assert.match(res.stdout, /没找到：0 个/);
});

test('audit spawn profile-preview：卖家自述解析成画像预览（离线，0 积分）', () => {
  const res = runAudit('selection-engine/audit/profile-preview.mjs', {
    args: ['--text=个人卖家，10万元资金，没有供应链，毛利20%以上'],
  });
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /# 卖家画像预览/);
  assert.match(res.stdout, /首批现金：¥100000/);
  // 2026-12-24 用户批准重量兜底线从 1kg 调到 2kg（10 万资金档仍属 <20 万档：2kg / 变体 ≤6）
  assert.match(res.stdout, /约束：≤2kg/);
  assert.match(res.stdout, /变体 ≤6 个/);
  assert.match(res.stdout, /词库有战绩·/, '改签名后 profile-preview 也要传词库，不能静默变空建议');
  assert.match(res.stdout, /词：\S/);
});

test('audit spawn recheck-evidence：对比两份 evidence-index 夹具并把差异 md 写到 --out', () => {
  const tmp = makeSelectionMirror();
  writeJson(join(tmp, 'fixtures', 'before.json'), {
    runId: 'r1',
    entries: [
      {
        asin: 'B0TEST1234',
        title: 'T',
        decision: {status: '待核'},
        marketData: {price: 10, sales: 100, reviews: 20, trendYoy: 5},
        supply: {quote: {cny: 70, stock: 100}},
        cost: {grossMarginPct: 30, netAfterAd: 8},
        patent: {status: '待核'},
      },
    ],
  });
  writeJson(join(tmp, 'fixtures', 'after.json'), {
    runId: 'r2',
    entries: [
      {
        asin: 'B0TEST1234',
        title: 'T',
        decision: {status: 'manual'},
        marketData: {price: 12, sales: 100, reviews: 20, trendYoy: 5},
        supply: {quote: {cny: 84, stock: 80}},
        cost: {grossMarginPct: 35, netAfterAd: 9},
        patent: {status: 'manual'},
      },
    ],
  });
  const res = runAudit('selection-engine/audit/recheck-evidence.mjs', {
    tmp,
    args: ['--before=fixtures/before.json', '--after=fixtures/after.json', '--out=out/recheck.md'],
  });
  assert.equal(res.status, 0, res.out);
  const md = readFileSync(join(tmp, 'out', 'recheck.md'), 'utf8');
  assert.match(md, /# 证据复查对比/);
  assert.match(md, /前：r1 ｜ 后：r2/);
  assert.match(md, /B0TEST1234/);
  assert.match(md, /\| 售价 \| 10 \| 12 \|/);
  assert.match(md, /\| 专利状态 \| 待核 \| manual \|/);
  assert.match(md, /共 [1-9]\d* 项变化/);
});

test('audit spawn rival-word-eval / same-goods-eval / seller-lens-eval：本地模型被离线闸关掉时如实不通过', () => {
  const rival = runAudit('selection-engine/audit/rival-word-eval.mjs');
  assert.equal(rival.status, 1, rival.out);
  assert.match(rival.stdout, /考题 \d+ 道/);
  assert.match(rival.stdout, /本地模型没开/);
  assert.match(rival.stdout, /不通过/);

  const same = runAudit('selection-engine/audit/same-goods-eval.mjs');
  assert.equal(same.status, 1, same.out);
  assert.match(same.stdout, /考题 \d+ 对/);
  assert.match(same.stdout, /本地模型没开/);
  assert.match(same.stdout, /不通过/);

  const lens = runAudit('selection-engine/audit/seller-lens-eval.mjs');
  assert.equal(lens.status, 2, lens.out);
  assert.match(lens.stdout, /常识闸没跑成：本地模型不可用/);
});

test('audit spawn seller-lens-gaps：从台账挑出“模型拦了关键词没覆盖”的候选并按原因码归堆', () => {
  const tmp = makeSelectionMirror();
  writeText(
    join(tmp, 'out', 'audit', 'ledger.jsonl'),
    [
      JSON.stringify({
        id: '1',
        title: 'Camping knife set',
        verdict: 'veto',
        code: 'weapon',
        reason: '武器',
        keywordVeto: [],
      }),
      JSON.stringify({id: '2', title: 'Kitchen towel', verdict: 'pass', code: null, reason: 'ok', keywordVeto: []}),
    ].join('\n') + '\n',
  );
  const res = runAudit('selection-engine/audit/seller-lens-gaps.mjs', {
    tmp,
    args: ['--ledger=out/audit/ledger.jsonl'],
  });
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /台账 out\/audit\/ledger\.jsonl：去重后 2 条，模型拦下 \/ 判待核 1 条，放过 1 条/);
  assert.match(res.stdout, /其中关键词没覆盖的 1 条（黑名单候选）/);
  assert.match(res.stdout, /【枪械弹药】1 条｜高频词：camping\(1\)、knife\(1\)/);
  assert.match(res.stdout, /Camping knife set/);
});

test('audit spawn tool-usage：离线审计 MCP 工具接线并把接口总表写到临时 docs/', () => {
  const res = runAudit('selection-engine/audit/tool-usage.mjs', {timeout: 120000});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /MCP 工具 \d+ 个：在用 \d+、接了没调过 \d+、没接 \d+；已写入 docs[\\/]接口总表\.md/);
  assert.equal(existsSync(join(res.tmp, 'docs', '接口总表.md')), true);
});

test('audit spawn trend-cache-from-raw：空留痕时报告 0 条且默认不写文件', () => {
  const res = runAudit('selection-engine/audit/trend-cache-from-raw.mjs');
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /留痕里的走势调用 0 次/);
  assert.match(res.stdout, /没写（加 --write 才写）/);
});

test('audit spawn validation-human-kit：按 A 目标 pilot 夹具生成盲测候选包与密钥到临时 docs/', () => {
  const tmp = makeSelectionMirror();
  const rows = Array.from({length: 10}, (_, i) => ({
    asin: 'B0HK' + String(i).padStart(6, '0'),
    title: 'T' + i,
    brand: 'B',
    priceUsd: 25 + i,
    reviewCount: 10 + i,
    star: 4.5,
    avgSales: 100 + i * 10,
    avgFuture: 110 + i * 10,
    changePct: 10,
    percentile: 50,
    rel: 1,
    gatePass: i < 3,
    gateFail: i < 3 ? [] : ['售价低于下限'],
    onlineDate: '2025-01-01',
    ageMonths: 18,
  }));
  writeJson(join(tmp, 'out', 'validation', 'experiments', 'A-market-2026-07-pilot-v1', 'result.json'), {
    data: [{name: 'Cat', node: '123', rows}],
  });
  const res = runAudit('selection-engine/audit/validation-human-kit.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /picked 9 per category/);
  const sheet = JSON.parse(readFileSync(join(tmp, 'docs', 'validation', 'human-test', 'candidate-sheet.json'), 'utf8'));
  const key = JSON.parse(readFileSync(join(tmp, 'docs', 'validation', 'human-test', 'key.json'), 'utf8'));
  assert.equal(sheet.candidates.length, 9);
  assert.equal(key.key.length, 9);
  assert.equal(key.key[0].code, 'H01');
});

test('audit spawn validation-ledger：临时目录里 seed 入账 → verify 链校验 → report 生成报告', () => {
  const tmp = makeSelectionMirror();
  writeText(
    join(tmp, 'fixtures', 'candidates.jsonl'),
    JSON.stringify({
      asin: 'B0SEED0001',
      title: 'Seed Tray',
      brand: 'B',
      workflowStatus: 'ready',
      queueStatus: 'passed',
    }) + '\n',
  );
  const seed = runAudit('selection-engine/audit/validation-ledger.mjs', {
    tmp,
    args: ['--seed', '--from=fixtures/candidates.jsonl', '--dir=out/validation'],
  });
  assert.equal(seed.status, 0, seed.out);
  assert.match(seed.stdout, /seed 完成：新增 1 个候选，跳过已存在 0 个/);
  assert.equal(existsSync(join(tmp, 'out', 'validation', 'ledger.jsonl')), true);
  assert.equal(existsSync(join(tmp, 'out', 'validation', 'snapshots')), true);

  const verify = runAudit('selection-engine/audit/validation-ledger.mjs', {
    tmp,
    args: ['--verify', '--dir=out/validation'],
  });
  assert.equal(verify.status, 0, verify.out);
  const v = JSON.parse(verify.stdout.trim().split(/\r?\n/).pop());
  assert.equal(v.ok, true);
  assert.equal(v.count, 3, 'seed 每个候选写 3 条事件');

  const report = runAudit('selection-engine/audit/validation-ledger.mjs', {
    tmp,
    args: ['--report', '--dir=out/validation'],
  });
  assert.equal(report.status, 0, report.out);
  assert.match(report.stdout, /# 验证账本报告（自动生成）/);
  const md = readFileSync(join(tmp, 'out', 'validation', 'report.md'), 'utf8');
  assert.match(md, /账本事件：3 条；候选：1 个；链校验：通过/);
  assert.match(md, /\| B0SEED0001 \|/);
});

test('audit spawn validation-pilot-a：预注册文件不存在时在发起任何取数前报错退出', () => {
  const res = runAudit('selection-engine/audit/validation-pilot-a.mjs');
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /prereg-A-market-2026-07-pilot-v1\.json/);
});

test('audit spawn verify-blue-ocean-chain：MCP 端点指向不可达本机端口时失败退出（不发外部请求）', () => {
  const res = runAudit('selection-engine/audit/verify-blue-ocean-chain.mjs', {
    timeout: 30000,
    envExtra: {SORFTIME_MCP_ENDPOINT: 'http://127.0.0.1:9/', SORFTIME_MCP_TIMEOUT_MS: '800'},
  });
  assert.notEqual(res.status, 0, res.out);
  // 无凭证环境（如托管 CI）会先因缺 MCP 凭证失败，有凭证环境才走到不可达端点的网络错误；两者都算在发外部请求前失败
  assert.match(res.out, /fetch failed|bad port|ECONNREFUSED|没找到 Sorftime MCP 凭证/);
  assert.equal(existsSync(join(res.tmp, 'out', 'blue-ocean-chain-verify.json')), false);
});

test('audit spawn vision-review：没有视觉模型时保持待核并退出 3', () => {
  const res = runAudit('selection-engine/audit/vision-review.mjs');
  assert.equal(res.status, 3, res.out);
  assert.match(res.stdout, /"reason":"no_vision_model"/);
  assert.match(res.stdout, /没有配置视觉模型/);
});

test('audit spawn word-bank-build：空台账/空留痕时报告 0 个验证词，默认不写词库', () => {
  const tmp = makeSelectionMirror();
  writeText(join(tmp, 'out', 'audit', 'call-ledger.jsonl'), '');
  const res = runAudit('selection-engine/audit/word-bank-build.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /原始回包 0 条；台账里翻过的词 0 个（站点×词）/);
  assert.doesNotMatch(res.stdout, /写出 selection-engine\/programs\/select\/word-bank\.json/);
});

test('audit spawn yield-by-history：空台账时输出 0 轮统计，不报错', () => {
  const tmp = makeSelectionMirror();
  writeText(join(tmp, 'out', 'selected-ledger.jsonl'), '');
  writeText(join(tmp, 'out', 'audit', 'call-ledger.jsonl'), '');
  const res = runAudit('selection-engine/audit/yield-by-history.mjs', {tmp});
  assert.equal(res.status, 0, res.out);
  assert.match(res.stdout, /选品轮 0，调用轮（验过类目）0，配上对 0/);
  assert.match(res.stdout, /从没查过的类目\s+扫\s+0 次/);
});

// ---------------------------------------------------------------------------
// mutation-all 计划自测：注释剥离、direct / spawn / transitive / no-tests
// ---------------------------------------------------------------------------
test('buildMutationPlan 自测：注释里的 import/路径不算关联；真实 import 记 direct；带子进程调用的路径字符串记 spawn', () => {
  assert.equal(
    stripComments(
      "const a = 1; // import 'x'\nconst u = 'https://example.com/a';\n/* 'selection-engine/audit/x.mjs' */",
    ).includes('// import'),
    false,
  );
  assert.equal(stripComments('const r = /[\'"]/; // 注释也要剥掉').includes('注释也要剥掉'), false);
  assert.match(stripComments("const u = 'https://example.com/a';"), /https:\/\/example\.com\/a/);

  const root = tempDir('f009-plan-');
  const rel = (p) => p; // 仅作阅读标记
  writeText(join(root, 'selection-engine', 'audit', 'commented.mjs'), 'export const a = 1;\n');
  writeText(join(root, 'selection-engine', 'audit', 'blocked.mjs'), 'export const b = 2;\n');
  writeText(join(root, 'selection-engine', 'audit', 'spawned.mjs'), 'export const c = 3;\n');
  writeText(join(root, 'selection-engine', 'audit', 'directed.mjs'), "import './helper.mjs';\nexport const d = 4;\n");
  writeText(join(root, 'selection-engine', 'audit', 'helper.mjs'), 'export const e = 5;\n');
  writeText(
    join(root, 'selection-engine', 'tests', 'comment-only.test.mjs'),
    [
      "// import '../../selection-engine/audit/commented.mjs';",
      "// 'selection-engine/audit/commented.mjs'",
      "/* import '../../selection-engine/audit/blocked.mjs'; */",
      "/* 'selection-engine/audit/blocked.mjs' */",
      'export const none = true;',
      '',
    ].join('\n'),
  );
  writeText(
    join(root, 'selection-engine', 'tests', 'spawn.test.mjs'),
    ["const target = 'selection-engine/audit/spawned.mjs';", 'runNode(target, []);', ''].join('\n'),
  );
  writeText(
    join(root, 'selection-engine', 'tests', 'direct.test.mjs'),
    ["import '../../selection-engine/audit/directed.mjs';", ''].join('\n'),
  );
  const plan = buildMutationPlan(root);
  const by = new Map(plan.targets.map((t) => [t.target, t]));
  assert.equal(by.get(rel('selection-engine/audit/commented.mjs')).mode, 'no-tests');
  assert.equal(by.get('selection-engine/audit/blocked.mjs').mode, 'no-tests');
  assert.equal(by.get('selection-engine/audit/spawned.mjs').mode, 'spawn');
  assert.deepEqual(by.get('selection-engine/audit/spawned.mjs').tests, ['selection-engine/tests/spawn.test.mjs']);
  assert.equal(by.get('selection-engine/audit/directed.mjs').mode, 'direct');
  // 只有传递覆盖的模块不单独作为变异目标，只在 stats.transitive 里计数。
  assert.equal(by.get('selection-engine/audit/helper.mjs'), undefined);
  assert.deepEqual(plan.stats, {direct: 1, spawn: 1, transitive: 1, noTests: 2});
});
