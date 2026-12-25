// supply-manual-leads.test.mjs — 「1688 人工核价线索」与 bGradeSkipReason 补全离线测试
// 2026-12-23 用户确认（ai-audit 第一步）：
//   - 给出机器见过但因规格/材质/起订量/参考价口径未采用的 1688 链接线索（可点、带价、带具体原因）；
//   - 补齐没拿到 B 级参考价的原因（静默 null 分支不再空白）；
//   - 绝不放松 QUOTE_MISSING 硬拒、不把线索塞进正式候选、不改月销 ≥100 / 上架 ≤24 月硬门。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp} from './_offline.mjs';
import {TEST_FX, setFxSnapshot} from './_fx.mjs';

const tmpDir = offlineEnv();
setFxSnapshot(TEST_FX);

const {joinSupply} = await import('../economics/supply-join.mjs');
const {collectSupplyLeads, cleanOfferUrl} = await import('../economics/supply-join/manual-leads.mjs');
const {accountFromDive, accountVerdict, landedUnitCost, strictAccountGate} =
  await import('../programs/blueocean/account.mjs');
const {createAccountStages} = await import('../programs/blueocean/run-account-screen.mjs');
const {supplyLeadsMarkdownLines, supplyLeadsTableModel} = await import('../programs/blueocean/supply-leads-report.mjs');
const {renderBlueoceanMarkdown} = await import('../programs/blueocean/markdown.mjs');
const {buildRunReportLines} = await import('../programs/blueocean/run-report.mjs');
const {buildBlueoceanModel} = await import('../programs/html-report.mjs');
const {renderHtml, renderCellHtml} = await import('../programs/html-report.mjs');

const KINTSUGI_TITLE = 'iienjoy Kintsugi Repair Kit, 4 Colors Food Safe Kit for Ceramic Repair';
// 2026-12-23 中午真实留痕（run_20261223043908_fa8dde，offer 619187424975）：标题含“5分钟快干”，被解析成件数 5 与商品 4 件对不上
const REAL_OFFER_619187424975 = {
  product_id: '619187424975',
  title: '恒粘9001透明环氧树脂AB胶5分钟快干强力ab胶粘陶瓷金属木头石材',
  url: 'https://detail.1688.com/offer/619187424975.html?spm=kj.xyt.api.imageQuery',
  price: 8,
  min_order_quantity: 1,
  store_name: '深圳市汇瑞德科技有限公司',
  sales_of_30d: 3406,
};

function kintsugiRunLocal({matchAll = false} = {}) {
  return async (name, input) => {
    if (name === 'supply-query') return {ok: true, value: {queries: ['金缮修复材料包'], reason: 'fixture 回放搜词'}};
    if (name === 'supply-screen') {
      return {
        ok: true,
        value: {
          items: (input.offers ?? []).map((o) => ({
            id: String(o.id),
            same: matchAll ? true : String(o.title ?? '').includes('恒粘9001'),
            reason: matchAll ? 'fixture 同类' : 'fixture：与商品同款过筛',
          })),
        },
      };
    }
    return {ok: false, errors: [`unexpected task ${name}`]};
  };
}

function setupKintsugiMcp({detailById = {619187424975: REAL_OFFER_619187424975}, searchRows} = {}) {
  const search = searchRows ?? [
    REAL_OFFER_619187424975,
    {product_id: '1038362249769', title: '汽车发动机盖耐高温5910密封胶', price: 9, min_order_quantity: 1},
  ];
  return fakeMcp((tool, args) => {
    if (tool === 'product_content') {
      return {
        data: {
          main_image: ['https://m.media-amazon.com/images/I/81J8OR4sIpL._AC_SL1500_.jpg'],
          product_info: '["Item Weight","0.25 kg","Number of Items","1"]',
        },
      };
    }
    if (tool === 'ali1688_similar_product') return {data: search};
    if (tool === 'ali1688_product_search_from_image') return {data: []};
    if (tool === 'ali1688_product_request') {
      const hit = detailById[String(args.product_id)];
      return hit ? {data: hit} : '暂无相关数据';
    }
    return undefined;
  });
}

test('金缮真实样本回放：规格核对删光后，留下可点链接/标题/挂牌价/具体原因，且 bGradeSkipReason 不再为 null', async () => {
  setupKintsugiMcp();
  const res = await joinSupply({
    id: 'B0HMRD96Z7',
    platform: 'amazon',
    site: 'US',
    product: {title: KINTSUGI_TITLE, price: 29.99, currency: 'USD'},
    marketRec: {name: 'Pottery & Ceramic Repair', currency: 'USD'},
    useLocal: true,
    runLocal: kintsugiRunLocal(),
    maxOffers: 3,
  });
  assert.equal(res.quote, null, '规格对不上仍不许硬塞成采购报价');
  assert.ok(res.bGradeSkipReason && /剔除|同类/.test(res.bGradeSkipReason), `原因不能为 null：${res.bGradeSkipReason}`);
  assert.equal(res.supplyLeads.length, 1);
  const lead = res.supplyLeads[0];
  assert.equal(lead.productId, '619187424975');
  assert.equal(lead.url, 'https://detail.1688.com/offer/619187424975.html', '去掉 spm 追踪尾巴，留下干净可点链接');
  assert.equal(lead.listedPriceCny, 8);
  assert.equal(lead.moq, 1);
  assert.match(lead.reason, /件数\/规格不符/);
  assert.match(lead.reason, /商品件数 4/);
  assert.ok(res.caveats.some((c) => /未生成 B 级参考价的原因/.test(c)));
});

test('硬拒不变：金缮线索品进 accountScreen 仍按 QUOTE_MISSING rejected 并落 dropped，线索随 account 落盘', async () => {
  setupKintsugiMcp();
  const supply = await joinSupply({
    id: 'B0HMRD96Z7',
    platform: 'amazon',
    site: 'US',
    product: {title: KINTSUGI_TITLE, price: 29.99, currency: 'USD'},
    marketRec: {name: 'Pottery', currency: 'USD'},
    useLocal: true,
    runLocal: kintsugiRunLocal(),
  });
  const acc = accountFromDive({
    supply,
    dossier: {title: KINTSUGI_TITLE, missing: ['goods'], totals: {complete: false, price: 29.99}, costLines: []},
  });
  assert.equal(acc.bGradeSkipReason, supply.bGradeSkipReason);
  assert.equal(acc.supplyLeads.length, 1);
  assert.equal(acc.supplyLeads[0].url, 'https://detail.1688.com/offer/619187424975.html');

  const p = {asin: 'B0HMRD96Z7', title: KINTSUGI_TITLE, price: 29.99};
  const stages = createAccountStages({
    SITE: 'US',
    CUR: '$',
    ACCOUNT_N: 3,
    MIN_MARGIN_PCT: 20,
    P_MOQ_MAX: null,
    P_BUDGET_CNY: 0,
    POLICY: {testUnits: 100, testDays: 30},
    PROFILE: {budget: {adCny: 0}},
    LIVE_FX: {ok: true},
    REPO: tmpDir,
    num: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
    log: () => {},
    cnyPerCurrency: () => 7.2,
    amazonAdapterFor: async () => ({}),
    accountPick: async () => ({account: structuredClone(acc)}),
    accountVerdict,
    landedUnitCost,
    strictAccountGate,
    commercialBudgetVerdict: () => ({status: 'passed'}),
    canSpend: () => ({ok: true}),
    isBudgetStopError: () => false,
  });
  const out = await stages.accountScreen(p, {}, {beforeAds: true});
  assert.equal(out.status, 'rejected');
  assert.ok(out.reasonCodes.includes('QUOTE_MISSING'), `QUOTE_MISSING 必须继续硬拒，实际：${out.reasonCodes}`);
  assert.equal(p.economicsStatus, 'rejected');
  assert.equal(stages.account.dropped.length, 1);
  assert.equal(stages.account.dropped[0].account.supplyLeads[0].productId, '619187424975');
});

test('bGradeSkipReason 静默分支补全：全判不同款 / 未开本地筛 / 全低于 2% / 有报价时不需要原因', async () => {
  // 1) 本地初筛把候选全判不同款：原因写明“全判不符”，但不把无关链接塞进人工线索误导人
  const s1 = setupKintsugiMcp();
  const r1 = await joinSupply({
    id: 'B0HMRD96Z7',
    platform: 'amazon',
    product: {title: KINTSUGI_TITLE, price: 29.99},
    useLocal: true,
    runLocal: async (name, input) =>
      name === 'supply-query'
        ? {ok: true, value: {queries: ['金缮修复材料包']}}
        : {
            ok: true,
            value: {items: (input.offers ?? []).map((o) => ({id: String(o.id), same: false, reason: '不同品类'}))},
          },
  });
  assert.ok(r1.bGradeSkipReason.includes('全判为不符同款'), r1.bGradeSkipReason);
  assert.equal(r1.supplyLeads.length, 0, '初筛已判不同款的无关货不当同类线索');
  assert.ok(s1.length > 0);

  // 2) 未开本地模型筛（useLocal=false）
  setupKintsugiMcp();
  const r2 = await joinSupply({
    id: 'B0HMRD96Z7',
    platform: 'amazon',
    product: {title: 'Kintsugi Repair Kit 4 Colors', price: 29.99},
    useLocal: false,
  });
  assert.equal(r2.quote, null);
  assert.ok(r2.bGradeSkipReason && r2.bGradeSkipReason.length > 0, `未开本地筛也要给原因：${r2.bGradeSkipReason}`);

  // 3) 过筛同类挂牌价全部低于售价 2% → C 级剔除，原因写明白
  fakeMcp((tool) => {
    if (tool === 'product_content') return {data: {main_image: ['https://example.test/a.jpg']}};
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {product_id: 'low-1', title: '金缮修复胶水单支', price: 0.5, min_order_quantity: 1},
          {product_id: 'low-2', title: '金缮修复配件小刷', price: 0.8, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });
  const r3 = await joinSupply({
    id: 'B0LOWPRICE1',
    platform: 'amazon',
    product: {title: 'Kintsugi Repair Kit', price: 40, currency: 'USD'},
    useLocal: true,
    runLocal: kintsugiRunLocal({matchAll: true}),
  });
  assert.equal(r3.quote, null, '低于 2% 的 C 级低价不能当采购报价');
  assert.ok(r3.bGradeSkipReason && /低于售价 2%/.test(r3.bGradeSkipReason), `应写明 2% 原因：${r3.bGradeSkipReason}`);

  // 4) 正常拿到 B 级报价：bGradeSkipReason 为 null，supplyLeads 为空（已有正式报价不塞干扰链接）
  fakeMcp((tool) => {
    if (tool === 'product_content') return {data: {main_image: ['https://example.test/a.jpg']}};
    if (tool === 'ali1688_similar_product') {
      return {
        data: [
          {product_id: 'ok-1', title: '金缮修复陶瓷套装工具', price: 28, min_order_quantity: 1},
          {product_id: 'ok-2', title: '金缮修复材料包', price: 32, min_order_quantity: 1},
        ],
      };
    }
    if (tool === 'ali1688_product_request') return '暂无相关数据';
    return undefined;
  });
  const r4 = await joinSupply({
    id: 'B0OKBGRADE1',
    platform: 'amazon',
    product: {title: 'Kintsugi Ceramic Repair Kit', price: 40, currency: 'USD'},
    useLocal: true,
    runLocal: kintsugiRunLocal({matchAll: true}),
  });
  assert.ok(r4.quote && r4.quote.priceBasis === 'similar-listing');
  assert.equal(r4.bGradeSkipReason, null);
  assert.deepEqual(r4.supplyLeads, []);
});

test('collectSupplyLeads：规格不符排前、按 productId 去重、最多 5 条，matchedOffers 剩余补足并写明未轮到查详情', () => {
  const map = new Map();
  for (let i = 0; i < 6; i++) {
    map.set(`p${i}`, {
      productId: `p${i}`,
      title: `t${i}`,
      url: `https://detail.1688.com/offer/p${i}.html`,
      listedPriceCny: 10 + i,
      reason: `r${i}`,
      priority: i === 0 ? 2 : 1,
    });
  }
  const ctx = {
    detailRejected: new Set(),
    detailTried: new Set(['m1']),
    screenState: {
      manualLeadCandidates: map,
      matchedOffers: new Map([
        ['p1', {productId: 'p1', title: 'dup', listedPrice: 11}],
        ['m1', {productId: 'm1', title: '同类m1', listedPrice: 20}],
      ]),
    },
  };
  const leads = collectSupplyLeads(ctx, null);
  assert.equal(leads.length, 5, '最多 5 条');
  assert.equal(new Set(leads.map((x) => x.productId)).size, leads.length, 'productId 去重');
  assert.equal(leads[0].productId, 'p1', 'priority 1（规格/材质不符）排在 priority 2 前');

  // 补足分支：没查过详情的剩余 matchedOffers 写明“没轮到查它的详情价”
  const leads2 = collectSupplyLeads(
    {
      detailRejected: new Set(),
      detailTried: new Set(),
      screenState: {matchedOffers: new Map([['m9', {productId: 'm9', title: '相似款', listedPrice: 19}]])},
    },
    null,
  );
  assert.equal(leads2.length, 1);
  assert.match(leads2[0].reason, /没轮到查它的详情价/);
});

test('cleanOfferUrl：只认 http(s) 1688 域名；伪协议/非 1688 链接一律回落到标准 offer 链接（防注入）', () => {
  assert.equal(cleanOfferUrl('javascript:alert(1)', '12345'), 'https://detail.1688.com/offer/12345.html');
  assert.equal(cleanOfferUrl('https://evil.example.com/x', '12345'), 'https://detail.1688.com/offer/12345.html');
  assert.equal(cleanOfferUrl('https://evil1688.com/offer/1.html', '12345'), 'https://detail.1688.com/offer/12345.html');
  assert.equal(
    cleanOfferUrl('https://evil-1688.com/offer/1.html', '12345'),
    'https://detail.1688.com/offer/12345.html',
  );
  assert.equal(
    cleanOfferUrl('http://sub.1688.com/offer/12345.html?spm=1', '12345'),
    'http://sub.1688.com/offer/12345.html',
  );
  assert.equal(
    cleanOfferUrl('https://detail.1688.com/offer/12345.html?spm=abc', '12345'),
    'https://detail.1688.com/offer/12345.html',
  );
});

test('报告渲染：md 末尾独立小节 + 在线 buildRunReportLines 同源 + html 可点击链接与安全转义', () => {
  const leadRow = {
    asin: 'B0HMRD96Z7',
    title: 'iienjoy Kintsugi',
    economicsStatus: 'rejected',
    account: {
      sourceFound: false,
      bGradeSkipReason: '规格不符剔除',
      failureCodes: ['QUOTE_MISSING'],
      supplyLeads: [
        {
          productId: '619187424975',
          title: '恒粘AB胶 | 5分钟快干',
          url: 'https://detail.1688.com/offer/619187424975.html',
          listedPriceCny: 8,
          moq: 1,
          reason: '件数/规格不符：商品件数 4，报价件数 5',
        },
      ],
    },
  };
  const input = {
    candidates: [leadRow],
    picks: [],
    account: {dropped: [{asin: 'B0HMRD96Z7', account: leadRow.account}]},
  };
  const lines = supplyLeadsMarkdownLines(input);
  const text = lines.join('\n');
  assert.match(text, /## 1688 人工核价线索（未验证赚钱，仅供人工核价）/);
  assert.match(text, /未验证赚钱/);
  assert.match(text, /月销 ≥100/);
  assert.ok(text.includes('<https://detail.1688.com/offer/619187424975.html>'));
  const tableRow = lines.find((l) => l.includes('619187424975'));
  assert.ok(tableRow.includes('恒粘AB胶 ／ 5分钟快干'), '单元格内的 | 替换为全角，防表格列错位');

  // 离线重渲染 blueocean.md：小节在 FTO 之后（报告末尾）
  const full = {
    generatedAt: '2026-12-23T04:53:33Z',
    directions: ['kintsugi repair kit'],
    passedMarkets: [],
    blockedMarkets: [],
    policy: {want: 5},
    picks: [],
    drops: [],
    candidates: [leadRow],
    account: {
      limit: 3,
      accounted: 1,
      dropped: [
        {asin: 'B0HMRD96Z7', title: 'iienjoy Kintsugi', reasons: ['1688 没找到同款报价'], account: leadRow.account},
      ],
    },
    funnel: {rows: 360, gatePassed: 47, deepChecked: 26, released: 0},
    queue: {poolSize: 1, poolScanned: 1, counts: {rejected: 1}},
    calls: 0,
    credits: 0,
  };
  const md = renderBlueoceanMarkdown(full, {day: '2026-12-23'});
  assert.ok(md.includes('## 1688 人工核价线索'), 'renderBlueoceanMarkdown 应包含新小节');
  assert.ok(md.lastIndexOf('## 1688 人工核价线索') > md.lastIndexOf('## FTO triage'), '新小节应位于报告末尾');

  // 在线路径 buildRunReportLines 同样把新小节放在最后
  const onlineLines = buildRunReportLines({
    day: '2026-12-23',
    SITE: 'US',
    SITE_LABEL: '美国站',
    CUR: '$',
    PROFILE: {},
    PROFILE_ASSUMPTIONS: [],
    POLICY: {},
    RESOLVED: {changed: {}, overridden: {}},
    categoryCache: null,
    CAPITAL_CAP: 0,
    MARGIN_PCT: 15,
    TREND_MIN: 0,
    TOP3_MAX: 50,
    HEADROOM_MIN: 20,
    FEE_SHARE_MAX: 40,
    AD_GATE_ON: false,
    AD_SHARE_MAX: 20,
    AD_AUDIT_N: 0,
    P_REVIEW_MAX: 1000,
    P_SALES_MIN: 100,
    P_SALES_MAX: 3000,
    P_RATING_MIN: 3.8,
    P_AGE_MAX_MONTHS: 24,
    P_PRICE_MIN: 25,
    P_PRICE_MAX: 60,
    NEW_FACE_MONTHS: 12,
    NEW_FACE_GATE: false,
    PATENT_CHECK: true,
    PATENT_DENSE_MAX: 5,
    PATENT_LEGAL_LOOKUPS: 2,
    IP_DEPTH: false,
    PATENT_COUNTRY: [],
    SAME_GOODS_GATE: false,
    SAME_GOODS_LINES: {},
    MARKET_LINES: {},
    PRODUCT_SIGNAL_LINES: {},
    PRODUCT_TREND_MIN: 0,
    PATENT_IMAGE_GATE: false,
    PATENT_IMAGE_LOOKUPS: 3,
    WANT: 5,
    MIN_MARGIN_PCT: 20,
    directions: [],
    byMarket: new Map(),
    candidates: [{name: '类目A（线上 candidates 变量是类目而非 ASIN 快照）', market: 'M'}],
    candidateData: [leadRow],
    passed: [],
    blocked: [],
    picks: [],
    account: {dropped: []},
    weightRanking: {},
    referenceRanking: {},
    entryRankings: [],
    FUNNEL: {rows: 360, gatePassed: 47, patentKeywordChecked: 0},
    FUNNEL_C: {rows: 360},
    pipeline: {paused: [], manual: [], unchecked: [], rejected: [], qualified: []},
    poolSizeTotal: 0,
    poolOverflow: 0,
    CREDIT_BUDGET: 0,
    adPendingCandidates: [],
    exploration: {slots: 0},
    EARLY_PENDING: [],
    DROP_LOG: [],
    scanStopped: null,
    patentImage: {checked: 0},
    adAudit: {},
    buyerVoice: {},
    sameGoodsImage: {},
    scoreboard: {},
    budgetStop: null,
    senseBlocks: [],
    sellerSenseWarnings: [],
    ipManual: {pending: 0, cleared: 0, dir: 'x'},
    ftoTriages: [],
    s: {calls: 0, creditUsed: 0},
    actualCredits: () => 0,
    NO_SELLER_SENSE: false,
    borrowedWords: [],
  });
  const joinedOnline = onlineLines.join('\n');
  assert.ok(joinedOnline.includes('## 1688 人工核价线索'), '在线 buildRunReportLines 也必须包含新小节');
  assert.ok(
    joinedOnline.includes('619187424975'),
    '在线路径必须从 candidateData 取到 ASIN 线索（不能靠类目 candidates）',
  );
  assert.ok(joinedOnline.lastIndexOf('## 1688 人工核价线索') > joinedOnline.lastIndexOf('## FTO triage'));

  // HTML 模型 + renderHtml：可点击链接、无未转义 HTML 注入
  const tableModel = supplyLeadsTableModel(input);
  assert.equal(tableModel.rows.length, 1);
  const model = buildBlueoceanModel({
    ...full,
    candidates: [{...leadRow, decisionStatus: 'rejected', queueStatus: 'rejected'}],
    account: full.account,
  });
  const lastTable = model.tables[model.tables.length - 1];
  assert.match(lastTable.title, /1688 人工核价线索/);
  const html = renderHtml(model);
  assert.ok(
    html.includes(
      '<a href="https://detail.1688.com/offer/619187424975.html" target="_blank" rel="noopener noreferrer">',
    ),
  );
  assert.ok(html.includes('恒粘AB胶 | 5分钟快干'));
  assert.equal(renderCellHtml({text: '点我', href: 'javascript:alert(1)'}), '点我');
  assert.ok(!renderCellHtml({text: '<b>x</b>', href: 'https://detail.1688.com/offer/1.html'}).includes('<b>'));
  const injectMd = supplyLeadsMarkdownLines({
    candidates: [
      {
        ...leadRow,
        account: {
          ...leadRow.account,
          supplyLeads: [
            {...leadRow.account.supplyLeads[0], title: '<img src=x onerror=alert(1)>胶水', url: 'javascript:alert(1)'},
          ],
        },
      },
    ],
    account: {},
  }).join('\n');
  assert.ok(!injectMd.includes('<img'), 'Markdown 不得原样输出内联 HTML 标签');
  assert.ok(
    injectMd.includes('https://detail.1688.com/offer/619187424975.html'),
    '非 1688 危险 URL 回落到标准 offer 链接',
  );
});

test('评审重要项回归：详情实价判 C 级非占位报价随后被硬拒时，bGradeSkipReason 非空、线索含该报价、仍按 C 级硬拒', async () => {
  fakeMcp((tool) => {
    if (tool === 'product_content') {
      return {data: {main_image: ['https://example.test/a.jpg'], product_info: '["Item Weight","0.2 kg"]'}};
    }
    if (tool === 'ali1688_similar_product') {
      return {data: [{product_id: 'cheap-1', title: '金缮修复胶水单支装', price: 0.5, min_order_quantity: 1}]};
    }
    if (tool === 'ali1688_product_search_from_image') return {data: []};
    if (tool === 'ali1688_product_request') {
      return {
        data: {
          product_id: 'cheap-1',
          title: '金缮修复胶水单支装',
          url: 'https://detail.1688.com/offer/5550001.html',
          price: 0.5,
          wholesale_price_range: [{price: '0.5', purchase_quantity: '≥1'}],
          min_order_quantity: 1,
          stock_count: 50,
          sales_of_30d: 100,
        },
      };
    }
    return undefined;
  });
  const res = await joinSupply({
    id: 'B0CHEAPC001',
    platform: 'amazon',
    site: 'US',
    product: {title: 'Kintsugi Repair Kit 4 Colors', price: 40, currency: 'USD'},
    useLocal: true,
    runLocal: kintsugiRunLocal({matchAll: true}),
  });
  assert.ok(res.quote && res.quote.placeholder !== true, '确实拿到了非占位报价对象');
  assert.equal(res.quote.grade, 'C', '低于售价 2% 的详情价应判 C 级');
  assert.ok(
    res.bGradeSkipReason && res.bGradeSkipReason.includes('C 级'),
    `C 级不可作报价时也要写原因：${res.bGradeSkipReason}`,
  );
  assert.equal(res.supplyLeads.length, 1);
  assert.equal(res.supplyLeads[0].productId, 'cheap-1');
  assert.match(res.supplyLeads[0].reason, /报价被判 C 级未采用/);

  const acc = accountFromDive({supply: res, dossier: {title: 'Kintsugi', totals: {price: 40}}});
  const p = {asin: 'B0CHEAPC001', title: 'Kintsugi Repair Kit 4 Colors', price: 40};
  const stages = createAccountStages({
    SITE: 'US',
    CUR: '$',
    ACCOUNT_N: 3,
    MIN_MARGIN_PCT: 20,
    P_MOQ_MAX: null,
    P_BUDGET_CNY: 0,
    POLICY: {testUnits: 100, testDays: 30},
    PROFILE: {budget: {adCny: 0}},
    LIVE_FX: {ok: true},
    REPO: tmpDir,
    num: (v) => (v === null || v === undefined || v === '' ? null : Number(v)),
    log: () => {},
    cnyPerCurrency: () => 7.2,
    amazonAdapterFor: async () => ({}),
    accountPick: async () => ({account: structuredClone(acc)}),
    accountVerdict,
    landedUnitCost,
    strictAccountGate,
    commercialBudgetVerdict: () => ({status: 'passed'}),
    canSpend: () => ({ok: true}),
    isBudgetStopError: () => false,
  });
  const out = await stages.accountScreen(p, {}, {beforeAds: true});
  assert.equal(out.status, 'rejected');
  assert.ok(out.reasonCodes.includes('QUOTE_GRADE_C'), `C 级报价必须继续硬拒，实际：${out.reasonCodes}`);
  p.economicsStatus = 'rejected';
  const md = supplyLeadsMarkdownLines({candidates: [p], picks: [], account: {dropped: stages.account.dropped}}).join(
    '\n',
  );
  assert.ok(md.includes('已淘汰（报价被判不可信）'), `小表状态应标明报价不可信：${md}`);
});

test('statusTextOf 补全：全零占位报价与 D 级报价显示具体淘汰原因', () => {
  const mk = (asin, code) => ({
    asin,
    economicsStatus: 'rejected',
    account: {failureCodes: [code], bGradeSkipReason: '测试原因', supplyLeads: []},
  });
  const text = supplyLeadsMarkdownLines({
    candidates: [mk('B0PH1', 'QUOTE_PLACEHOLDER'), mk('B0GD1', 'QUOTE_GRADE_D')],
    account: {},
  }).join('\n');
  assert.ok(text.includes('已淘汰（1688 报价为全零占位）'), text);
  assert.ok(text.includes('已淘汰（报价被判不可信）'), text);
});
