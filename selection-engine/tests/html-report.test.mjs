// html-report.test.mjs — 网页版报告（html-report.mjs）的离线测试：纯函数 + 写文件，不联网、0 积分
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineEnv} from './_offline.mjs';

offlineEnv();
const hr = await import('../programs/html-report.mjs');

const blueoceanSample = (over = {}) => ({
  generatedAt: '2026-12-18T01:02:03.000Z',
  directions: ['drawer organizer', 'coaster'],
  passedMarkets: [
    {
      name: 'Bar Coasters',
      monthlySales: 120000,
      top3ProductShare: 25.5,
      headroomPct: 18.2,
      trend: {yoy: 9.5},
      returnRate: 3.1,
      hits: 12,
    },
    {
      name: 'Drawer Organizers',
      monthlySales: 300000,
      top3ProductShare: 40,
      headroomPct: 12,
      trend: {yoy: 22.2},
      returnRate: null,
      hits: 30,
    },
  ],
  picks: [
    {
      asin: 'B0EXAMPLE01',
      title: '<script>alert(1)</script> Coaster',
      brand: 'EXAMPLEBRAND',
      market: 'Bar Coasters',
      price: 19.99,
      sales: 320,
      grade: {
        letter: 'C',
        label: 'C级（估算）',
        estimated: true,
        gapCount: 1,
        gaps: [{code: 'X', text: '采购报价是参考价'}],
      },
      qualification: {qualified: true},
      decisionStatus: 'passed',
    },
  ],
  candidates: [
    {
      asin: 'B0EXAMPLE01',
      title: 'dup pick',
      brand: 'EXAMPLEBRAND',
      price: 19.99,
      sales: 320,
      grade: {letter: 'C', gapCount: 1, gaps: []},
      decisionStatus: 'passed',
    },
    {
      asin: 'B0EXAMPLE02',
      title: 'Pending Item',
      brand: 'EXAMPLEBRAND',
      price: 22.5,
      sales: 150,
      decisionStatus: 'pending',
      qualification: {qualified: false, reasons: ['缺专利核实']},
    },
  ],
  funnel: {rows: 200, gatePassed: 8, deepChecked: 8, keywordBlocked: 1, imagePaused: 0, skipped: 0, released: 1},
  calls: 120,
  credits: 888,
  sellerSense: [{tokens: 1500}, {tokens: 508}],
  ...over,
});

test('buildBlueoceanModel：接续轮在网页报告摘要说明沿用上一轮 + 本轮只补缺失关卡', () => {
  const m = hr.buildBlueoceanModel(
    blueoceanSample({resumedFrom: {runDir: '/old', generatedAt: '2026-12-21T00:00:00Z', runId: 'run_old'}}),
  );
  assert.ok(m.plain.some((x) => /接续上一轮/.test(x) && /本轮只补没走完的关卡/.test(x)));
  assert.match(m.sourceLabel, /接续上一轮已落盘数据/);
});

test('buildBlueoceanModel：三轮接续要显示历史累计 20752，不能把早先 8579 漏掉', () => {
  const m = hr.buildBlueoceanModel(
    blueoceanSample({
      credits: 4380,
      resumedFrom: {
        runDir: '/old',
        generatedAt: '2026-12-21T00:00:00Z',
        runId: 'run_old',
        credits: 7793,
        priorRoundsCredits: 8579,
      },
    }),
  );
  assert.ok(
    m.plain.some((x) => /前期各轮累计已花 16372.*本轮累计 20752/.test(x)),
    JSON.stringify(m.plain),
  );
});

test('buildBlueoceanModel：说人话摘要 + 指标 + 表格 + 漏斗都从数据来，缺的写缺', () => {
  const m = hr.buildBlueoceanModel(blueoceanSample());
  assert.equal(m.kind, 'blueocean');
  assert.equal(m.kpis.find((k) => k.label === '最终合格候选').value, '1');
  assert.equal(m.kpis.find((k) => k.label === '接口调用').value, '120');
  assert.match(m.plain[0], /方向词 2 个/);
  assert.match(m.plain[0], /有 1 个品通过了筛选/);
  assert.match(m.footnotes.join(' '), /不保证/);
  const picksTable = m.tables.find((t) => t.title === '合格候选');
  assert.equal(picksTable.rows.length, 1);
  assert.ok(picksTable.rows[0].includes('C级（估算）'));
  assert.ok(
    picksTable.rows[0].some((x) => x.includes('采购报价是参考价')),
    JSON.stringify(picksTable.rows[0]),
  );
  const others = m.tables.find((t) => t.title.startsWith('候选池里的其他品'));
  assert.equal(others.rows.length, 1);
  assert.equal(others.rows[0][0], 'B0EXAMPLE02');
  assert.equal(others.rows[0][6], '待核');
  assert.deepEqual(others.rows[0][7], '缺专利核实');
  const cats = m.tables.find((t) => t.title === '过闸类目');
  assert.equal(cats.rows[0][0], 'Drawer Organizers', '按销量降序排第一个');
  assert.equal(cats.rows[0][5], '缺', '退货率没给就写缺，不补 0');
  assert.equal(cats.rows[1][5], '3.1%');
  assert.ok(m.funnel && m.funnel.items.length >= 5);
  assert.match(m.costRows.find(([k]) => k === 'AI token')[1], /2,008/);
});

test('renderHtml：单文件自包含（无外部 URL），表格内容做 HTML 转义', () => {
  const html = hr.renderHtml(hr.buildBlueoceanModel(blueoceanSample()));
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /先说人话/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(html.includes('<script>alert(1)</script>'), false, '原始 HTML 必须被转义');
  assert.equal(/(?:src|href)\s*=\s*["']?https?:/i.test(html), false, '报告不引用外部资源，断网也能看');
  assert.equal(/<link\b|@import/i.test(html), false);
  assert.match(html, /<svg class="chart"/);
});

test('已淘汰候选不能继续显示旧 ABCD，要显示淘汰原因', () => {
  const m = hr.buildBlueoceanModel(
    blueoceanSample({
      candidates: [
        ...blueoceanSample().candidates,
        {
          asin: 'B0REJECT01',
          title: 'Rejected Item',
          decisionStatus: 'rejected',
          queueStatus: 'rejected',
          queueReason: '卖家禁忌（烟具电子烟）：大麻修剪/筛粉器具',
          grade: {letter: 'C', label: 'C级（2 项要留意）', gapCount: 0, gaps: [], conclusions: [{text: '旧结论'}]},
          qualification: {qualified: true},
        },
      ],
    }),
  );
  const others = m.tables.find((t) => t.title.startsWith('候选池里的其他品'));
  const row = others.rows.find((x) => x[0] === 'B0REJECT01');
  assert.ok(row, '已淘汰的品仍应在候选池说明里出现');
  assert.equal(row[5], '已淘汰');
  assert.equal(row[6], '淘汰');
  assert.match(row[7], /大麻修剪/);
  assert.ok(!row.join(' ').includes('C级'), row.join(' '));
});

test('buildBlueoceanModel：0 个合格候选时照实写没选出来、积分照扣，不硬放行', () => {
  const m = hr.buildBlueoceanModel(blueoceanSample({picks: [], candidates: [], passedMarkets: []}));
  const text = m.plain.join(' ');
  assert.match(text, /没有品通过全部筛选/);
  assert.match(text, /照样扣/);
  assert.equal(m.tables[0].emptyText, '这一轮没有品通过全部筛选。');
  assert.equal(m.kpis.find((k) => k.label === '最终合格候选').value, '0');
});

test('buildSelectModel：判定分布、候选表、缺数据显示与提示口径正确', () => {
  const j = {
    meta: {
      title: '蓝海选品 · 细分类目优先',
      day: '2026-12-18',
      platform: 'amazon',
      site: 'US',
      currency: 'USD',
      callsUsed: 30,
      creditBefore: 1000,
      creditAfter: 970,
      generatedAt: '2026-12-18',
    },
    summary: {byVerdict: {可做: 1, 待核: 1, 不做: 1}},
    picklist: [
      {
        id: 'B0EXAMPLE03',
        title: '待核品',
        verdict: '待核',
        price: 20,
        salesMonthly: 300,
        reviewCount: 80,
        star: 4.2,
        market: 'M1',
        why: '缺成本',
      },
      {
        id: 'B0EXAMPLE01',
        title: '可做品 <b>x</b>',
        verdict: '可做',
        price: 18,
        salesMonthly: 500,
        reviewCount: 120,
        star: 4.5,
        market: 'M2',
      },
      {
        id: 'B0EXAMPLE02',
        title: '不做品',
        verdict: '不做',
        price: 9,
        salesMonthly: 20,
        reviewCount: 5,
        star: 3.1,
        market: 'M3',
      },
    ],
    markets: [
      {name: 'M1', status: '候选', monthlySales: 1000},
      {name: 'M2', status: '候选', monthlySales: null},
    ],
    local: {stats: {tokens: 1200, cloudApi: {tokens: 100}, cloud: {answered: 0}}},
  };
  const m = hr.buildSelectModel(j);
  assert.equal(m.kind, 'select');
  assert.match(m.plain[0], /可做 1 个、待核 1 个、不做 1 个/);
  assert.match(m.plain.join(' '), /不保证赚钱|不等于一定值得做/);
  const rows = m.tables[0].rows;
  assert.equal(rows[0][0], 'B0EXAMPLE01', '可做排最前');
  assert.equal(rows[1][0], 'B0EXAMPLE03');
  assert.equal(rows[2][0], 'B0EXAMPLE02');
  assert.equal(rows[1][8], '缺成本');
  assert.match(m.costRows.find(([k]) => k === 'AI token')[1], /1,300 tokens/);
  assert.match(m.plain.join(' '), /按余额差约扣了 30 积分/);
  assert.equal(m.costRows.find(([k]) => k === '积分（余额差）')[1], '30');
  const html = hr.renderHtml(m);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.equal(/(?:src|href)\s*=\s*["']?https?:/i.test(html), false);
  assert.match(html, /以余额差为准/);
});

test('writeHtmlReport：目录自动找 blueocean.json / select.json 并写 report.html；--out 生效；坏输入说人话报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sorftime-html-report-'));
  try {
    writeFileSync(join(dir, 'blueocean.json'), JSON.stringify(blueoceanSample()));
    const r = hr.writeHtmlReport(dir);
    assert.equal(r.path, join(dir, 'report.html'));
    assert.equal(existsSync(r.path), true);
    assert.match(readFileSync(r.path, 'utf8'), /蓝海选品报告/);

    const out2 = join(dir, 'custom.html');
    const r2 = hr.writeHtmlReport(join(dir, 'blueocean.json'), {out: out2});
    assert.equal(r2.path, out2);
    assert.equal(existsSync(out2), true);

    const selDir = join(dir, 'sel');
    const emptyDir = join(dir, 'empty');
    mkdirSync(selDir, {recursive: true});
    mkdirSync(emptyDir, {recursive: true});
    writeFileSync(
      join(selDir, 'select.json'),
      JSON.stringify({meta: {title: '选品'}, picklist: [], summary: {byVerdict: {可做: 0, 待核: 0, 不做: 0}}}),
    );
    const r3 = hr.writeHtmlReport(selDir);
    assert.equal(r3.kind, 'select');
    assert.equal(existsSync(join(selDir, 'report.html')), true);

    assert.throws(() => hr.writeHtmlReport(emptyDir), /没有 blueocean\.json 或 select\.json/);
    assert.throws(() => hr.writeHtmlReport(join(dir, 'nope')), /找不到这个路径/);
    writeFileSync(join(dir, 'bad.json'), '{not json');
    assert.throws(() => hr.writeHtmlReport(join(dir, 'bad.json')), /读不了/);
    writeFileSync(join(dir, 'other.json'), JSON.stringify({hello: 'world'}));
    assert.throws(() => hr.writeHtmlReport(join(dir, 'other.json')), /不是蓝海或选品结果/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('buildSelectModel：缺 summary 时不补 0（按清单现数）；缺 markets 显示缺，不说“看了 0 个类目”', () => {
  const m = hr.buildSelectModel({picklist: [{id: 'B0X', title: 'T', verdict: '可做', price: 10, salesMonthly: 100}]});
  const text = m.plain.join(' ');
  assert.equal(/可做 0 个/.test(text), false, '不能把缺的 summary 当成 0 个可做');
  assert.match(text, /可做 1 个/);
  assert.match(text, /按清单现数/);
  assert.match(text, /细分类目数：缺/);
  assert.equal(m.kpis.find((k) => k.label === '细分类目').value, '缺');
  assert.equal(m.kpis.find((k) => k.label === '可做').value, '1');
  assert.equal(
    m.tables.some((t) => t.title === '看过的细分类目'),
    false,
  );
  // 完全没有数据时：判定分布写缺，不编“没有可做的品”
  const empty = hr.buildSelectModel({});
  assert.match(empty.plain.join(' '), /判定分布：缺/);
  assert.equal(/没有“可做”的品/.test(empty.plain.join(' ')), false);
});

test('buildBlueoceanModel：缺数组字段不补 0、不说“没有品通过”，KPI 与副标题写缺', () => {
  const m = hr.buildBlueoceanModel({
    picks: [{asin: 'B0X', title: 'T', grade: {letter: 'A', label: 'A级', gapCount: 0}}],
  });
  const text = m.plain.join(' ');
  assert.equal(/过了闸的类目 0 个/.test(text), false);
  assert.equal(/方向词 0 个/.test(text), false);
  assert.match(text, /过了闸的类目 缺/);
  assert.match(text, /方向词 缺/);
  assert.match(text, /最后有 1 个品通过了筛选/);
  assert.equal(m.kpis.find((k) => k.label === '方向词').value, '缺');
  assert.equal(m.kpis.find((k) => k.label === '过闸类目').value, '缺');
  assert.equal(m.kpis.find((k) => k.label === '最终合格候选').value, '1');
  assert.match(m.subtitle, /方向词 缺 个/);
  const empty = hr.buildBlueoceanModel({});
  assert.equal(/没有品通过全部筛选/.test(empty.plain.join(' ')), false);
  assert.match(empty.plain.join(' '), /合格候选：缺/);
  assert.match(empty.tables[0].emptyText, /缺/);
  assert.equal(empty.kpis.find((k) => k.label === '最终合格候选').value, '缺');
});

test('buildSelectModel：数组存在但为空是“明确的 0”，不是“缺”；判定分布图只画一次', () => {
  const empty = hr.buildSelectModel({
    meta: {title: '选品'},
    picklist: [],
    candidates: [],
    markets: [],
    summary: {byVerdict: {可做: 0, 待核: 0, 不做: 0}},
  });
  const text = empty.plain.join(' ');
  assert.match(text, /看了 0 个细分类目/);
  assert.match(text, /挑出 0 个品/);
  assert.match(text, /可做 0 个、待核 0 个、不做 0 个/);
  assert.equal(/缺/.test(empty.plain[0]), false, '明确的 0 不该写成缺');
  assert.equal(empty.kpis.find((k) => k.label === '挑出的品').value, '0');
  assert.equal(empty.kpis.find((k) => k.label === '细分类目').value, '0');
  assert.equal(empty.tables[0].emptyText, '这一轮没有挑出候选。');
  // 判定分布只在 funnel 一处，不在 charts 里重复出现
  const m = hr.buildSelectModel({
    meta: {title: '选品'},
    picklist: [
      {id: 'B0X1', title: 'A', verdict: '可做', salesMonthly: 100},
      {id: 'B0X2', title: 'B', verdict: '待核', salesMonthly: 50},
    ],
    summary: {byVerdict: {可做: 1, 待核: 1, 不做: 0}},
    markets: [],
  });
  assert.equal(
    m.charts.some((c) => /判定|判成了什么/.test(c.title)),
    false,
  );
  const html = hr.renderHtml(m);
  assert.equal(html.includes('这一轮的品都判成了什么'), false);
  assert.equal((html.match(/<svg class="chart"/g) || []).length, 2, '判定分布 1 张 + 月销榜 1 张');
});

test('renderBarChart：没数据返回空串；有数据转义标签并画出 SVG', () => {
  assert.equal(hr.renderBarChart({items: []}), '');
  const svg = hr.renderBarChart({title: '图', items: [{label: '<x>', value: 10}], valueLabel: '件'});
  assert.match(svg, /<svg/);
  assert.match(svg, /&lt;x&gt;/);
  assert.match(svg, /10件/);
});

test('escapeHtml：五个特殊字符都转义', () => {
  assert.equal(hr.escapeHtml(`<a href="x">'&'`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;');
});
