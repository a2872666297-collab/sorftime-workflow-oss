// dive-summary.test.mjs — 算账汇总：拿货价存疑怎么判、一份档案怎么折成一行账、档怎么分、一页账怎么写。全程离线，档案是照着真档案的形状造的夹具
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {quotePlausibility, renderDiveMd, summarizeDossier, verdictClass} from '../audit/dive-summary.mjs';
import {FREIGHT_CHANNELS} from '../economics/freight-rates.mjs';

const costLines = (goods = 0.26) => [
  {key: 'goods', usd: goods},
  {key: 'duty', usd: 0.11},
  {key: 'freight', usd: 1.54},
  {key: 'referral', usd: 4.32},
  {key: 'fulfillment', usd: 6.1},
  {key: 'returns', usd: 1.32},
];
/** 照真档案的形状造一份（2026-12-07 磁力挂钩那份）：over 里的键覆盖对应的段 */
const dossier = (over = {}) => {
  const o = {
    unit: {},
    totals: {},
    demand: {},
    competition: {},
    ads: {},
    patent: {},
    checks: [],
    costLines: costLines(),
    supply: {},
    ...over,
  };
  return {
    calls: 23,
    errors: o.errors ?? [],
    skipped: o.skipped ?? [],
    supply: {
      quote: {title: '钕铁硼磁性挂钩 E16 金属磁铁挂钩', unitPriceCny: 0.95},
      supplyMatch: {why: '金属材质磁性挂钩，功能一致'},
      ...o.supply,
    },
    dossier: {
      product: {id: 'B0TEST00001', title: 'Magnetic Hooks Heavy Duty', price: 29.99},
      unit: {itemsPerPackage: 2, packageWeightKg: 0.748, ...o.unit},
      costLines: o.costLines,
      totals: {
        price: 29.99,
        complete: true,
        grossProfit: 16.34,
        grossMarginPct: 54.5,
        netProfitAfterAd: 11.09,
        fbaSharePct: 20.3,
        ...o.totals,
      },
      demand: {
        recommendedMonthlySales: 555,
        seasonality: {level: 'steady', qoqPct: -6.2, ...o.demand.seasonality},
        ...o.demand,
      },
      // 按款式筛过的同款盘点（没有"没给样式关键词"那句警告）
      competition: {
        ok: true,
        totalScanned: 160,
        sameStyleCount: 160,
        maxReviews: 7821,
        reviewBarrier: {level: 'high'},
        newEntrants: {sharePct: 18.1, count: 29},
        price: {median: 20.99},
        ...o.competition,
      },
      ads: {adCostPerOrderUsd: 5.25, shareOfPrice: 0.175, keyword: 'magnetic hooks', ...o.ads},
      patent: {riskLevel: 'medium', reason: '命中 30 条，法律状态未核实', counts: {blockingCount: 0}, ...o.patent},
      checks: o.checks.length
        ? o.checks
        : [
            {id: 'margin', label: '毛利为正', status: 'pass'},
            {id: 'patent', label: '专利检索无未过期命中', status: 'unknown'},
          ],
      gate: 'review',
      missing: [],
    },
  };
};

test('拿货价存疑：按整包重量折成每公斤，比海运普船的下限还便宜就标出来；没有报价或重量就折不出来', () => {
  const floor = FREIGHT_CHANNELS.海运普船.priceCnyPerKg[0];
  const bad = quotePlausibility(dossier());
  assert.equal(bad.suspect, true);
  assert.equal(bad.cnyPerKg, Math.round(((0.95 * 2) / 0.748) * 10) / 10);
  assert.match(bad.note, /多半不是同款/);
  const fine = quotePlausibility(dossier({supply: {quote: {unitPriceCny: 8}}}));
  assert.equal(fine.suspect, false);
  assert.ok(fine.cnyPerKg > floor);
  assert.equal(quotePlausibility(dossier({unit: {packageWeightKg: null}})).cnyPerKg, null);
  assert.equal(quotePlausibility(null).suspect, false);
});

test('一份档案折成一行账：成本、毛利、扣广告后、同款、专利都在；该提醒的（拿货价存疑、同款里有老链接、没取到、没过的检查）都列进"要注意"', () => {
  const row = summarizeDossier(dossier({errors: [{step: 'reviews', error: '没取到'}]}), {
    image: 'https://m.media-amazon.com/images/I/x.jpg',
    market: 'Garage Hooks',
  });
  assert.equal(row.asin, 'B0TEST00001');
  assert.equal(row.price, 29.99);
  assert.equal(row.cost.goods, 0.26);
  assert.equal(row.gross, 16.34);
  assert.equal(row.afterAd, 11.09);
  assert.equal(row.adShare, 0.175);
  assert.equal(row.monthly, 555);
  assert.equal(row.same, 160);
  assert.equal(row.maxReviews, 7821);
  assert.equal(row.sameKind, 'red');
  assert.equal(row.patent, 'medium');
  assert.equal(row.gate, 'review');
  assert.equal(row.image, 'https://m.media-amazon.com/images/I/x.jpg');
  assert.deepEqual(row.flags, ['拿货价存疑', '同款里有评论过千的老链接', '没取到：reviews']);
  assert.deepEqual(
    row.checks.map((c) => c.status),
    ['pass', 'unknown'],
  );
  // 专利有未过期命中、调用上限用完跳过、有检查没过
  const worse = summarizeDossier(
    dossier({
      patent: {riskLevel: 'high', counts: {blockingCount: 3}},
      checks: [{id: 'margin', label: '毛利为正', status: 'fail'}],
      skipped: ['restock'],
    }),
    {},
  );
  assert.ok(worse.flags.includes('专利有未过期命中'));
  assert.ok(worse.flags.includes('没过：毛利为正'));
  assert.ok(worse.flags.includes('调用上限用完，跳过：restock'));
});

test('档案里的同款盘点没按款式筛（扫的是整类目）：那个数不当同款用，写明"没按款式盘"；按款式重新配的才用', () => {
  const unfiltered = dossier({competition: {warnings: ['没给样式关键词：把所有商品都当同款，会高估同款数']}});
  const row = summarizeDossier(unfiltered, {});
  assert.equal(row.same, null);
  assert.equal(row.maxReviews, null);
  assert.equal(row.sameKind, 'unknown');
  assert.equal(row.categoryMaxReviews, 7821, '类目头部那个数留着对照');
  assert.ok(row.flags.includes('同款没按款式盘（档案里扫的是整类目）'));
  assert.ok(!row.flags.includes('同款里有评论过千的老链接'), '类目里有人评论过万，不等于这个品的同款里有');
  assert.equal(verdictClass(row), '账不全');
  // 按标题词组重新配出来的同款局面：拿来用，前几名带出来给人看
  const matched = {
    n: 2,
    maxReviews: 53,
    fresh: 2,
    freshSelling: 2,
    top: [
      {
        id: 'B0X',
        title: 'Updated Strong Magnetic Hooks',
        price: 29.99,
        monthlySales: 465,
        reviews: 53,
        launchedAt: '2026-03-04',
      },
    ],
  };
  const byStyle = summarizeDossier(unfiltered, {}, {sameStyle: matched});
  assert.equal(byStyle.same, 2);
  assert.equal(byStyle.sameKind, 'fresh');
  assert.equal(byStyle.maxReviews, 53);
  assert.deepEqual(byStyle.sameTop, matched.top);
  assert.ok(!byStyle.flags.some((f) => f.startsWith('同款没按款式盘')));
  // 类目头部一个同款都没有：判不了，不写"不是红海"
  const niche = summarizeDossier(
    unfiltered,
    {},
    {sameStyle: {n: 0, maxReviews: null, fresh: 0, freshSelling: 0, top: []}},
  );
  assert.equal(niche.sameKind, 'niche');
  assert.ok(niche.flags.includes('类目头部没有同款，局面判不了'));
});

test('按词找的对手：有它就先用它当对手局面（比按类目配的直接）；老链接评论过千、新面孔卖得动不到 3 个的提醒"几乎没有新面孔"；挑不出词的不算找过', () => {
  const unfiltered = dossier({
    supply: {quote: {unitPriceCny: 8}},
    competition: {warnings: ['没给样式关键词：把所有商品都当同款，会高估同款数']},
  });
  const byWord = {
    words: [
      {word: 'snuffle mat', volume: 40000, scanned: 20},
      {word: 'dog sniff mat', volume: 5000, scanned: 18},
    ],
    structure: {
      n: 22,
      maxReviews: 30393,
      fresh: 6,
      freshSelling: 2,
      top: [
        {
          id: 'B0R1',
          title: 'Snuffle Mat for Dogs, Large',
          price: 25.99,
          monthlySales: 8000,
          reviews: 30393,
          launchedAt: '2020-05-01',
        },
      ],
    },
  };
  const card = {id: 'B0TEST00001', headroom: {pct: 41.2, tier: 'open'}, mainstream: false};
  // 档案里的同款盘点按款式筛过、也有按类目配出来的同款：都不如按词找的直接
  const row = summarizeDossier(dossier(), card, {
    sameStyle: {n: 2, maxReviews: 53, fresh: 2, freshSelling: 2, top: []},
    byWord,
  });
  assert.equal(row.sameBasis, 'word');
  assert.equal(row.same, 22);
  assert.equal(row.maxReviews, 30393);
  assert.equal(row.freshSelling, 2);
  assert.deepEqual(
    row.rivalWords,
    [
      {word: 'snuffle mat', volume: 40000, scanned: 20},
      {word: 'dog sniff mat', volume: 5000, scanned: 18},
    ],
    '搜的哪几个词、各搜回几条，带出来给人看',
  );
  assert.equal(row.sameWhy, '按词找的对手里有评论 30393 条的老链接');
  assert.deepEqual(row.sameTop, byWord.structure.top);
  assert.ok(row.flags.includes('按词找的对手里有评论过千的老链接'));
  assert.ok(row.flags.includes('按词找的对手里几乎没有新面孔卖得动'));
  assert.ok(!row.flags.some((f) => f.startsWith('同款')), '按词找的说了就不重复说同款');
  // 新面孔卖得动的多：只是"有老链接"，不提醒焊死；对手里有老链接只提醒、不改档
  const busy = summarizeDossier(
    unfiltered,
    {},
    {byWord: {...byWord, structure: {...byWord.structure, freshSelling: 15}}},
  );
  assert.equal(busy.sameKind, 'red');
  assert.equal(busy.sameLabel, '老链接门槛高');
  assert.ok(!busy.flags.includes('按词找的对手里几乎没有新面孔卖得动'));
  assert.equal(verdictClass(busy), '为正');
  // 小众款以前判不了（类目头部没有同款），按词找到了对手就判得了
  const niche = summarizeDossier(unfiltered, {}, {sameStyle: {n: 0, maxReviews: null, top: []}});
  assert.equal(niche.sameKind, 'niche');
  assert.ok(niche.flags.includes('类目头部没有同款，局面判不了'));
  const nicheByWord = summarizeDossier(
    unfiltered,
    {},
    {
      sameStyle: {n: 0, maxReviews: null, top: []},
      byWord: {...byWord, structure: {...byWord.structure, maxReviews: 400}},
    },
  );
  assert.equal(nicheByWord.sameKind, 'settled');
  assert.ok(!nicheByWord.flags.some((f) => f.includes('判不了')));
  assert.equal(nicheByWord.sameWhy, '按词找的对手最高 400 条评论，没到千');
  // 挑不出词 / 没搜到：不算按词找的，退回按类目配的，写明没找成
  const failed = summarizeDossier(
    unfiltered,
    {},
    {byWord: {words: [], structure: {n: 0, maxReviews: null}}, sameStyle: {n: 0, maxReviews: null, top: []}},
  );
  assert.equal(failed.sameBasis, 'node');
  assert.equal(failed.sameKind, 'niche');
  assert.ok(failed.flags.includes('按词找对手没找成（挑不出词或没搜到）'));
  assert.deepEqual(failed.rivalWords, []);
  // 搜了、但搜回来的都不是它的对手（流量词跑偏）：写明是哪几个词，局面的数不编
  const off = summarizeDossier(
    unfiltered,
    {},
    {
      byWord: {
        words: [],
        offWords: ['stockholm room decor', 'room decor'],
        structure: {n: 0, maxReviews: null, freshSelling: 0},
      },
    },
  );
  assert.equal(off.same, null);
  assert.equal(off.maxReviews, null);
  assert.equal(off.freshSelling, null);
  assert.ok(off.flags.includes('按词找对手没找成（搜「stockholm room decor」「room decor」回来的都不是它的对手）'));
  // 没有按词找的、也没有按类目配的：档案里按款式筛过的才用
  assert.equal(summarizeDossier(dossier(), {}).sameBasis, 'dossier');
  assert.equal(summarizeDossier(unfiltered, {}).sameBasis, 'none');
  assert.ok(!summarizeDossier(unfiltered, {}).flags.some((f) => f.includes('按词找对手')));
});

test('档只按账面分：拿货价存疑或账不全的不算数；账是正的、但所在类目新人难进的，单成一档（和清单里单列的那一组是同一条线）', () => {
  const fine = dossier({supply: {quote: {unitPriceCny: 8}}});
  const open = {headroom: {pct: 41.2, tier: 'open'}, mainstream: false};
  const tight = {headroom: {pct: 19.6, tier: 'tight'}, mainstream: true};
  assert.equal(verdictClass(summarizeDossier(dossier())), '账不全', '拿货价存疑的毛利不能当真');
  // 同款里有评论过千的老链接，但类目不紧：只是提醒，不改档
  assert.equal(verdictClass(summarizeDossier(fine, open)), '为正');
  assert.equal(summarizeDossier(fine, open).sameKind, 'red');
  assert.equal(verdictClass(summarizeDossier(fine, tight)), '为正但类目难进');
  assert.ok(summarizeDossier(fine, tight).flags.includes('所在类目新人难进（19.6% 偏紧）'));
  assert.equal(verdictClass(summarizeDossier(fine, {headroom: null})), '为正', '没有类目余量的数就不按它分');
  assert.equal(
    verdictClass(
      summarizeDossier(dossier({supply: {quote: {unitPriceCny: 8}}, totals: {netProfitAfterAd: -1.5}}), tight),
    ),
    '扣广告后为负',
  );
  assert.equal(
    verdictClass(
      summarizeDossier(
        dossier({supply: {quote: {unitPriceCny: 8}}, totals: {complete: false, netProfitAfterAd: null}}),
      ),
    ),
    '账不全',
  );
});

test('一页账：先一句话，再有账和局面两张表，逐条读法里带类目余量、同款前几名、1688 报价和存疑的理由；花了多少积分照实写', () => {
  const rows = [
    summarizeDossier(dossier(), {
      image: 'https://m.media-amazon.com/images/I/x.jpg',
      headroom: {pct: 41.2, tier: 'open'},
      mainstream: false,
    }),
    summarizeDossier(
      dossier({
        supply: {quote: {unitPriceCny: 8}},
        competition: {warnings: ['没给样式关键词：把所有商品都当同款，会高估同款数']},
      }),
      {headroom: {pct: 19.6, tier: 'tight'}, mainstream: true},
      {
        sameStyle: {
          n: 2,
          maxReviews: 53,
          fresh: 2,
          freshSelling: 2,
          top: [
            {
              id: 'B0X',
              title: 'Updated Strong Magnetic Hooks, 4PCS',
              price: 29.99,
              monthlySales: 465,
              reviews: 53,
              launchedAt: '2026-03-04',
            },
          ],
        },
      },
    ),
    // 第三条：按它自己的流量词找过对手，老人焊死
    summarizeDossier(
      dossier({
        supply: {quote: {unitPriceCny: 8}},
        competition: {warnings: ['没给样式关键词：把所有商品都当同款，会高估同款数']},
      }),
      {headroom: {pct: 41.2, tier: 'open'}, mainstream: false},
      {
        byWord: {
          words: [{word: 'magnetic hooks', volume: 50000, scanned: 20}],
          structure: {
            n: 22,
            maxReviews: 30393,
            fresh: 6,
            freshSelling: 2,
            top: [
              {
                id: 'B0R',
                title: 'Strong Magnetic Hooks 4PCS',
                price: 19.99,
                monthlySales: 465,
                reviews: 30393,
                launchedAt: '2020-05-01',
              },
            ],
          },
        },
      },
    ),
  ];
  const md = renderDiveMd(rows, {
    day: '2026-12-07',
    spent: {calls: 46, credits: 292, seconds: 110},
    diveDir: 'out/dive/2026-12-07',
  });
  // 账算全的是后两条（第一条拿货价存疑），其中第二条的类目偏紧
  assert.match(
    md,
    /2 条账算全了的里，扣广告后每件还剩钱的 2 条，其中 1 条所在类目新人难进；账不全或拿货价存疑的 1 条。对手局面：1 条按它自己的流量词找过对手，2 条的对手里有评论过千的老链接（其中 1 条几乎没有新面孔卖得动），0 条判不了/,
  );
  assert.match(md, /46 次调用，实扣 292 积分/);
  assert.match(md, /\| B0TEST00001 \| !\[主图\]\(https:\/\/m\.media-amazon\.com\/images\/I\/x\._AC_SX120_\.jpg\) \|/);
  assert.match(md, /拿货价存疑/);
  assert.match(md, /\| 41\.2% 松\* \| 160 \| 7821 \| 缺 \| 老链接门槛高（档案里的） \|/);
  assert.match(md, /\| 19\.6% 偏紧 \| 2 \| 53 \| 2 \| 款式还新（按类目配的）：/);
  assert.match(md, /\| 41\.2% 松\* \| 22 \| 30393 \| 2 \| 老链接门槛高（按词找的） \|/);
  // 按词找的对手：写明搜的哪个词、搜回几条，前几名列出来
  assert.match(
    md,
    /按词找的对手（搜「magnetic hooks」20 条；几个词搜到同一个品只算一次，共 22 个；近一年上架、月销 200 以上的 2 个）：/,
  );
  assert.match(md, /Strong Magnetic Hooks 4PCS｜\$19\.99｜月销 465｜评论 30393｜上架 2020-05-01/);
  assert.match(md, /按词找的对手里有评论过千的老链接；按词找的对手里几乎没有新面孔卖得动/);
  assert.match(md, /"对手"先按词找/);
  assert.match(md, /所在类目评论 ≤500 的品分到 19\.6% 偏紧 的销量/);
  assert.match(md, /品名和类目名对不上，这个数不一定说的是它的对手/);
  assert.match(md, /同款前几名（按标题词组配的；档案里那份没按款式筛的数把整个类目都算进去了，最高评论 7821）：/);
  assert.match(md, /Updated Strong Magnetic Hooks, 4PCS｜\$29\.99｜月销 465｜评论 53｜上架 2026-03-04/);
  assert.match(md, /1688 报价：钕铁硼磁性挂钩 E16 金属磁铁挂钩，¥0\.95\/件（金属材质磁性挂钩，功能一致）/);
  assert.match(md, /广告费按主词「magnetic hooks」估，每单 \$5\.25/);
  assert.match(md, /专利：命中 30 条，法律状态未核实/);
  assert.match(md, /不是推荐强度/);
  assert.doesNotMatch(md, /为正但红海/);
});

test('按图找的相似品（2026-12-09）：档案里带了图搜的局面就用它——排在按词找的后面、按类目配的前面；"新面孔卖不卖得动"图搜盘不出来，留空', () => {
  const byImage = {
    n: 27,
    maxReviews: 922,
    medianReviews: 462,
    fresh: null,
    freshSelling: null,
    lowReview: 3,
    salesSum: null,
    top: [{id: 'S2', title: 'Alpen bin', reviews: 922, monthlySales: null, price: 35.97, launchedAt: null}],
    byImage: true,
  };
  const withImage = (structure, extra = {}) => {
    const d = dossier();
    return {
      ...d,
      dossier: {
        ...d.dossier,
        imageSimilar: {
          ok: true,
          taskId: 137373,
          polls: 3,
          rows: [],
          structure,
          kind: {kind: 'settled', label: '有老链接', why: '同款最高 922 条评论，没到千'},
          ...extra,
        },
      },
    };
  };
  const img = summarizeDossier(withImage(byImage), {});
  assert.equal(img.same, 27);
  assert.equal(img.maxReviews, 922);
  assert.equal(img.sameBasis, 'image');
  assert.equal(img.sameKind, 'settled');
  assert.equal(img.sameWhy, '按图找的相似品最高 922 条评论，没到千');
  assert.equal(img.freshSelling, null, '图搜不回上架日期和月销：这一格不许填 0');
  assert.deepEqual(
    img.sameTop.map((x) => x.id),
    ['S2'],
  );
  assert.ok(!img.flags.some((f) => f.includes('评论过千')), '最高 922 条：不贴老链接那条');
  // 评论过千：提醒里写明是按图找的，要先看图确认
  const red = summarizeDossier(withImage({...byImage, maxReviews: 3000}), {});
  assert.equal(red.sameKind, 'red');
  assert.ok(
    red.flags.includes('按图找的相似品里有评论过千的老链接（先看图确认是不是同一种货）'),
    JSON.stringify(red.flags),
  );
  // 按词找的更直接：有它还是用它
  const byWord = {words: [{word: 'magnetic hooks'}], structure: {n: 40, maxReviews: 3000, freshSelling: 5, top: []}};
  const w = summarizeDossier(withImage(byImage), {}, {byWord});
  assert.equal(w.sameBasis, 'word');
  assert.equal(w.same, 40);
  // 图搜没出结果（只有本品自己）：不当局面用，照旧退回别的证据
  const d = dossier();
  const none = summarizeDossier(
    {
      ...d,
      dossier: {...d.dossier, imageSimilar: {ok: false, reason: '搜到的只有本品自己，没有别的相似品', structure: null}},
    },
    {},
  );
  assert.equal(none.sameBasis, 'dossier');
  assert.equal(none.same, 160);
});
