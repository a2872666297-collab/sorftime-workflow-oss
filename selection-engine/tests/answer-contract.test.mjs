// tests/answer-contract.test.mjs — "要 10 个只给 1 个"必须当场说出来，不许藏在正文里
//
// 2026-12-02 的翻车：卖家要十个测品，报告只出了 1 个，但没有任何一处写"没满足"。
// 回答契约就是为这件事加的：问什么 / 给什么 / 哪些没跑 / 满足了吗。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAnswer, moneyGap} from '../programs/select/flow.mjs';
import {renderAnswer} from '../programs/select/report.mjs';

const pick = (verdict) => ({verdict, id: `X-${verdict}`});

test('要 10 个只给 1 个 → 明确判定没满足，并报出差几个', () => {
  const a = buildAnswer({picklist: [pick('可做')], settings: {want: 10, deep: 0}, candidates: [], allMarkets: []});
  assert.equal(a.satisfied, false);
  assert.equal(a.shortfall.need, 10);
  assert.equal(a.shortfall.got, 1);
  assert.equal(a.shortfall.gap, 9);
});

test('给够了就说满足', () => {
  const list = Array.from({length: 10}, () => pick('可做'));
  const a = buildAnswer({picklist: list, settings: {want: 10, deep: 0}, candidates: [], allMarkets: []});
  assert.equal(a.satisfied, true);
  assert.equal(a.shortfall, null);
});

test('没说数量就不假装满足，标 null', () => {
  const a = buildAnswer({picklist: [pick('可做')], settings: {deep: 0}, candidates: [], allMarkets: []});
  assert.equal(a.satisfied, null);
  assert.equal(a.asked.count, null);
});

test('深挖没开 → 归因写"未取"，不许写成"接口没给"', () => {
  const a = buildAnswer({picklist: [], settings: {deep: 0}, candidates: [], allMarkets: []});
  const econ = a.notRun.find((x) => x.stage.includes('深挖算账'));
  assert.ok(econ, '要有一条"深挖算账"没跑');
  assert.equal(econ.why, '未取');
  assert.match(econ.note, /不是接口没给/);
});

test('开了深挖但没候选 → 归因是"接口空"，和"未取"分开', () => {
  const a = buildAnswer({picklist: [], settings: {deep: 5}, candidates: [], allMarkets: []});
  const econ = a.notRun.find((x) => x.stage === '深挖算账');
  assert.equal(econ.why, '接口空');
});

test('报告头部四行齐全，且"没满足"要显眼', () => {
  const a = buildAnswer({
    picklist: [pick('可做')],
    settings: {want: 10, deep: 0, capitalCapUsd: 500},
    candidates: [],
    allMarkets: [],
  });
  const md = renderAnswer(a).join('\n');
  for (const k of ['问的是什么', '给了什么', '哪些没跑', '满足了吗', '不够在哪'])
    assert.ok(md.includes(k), `缺「${k}」`);
  assert.match(md, /没满足/);
  assert.match(md, /差 9 个/);
});

// ── 四类"不够"：品 / 钱 / 数据 / 时间 ─────────────────────────

test('钱不够：上限用满且还差品 → 算出补到要几个还得多花多少', () => {
  const g = moneyGap({gap: 9, testable: 1, scanned: 3, calls: 40, maxCalls: 40, per: 6});
  assert.ok(g, '应该判定为钱不够');
  assert.equal(g.hitCeiling, true);
  assert.ok(g.extraMarkets >= 1);
  assert.ok(g.extraCredits > 0);
  assert.match(g.note, /调用上限用满/);
});

test('上限没用满却还差品 → 不是钱的问题，不许挂"钱不够"的牌子', () => {
  assert.equal(moneyGap({gap: 9, testable: 1, scanned: 8, calls: 20, maxCalls: 40}), null);
});

test('停在积分额度线上（调用没用满）也算钱不够：只给动作，不编补多少（2026-12-04 守卫按真实单价累计）', async () => {
  const g = moneyGap({gap: 5, testable: 3, scanned: 6, calls: 60, maxCalls: 250, per: 2, creditLine: true});
  assert.equal(g.hitCeiling, true);
  assert.equal([g.extraMarkets, g.extraCalls, g.extraCredits].join(','), ',,', '补多少算不出来，不编');
  assert.match(g.note, /积分额度线/);
  assert.match(g.note, /--approve-credits/);
  // 流程里接的是守卫的 stopReason：停在额度线上、名额没用满，报告挂"钱不够"而不是"类目扫完了"
  const B = await import('../platforms/core/budget.mjs');
  B.startRun({label: 'answer-credit-line', maxCalls: 250, platform: 'amazon'});
  B.recordStopReason('credit_line');
  try {
    const a = buildAnswer({
      picklist: [pick('可做')],
      settings: {want: 10, deep: 0, platform: 'amazon'},
      candidates: [],
      allMarkets: [],
    });
    assert.equal(a.shortfalls.products.gap, 9);
    assert.match(a.shortfalls.money.note, /积分额度线/);
    assert.match(renderAnswer(a).join('\n'), /钱不够/);
  } finally {
    B.recordStopReason(null);
    B.startRun({label: 'answer-reset', maxCalls: 50, platform: 'amazon'});
  }
});

test('撞上限但一个品都没判完 → 不许按 0 产出算假数字，只给下一步', () => {
  const g = moneyGap({gap: 2, testable: 0, scanned: 1, calls: 8, maxCalls: 8, per: 6});
  assert.equal(g.hitCeiling, true);
  assert.equal(g.extraCredits, null);
  assert.match(g.note, /算不出要加多少/);
  assert.match(g.note, /--max/);
});

test('不差品就不报钱不够', () => {
  assert.equal(moneyGap({gap: 0, testable: 10, scanned: 8, calls: 40, maxCalls: 40}), null);
});

test('时间不够：汇总"已赶不上 / 时间紧 / 判不了"三类类目', () => {
  const mk = (seasonality) => ({market: {seasonality}});
  const a = buildAnswer({
    picklist: [],
    settings: {want: 10, deep: 0},
    candidates: [],
    allMarkets: [mk({ok: true, status: 'late'}), mk({ok: true, status: 'tight'}), mk({ok: false})],
  });
  assert.equal(a.shortfalls.time.late, 1);
  assert.equal(a.shortfalls.time.tight, 1);
  assert.equal(a.shortfalls.time.unknown, 1);
  assert.match(renderAnswer(a).join('\n'), /时间不够/);
});

test('四类不够分开摆，别混成一句', () => {
  const a = buildAnswer({
    picklist: [pick('可做')],
    settings: {want: 10, deep: 0},
    candidates: [],
    allMarkets: [{market: {seasonality: {ok: true, status: 'late'}}}],
  });
  const md = renderAnswer(a).join('\n');
  assert.match(md, /品不够/);
  assert.match(md, /数据不够/);
  assert.match(md, /时间不够/);
});
