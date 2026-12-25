// tests/pick-first.test.mjs — 积分少只要一个：程序定一个"先看这个" + 备胎（不花积分）
//
// 2026-12-02 用户原话："假如人家积分少，就想选一个，让你选，或者你排序，他选第一个最好的。
// 但是你这并列关系，导致人家选择困难怎么办。"
// 钉住：① 先后按"谁现在就能下结论"，不按没验证过的分数；② 不同档之间不按类目穿插；③ 报告最上面就有"先看这一个"。
import test from 'node:test';
import assert from 'node:assert/strict';
import {pickFirst, compareForPick, pickBlockKey, interleaveByMarket} from '../programs/select/rules.mjs';
import {renderMd} from '../programs/select/report.mjs';
import {buildOnePage} from '../programs/select/one-page.mjs';

// 2026-12-02 第四次真跑的 4 个候选（数字照报告抄，只换了标题长度）
const rows = [
  {
    id: 'B0F3V5BCQS',
    title: 'Battle Bunker Resistance Bands, Pull-Up Assist',
    verdict: '可做',
    score: 84.7,
    pending: [],
    price: 34.4,
    salesMonthly: 151,
    reviewCount: 42,
    star: 4.8,
    weightKg: 0.78,
    fulfillmentFee: 6.08,
    market: 'Resistance Bands',
    nodeId: '1',
    mainKeyword: 'resistance bands',
  },
  {
    id: 'B0HFHJ3LVW',
    title: '12-in-1 Pedal Resistance Band',
    verdict: '待核',
    score: 83.7,
    pending: ['上架 2.1 个月，需求还没验证'],
    price: 22.5,
    salesMonthly: 137,
    reviewCount: 14,
    star: 4.8,
    weightKg: 0.458,
    fulfillmentFee: 5.4,
    market: 'Resistance Bands',
    nodeId: '1',
  },
  {
    id: 'B0D812JH33',
    title: 'Chest Freezer Organizer',
    verdict: '待核',
    score: 64.2,
    pending: ['大词广告费占售价 411%', '重量没采到'],
    price: 33.23,
    salesMonthly: 177,
    reviewCount: 117,
    star: 4,
    weightKg: null,
    fulfillmentFee: null,
    market: 'Kitchen Storage',
    nodeId: '2',
  },
  {
    id: 'B0F96BCF5T',
    title: 'Bala Bands 5 Pack',
    verdict: '待核',
    score: 82.8,
    pending: ['重量没采到'],
    price: 25,
    salesMonthly: 239,
    reviewCount: 40,
    star: 4.3,
    weightKg: null,
    fulfillmentFee: null,
    market: 'Resistance Bands',
    nodeId: '1',
  },
];

test('先看哪一个：可做在前；同是待核，待核项少的在前；分数只当最后一道', () => {
  const p = pickFirst(rows);
  assert.equal(p.first.id, 'B0F3V5BCQS');
  assert.match(p.firstWhy, /没有待核项/);
  assert.deepEqual(
    p.rest.map((x) => x.id),
    ['B0HFHJ3LVW', 'B0F96BCF5T', 'B0D812JH33'],
    '64.2 分的不再排到 82.8 分前面',
  );
  assert.match(p.rest[2].why, /差 2 项/);
  assert.equal(p.tied, 0);
  assert.match(p.rule, /不是"谁会卖得好"的排名/);
});

test('分数只在其余全一样时才起作用；数据齐的排在数据缺的前面', () => {
  const a = {id: 'A', verdict: '待核', pending: ['x'], score: 10, price: 20, weightKg: 0.5, fulfillmentFee: 5};
  const b = {id: 'B', verdict: '待核', pending: ['y'], score: 99, price: 20, weightKg: null, fulfillmentFee: null};
  assert.ok(compareForPick(a, b) < 0, '重量运费都采到的 A 在前，哪怕 B 分高');
  assert.ok(compareForPick({...a, weightKg: null, fulfillmentFee: null}, b) > 0, '数据一样齐才轮到分数');
  assert.equal(pickBlockKey(a) === pickBlockKey({...a, id: 'C'}), true);
  assert.equal(pickBlockKey(a) === pickBlockKey(b), false);
});

test('证据一样齐的：tied 记数，报告要说"先后只是打散，不分强弱"', () => {
  const p = pickFirst([rows[0], {...rows[0], id: 'B0SECOND', market: 'Squeegees', nodeId: '3', score: 70}]);
  assert.equal(p.tied, 1);
  assert.equal(p.rest.length, 1);
});

test('没有候选就没有"先看这个"', () => {
  assert.equal(pickFirst([]).first, null);
  assert.equal(pickFirst([{id: 'X', verdict: '不做', pending: []}]).first, null, '"不做"的不当先看这个');
});

test('按类目打散只在同档内：待核 2 项的不会插到待核 1 项的前面', () => {
  const sorted = [...rows].sort(compareForPick);
  const dispersed = interleaveByMarket(sorted, {blockKey: pickBlockKey});
  assert.deepEqual(
    dispersed.map((x) => x.id),
    ['B0F3V5BCQS', 'B0HFHJ3LVW', 'B0F96BCF5T', 'B0D812JH33'],
  );
  // 同档里不同类目仍然你一个我一个
  const same = [
    {id: 'A1', market: 'M1', nodeId: '1', verdict: '待核', pending: ['x'], price: 1, weightKg: 1, fulfillmentFee: 1},
    {id: 'A2', market: 'M1', nodeId: '1', verdict: '待核', pending: ['x'], price: 1, weightKg: 1, fulfillmentFee: 1},
    {id: 'B1', market: 'M2', nodeId: '2', verdict: '待核', pending: ['y'], price: 1, weightKg: 1, fulfillmentFee: 1},
  ];
  assert.deepEqual(
    interleaveByMarket(same, {blockKey: pickBlockKey}).map((x) => x.id),
    ['A1', 'B1', 'A2'],
  );
  // 不传 blockKey 的老行为不变
  assert.deepEqual(
    interleaveByMarket(same).map((x) => x.id),
    ['A1', 'B1', 'A2'],
  );
});

// 完整报告渲染要的字段照 tests/architecture-guards.test.mjs 的 baseReport 抄，再加本轮新加的 pick
const report = (over = {}) => ({
  meta: {
    title: '蓝海选品（Fake）',
    day: '2026-12-02',
    flowNote: '选类目 → 拉榜 → 判品',
    selfcheck: false,
    platform: 'amazon',
    currency: 'USD',
    labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
    boardNote: '榜口径',
    rankNote: '名次口径',
    sourceLabel: '畅销榜',
    sourceNote: '月度口径',
    settings: {showRows: 20, deep: 0, spread: false, mode: 'premium', managed: 'all', platform: 'amazon'},
    seed: 'pick-first',
    directions: ['resistance bands'],
    directionsUsed: ['resistance bands'],
    categories: {total: 1, blacklisted: 0},
    salesPaging: 'paged',
    callsUsed: 47,
    callsFailed: 0,
    creditBefore: 8820,
    creditAfter: 8740,
    capitalCapUsd: 1400,
    gapThresholds: {main: 12, trial: 8},
  },
  summary: {
    markets: 4,
    candidateMarkets: 4,
    rows: 145,
    byVerdict: {可做: 1, 待核: 3, 不做: 141},
    unseen: 4,
    afterDeep: {},
  },
  local: {used: true, reason: null, stats: {byTask: {}}},
  limitations: ['口径说明'],
  picklist: rows,
  pick: pickFirst(rows),
  profile: {
    tier: '新手',
    categoryMode: 'block',
    strictReturnRate: true,
    strictChinaSeller: true,
    capitalCapUsd: 1400,
    factory: false,
    ownBrand: false,
    brandAuthorized: false,
    directed: false,
    reasons: ['新手（首批 ≤$1400）：预算紧', '无工厂、无品牌：只找无认证的轻小件'],
  },
  answer: {
    asked: {count: null, budgetUsd: 1400, preset: 'x'},
    delivered: {count: 1, verdicts: {可做: 1, 待核: 3}},
    satisfied: null,
    shortfall: null,
    notRun: [],
    shortfalls: {products: null, money: null, data: [], time: null},
  },
  trialPlan: null,
  nearMisses: [],
  markets: [],
  blacklisted: [],
  loose: [],
  rescued: [],
  failedDirections: [],
  passed: [],
  candidates: [],
  finalists: [],
  ...over,
});

test('完整报告最上面就有"积分少就先看这一个"：定一个、说为什么、给下一步命令、列备胎', () => {
  const md = renderMd(report());
  const at = md.indexOf('## 积分少就先看这一个');
  assert.ok(at > 0, '报告里没有这一块');
  assert.ok(at < md.indexOf('## 回答契约'), '要摆在回答契约前面，第一屏就看得到');
  assert.match(md, /\*\*B0F3V5BCQS · /);
  assert.match(md, /为什么是它：可做，没有待核项/);
  assert.match(md, /其余 3 个各差 1 项以上/);
  assert.match(md, /run\.mjs dive --id=B0F3V5BCQS --node=1 --keyword="resistance bands" --budget=1400/);
  assert.match(md, /备胎（同一条规矩排，前面的先看）/);
  assert.match(md, /1\. \*\*B0HFHJ3LVW\*\*/);
  assert.match(md, /不是"谁会卖得好"的排名/);
  assert.doesNotMatch(md, /最值得做|最好的品|推荐做这个/);
});

test('头名自己有专利词面命中时，完整报告与一页结论的头名段都要说（几件、轻重）；没有就不写（2026-12-04 真跑：头名命中 15 件、中等，两处都只写"可做"）', () => {
  const base = report();
  const patched = base.picklist.map((r) =>
    r.id === 'B0F3V5BCQS'
      ? {
          ...r,
          patentScreen: {ok: true, source: 'google-patents', keyword: 'grip strength', total: 15, riskLevel: 'medium'},
        }
      : r,
  );
  const hit = {...base, picklist: patched, pick: pickFirst(patched)};
  const note = /这个品的主词「grip strength」在专利库词面命中 \*\*15 件\*\*（中等）：命中≠侵权/;
  assert.match(renderMd(hit), note);
  assert.match(buildOnePage({report: hit, stats: {calls: 47}, day: '2026-12-04'}), note);
  // 没有专利记录：两处都不写这句
  assert.ok(!renderMd(base).includes('在专利库词面命中'));
  assert.ok(!buildOnePage({report: base, stats: {calls: 47}, day: '2026-12-04'}).includes('在专利库词面命中'));
});

test('一页结论第一屏：先看这一个 + 备胎一行', () => {
  const md = buildOnePage({report: report(), stats: {calls: 47}, day: '2026-12-02'});
  assert.match(md, /\*\*积分少就先看这一个\*\*：B0F3V5BCQS/);
  assert.match(md, /\$34\.4｜月销 151/);
  assert.match(md, /备胎（同一条规矩排）：B0HFHJ3LVW（待核，差 1 项/);
  const none = buildOnePage({report: report({pick: pickFirst([]), picklist: []}), stats: {}, day: '2026-12-02'});
  assert.doesNotMatch(none, /积分少就先看这一个/);
});

test('专利密集往后排（2026-12-10 加）：同一判定档里命中数超线的排后面，并把命中数写进"为什么排这儿"', () => {
  const base = (o) => ({
    verdict: '待核',
    pending: [],
    price: 20,
    weightKg: 0.5,
    fulfillmentFee: 5,
    score: 50,
    market: 'X',
    nodeId: 'n',
    ...o,
  });
  const dense = base({id: 'DENSE', score: 90, patentScreen: {ok: true, total: 120}, patentDense: true});
  const clean = base({id: 'CLEAN', score: 10, patentScreen: {ok: true, total: 3}, patentDense: false});
  const p = pickFirst([dense, clean]);
  assert.equal(p.first.id, 'CLEAN', '专利干净的先看，哪怕分数低得多');
  assert.deepEqual(
    p.rest.map((x) => x.id),
    ['DENSE'],
  );
  assert.match(p.rest[0].why, /专利库词面命中 120 件（超线＝专利密集）——双闸没过，排后面/);

  // 判定档仍然压过专利密度：可做的密集品不能排到待核的干净品后面
  const makeableDense = base({id: 'MK', verdict: '可做', patentScreen: {ok: true, total: 200}, patentDense: true});
  const pendingClean = base({
    id: 'PD',
    verdict: '待核',
    pending: ['x'],
    patentScreen: {ok: true, total: 0},
    patentDense: false,
  });
  assert.equal(pickFirst([pendingClean, makeableDense]).first.id, 'MK');

  // 没查专利（total 为空）的不算密集、也不写这句
  const noScreen = base({id: 'NA', patentScreen: null});
  const noScreenPick = pickFirst([noScreen, clean]);
  assert.equal(noScreenPick.first.id, 'NA');
  assert.ok(!/专利库词面/.test(noScreenPick.firstWhy), '没查专利的不写这句');
});

test('双闸合成（2026-12-10）：广告费超线和专利密集任一挂都往后排；两关都过的排最前', () => {
  const base = (o) => ({
    verdict: '可做',
    pending: [],
    price: 20,
    weightKg: 0.5,
    fulfillmentFee: 5,
    score: 50,
    market: 'X',
    nodeId: 'n',
    ...o,
  });
  const adDead = base({id: 'AD', score: 99, adHeavy: true, adShare: 0.65});
  const patDead = base({id: 'PAT', score: 98, patentScreen: {ok: true, total: 80}, patentDense: true});
  const clean = base({
    id: 'OK',
    score: 10,
    adHeavy: false,
    adShare: 0.2,
    patentScreen: {ok: true, total: 3},
    patentDense: false,
  });
  const p = pickFirst([adDead, patDead, clean]);
  assert.equal(p.first.id, 'OK', '两关都过的先看');
  assert.deepEqual(p.rest.map((x) => x.id).sort(), ['AD', 'PAT'], '挂了的两个都沉底（同组内再看别的）');

  const adWhy = pickFirst([adDead, clean]).rest[0].why;
  assert.match(adWhy, /大词广告费占售价 65%（超线）/);
  assert.match(adWhy, /双闸没过，排后面/);
});
