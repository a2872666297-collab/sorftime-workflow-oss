// one-page.test.mjs — 一页结论版（2026-12-01）
//
// 钉的是"只搬数、不重算、不粉饰"：
//   1. 一句话要说清"能直接上手几个 / 目标 15 / 差几个"；
//   2. 三个品只列最值得看的，缺数据写「缺」，不许编；
//   3. 没够格品时明说"这批没过门槛"，不许写成"没有机会"；
//   4. 有效期缺失就写「缺」，不许省略这一行。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOnePage} from '../programs/select/one-page.mjs';

const candidate = (id, extra = {}) => ({
  id,
  market: 'Ornament Hooks',
  title: 'x',
  price: 19.99,
  salesMonthly: 685,
  econ: {gapPt: 48.3},
  capital: {cashRequiredUsd: 67.71},
  decision: {note: '余量够、首单在上限内'},
  exitRules: [
    {label: '试销 14 天', rule: '无销量→停止补货'},
    {label: '试销 60 天', rule: '仍无销量→清退'},
  ],
  ...extra,
});

const report = {
  meta: {currency: 'USD'},
  summary: {
    markets: 24,
    rows: 559,
    byVerdict: {可做: 4},
    validUntil: '2026-12-29',
    ops: {newCount: 10, scaleCount: 0, cutCount: 2, watchCount: 11},
  },
  vertical: {chosen: 'Seasonal Décor', mode: 'tree', categories: 7},
  trialPlan: {
    main: [candidate('B0A'), candidate('B0B')],
    trial: [candidate('B0C', {econ: {gapPt: 12.1}})],
    watch: [candidate('B0D')],
    shortfall: 12,
  },
  candidates: [candidate('B0A'), candidate('B0B'), candidate('B0C', {econ: {gapPt: 12.1}})],
  patentScreen: {attempted: 5, screened: 5, withHits: 2},
};

test('一页版：一句话说清能上手几个、目标 15、差几个', () => {
  const md = buildOnePage({report, stats: {calls: 469, failed: 0}, day: '2026-12-01', creditsEstimate: 2345});
  assert.match(md, /能直接上手 3 个/);
  assert.match(md, /目标 15/);
  assert.match(md, /差 12 个/);
  assert.match(md, /不拿观察档凑数/);
  assert.match(md, /上新 \*\*10\*\* 个/);
  assert.match(md, /Seasonal Décor/);
});

test('一页版：三个品按主力优先、缺数据写「缺」不编', () => {
  const md = buildOnePage({report, stats: {calls: 469}, day: '2026-12-01'});
  assert.match(md, /B0A/);
  assert.match(md, /B0B/);
  assert.match(md, /B0C/);
  assert.ok(!md.includes('B0D'), '观察档不该出现在"最值得看"里');
  assert.match(md, /\$19\.99/, '金额带币种符号，不是裸数');
  // 月销缺失时写「缺」
  const thin = buildOnePage({
    report: {
      ...report,
      candidates: [candidate('B0A', {salesMonthly: null})],
      trialPlan: {main: [candidate('B0A', {salesMonthly: null})], trial: [], watch: [], shortfall: 14},
    },
    stats: {},
  });
  assert.match(thin, /缺/);
});

test('一页版：可做里带"只提醒"标签的（大词广告打不动 / 配送费偏贵 / 比同类贵），要说清有几个、各是什么，那一行也带短标签（2026-12-04）', () => {
  const pick = (id, flags = {}) => ({
    id,
    market: 'Alpha Trays',
    title: `t-${id}`,
    verdict: '可做',
    price: 27.99,
    salesMonthly: 300,
    hard: [],
    pending: [],
    ...flags,
  });
  const adReport = {
    meta: {currency: 'USD'},
    summary: {markets: 3, rows: 120, byVerdict: {可做: 2}},
    picklist: [pick('B0CLEAN'), pick('B0HEAVY', {adHeavy: true, feeHeavy: true}), pick('B0PRICY', {premium: true})],
  };
  const md = buildOnePage({report: adReport, stats: {calls: 40, failed: 0}, day: '2026-12-04', creditsEstimate: 80});
  assert.match(
    md,
    /可做的品里有 \*\*2 个\*\*带提醒（\*\*大词广告打不动，要靠长尾词或自然流\*\*；\*\*配送费占售价偏高，算账时留意\*\*；\*\*比同类贵，先看它凭什么卖这个价\*\*）/,
  );
  const lines = md.split('\n');
  const heavyRow = lines.find((l) => l.startsWith('| B0HEAVY')) ?? '';
  const pricyRow = lines.find((l) => l.startsWith('| B0PRICY')) ?? '';
  const cleanRow = lines.find((l) => l.startsWith('| B0CLEAN')) ?? '';
  assert.ok(heavyRow.includes('⚠ 大词广告打不动') && heavyRow.includes('⚠ 配送费占售价偏高'), heavyRow);
  assert.ok(pricyRow.includes('⚠ 比同类贵'), pricyRow);
  assert.ok(!cleanRow.includes('⚠'), cleanRow);
  // 都不用贴提醒的：这句话不出现
  const plain = buildOnePage({
    report: {...adReport, picklist: [pick('B0CLEAN', false)]},
    stats: {calls: 1, failed: 0},
    day: '2026-12-04',
    creditsEstimate: 1,
  });
  assert.ok(!plain.includes('带提醒'), plain.slice(0, 1500));
  // 老报告的清单行没有 adHeavy 字段：按不带提醒处理，不许崩
  const legacy = buildOnePage({
    report: {
      ...adReport,
      picklist: [{id: 'B0OLD', market: 'Alpha Trays', verdict: '可做', price: 27.99, salesMonthly: 300}],
    },
    stats: {calls: 1, failed: 0},
    day: '2026-12-04',
    creditsEstimate: 1,
  });
  assert.ok(legacy.includes('B0OLD') && !legacy.includes('带提醒'));
});

test('一页版：深挖没跑完时不写"0 个能上手"就完事，要退回可做清单并说清差哪步', () => {
  const partial = {
    meta: {currency: 'USD'},
    summary: {markets: 15, rows: 598, byVerdict: {可做: 4}, ops: null},
    vertical: {chosen: 'Seasonal Décor', mode: 'tree', categories: 7},
    trialPlan: {main: [], trial: [], watch: [], shortfall: 15},
    candidates: [],
    picklist: [
      {
        id: 'B08V',
        market: 'Ornament Hooks',
        price: 12.9,
        salesMonthly: 300,
        verdict: '可做',
        exitRules: [{label: '试销 14 天', rule: '无销量→停补货'}],
      },
      {id: 'B09X', market: 'Bedding', price: 25.0, salesMonthly: 120, verdict: '可做'},
      {id: 'B07Y', market: 'Clocks', price: 30.0, salesMonthly: 90, verdict: '待核'},
    ],
    patentScreen: {attempted: 0},
  };
  const md = buildOnePage({report: partial, stats: {calls: 220}, day: '2026-12-01', creditsEstimate: 1100});
  assert.match(md, /深挖没跑完，分档还没出来/, '要说清是哪一步没跑完');
  assert.match(md, /可做 4 个/);
  assert.match(md, /这些是可做品（深挖没跑完，还没分档）/);
  assert.match(md, /B08V/);
  assert.ok(!md.includes('B07Y'), '待核的品不该混进可做清单');
  assert.match(md, /本轮没跑完，没有有效期/);
  assert.match(md, /--spread/);
});

test('一页版：没有够格品时说"这批没过门槛"，不说"没有机会"', () => {
  const md = buildOnePage({
    report: {...report, trialPlan: {main: [], trial: [], watch: [], shortfall: 15}},
    stats: {calls: 30},
  });
  assert.match(md, /没有够格的品/);
  assert.match(md, /不是"没有机会"/);
  assert.match(md, /能直接上手 0 个/);
});

test('一页版：有效期与成本必须出现，专利口径带"命中≠侵权"', () => {
  const md = buildOnePage({report, stats: {calls: 469, failed: 2}, day: '2026-12-01', creditsEstimate: 2345});
  assert.match(md, /2026-12-29/);
  assert.match(md, /调用 \*\*469\*\* 次/);
  assert.match(md, /失败 2/);
  assert.match(md, /约 2345 积分/);
  assert.match(md, /命中≠侵权，0 命中≠安全/);
  assert.match(md, /完整数据.*select\.md/s);
});

test('一页版：专利源挂了要写"没查成"，不许写成"命中 0 个"冒充查过', () => {
  // 2026-12-03 夜：专利源 8 秒超时，一页结论只写"0 个品 / 4 个词，命中 0 个"，读起来像查过了
  const down = {
    ...report,
    patentScreen: {
      enabled: true,
      ok: false,
      source: 'unavailable',
      attempted: 2,
      failed: 2,
      screened: 0,
      withHits: 0,
      note: '专利初筛源不可用：请求超时（8000ms）或已中止（已中止，剩 1 个关键词没查）；本轮不重试，没查不等于没问题',
    },
  };
  const md = buildOnePage({report: down, stats: {calls: 59}, day: '2026-12-03'});
  assert.match(md, /专利初筛：\*\*没查成\*\*/);
  assert.match(md, /请求超时/);
  assert.match(md, /没查不等于没问题/);
  assert.ok(!/命中 0 个（命中≠侵权/.test(md), '源挂了就不许给"命中 0 个"这种像查过的数');
  // 查了一部分：照常给数字，但要说清有几个词没查成
  const partial = buildOnePage({
    report: {...report, patentScreen: {enabled: true, ok: true, attempted: 5, failed: 2, screened: 3, withHits: 1}},
    stats: {calls: 469},
    day: '2026-12-03',
  });
  assert.match(partial, /命中 1 个（命中≠侵权，0 命中≠安全）/);
  assert.match(partial, /其中 2 个词没查成/);
});

test('一页版：止损停扫要写明是主动停的，别让人把"才出 1 个"读成"只有 1 个机会"', () => {
  const stopped = buildOnePage({
    report: {...report, meta: {...report.meta, scanStop: {streak: 15, scanned: 19, yielding: 1, limit: 15}}},
    stats: {calls: 120},
    day: '2026-12-03',
  });
  assert.match(stopped, /收手原因：连续 \*\*15\*\* 个类目没出货，止损停扫（已扫 19 个，1 个出了可做品）/);
  assert.match(stopped, /不是"没有机会"/);
  const normal = buildOnePage({report, stats: {calls: 469}, day: '2026-12-03'});
  assert.ok(!normal.includes('收手原因'), '正常跑完不写收手原因');
});

test('一页版：1688天花板同格并排标清现价与白牌退路、缓存口径说明白、官方专利兜底标清额度', () => {
  const rich = {
    ...report,
    meta: {...report.meta, cache: {hits: 48, misses: 51}},
    patentScreen: {
      enabled: true,
      ok: true,
      source: 'official-patent-keyword',
      attempted: 2,
      failed: 2,
      officialLookups: 2,
      officialHits: 1,
      officialCredits: 120,
    },
    nearMisses: [
      {
        id: 'B0X1',
        market: 'Decorative Bookends',
        price: 35.99,
        salesMonthly: 167,
        reviewCount: 11,
        targetCost: {line: '常规 ≤¥52 / 轻广 ≤¥78'},
        hard: ['单件 1.66kg 不在 0–1kg'],
      },
    ],
    candidates: [
      {
        ...report.candidates[0],
        targetCost: {line: '常规 ≤¥89 / 轻广 ≤¥110'},
        fallbackTargetCost: {line: '常规 ≤¥30 / 轻广 ≤¥46', priceUsd: 27.85},
      },
      report.candidates[1],
    ],
  };
  const md = buildOnePage({report: rich, stats: {calls: 59}, day: '2026-12-03'});
  assert.match(md, /1688天花板\(按现价，拿货\+头程\)/);
  assert.match(md, /常规 ≤¥89 \/ 轻广 ≤¥110（白牌按均价：常规 ≤¥30 \/ 轻广 ≤¥46）/);
  assert.match(md, /复用缓存 \*\*48\*\* 个响应（新写缓存 51 项）。缓存按"项"计、接口调用按"次"计/);
  assert.match(md, /专利初筛（免费源不可用，已用官方专利接口兜底）：查了 2 个词（约 120 额度），命中 1 个/);
  // 「最接近的候选」那张表的表头也要标清按现价算（2026-12-04 补：上次只改了上面那张表）
  assert.match(md, /最接近的候选/);
  assert.match(md, /B0X1/);
  assert.ok(!md.includes('1688天花板(拿货+头程)'), '“最接近的候选”表不许留旧口径的表头');
});

test('一页版：头名品的专利词面命中（几件、轻重）要跟着头名说；专利汇总行也要给出轻重；没命中 / 老报告不乱写', () => {
  // 2026-12-04 真跑：头名主词命中 15 件、中等，一页结论只写"可做，没有待核项"，汇总行只写"命中 8 个"
  const first = {
    ...report.trialPlan.main[0],
    patentScreen: {ok: true, source: 'google-patents', keyword: 'grip strength', total: 15, riskLevel: 'medium'},
  };
  const md = buildOnePage({
    report: {
      ...report,
      pick: {first, firstWhy: '可做，没有待核项（仅过初筛，尚未核成本、外观专利和全年走势，优先拿它做深挖）'},
      patentScreen: {
        enabled: true,
        ok: true,
        attempted: 2,
        screened: 8,
        withHits: 8,
        riskCounts: {none: 0, low: 4, medium: 4},
      },
    },
    stats: {calls: 60},
    day: '2026-12-04',
  });
  assert.match(md, /⚠️ 这个品的主词「grip strength」在专利库词面命中 \*\*15 件\*\*（中等）：命中≠侵权/);
  assert.match(md, /命中 8 个（中等 4、低 4）（命中≠侵权，0 命中≠安全）/);
  // 头名紧跟在"积分少就先看这一个"后面，中间不许隔着别的段
  assert.match(md, /积分少就先看这一个[\s\S]{0,400}?在专利库词面命中/);
  // 没命中：不写这句
  const none = buildOnePage({
    report: {
      ...report,
      pick: {first: {...first, patentScreen: {ok: true, total: 0, riskLevel: 'none', keyword: 'x'}}, firstWhy: '可做'},
    },
    stats: {},
  });
  assert.ok(!none.includes('在专利库词面命中'));
  // 源挂了：头名也不写"命中"，只留汇总行的"没查成"
  const down = buildOnePage({
    report: {
      ...report,
      pick: {
        first: {...first, patentScreen: {ok: false, total: null, riskLevel: null, keyword: 'x'}},
        firstWhy: '可做',
      },
    },
    stats: {},
  });
  assert.ok(!down.includes('在专利库词面命中'));
  // 老报告（汇总行没有 riskCounts、头名没带专利记录）：两处都照旧
  const legacy = buildOnePage({report, stats: {calls: 469}, day: '2026-12-01'});
  assert.match(legacy, /命中 2 个（命中≠侵权，0 命中≠安全）/);
  assert.ok(!legacy.includes('在专利库词面命中'));
});

test('一页版："近3月"那一格初筛给类目走势；类目走势没查的写"没查"并在表下说明，不和"查了没数据"的"判不了"混', () => {
  const rows = [
    {
      ...candidate('B0A'),
      market: 'Grip Strengtheners',
      nodeId: '14333021',
      marketTrend: {ok: true, months: 3, pct: 12.2, severe: false},
    },
    {...candidate('B0B'), market: 'Other', nodeId: '2', marketTrend: null},
    {...candidate('B0C'), market: 'Third', nodeId: '3', marketTrend: {ok: false, note: '月序列不足'}},
  ];
  const r = {
    ...report,
    candidates: rows,
    trialPlan: {main: rows.slice(0, 2), trial: [rows[2]], watch: [], shortfall: 12},
    markets: [
      {nodeId: '14333021', name: 'Grip Strengtheners', trendChecked: true},
      {nodeId: '2', name: 'Other', trendChecked: false},
      {nodeId: '3', name: 'Third', trendChecked: true},
    ],
    meta: {...report.meta, trendCheck: {mode: 'yielding', max: 3, paid: 1, cached: 1, skipped: 1}},
  };
  const md = buildOnePage({report: r, stats: {calls: 60}, day: '2026-12-04'});
  assert.match(
    md,
    /\| B0A \| Grip Strengtheners \| \$19\.99 \| [^|]* \| 685 \| 类目\+12\.2% \|/,
    '查了走势的类目：这一格给类目近 3 个月的变化',
  );
  assert.match(md, /\| B0B \| Other \| \$19\.99 \| [^|]* \| 685 \| 类目走势没查 \|/, '没查就写没查');
  assert.match(md, /\| B0C \| Third \| \$19\.99 \| [^|]* \| 685 \| 判不了 \|/, '查了没数据照旧写判不了');
  assert.match(md, /上表有 \*\*1\*\* 个品写"类目走势没查"/);
  assert.match(md, /只给出货的类目里前 3 个现取了/);
  // 都查了：表下不写这句
  const all = buildOnePage({
    report: {...r, markets: r.markets.map((m) => ({...m, trendChecked: true}))},
    stats: {calls: 60},
    day: '2026-12-04',
  });
  assert.ok(!all.includes('类目走势没查'));
});

test('一页版：回锅类目、往轮已选过的品都要标出来；"本轮新选出 / 今天前几轮 / 往日已选过"分开数；初筛的可做清单最多列 10 个', () => {
  // 2026-12-04：老出货类目回锅后，出的品多半是往轮已经选过的同一个 ASIN，不许看起来像"这轮新发现的"
  const mk = (id, market, seenBefore) => ({
    id,
    market,
    nodeId: market,
    price: 19.99,
    salesMonthly: 300,
    verdict: '可做',
    seenBefore,
    exitRules: [],
  });
  const rows = [
    mk('B0NEW', 'Grip Strengtheners', null),
    mk('B0TODAY', 'Grip Strengtheners', {firstDay: '2026-12-04', times: 1}),
    mk('B0OLD1', 'Grip Strengtheners', {firstDay: '2026-12-01', times: 2}),
    mk('B0OLD2', 'Coat Hooks', {firstDay: '2026-12-02', times: 1}),
  ];
  const r = {
    meta: {currency: 'USD', historySeeded: {max: 12, taken: 2, names: ['Grip Strengtheners', 'Coat Hooks']}},
    summary: {markets: 2, rows: 60, byVerdict: {可做: 4}, ops: null},
    trialPlan: {main: [], trial: [], watch: [], shortfall: 15},
    candidates: [],
    picklist: rows,
    markets: [
      {nodeId: 'Grip Strengtheners', name: 'Grip Strengtheners', fromHistory: true, trendChecked: true},
      {nodeId: 'Coat Hooks', name: 'Coat Hooks', fromHistory: true, trendChecked: true},
    ],
    patentScreen: {attempted: 0},
  };
  const md = buildOnePage({report: r, stats: {calls: 60}, day: '2026-12-04'});
  assert.match(md, /这轮有 \*\*2\*\* 个类目是往轮出过货、直接回锅再扫的（Grip Strengtheners、Coat Hooks）/);
  assert.match(md, /可做的品里 \*\*本轮新选出 1 个\*\*、\*\*今天前几轮已选出 1 个\*\*、\*\*往日已选过 2 个\*\*/);
  assert.match(
    md,
    /\| B0OLD1 \| Grip Strengtheners（往日已选过）（类目回锅） \|/,
    '往日选过的品在表里标出来，回锅类目也标',
  );
  assert.match(
    md,
    /\| B0TODAY \| Grip Strengtheners（今天前几轮已选过）（类目回锅） \|/,
    '今天前几轮选过的单列，不和往日混',
  );
  assert.match(md, /\| B0NEW \| Grip Strengtheners（类目回锅） \|/, '回锅类目里新选的品标"类目回锅"');
  assert.match(md, /\| B0OLD2 \|/);
  // 不是同一天跑的几轮：没有"今天前几轮"这一项
  const otherDay = buildOnePage({report: r, stats: {calls: 60}, day: '2026-12-05'});
  assert.match(otherDay, /\*\*本轮新选出 1 个\*\*、\*\*往日已选过 3 个\*\*/);
  assert.ok(!otherDay.includes('今天前几轮'));
  // 初筛清单最多 10 个（以前只列 5 个，另一半藏进完整报告）
  const many = {
    ...r,
    picklist: Array.from({length: 13}, (_, i) => mk(`B0${String(i).padStart(3, '0')}`, 'X', null)),
    summary: {...r.summary, byVerdict: {可做: 13}},
  };
  const md2 = buildOnePage({report: many, stats: {calls: 60}, day: '2026-12-04'});
  assert.match(md2, /\| B0009 \|/, '第 10 个还在表里');
  assert.ok(!/\| B0010 \|/.test(md2), '第 11 个不列');
  // 没回锅、也没往轮选过的品：不写这一段
  const plain = {...r, meta: {currency: 'USD'}, picklist: [mk('B0N', 'X', null)], markets: []};
  assert.ok(!buildOnePage({report: plain, stats: {}}).includes('本轮新选出'));
});

test('一页版：只跑初筛时说"这是初筛"，不写"深挖没跑完"；初筛清单的近 3 月取类目走势；表里点出要核品牌 / 外观；平台名不重复印站点；备胎不铺成一面墙', () => {
  // 2026-12-04 真跑（可做 8 个）的一页结论：写着"深挖没跑完"（其实根本没开深挖）、近 3 月全是"判不了"（走势查了）、
  // "Amazon US US"、备胎一行把 7 个可做 + 34 个待核全铺出来
  const mk = (id, market, extra = {}) => ({
    id,
    market,
    nodeId: market,
    title: `${market} item`,
    price: 25.99,
    salesMonthly: 300,
    verdict: '可做',
    exitRules: [],
    ...extra,
  });
  const rows = [
    mk('B0001', 'Coat Hooks', {
      brand: 'CHIVS',
      title: 'CHIVS Coat Hooks 5 Pack',
      preDiveChecks: [
        '先 0 成本搜品牌「CHIVS」（标题自带品牌词）：看有没有独立站或 YouTube/社媒大号，是网红/站外溢价品牌就直接跳过，别花积分深挖',
      ],
    }),
    mk('B0002', 'Wrist Rests', {
      brand: 'Konohan',
      preDiveChecks: ['造型/动物外观款（命中「Butterfly」）外观专利风险高，深挖前先搜美国外观专利并确认能否改外观'],
    }),
  ];
  const pending = Array.from({length: 8}, (_, i) => ({
    id: `B0P${i}`,
    title: 'x',
    verdict: '待核',
    why: `待核，差 1 项：重量没采到 ${i}`,
  }));
  const r = {
    meta: {
      currency: 'USD',
      platformName: 'Amazon US',
      platform: 'amazon',
      site: 'US',
      spread: false,
      completion: {status: 'complete', reasons: [], blocked: []},
      productSourceLabel: '隐赚榜 + 类目精准捞品',
    },
    summary: {markets: 2, rows: 100, byVerdict: {可做: 2}, ops: null},
    trialPlan: {main: [], trial: [], watch: [], shortfall: 15},
    candidates: [],
    picklist: rows,
    markets: [
      {
        nodeId: 'Coat Hooks',
        name: 'Coat Hooks',
        trendChecked: true,
        categoryTrend: {ok: true, pct: 12.2, severe: false},
      },
      {
        nodeId: 'Wrist Rests',
        name: 'Wrist Rests',
        trendChecked: true,
        categoryTrend: {ok: true, pct: -4, severe: false},
      },
    ],
    pick: {
      first: rows[0],
      firstWhy: '可做',
      rest: [{id: 'B0002', title: 'Wrist Rests item', verdict: '可做', why: '可做'}, ...pending],
    },
    patentScreen: {attempted: 0},
  };
  const md = buildOnePage({report: r, stats: {calls: 57}, day: '2026-12-04'});
  assert.match(md, /可做 2 个；这轮是\*\*初筛\*\*（没开精铺 \/ 深挖），还没分主力 \/ 试款/);
  assert.match(md, /## 这些是可做品（初筛，还没分档）/);
  assert.ok(!md.includes('深挖没跑完'), '没开深挖就不写"深挖没跑完"');
  assert.match(
    md,
    /\| B0001 \| Coat Hooks \| \$25\.99 \| [^|]* \| 300 \| 类目\+12\.2% \|/,
    '初筛清单的近 3 月给类目走势（清单行上没带 marketTrend，从类目摘要取）；重量列在售价与月销之间，缺就写"缺"',
  );
  assert.match(md, /\| B0002 \| Wrist Rests \| \$25\.99 \| [^|]* \| 300 \| 类目-4% \|/);
  assert.match(md, /评论少于|可做，待核拿货价|过全部门槛|待核.*⚠ 先核品牌「CHIVS」/);
  assert.match(md, /⚠ 先核品牌「CHIVS」/);
  assert.match(md, /⚠ 外观风险先查/);
  assert.match(md, /平台 Amazon US\n/);
  assert.ok(!md.includes('Amazon US US'), '平台名已带站点就不再重复印');
  assert.ok(!md.includes('备胎（'), '可做的备胎都已在表里，不再另起一行');
  // 备胎全是待核、表里没有：才列，而且最多 5 个
  const onlyPending = {
    ...r,
    picklist: [rows[0]],
    pick: {first: rows[0], firstWhy: '可做', rest: pending},
    summary: {...r.summary, byVerdict: {可做: 1}},
  };
  const md2 = buildOnePage({report: onlyPending, stats: {calls: 57}, day: '2026-12-04'});
  assert.match(md2, /备胎（同一条规矩排）：B0P0（待核，差 1 项：重量没采到 0）；B0P1/);
  assert.match(md2, /另有 3 个见完整报告/);
  assert.ok(!md2.includes('B0P5'), '第 6 个起不铺');
  // 没说没开精铺（老报告）：照旧写"深挖没跑完"
  const legacy = buildOnePage({report: {...r, meta: {currency: 'USD'}}, stats: {calls: 57}, day: '2026-12-04'});
  assert.match(legacy, /深挖没跑完，分档还没出来/);
});

test('一页版：刚扫过又没出货、这一轮跳过的类目要写出来（是跳过了，不是没看见）；没有就不写', () => {
  const withSkip = buildOnePage({
    report: {
      ...report,
      meta: {
        ...report.meta,
        flopSkipped: {
          days: 2,
          count: 8,
          names: ['Decorative Bookends', 'Bar Coasters', 'Plant Germination Trays', 'a', 'b', 'c', 'd', 'e'],
        },
      },
    },
    stats: {calls: 63},
    day: '2026-12-04',
  });
  assert.match(
    withSkip,
    /刚扫过又没出货、2 天内没重复扫的类目 \*\*8\*\* 个（Decorative Bookends、Bar Coasters、Plant Germination Trays、a、b、c…）——是跳过了，不是没看见/,
  );
  const without = buildOnePage({report, stats: {calls: 469}, day: '2026-12-04'});
  assert.ok(!without.includes('没重复扫'));
});

test('一页版：本站广告费这条线判不了时，紧跟"一句话"说明"可做 0"不代表没机会；关掉广告费闸要提示没核广告费', () => {
  const blind = buildOnePage({
    report: {...report, meta: {...report.meta, adCvr: {total: 16, withCvr: 0, gate: 'required', blind: true}}},
    stats: {calls: 100},
    day: '2026-12-03',
  });
  assert.match(blind, /本站广告费这条线判不了\*\*：关键词接口不返回转化率（本轮 16 个类目主词全是 0）/);
  assert.match(blind, /不代表这个站没机会/);
  assert.match(blind, /--ad-gate=off/);
  const off = buildOnePage({
    report: {...report, meta: {...report.meta, adCvr: {total: 16, withCvr: 0, gate: 'off', blind: true}}},
    stats: {calls: 100},
    day: '2026-12-03',
  });
  assert.match(off, /可做的品没有核过广告费/);
  assert.ok(!off.includes('本站广告费这条线判不了'), '关了闸就不再说"判不了"');
  const ok = buildOnePage({
    report: {...report, meta: {...report.meta, adCvr: {total: 16, withCvr: 12, gate: 'required', blind: false}}},
    stats: {calls: 100},
    day: '2026-12-03',
  });
  assert.ok(!ok.includes('广告费这条线') && !ok.includes('没有核过广告费'), '有转化率的站点不写这两句');
  const none = buildOnePage({report, stats: {calls: 469}, day: '2026-12-03'});
  assert.ok(!none.includes('广告费这条线判不了'), '老报告没有 adCvr 也不崩、不乱写');
});
