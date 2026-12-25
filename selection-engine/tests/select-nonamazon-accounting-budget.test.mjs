// select-nonamazon-accounting-budget.test.mjs — 亚马逊以外平台选品算账：额度预留、扫描与先验/热词截断、回答契约
// 从 select-nonamazon-accounting.test.mjs 拆出；共用夹具在 _select-nonamazon-helpers.mjs，全程离线。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {fakeMcp} from './_offline.mjs';
import {NOW, P, countingAdapter, marketRecord, settings, tmp} from './_select-nonamazon-helpers.mjs';

const {runFlow} = await import('../programs/select/flow.mjs');
const {startRun, stats, guardedCall, reserveCallsForLater} = await import('../platforms/core/budget.mjs');

// ---------- 额度：扫描不许把算账的额度吃光；没算成要照实写 ----------

test('流程：开了深挖，额度守卫给算账留出一段，扫描到线就停；算账开工时把预留还回去', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const logs = [];
  const adapter = countingAdapter(20);
  startRun({label: 'select-nonamazon-accounting', maxCalls: 30});
  const r = await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(line),
    settings: settings({markets: 20, deep: 2}),
    adapter,
  });
  // 上限 30：给算账预留 10 次 → 前面的步骤最多用到第 20 次。扫完第 7 个类目（手里早有可做的品）之后 7 + 14 > 20，
  // 再扫一个类目明显不够 → 不开扫第 8 个（以前一批扫完才看一眼"用了 55% 没有"，算账永远轮不到）
  assert.equal(adapter.scanned.length, 7, `只该扫 7 个类目，实际 ${adapter.scanned.join(',')}`);
  assert.ok(
    logs.some((l) => /给算账预留 10 次调用/.test(l)),
    logs.join('\n'),
  );
  assert.ok(
    logs.some((l) => /到给深挖算账留的线了/.test(l)),
    logs.join('\n'),
  );
  assert.ok(
    logs.some((l) => /深挖算账开工：前面的步骤用了 7\/30 次/.test(l)),
    logs.join('\n'),
  );
  assert.equal(stats().stageCeiling, null, '算账开工后预留要还回去，接下来只受整轮上限管');
  assert.ok(stats().calls < stats().maxCalls, '整轮上限没到：是分段线先到');
  assert.ok(Array.isArray(r.limitations));
});

test('流程：上限小到装不下"扫描 + 算账"时不预留，先保证把品扫出来（账没算成由回答契约照实写）', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const adapter = countingAdapter(20);
  const logs = [];
  startRun({label: 'select-nonamazon-accounting', maxCalls: 6});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(String(line)),
    settings: settings({markets: 20, deep: 2}),
    adapter,
  });
  // 上限 6：留 3 次之后扫描段只剩 3 次，连一个类目都扫不了 → 不预留，一路扫到整轮上限
  assert.ok(!logs.some((l) => /给算账预留/.test(l)), logs.join('\n'));
  assert.equal(stats().calls, 6);
  assert.equal(adapter.scanned.length, 6);
  assert.equal(stats().stopReason, 'max_calls');
});

test('额度守卫：分段线（给后面步骤留额度）到线就停、不记"整轮到上限"，还回去之后接着用', async () => {
  startRun({label: 'select-nonamazon-accounting', maxCalls: 10});
  assert.equal(stats().stageCeiling, null, '新的一轮从没有分段线开始');
  assert.equal(reserveCallsForLater(4), 6, '上限 10 留 4 次：前面的步骤最多用到第 6 次');
  for (let i = 0; i < 6; i++) await guardedCall('product_detail', {asin: `A${i}`});
  await assert.rejects(guardedCall('product_detail', {asin: 'A7'}), /本段额度到线（已用 6\/6 次）/);
  assert.notEqual(stats().stopReason, 'max_calls', '整轮没到上限，不许记成到上限');
  assert.equal(stats().calls, 6, '被拦下的那次不记账');
  assert.equal(reserveCallsForLater(null), null, '还回去');
  for (let i = 6; i < 10; i++) await guardedCall('product_detail', {asin: `A${i}`});
  await assert.rejects(guardedCall('product_detail', {asin: 'A10'}), /调用上限 10/);
  assert.equal(stats().stopReason, 'max_calls');
  // 预留最多占一半：上限小的时候不能让前面的步骤一步都迈不出去
  startRun({label: 'select-nonamazon-accounting', maxCalls: 10});
  assert.equal(reserveCallsForLater(9), 5);
  startRun({label: 'select-nonamazon-accounting', maxCalls: 10});
  assert.equal(stats().stageCeiling, null, 'startRun 会清掉上一轮的分段线');
});

test('预留与热词上限：没开深挖不留；上限装不下"扫描 + 算账"也不留；留了就按每个品 5 次、最多占一半', async () => {
  const {deepReserveCalls, deepWordCap} = await import('../programs/select/flow.mjs');
  assert.equal(deepReserveCalls({deep: 0, maxCalls: 40}), null);
  assert.equal(deepReserveCalls({deep: 2, deepBuffer: 1, maxCalls: 40}), 10);
  assert.equal(deepReserveCalls({deep: 2, deepBuffer: 1.7, maxCalls: 40}), 20, '深挖目标 = ceil(2 × 1.7) = 4 个品');
  assert.equal(
    deepReserveCalls({deep: 2, deepBuffer: 1, maxCalls: 30}),
    10,
    '留 10 次后扫描段还剩 20 次，刚好够找类目 + 扫一个类目',
  );
  assert.equal(
    deepReserveCalls({deep: 2, deepBuffer: 1, maxCalls: 29}),
    null,
    '留完扫描段不够 20 次：宁可先把品扫出来',
  );
  assert.equal(deepReserveCalls({deep: 2, deepBuffer: 1, maxCalls: 12}), null);
  assert.equal(deepReserveCalls({deep: 2, maxCalls: null}), null);
  assert.equal(deepWordCap({deep: 0, maxCalls: 40}), null, '没开深挖照旧全翻');
  assert.equal(deepWordCap({deep: 2, deepBuffer: 1, maxCalls: 40, used: 2}), 7, '(40 − 10 − 2 − 14) ÷ 2');
  assert.equal(
    deepWordCap({deep: 2, deepBuffer: 1, maxCalls: 25, used: 2}),
    null,
    '上限装不下扫描 + 算账：不截词，照旧全翻',
  );
});

test('流程：热词当方向词、开了深挖又预算紧 → 只翻前几个热词，剩下的先留着', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const asked = [];
  const adapter = countingAdapter(0);
  adapter.listHotKeywords = async () => Array.from({length: 30}, (_, i) => `hot word ${i + 1}`);
  adapter.findMarkets = async ({word}) => {
    asked.push(word);
    // 真实适配器搜一次类目花 1 次调用
    await guardedCall('product_detail', {asin: `w-${word}`});
    return [];
  };
  const logs = [];
  startRun({label: 'select-nonamazon-accounting', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(String(line)),
    settings: settings({deep: 2, directionsFrom: 'hotKeywords', directions: undefined, directionsPerRun: 20}),
    adapter,
  });
  // 上限 40、给算账留 10 次、留出一个类目的扫描量 14 次：第一批最多 (40 − 10 − 14) ÷ 2 = 8 个热词，不到 20 个
  assert.ok(
    logs.some((l) => /方向词先翻 8 个/.test(l)),
    logs.join('\n'),
  );
  // 一个类目都没捞到会触发补抽，但补抽也要给"扫一个类目"留出额度：选类目这一段最多用到第 40 − 10 − 14 = 16 次
  assert.ok(stats().calls <= 16, `选类目最多用到第 16 次，实际 ${stats().calls} 次`);
  assert.ok(asked.length > 8, '补抽确实发生了（否则这条断言测不到补抽的刹车）');
  assert.equal(stats().stageCeiling, null, '跑完后分段线已还回去');
});

test('流程：日常入口的热词是进流程之前就取好的，同样受"预算紧就少翻几个"管；卖家自己点的词不截', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const asked = [];
  const adapter = countingAdapter(0);
  adapter.findMarkets = async ({word}) => {
    asked.push(word);
    await guardedCall('product_detail', {asin: `w-${word}`});
    return [];
  };
  const hot = Array.from({length: 50}, (_, i) => `hot ${i + 1}`);
  const logs = [];
  startRun({label: 'select-nonamazon-accounting', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(String(line)),
    // 没给 directionsFrom：词是 select.mjs 的 seedWordsFor 先取好放进 settings 的（日常入口走的就是这条路）
    settings: settings({deep: 2, directions: [...hot], directionsPerRun: 20}),
    adapter,
  });
  assert.ok(
    logs.some((l) => /方向词先翻 8 个，剩下的 12 个进补抽词池/.test(l)),
    logs.join('\n'),
  );
  assert.ok(stats().calls <= 16, `选类目最多用到第 16 次，实际 ${stats().calls} 次`);

  // 卖家自己点的方向词：再紧也不截（那是人家点名要看的）
  const asked2 = [];
  const logs2 = [];
  adapter.findMarkets = async ({word}) => {
    asked2.push(word);
    await guardedCall('product_detail', {asin: `w2-${word}`});
    return [];
  };
  startRun({label: 'select-nonamazon-accounting', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs2.push(String(line)),
    settings: settings({deep: 2, directions: hot.slice(0, 20), directionsPerRun: 20, directionsProvided: true}),
    adapter,
  });
  assert.ok(!logs2.some((l) => /方向词先翻/.test(l)), logs2.join('\n'));
});

test('流程：非亚马逊的验证词库词也受"预算紧就少翻几个"管；亚马逊的验证词库照旧不截', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const asked = [];
  const adapter = countingAdapter(0);
  adapter.findMarkets = async ({word}) => {
    asked.push(word);
    await guardedCall('product_detail', {asin: `b-${word}`});
    return [];
  };
  const bank = Array.from({length: 20}, (_, i) => `bank word ${i + 1}`);
  // 2026-12-08 TikTok 真跑：12 个词库词（每个 1 次类目搜索）+ 8 个类目的先验把扫描额度吃到分段线，榜一次没拉、0 个品。
  // 非亚马逊的方向词只带回类目名、不直接带回品，所以和热词一样要受这条管
  const logs = [];
  startRun({label: 'select-nonamazon-accounting', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(String(line)),
    settings: settings({
      deep: 2,
      directions: [...bank],
      directionsPerRun: 20,
      directionSample: {
        source: 'validated-bank',
        platform: 'walmart',
        size: bank.length,
        asOf: '2026-12-08',
        count: bank.length,
      },
    }),
    adapter,
  });
  assert.ok(
    logs.some((l) => /方向词先翻 8 个，剩下的 12 个进补抽词池/.test(l)),
    logs.join('\n'),
  );
  assert.ok(stats().calls <= 16, `选类目最多用到第 16 次，实际 ${stats().calls} 次`);

  // 亚马逊：翻一页隐赚榜就带回一页品，验证词库抽的词不截（用户定调，别改回）
  const logs2 = [];
  startRun({label: 'select-nonamazon-accounting', maxCalls: 40});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs2.push(String(line)),
    settings: settings({
      platform: 'amazon',
      deep: 2,
      directions: [...bank],
      directionsPerRun: 20,
      directionSample: {
        source: 'validated-bank',
        site: 'US',
        size: bank.length,
        asOf: '2026-12-08',
        count: bank.length,
      },
    }),
    adapter: {...adapter, platform: 'amazon'},
  });
  assert.ok(!logs2.some((l) => /方向词先翻/.test(l)), logs2.join('\n'));
});

test('流程：先验查到额度只够拉一次榜时，剩下的类目不再查先验、直接拉榜；局限段照实写', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  // 假适配器：类目大盘 1 次 + 补占比 1 次 + 类目走势 1 次 + 拉榜 1 次 = 每个类目 4 次，每个类目出 1 个可做的品
  const rec = (i) => ({id: String(i), name: `Home Storage & Organization ${i}`, direction: 'storage organizer'});
  const adapter = {
    platform: 'walmart',
    site: 'US',
    currency: 'USD',
    cacheRoot: join(tmp, 'cache'),
    day: '2026-12-08',
    pageSize: 20,
    labels: {id: '商品 ID', product: '商品', fulfillment: 'WFS', currency: '$'},
    boardNote: '假适配器：畅销榜口径说明',
    rankNote: '假适配器：类目口径说明',
    scanned: [],
    priors: [],
    caps: {
      opportunityBoard: false,
      bestSellers: true,
      keywords: false,
      keywordCpc: false,
      adData: false,
      fulfillmentShare: false,
      productFacts: false,
      chinaSeller: false,
      ownedShare: false,
      launchDate: true,
      seasonFlag: false,
      subCategoryRank: false,
      supplyQuote: false,
      patent: false,
      signals: false,
      categoryTrend: true,
    },
    async findMarkets() {
      return Array.from({length: 8}, (_, i) => rec(i + 1));
    },
    async getMarket(r) {
      await guardedCall('product_detail', {asin: `m-${r.id}`});
      return marketRecord({id: r.id, name: r.name});
    },
    async completeMarket(r, full) {
      await guardedCall('product_detail', {asin: `c-${r.id}`});
      this.priors.push(`占比 ${r.id}`);
      return full;
    },
    async getCategoryTrend(id) {
      await guardedCall('product_detail', {asin: `t-${id}`});
      this.priors.push(`走势 ${id}`);
      return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, k) => ({
        period: `2026-${m}`,
        sales: 100 + k * 50,
      }));
    },
    async listBestSellers({nodeId}) {
      await guardedCall('product_detail', {asin: nodeId});
      this.scanned.push(String(nodeId));
      return {
        products: [P(`P${nodeId}`)].map((p) => ({
          ...p,
          subCategories: [{name: `Home Storage & Organization ${nodeId}`, nodeId: String(nodeId)}],
        })),
        pageCount: 1,
      };
    },
    async getTrend() {
      return ['03', '04', '05', '06', '07', '08', '09', '10'].map((m, k) => ({
        period: `2026-${m}`,
        sales: 100 + k * 50,
      }));
    },
  };
  const logs = [];
  // 上限 19：前 4 个类目各花 4 次 = 16 次；第 5 个类目查完大盘是 17 次，再查占比 + 走势就是 19 次，榜拉不了。
  // 以前就是这样一路查到线、第 5 个类目一个榜都没拉；现在先验给它留后手
  startRun({label: 'select-nonamazon-accounting', maxCalls: 19});
  const r = await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs.push(String(line)),
    settings: settings({markets: 8, deep: 0}),
    adapter,
  });
  assert.equal(adapter.scanned.length, 5, `该拉到第 5 个类目的榜，实际 ${adapter.scanned.join(',')}`);
  assert.equal(
    adapter.priors.length,
    8,
    `前 4 个类目各查了占比和走势，第 5 个类目一样没查，实际 ${adapter.priors.join(' / ')}`,
  );
  assert.deepEqual(adapter.priors.slice(-2), ['占比 4', '走势 4']);
  assert.ok(
    logs.some((l) => /额度不够先查完先验再拉榜，占比不查了/.test(l)),
    logs.join('\n'),
  );
  assert.ok(
    logs.some((l) => /额度不够先查完先验再拉榜，走势不查了/.test(l)),
    logs.join('\n'),
  );
  assert.ok(
    r.limitations.some((x) => /^有 1 个类目因为额度不够，没查先验/.test(x)),
    r.limitations.join('\n'),
  );
  // 额度宽裕时照旧查先验（老行为不变）
  const logs2 = [];
  const adapter2 = {...adapter, scanned: [], priors: []};
  startRun({label: 'select-nonamazon-accounting', maxCalls: 60});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    log: (line) => logs2.push(String(line)),
    settings: settings({markets: 8, deep: 0}),
    adapter: adapter2,
  });
  assert.ok(!logs2.some((l) => /额度不够先查完先验再拉榜/.test(l)), logs2.join('\n'));
  assert.equal(adapter2.priors.length, adapter2.scanned.length * 2, '宽裕时每个扫到的类目都查了占比和走势');
});

test('流程：没开深挖时照旧扫完（预留线只对开了深挖的跑法生效）', async () => {
  fakeMcp((tool) => (tool === 'product_detail' ? {} : undefined));
  const adapter = countingAdapter(3);
  startRun({label: 'select-nonamazon-accounting', maxCalls: 10});
  await runFlow(mkdtempSync(join(tmp, 'out-')), {
    now: NOW,
    useLocal: false,
    settings: settings({markets: 3, deep: 0}),
    adapter,
  });
  assert.equal(adapter.scanned.length, 3);
});

test('回答契约：开了深挖但账被额度掐断 → 写"预算停、账没算成"，不写"该跑的都跑了"', async () => {
  const {buildAnswer} = await import('../programs/select/flow.mjs');
  const cut = buildAnswer({
    picklist: [],
    settings: {deep: 2},
    candidates: [
      {id: 'W1', econ: {status: 'no-cost'}},
      {id: 'W2', econ: null},
    ],
    allMarkets: [],
    accountingStopped: {picks: 2},
  });
  const hit = cut.notRun.find((x) => x.why === '预算停');
  assert.ok(hit, JSON.stringify(cut.notRun));
  assert.match(hit.note, /2 个品的账没算成/);
  assert.match(hit.note, /--max 调大/);
  // 账算成了（哪怕后面的被掐）就不写
  const ok = buildAnswer({
    picklist: [],
    settings: {deep: 2},
    candidates: [{id: 'W1', econ: {status: 'ok'}}],
    allMarkets: [],
    accountingStopped: {picks: 1},
  });
  assert.ok(!ok.notRun.some((x) => x.why === '预算停'));
  // 算成了一个、另一个被额度掐断：写"1 个没算成（算成了 1 个）"，不藏着（2026-12-08 沃尔玛真跑就是这种）
  const half = buildAnswer({
    picklist: [],
    settings: {deep: 2},
    candidates: [
      {id: 'W1', econ: {status: 'ok'}},
      {id: 'W2', econ: {status: 'no-cost'}},
    ],
    allMarkets: [],
    accountingStopped: {picks: 1},
  });
  assert.match(half.notRun.find((x) => x.why === '预算停')?.note ?? '', /1 个品的账没算成（算成了 1 个）/);
  // 没开深挖照旧写"未取"，不会被这条带偏
  const off = buildAnswer({
    picklist: [],
    settings: {deep: 0},
    candidates: [],
    allMarkets: [],
    accountingStopped: {picks: 2},
  });
  assert.ok(off.notRun.length === 2 && off.notRun.every((x) => x.why === '未取'));
  // 没被掐、只是报价没拿到（额度没用完）：不挂"预算停"
  startRun({label: 'select-nonamazon-accounting', maxCalls: 50});
  const quiet = buildAnswer({
    picklist: [],
    settings: {deep: 2},
    candidates: [{id: 'W1', econ: {status: 'failed'}}],
    allMarkets: [],
    accountingStopped: null,
  });
  assert.ok(!quiet.notRun.some((x) => x.why === '预算停'));
  // 额度用满了也没算成：同样要写（不一定经过 stageEconomics 的 catch）
  startRun({label: 'select-nonamazon-accounting', maxCalls: 2});
  await guardedCall('product_detail', {asin: 'X1'});
  await guardedCall('product_detail', {asin: 'X2'});
  const spent = buildAnswer({
    picklist: [],
    settings: {deep: 2},
    candidates: [{id: 'W1', econ: {status: 'no-cost'}}],
    allMarkets: [],
    accountingStopped: null,
  });
  assert.ok(
    spent.notRun.some((x) => x.why === '预算停' && /1 个品的账没算成/.test(x.note)),
    JSON.stringify(spent.notRun),
  );
});
