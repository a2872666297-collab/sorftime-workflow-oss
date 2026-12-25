// tests/blueocean-account.test.mjs — 选品闭环：账 + 货源判读（纯计算，0 积分）
import test from 'node:test';
import {readBlueoceanSource} from './_blueocean-source.mjs';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {
  accountFromDive,
  accountVerdict,
  strictAccountGate,
  quoteFit,
  ACCOUNT_LINES,
  ACCOUNT_DIVE_OPTIONS,
} from '../programs/blueocean/account.mjs';
import {packMultiplier, materialFit} from '../economics/quote-fit.mjs';
import {accountLines, decisionCardLines} from '../programs/blueocean/report.mjs';
import {createAccountStages} from '../programs/blueocean/run-account-screen.mjs';

const dossier = (o = {}) => ({
  totals: {
    complete: true,
    totalCost: 24.75,
    grossProfit: 7.75,
    grossMarginPct: 23.8,
    breakEvenAcosPct: 23.8,
    netProfitAfterAd: -7.1,
    ...o.totals,
  },
  costLines: {
    goods: {usd: 5.83},
    duty: {usd: 1.58},
    freight: {usd: 3.11},
    referral: {usd: 4.88},
    fulfillment: {usd: 8.71},
    returns: {usd: 0.64},
    ...o.costLines,
  },
  ads: {adCostPerOrderUsd: 14.85, ...o.ads},
  missing: o.missing ?? [],
});

const supply = (o = {}) => ({
  quote:
    o.quote === undefined
      ? {
          productId: '922351881963',
          title: '挂式纱线收纳袋',
          url: 'https://detail.1688.com/offer/922351881963.html',
          unitPriceCny: 42,
          moq: 2,
          stockCount: 5,
          sales30d: 0,
          storeName: '店',
        }
      : o.quote,
  missing: o.missing ?? [],
  caveats: o.caveats ?? [],
});

test('账抽取：成本行、毛利、报价、库存都读出来', () => {
  const a = accountFromDive({dossier: dossier(), supply: supply()});
  assert.equal(a.complete, true);
  assert.equal(a.grossProfit, 7.75);
  assert.equal(a.grossMarginPct, 23.8);
  assert.equal(a.adCostPerOrder, 14.85);
  assert.equal(a.sourceFound, true);
  assert.equal(a.quote.cny, 42);
  assert.equal(a.quote.stock, 5);
  assert.equal(a.quote.moq, 2);
});

test('账抽取：dive 的 costLines 是数组也能读（真实回包形状）', () => {
  const a = accountFromDive({
    dossier: {
      totals: {complete: true, totalCost: 24.75, grossProfit: 7.75, grossMarginPct: 23.8},
      costLines: [
        {key: 'goods', usd: 5.83},
        {key: 'duty', usd: 1.58},
        {key: 'freight', usd: 3.11},
        {key: 'referral', usd: 4.88},
        {key: 'fulfillment', usd: 8.71},
        {key: 'returns', usd: 0.64},
      ],
      ads: {},
    },
    supply: supply(),
  });
  assert.equal(a.goods.usd, 5.83);
  assert.equal(a.freight.usd, 3.11);
});

test('判读：没报价 → 缺证据待核，不判坏账', () => {
  const a = accountFromDive({dossier: dossier(), supply: supply({quote: null})});
  assert.equal(a.sourceFound, false);
  const v = accountVerdict(a);
  assert.equal(v.level, 'unknown');
  assert.match(v.reasons.join('；'), /没找到同款报价/);
});

test('判读：成本缺项 → 缺证据待核，并列出缺什么；不拿部分成本算毛利', () => {
  const a = accountFromDive({dossier: dossier({totals: {complete: false}, missing: ['货款未提供']}), supply: supply()});
  assert.equal(a.grossMarginPct, null, '账不全时不给毛利率，避免 58.2% 这种假数');
  const v = accountVerdict(a);
  assert.equal(v.level, 'unknown');
  assert.match(v.reasons.join('；'), /成本算不全（货款未提供/);
});

test('判读：毛利率低于自定线 → 不进可做', () => {
  const a = accountFromDive({
    dossier: dossier({totals: {grossMarginPct: ACCOUNT_LINES.minMarginPct - 1}}),
    supply: supply(),
  });
  const v = accountVerdict(a);
  assert.equal(v.level, 'bad');
  assert.match(v.reasons.join('；'), /毛利率 14% < 15%/);
});

test('判读：1688 库存 0 → 不再待核/不计等级，只记提醒（2026-12-25 用户定调）', () => {
  const a = accountFromDive({
    dossier: dossier(),
    supply: supply({quote: {productId: 'x', unitPriceCny: 42, moq: 2, stockCount: 0}}),
  });
  const v = accountVerdict(a);
  assert.equal(v.level, 'ok');
  assert.equal(v.missingCodes.includes('STOCK_UNCONFIRMED'), false, '库存 0 不再算缺口/评级项');
  assert.equal(v.reminders.length, 1);
  assert.match(v.reminders.join('；'), /库存 0/);
  assert.match(v.reminders.join('；'), /仅提醒/);
});

test('硬进候选：扣广告后必须 >0；库存没返回不放行，库存 0 只提醒（2026-12-25 用户定调）', () => {
  const ok = {
    sourceFound: true,
    complete: true,
    grossMarginPct: 30,
    netAfterAd: 1.25,
    quote: {stock: 12},
  };
  assert.equal(strictAccountGate(ok).pass, true);
  for (const netAfterAd of [0, -0.18, null]) {
    assert.equal(strictAccountGate({...ok, netAfterAd}).pass, false, `netAfterAd=${netAfterAd} 不能放行`);
  }
  assert.equal(strictAccountGate({...ok, quote: {stock: null}}).pass, false, '库存没返回 = 缺证据，仍不放行');
  const stock0 = strictAccountGate({...ok, quote: {stock: 0}});
  assert.equal(stock0.pass, true, '库存 0 不再挡 pass（只提醒）');
  assert.equal(stock0.missingCodes.includes('STOCK_UNCONFIRMED'), false);
  assert.match(stock0.reminders.join('；'), /库存 0/);
  const bad = strictAccountGate({...ok, netAfterAd: -0.18, quote: {stock: 0}});
  assert.equal(bad.problems.length, 1, '只剩扣广告后为负一条');
});

test('blueocean 算账后确实调用了硬门，不是只留了纯函数', async () => {
  const src = await readBlueoceanSource();
  assert.match(src, /const strict = strictAccountGate\(p\.account\)/);
  assert.match(src, /if \(!strict\.pass\)/);
});

test('判读：账全、毛利过线、有库存 → 可做（ok）', () => {
  const a = accountFromDive({dossier: dossier(), supply: supply()});
  const v = accountVerdict(a);
  assert.equal(v.level, 'ok');
  assert.deepEqual(v.reasons, []);
});

test('报告：算过的写成本表，没算的标线索，过不去的单列', () => {
  const text = accountLines({
    picks: [{asin: 'B0OK', account: accountFromDive({dossier: dossier(), supply: supply()})}, {asin: 'B0LEAD'}],
    dropped: [{asin: 'B0BAD', title: 'Bad', reasons: ['1688 没找到同款报价']}],
    accounted: 1,
    limit: 2,
    minMarginPct: 15,
  }).join('\n');
  assert.match(text, /B0OK/);
  assert.match(text, /B0BAD/);
  assert.match(text, /1688 没找到同款报价/);
  assert.match(text, /还有 1 个候选\*\*没算账/);
  assert.match(text, /¥42\/件/);
  assert.match(text, /本轮新算账 1 个；最终候选里带算账证据 1 个（含沿用旧证据）/);
});

test('报告：--account=0 时写"没算账，只是线索"', () => {
  assert.match(accountLines({picks: [{asin: 'B0X'}], limit: 0}).join('\n'), /没算账/);
});

test('判读：B级报价默认有库存（不管 1688 返回库存缺/0），非 B 级缺库存仍按待核', () => {
  const mkB = (stockCount) =>
    accountFromDive({
      dossier: dossier(),
      supply: supply({
        quote: {
          productId: 'rep-1',
          title: '书本造型实木杯垫',
          unitPriceCny: 30,
          moq: 10,
          stockCount,
          priceBasis: 'similar-listing',
          matchReason: 'B 级相似商品挂牌价：3 条过筛同类中位 ¥30（未验证同款）',
        },
      }),
    });
  for (const stockCount of [null, 0]) {
    const a = mkB(stockCount);
    const v = accountVerdict(a);
    assert.equal(v.level, 'ok', `B级 stockCount=${String(stockCount)} 仍按有库存`);
    assert.equal(v.missingCodes.includes('STOCK_UNCONFIRMED'), false);
    const g = strictAccountGate({...a, netAfterAd: 1});
    assert.equal(g.pass, true);
  }
  const own = accountFromDive({
    dossier: dossier(),
    supply: supply({quote: {productId: 'x', title: 'x', unitPriceCny: 10, moq: 2, stockCount: null}}),
  });
  assert.ok(accountVerdict(own).missingCodes.includes('STOCK_UNCONFIRMED'), '非 B 级缺库存仍待核');
});

test('报告：B级挂牌价报价在算账表里标出来，不冒充同款详情价', () => {
  const b = accountFromDive({
    dossier: dossier(),
    supply: supply({
      quote: {
        productId: 'rep-1',
        title: '书本造型实木杯垫',
        unitPriceCny: 30,
        moq: 10,
        stockCount: null,
        priceBasis: 'similar-listing',
        priceRangeCny: {min: 22, mid: 30, max: 41, samples: 3},
        matchReason: 'B 级相似商品挂牌价：3 条过筛同类中位 ¥30（未验证同款）',
      },
    }),
  });
  const text = accountLines({picks: [{asin: 'B0B', account: b}], accounted: 1, limit: 1, minMarginPct: 15}).join('\n');
  assert.match(text, /B级 ¥30\/件/);
  assert.match(text, /同类挂牌 ¥22–¥41，中位 ¥30/, '参考价要给区间');
  assert.match(text, /最低\/中位\/最高区间、算账用中位/);
  assert.match(text, /默认有库存/);
  assert.match(text, /标“B级”的报价是过筛同类挂牌价中位数/);
});

test('报告：旧数据没有 priceRangeCny 时不打印区间（不出现 ¥null）', () => {
  const b = accountFromDive({
    dossier: dossier(),
    supply: supply({
      quote: {
        productId: 'rep-1',
        title: '书本造型实木杯垫',
        unitPriceCny: 30,
        moq: 10,
        stockCount: null,
        priceBasis: 'similar-listing',
        matchReason: 'B 级相似商品挂牌价：3 条过筛同类中位 ¥30（未验证同款）',
      },
    }),
  });
  const text = accountLines({picks: [{asin: 'B0B', account: b}], accounted: 1, limit: 1, minMarginPct: 15}).join('\n');
  assert.match(text, /B级 ¥30\/件/);
  assert.doesNotMatch(text, /同类挂牌 ¥/, '没有区间数据就不打印区间');
  assert.doesNotMatch(text, /¥null/);
});

test('闭环接线：程序真读 --account / --min-margin，参数表登记了', async () => {
  const {PROGRAMS} = await import('../programs/catalog.mjs');
  for (const f of ['account', 'min-margin']) assert.ok(PROGRAMS.blueocean.flags.includes(f), `参数表漏 --${f}`);
  const src = await readBlueoceanSource();
  assert.match(src, /arg\('account'/);
  assert.match(src, /accountPick\(/);
  assert.match(src, /accountVerdict\(/);
  const report = await readFile(new URL('../programs/blueocean/run-report-details.mjs', import.meta.url), 'utf8');
  assert.match(report, /accountLines\(/);
  assert.match(src, /watchItemsFromPicks/);
  assert.match(src, /watchlistEnvelope\(merged\)/, '观察名单要按统一信封写（{updatedAt, items}），不能写裸数组');
  assert.match(src, /watchItemsOf\(/, '读旧名单要认信封也认早期裸数组');
  assert.doesNotMatch(
    src,
    /JSON\.stringify\(merged/,
    '别再直接写裸数组：12-12 那次把观察名单顶成数组，心跳连着三天读不懂',
  );
  const gateAt = src.indexOf('const account =');
  const outAt = src.indexOf('// 输出：同一天');
  assert.ok(gateAt > 0 && outAt > gateAt, '算账要在输出前');
  assert.equal(ACCOUNT_LINES.minMarginPct, 15);
});

test('1688 库存 0：起订量也为 0 视为未返回（ok 带提醒）；起订量有值同样只提醒不计等级', () => {
  const base = {
    sourceFound: true,
    complete: true,
    grossMarginPct: 40,
    netAfterAd: 5,
    missing: [],
    quote: {stock: 0, moq: 0, stockSentinel: true},
  };
  const a = accountVerdict(base, {minMarginPct: 20});
  assert.equal(a.level, 'ok');
  assert.match(a.reminders.join(' '), /未提供/);
  const real = {...base, quote: {stock: 0, moq: 5, stockSentinel: false}};
  const r = accountVerdict(real, {minMarginPct: 20});
  assert.equal(r.level, 'ok');
  assert.equal(r.missingCodes.includes('STOCK_UNCONFIRMED'), false);
  assert.match(r.reminders.join(' '), /库存 0/);
});

test('全零占位报价：红灯/货源表/判读不写“库存 0”，改写全零占位 unknown（复核修）', () => {
  const quote = {placeholder: true, placeholderReason: '详情全零占位', stock: 0, priceBasis: 'own-offer', grade: 'D'};
  const v = accountVerdict({sourceFound: false, complete: false, grossMarginPct: null, quote}, {minMarginPct: 20});
  assert.equal(v.level, 'unknown');
  assert.ok(v.missingCodes.includes('QUOTE_PLACEHOLDER'), JSON.stringify(v.missingCodes));
  assert.equal(v.missingCodes.includes('QUOTE_MISSING'), false);
  assert.equal(
    v.reasons.some((r) => /库存 0/.test(r)),
    false,
    JSON.stringify(v.reasons),
  );
  const strict = strictAccountGate({netAfterAd: 5, quote});
  assert.equal(strict.pass, false);
  assert.equal(
    strict.problems.some((p) => /1688 库存 0|报价库存 0/.test(p)),
    false,
    JSON.stringify(strict.problems),
  );
  assert.ok(strict.problems.some((p) => /全零占位/.test(p)));
  const account = {level: 'unknown', grossMarginPct: null, quote};
  const lines = accountLines({
    picks: [{asin: 'B0PLACEHOLDER', account}],
    accounted: 1,
    limit: 5,
    minMarginPct: 20,
  }).join('\n');
  assert.match(lines, /占位（没返回价）/);
  assert.match(lines, /unknown（非库存 0）/);
  const card = decisionCardLines({
    picks: [{asin: 'B0PLACEHOLDER', price: 19.99, ipManual: {cleared: true}, account}],
    profile: {},
    policy: {},
    dropped: [],
  }).join('\n');
  assert.match(card, /1688 详情全零占位，问供应商/);
  assert.match(card, /货源：1688 详情全零占位（unknown，不是库存 0）/);
  assert.doesNotMatch(card, /库存0，问供应商/);
  assert.doesNotMatch(card, /货源：库存 0/);
  assert.doesNotMatch(card, /1688 库存 0/);
  assert.match(card, /全零占位/);
});

test('拿货价只有售价 2% 以下：判成单件/配件报价，watch，毛利不当真', () => {
  const account = accountFromDive({
    dossier: dossier({totals: {price: 30}, costLines: {goods: {usd: 0.05}}}),
    supply: supply({
      quote: {productId: '1', title: '单只蛋挞模', url: 'u', unitPriceCny: 0.32, moq: 1, stockCount: 100},
    }),
  });
  assert.equal(account.priceUsd, 30);
  const v = accountVerdict(account);
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => r.includes('疑似单件')));
});

test('报价件数对照：88PCS vs 33Pcs 不一致；12 cup vs 单只不一致；件数相同才算 ok', () => {
  assert.equal(quoteFit('33Pcs手缝套装', 'UHAPEER 88PCS Leather Crafting Kit').fit, 'mismatch');
  assert.equal(quoteFit('单只蛋挞杯', '12 Cup Non Stick Jam Tart Baking Tins').fit, 'mismatch');
  assert.equal(quoteFit('42Pcs骰子套装', 'DEDC 42 PCS DND Dice Set').fit, 'ok');
  assert.equal(quoteFit('多面体骰子套装', 'DEDC 42 PCS DND Dice Set').fit, 'unknown');
});

test('报价件数不一致：account=watch，不能进候选', () => {
  const account = accountFromDive({
    dossier: dossier({totals: {price: 33}}),
    supply: supply({
      quote: {productId: '2', title: '33Pcs手缝套装', url: 'u', unitPriceCny: 18.79, moq: 1, stockCount: 100},
    }),
  });
  const v = accountVerdict({...account, quoteFit: quoteFit('33Pcs手缝套装', 'UHAPEER 88PCS Leather Crafting Kit')});
  assert.equal(v.level, 'watch');
  assert.ok(v.reasons.some((r) => r.includes('件数不一致')));
});

test('多件装倍数：42 件配 7 件一套 → 6 倍；除不尽/离谱倍数返回 null', () => {
  assert.equal(packMultiplier('7个一套DND骰子', 'DEDC 42 PCS DND Dice Set, 6 Mystery Bags'), 6);
  assert.equal(packMultiplier('33Pcs手缝套装', 'UHAPEER 88PCS Leather Crafting Kit'), null);
  assert.equal(packMultiplier('16个骰子', 'DEDC 42 PCS DND Dice Set'), null);
  assert.equal(packMultiplier('12个', '12 Cup Baking Tray'), null);
  assert.equal(packMultiplier('14mm骰子套装', 'DEDC 42 PCS DND Dice Set'), null);
});

test('材质对照：玻璃商品配竹木报价判 mismatch；材质相同/缺失不误杀', () => {
  assert.equal(materialFit('竹木托架托盘', 'Glass melted wine bottle serving tray').fit, 'mismatch');
  assert.equal(materialFit('玻璃托盘', 'Glass serving tray').fit, 'ok');
  assert.equal(materialFit('竹木托架', 'Serving tray').fit, 'unknown');
  assert.equal(materialFit('竹木托架托盘', '1 Pcs Wine Gifts Melted Wine Bottle Serving Tray').fit, 'mismatch');
});

test('算账深挖的开关：变体族要采（product_variations 以前从没采过，2026-12-14）', async () => {
  assert.equal(ACCOUNT_DIVE_OPTIONS.variants, true, 'variants 不许关：关了留痕里就没有 product_variations');
  assert.equal(Object.isFrozen(ACCOUNT_DIVE_OPTIONS), true);
  // 其余开关照旧：算账不重复花专利 / 社交 / 图搜相似品 / 品牌画像 / AI 解读
  assert.equal(ACCOUNT_DIVE_OPTIONS.noPatent, true);
  assert.equal(ACCOUNT_DIVE_OPTIONS.patentLegalLookups, 0);
  assert.equal(ACCOUNT_DIVE_OPTIONS.noSocial, true);
  assert.equal(ACCOUNT_DIVE_OPTIONS.content, true);
  assert.equal(ACCOUNT_DIVE_OPTIONS.noSupply, false);
  // 写死 false 的旧写法不许回来，accountPick 必须传这份开关
  const accountDir = new URL('../programs/blueocean/', import.meta.url);
  const accountParts = (await readdir(accountDir)).filter((f) => /^account\.part-\d+\.mjs$/.test(f));
  const src = (
    await Promise.all(['account.mjs', ...accountParts].map((f) => readFile(new URL(f, accountDir), 'utf8')))
  ).join('\n');
  assert.doesNotMatch(src, /variants\s*:\s*false/, '不许再把 variants 写死成 false');
  assert.match(src, /options:\s*\{\s*\.\.\.ACCOUNT_DIVE_OPTIONS/, 'accountPick 必须把这份开关传给 runDeepDive');
  assert.match(
    src,
    /childSalesTrend: pick\.salesChild\.trend/,
    '多子体候选算账复用主流程已查好的子体趋势（不重复花 10 积分）',
  );
});

test('account=0 占位账户 + 有数值广告账：不得用 undefined 毛利算出 netAfterAd=NaN', () => {
  const {finalizeAccountAfterAds} = createAccountStages({strictAccountGate});
  const p = {
    asin: 'B0NOACCOUNT1',
    price: 30,
    economicsStatus: 'pending',
    account: {
      level: 'unknown',
      reasons: ['算账没开，经营证据不完整'],
      missingCodes: ['ACCOUNT_NOT_RUN'],
      failureCodes: [],
    },
    adBill: {level: 'ok', blendedCostPerAdOrder: 3},
  };
  const res = finalizeAccountAfterAds(p);
  assert.equal(Number.isNaN(p.account.netAfterAd), false, '字符串/展示不能出现 $NaN');
  assert.equal(p.account.netAfterAd, null, '毛利缺失时明确算不出，不用 undefined/NaN');
  assert.equal(res.status, 'manual');
  assert.ok(p.account.missingCodes.includes('NET_AFTER_AD_UNKNOWN'));
});

test('完整广告账缺数（null）不能当 0 元广告；主词也没估算时净利算不出', () => {
  const {finalizeAccountAfterAds} = createAccountStages({strictAccountGate});
  const make = (account) => ({
    asin: 'B0NULLAD001',
    price: 39.8,
    account: {
      level: 'ok',
      grossProfit: 18.27,
      adCostPerOrder: null,
      netAfterAd: null,
      quote: {stock: 100},
      missingCodes: [],
      failureCodes: [],
      ...account,
    },
    adBill: {level: 'unknown', blendedCostPerAdOrder: null},
  });

  const p = make({});
  const res = finalizeAccountAfterAds(p);
  assert.equal(p.account.adCostPerOrder, null, 'null 不能变成 0');
  assert.equal(p.account.netAfterAd, null, '扣广告后利润不能等于毛利');
  assert.ok(p.account.missingCodes.includes('NET_AFTER_AD_UNKNOWN'));
  assert.equal(res.status, 'manual');

  const staleZero = make({adCostPerOrder: 0, netAfterAd: 18.27});
  finalizeAccountAfterAds(staleZero);
  assert.equal(staleZero.account.adCostPerOrder, null, '旧快照的 0 元估算不能沿用');
  assert.equal(staleZero.account.netAfterAd, null);

  const valid = make({grossProfit: 18.27, adCostPerOrder: 2.71, netAfterAd: 15.56});
  finalizeAccountAfterAds(valid);
  assert.equal(valid.account.adCostPerOrder, 2.71, '主词有正数估算时保留回退值');
  assert.equal(valid.account.netAfterAd, 15.56);
  assert.equal(valid.account.adSource, 'keyword');
});
