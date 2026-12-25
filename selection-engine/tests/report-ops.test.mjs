// report-ops.test.mjs — 生命周期层的报告渲染（分层清单 / 本轮结论 / 本周动作 / 数据有效期）。
// 纯渲染测试：不调接口、不读缓存、不联网。钉住三件事：
//   ① 字段缺了写"待核"，绝不补 0、不按惯例天数或订单量回填；
//   ② 分层清单按 核心层 / 次要层 / 测试层 / 待核 四组，阶段与动作用中文；
//   ③ 报告头一定有数据有效期：summary.ops 优先，其次候选行里最早的 validUntil，都没有"待核"。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv} from './_offline.mjs';

// report.mjs 会拉进 analyzers / knowledge：先把留痕与台账指到临时目录，再动态 import。
offlineEnv();
const {renderMd, exitRulesLine} = await import('../programs/select/report.mjs');

/** 最小可渲染报告：只放 renderMd 真正会读的字段，别的用不到 */
function baseReport(over = {}) {
  return {
    meta: {
      title: '蓝海选品（Fake）',
      day: '2026-11-30',
      flowNote: '选类目 → 拉榜 → 判品',
      selfcheck: false,
      labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
      boardNote: '榜口径',
      rankNote: '名次口径',
      sourceLabel: '畅销榜',
      sourceNote: '月度口径',
      settings: {showRows: 20, deep: 0, spread: false},
      seed: 'report-ops-test',
      directions: ['desk organizer'],
      directionsUsed: ['desk organizer'],
      categories: {total: 1, blacklisted: 0},
      salesPaging: 'paged',
      callsUsed: 0,
      callsFailed: 0,
      creditBefore: 0,
      creditAfter: 0,
    },
    summary: {
      markets: 1,
      candidateMarkets: 1,
      rows: 1,
      byVerdict: {可做: 1, 待核: 0, 不做: 0},
      unseen: 1,
      afterDeep: {},
    },
    picklist: [],
    markets: [],
    blacklisted: [],
    loose: [],
    rescued: [],
    failedDirections: [],
    passed: [],
    candidates: [],
    finalists: [],
    local: {used: false, reason: '--no-local', stats: {byTask: {}}},
    limitations: ['口径说明'],
    ...over,
  };
}
const md = (over) => renderMd(baseReport(over));
const candidate = (id, over = {}) => ({id, market: 'Desk Organizers', price: 19.99, ...over});

test('0 个候选：有效期写"待核"，三层结论与四层分组都在，不编"0 个"', () => {
  const text = md();
  assert.match(text, /数据有效期：待核（本轮没有写入结论有效期）。/);
  assert.match(text, /## 本轮结论/);
  for (const h of ['### 该上新', '### 该加注', '### 该砍']) assert.ok(text.includes(h), h);
  assert.match(text, /## 本轮结论[\s\S]*本轮没有候选行，数量待核。/);
  assert.match(text, /## 分层清单/);
  for (const h of ['### 核心层（0 个）', '### 次要层（0 个）', '### 测试层（0 个）', '### 待核（0 个）']) {
    assert.ok(text.includes(h), h);
  }
  assert.match(text, /## 本周动作\n\n本轮未启用组合视图（加 --portfolio 才有）。/);
  assert.ok(!text.includes('undefined'), '报告不许出现 undefined');
});

test('1 个候选：数据有效期优先摘要，加注品带理由与压成一句的退出线', () => {
  const text = md({
    finalists: [
      candidate('B0TEST1', {
        title: '测试品',
        layer: 'core',
        stage: 'scale',
        action: {kind: 'scale', reason: '连续两周自然位和转化稳定'},
        exitRules: [
          {label: '退货率', threshold: '>15%'},
          {label: '连续亏损', threshold: 2, window: '4周'},
        ],
        capital: {cashRequiredUsd: 3200, paybackMonths: 3.5, cashCycleDays: 75, basis: ['首单 500 件']},
        validUntil: '2026-12-14',
      }),
    ],
    summary: {
      ...baseReport().summary,
      ops: {newCount: 0, scaleCount: 1, cutCount: 0, watchCount: 0, validUntil: '2026-12-21'},
    },
  });
  assert.match(text, /数据有效期：2026-12-21。/);
  const scale = text.split('### 该加注')[1].split('### ')[0];
  assert.match(scale, /本轮 1 个。/);
  assert.match(scale, /- B0TEST1：连续两周自然位和转化稳定；退出线：退货率>15% \/ 4周连续亏损 2/);
  assert.match(text, /### 该上新[\s\S]*本轮 0 个。/);
  assert.match(text, /### 核心层（1 个）/);
  assert.match(
    text,
    /\| B0TEST1 \| Desk Organizers \| \$19\.99 \| 加注 \| 加注 \| \$3200 \| 3\.5 个月 \| 退货率>15% \/ 4周连续亏损 2 \| 2026-12-14 \|/,
  );
  assert.ok(!text.includes('$0.00'), '没采到的资金不许补 0');
});

test('4 个候选：四层各一组；缺字段写"待核"，有效期取候选行最早', () => {
  const text = md({
    finalists: [
      candidate('A-CORE', {
        layer: 'core',
        stage: 'scale',
        action: {kind: 'scale', reason: '稳'},
        exitRules: [{label: '无转化', window: '14天'}],
        capital: {cashRequiredUsd: 1200, paybackMonths: 4},
        validUntil: '2026-12-10',
      }),
      candidate('A-SECOND', {layer: 'secondary', stage: 'trial', action: {kind: 'hold'}}),
      candidate('A-TEST', {
        layer: 'test',
        stage: 'candidate',
        action: {kind: 'new', reason: '低位小批量试'},
        exitRules: [{label: '退货>15%'}],
        validUntil: '2026-12-08',
      }),
      {id: 'A-PENDING', market: 'Shower Caddies', price: null, action: {kind: 'cut', reason: '退货太高'}},
    ],
  });
  assert.match(text, /数据有效期：2026-12-08（取候选行里最早的）。/);
  for (const h of ['### 核心层（1 个）', '### 次要层（1 个）', '### 测试层（1 个）', '### 待核（1 个）']) {
    assert.ok(text.includes(h), h);
  }
  // 没写 layer 的品进"待核"组：售价 / 资金占用 / 回本 / 退出线 / 结论有效期都写待核，不出现金额
  const pendingLine = text.split('\n').find((l) => l.startsWith('| A-PENDING |'));
  assert.ok(pendingLine, '待核分组里要有 A-PENDING 这一行');
  assert.equal((pendingLine.match(/待核/g) ?? []).length, 6, pendingLine);
  assert.ok(!pendingLine.includes('$'), '缺资金不许出现金额');
  assert.match(text, /- A-PENDING：退货太高；退出线：待核/);
  // 阶段与动作用中文；持有不进三张结论
  const secondLine = text.split('\n').find((l) => l.startsWith('| A-SECOND |'));
  assert.ok(secondLine.includes('| 试销 | 持有 |'), secondLine);
  for (const title of ['该上新', '该加注', '该砍']) {
    const section = text.split(`### ${title}`)[1].split('### ')[0];
    assert.match(section, /本轮 1 个。/, `${title} 的数量应来自候选行动作`);
  }
});

test('数量优先用 summary.ops：程序汇总 3 个砍就照实报 3，候选行没写对应动作时列表写本轮无', () => {
  const text = md({
    finalists: [candidate('X1', {layer: 'test'})],
    summary: {
      ...baseReport().summary,
      ops: {newCount: 0, scaleCount: 0, cutCount: 3, watchCount: 0, validUntil: '2026-12-31'},
    },
  });
  assert.match(text, /数据有效期：2026-12-31/);
  const cut = text.split('### 该砍')[1].split('### ')[0];
  assert.match(cut, /本轮 3 个（另有 1 个候选行没写动作，未计入）。/);
  assert.match(cut, /本轮无。/);
});

test('本周动作：portfolio 渲染阶段/动作/原因/退出线/下次复核，缺的待核，标题截断', () => {
  const text = md({
    portfolio: [
      {
        id: 'P1',
        title: '超长标题'.repeat(12),
        stage: 'trial',
        layer: 'test',
        action: {kind: 'new', reason: '小批量试'},
        exitRules: [{label: '无转化', window: '14天'}],
        nextReview: '2026-12-07',
        validUntil: '2026-12-14',
        cashRequiredUsd: 800,
      },
      {id: 'P2', title: '第二个品', stage: 'exit', action: {kind: 'cut', reason: '退货>15%'}, nextReview: '2026-12-07'},
      {id: 'P3', stage: 'unknown-stage', action: {kind: 'nope'}},
    ],
  });
  assert.match(text, /## 本周动作\n\n\| 品 \| 阶段 \| 动作 \| 触发原因 \| 退出线 \| 下次复核 \|/);
  assert.match(text, /\| P1 · 超长标题[^|]*… \| 试销 \| 上新 \| 小批量试 \| 14天无转化 \| 2026-12-07 \|/);
  assert.match(text, /\| P2 · 第二个品 \| 清退 \| 砍掉 \| 退货>15% \| 待核 \| 2026-12-07 \|/);
  assert.match(text, /\| P3 \| 待核 \| 待核 \| 待核 \| 待核 \| 待核 \|/);
  assert.match(text, /这些动作由台账状态与规则算出来，不是人工判断；缺数据的标"待核"。/);
  // 分层清单同时收录 portfolio 行：P1 写了 layer=test
  assert.match(text, /### 测试层（1 个）/);
});

test('退出线压缩：缺规则写待核；window 当前缀；阈值不替它补比较符', () => {
  assert.equal(exitRulesLine(), '待核');
  assert.equal(exitRulesLine([]), '待核');
  assert.equal(exitRulesLine([{label: '无转化', window: '14天'}]), '14天无转化');
  assert.equal(
    exitRulesLine([
      {label: '退货', threshold: '>15%'},
      {label: '亏损', threshold: 2, window: '4周'},
    ]),
    '退货>15% / 4周亏损 2',
  );
  assert.equal(exitRulesLine([{label: '售价', threshold: '15%'}]), '售价 15%');
  assert.equal(exitRulesLine([{label: '只有标签', source: '用户原话'}]), '只有标签');
});

test('精铺试水清单只多起订一列：动作/退出线不混进表', () => {
  const base = baseReport();
  const text = renderMd({
    ...base,
    meta: {...base.meta, settings: {showRows: 20, deep: 0, spread: true}},
    finalists: [
      candidate('S1', {
        econ: {status: 'ok', landedCost: 6.2, marginPct: 30, adCostPerOrder: 2, gapPt: 8, costBasis: 'same-offer'},
        layer: 'test',
        action: {kind: 'new', reason: '试水'},
        validUntil: '2026-12-14',
      }),
    ],
  });
  assert.match(text, /## 精铺试水清单（一批，按首批整包数算）/);
  assert.match(
    text,
    /\| 细分类目 \| ASIN \| 品型 \| 售价 \| 整包到岸 \| 成本口径 \| 起订 \| 试水预算 \| 毛利率 \| 每单广告 \| 余量 \| 近14天 \|/,
  );
  const line = text.split('\n').find((l) => l.startsWith('| Desk Organizers | S1 |'));
  assert.ok(line, '试水清单行还在');
  assert.equal((line.match(/\|/g) ?? []).length, 13, '试水清单 12 列：只多了起订，没混进动作/退出线');
  assert.match(line, /\| 待核 \|/, '没给起订量写待核，不默认一件起订');
  // 到岸成本是整包价：6 件装、qty 150 → 25 包 × $6.20 = $155，不是 150 × $6.20 = $930
  const multi = renderMd({
    ...base,
    meta: {...base.meta, settings: {showRows: 20, deep: 0, spread: true, qty: 150}},
    finalists: [
      candidate('S1', {
        packagesWanted: 25,
        econ: {status: 'ok', landedCost: 6.2, marginPct: 30, adCostPerOrder: 2, gapPt: 8},
      }),
    ],
  });
  const multiLine = multi.split('\n').find((l) => l.startsWith('| Desk Organizers | S1 |'));
  assert.match(multiLine, /\$155(\.0+)?\s*\|/, '整包到岸 × 整包数');
  assert.doesNotMatch(multiLine, /\$930/, '不许乘散件数把预算放大');
});

test('精铺试水清单只放能试的：打不正的单列原因，不混进表', () => {
  const base = baseReport();
  const text = renderMd({
    ...base,
    meta: {...base.meta, settings: {showRows: 20, deep: 15, spread: true}},
    finalists: [
      candidate('OK1', {
        trial: {ready: true},
        econ: {status: 'ok', landedCost: 5, marginPct: 40, adCostPerOrder: 2, gapPt: 9, costBasis: 'same-offer'},
      }),
      candidate('NO1', {
        trial: {ready: false, reason: '广告打不正（余量 -6.6pt）'},
        econ: {status: 'ok', landedCost: 5, marginPct: 30, adCostPerOrder: 2, gapPt: -6.6},
      }),
    ],
  });
  const table = text.split('## 精铺试水清单')[1].split('##')[0];
  assert.match(table, /OK1/);
  assert.doesNotMatch(table, /NO1/, '打不正的不进试水清单');
  assert.match(text, /达到试水线 1 个；没进 1 个：广告打不正（余量 -6.6pt） 1 个/);
  assert.match(text, /只凑到 1 个能试（目标 15 个）/);
});
