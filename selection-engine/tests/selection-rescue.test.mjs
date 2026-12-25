// 固定汇率快照（测试专用，见 _fx.mjs）：汇率必须联网之后，离线测试自己钉一份确定的数
import './_fx.mjs';
// tests/selection-rescue.test.mjs — 钉住 2026-12-02 三处止血改造：
//   ① product-rules 正则误杀修复（No-Drill / Adhesive Hooks / Robe Hooks / Coat Rack）
//   ② 大词广告占比默认只贴提醒、不拦路（2026-12-04 用户定调；12-02 到 12-04 是标待核）+ pickNearMisses 保底输出（红线仍铁律拦死）
//   ③ economics/target-cost.mjs 倒推 1688 拿货+头程天花板（零新造费率，全透明假设）
import test from 'node:test';
import assert from 'node:assert/strict';
import {productVetoReasons} from '../programs/select/product-rules.mjs';
import {
  AD_HEAVY_HINT,
  DEFAULT_DIRECTIONS,
  DIRECTION_DOMAINS,
  NARROW,
  excludeCategory,
  interleaveByMarket,
  narrowMarket,
  pickNearMisses,
  rotateDirections,
  toRow,
  viabilityOf,
} from '../programs/select/rules.mjs';
import {pickDepartments, pickVerticalAttempts} from '../programs/select/vertical.mjs';
import {admissionOf} from '../programs/select/admission.mjs';
import {targetCostOf} from '../economics/target-cost.mjs';
import {buildOnePage} from '../programs/select/one-page.mjs';

const NOW = new Date('2026-12-02T00:00:00Z');
const mkRow = (id, over = {}) => {
  const raw = {
    asin: id,
    title: over.title ?? 'Heavy Duty Wall Hooks 4 Pack',
    brand: over.brand ?? 'GenericShell',
    price: over.price ?? 16.99,
    monthly_sales_volume: over.sales ?? 320,
    ratings: over.star ?? 4.5,
    rating_count: over.reviews ?? 45,
    online_date: over.onlineDate ?? '2026-03-01',
    sub_category: [['Utility Hooks', '1001', 220]],
  };
  return toRow(
    {
      id,
      ...raw,
      salesMonthly: raw.monthly_sales_volume,
      reviewCount: raw.rating_count,
      star: raw.ratings,
      onlineDate: raw.online_date,
      raw,
    },
    1,
    NOW,
  );
};

test('品级正则误杀修复：免打孔、背胶挂钩、浴袍/衣帽挂钩不再被误判为危险品或衣服', () => {
  // 2026-12-02 实跑四个活生生冤案
  assert.deepEqual(productVetoReasons('15lb Large Suction Cup Hooks for Shower, No-Drill Towel Hooks'), []);
  assert.deepEqual(productVetoReasons('Hefty MaxGrip Double Hooks, Adhesive Wall Hooks, Stainless Steel, 2 Pack'), []);
  assert.deepEqual(
    productVetoReasons('3 Pack Polished Nickel Round Robe Hooks, Wall Mounted Bathroom Towel Hook Coat Hook'),
    [],
  );
  assert.deepEqual(productVetoReasons('Heavy Duty Tension Shower Curtain Rod 30-64 Inch No Drill'), []);
  assert.deepEqual(productVetoReasons('Self-Adhesive Shower Caddy Rustproof Organizer Shelf'), []);
  assert.deepEqual(productVetoReasons('Jewelry Organizer Box for Necklaces and Earrings, Travel Storage Case'), []);

  // 真正的电钻、胶水/喷雾、衣服鞋包必须照常拦截
  assert.ok(productVetoReasons('20V Cordless Power Drill Driver Kit').includes('刃具喷雾化学品'));
  assert.ok(productVetoReasons('Heavy Duty Spray Adhesive Glue 12oz Can').includes('刃具喷雾化学品'));
  assert.ok(productVetoReasons('Super Glue Gel Adhesive Bottle for Plastic').includes('刃具喷雾化学品'));
  assert.ok(productVetoReasons('Luxury Cotton Bathrobe Robe for Women').includes('成衣鞋包'));
  assert.ok(productVetoReasons('Winter Wool Coat Jacket for Men').includes('成衣鞋包'));
});

test('大词广告占比默认只贴提醒不拦路：品照常判可做、adHeavy=true（显式 adShareSoft=false 仍可硬卡）', () => {
  const r = mkRow('B0GQRD8Q5G', {
    title: 'Black Curtain Rods for Windows 66 to 120',
    price: 19.99,
    sales: 223,
    reviews: 76,
  });
  const narrow = {...NARROW.product, priceMin: null, priceMax: 20, reviewMax: 150};

  // 默认：不进待核、不判死，只在 notes 里贴提醒；adHeavy 给排序和报告用。
  // 由来（2026-12-04）：12-02 起是标待核，可待核的原因详情救不了，盲扫时这些品连详情都轮不到，新类目整批出货为 0
  const soft = viabilityOf(r, {adShare: 0.928, adShareMax: 0.5, narrow});
  assert.equal(soft.hard.length, 0);
  assert.ok(!soft.pending.some((p) => p.includes('广告')), '广告费超线不再压待核');
  assert.equal(soft.adHeavy, true);
  assert.ok(
    soft.notes.some((n) => n.includes('大词广告费占售价 92.8%') && n.includes(AD_HEAVY_HINT)),
    JSON.stringify(soft.notes),
  );
  assert.equal(
    soft.verdict,
    '可做',
    `这条 fixture 没有别的待核原因，广告费不再拦路就应当直接可做：${JSON.stringify(soft.pending)}`,
  );

  // 没超线：不带提醒
  const fine = viabilityOf(r, {adShare: 0.3, adShareMax: 0.5, narrow});
  assert.equal(fine.verdict, '可做');
  assert.equal(fine.adHeavy, false);
  assert.ok(!fine.notes.some((n) => n.includes('大词广告')));

  // 显式关闭软化：照旧进硬线判不做
  const strict = viabilityOf(r, {adShare: 0.928, adShareMax: 0.5, adShareSoft: false, narrow});
  assert.equal(strict.verdict, '不做');
  assert.ok(strict.hard.some((h) => h.includes('每单广告费占售价')));
});

test('pickNearMisses：只挑未踩红线且差 1–2 条自定线的品，绝不放行共识禁区或已知大牌', () => {
  const item = (
    id,
    {hard = [], veto = [], price = 18, sales = 200, score = 50, verdict = '不做', type = null} = {},
  ) => ({
    verdict,
    hard,
    veto,
    score,
    row: {id, price, salesMonthly: sales, tag: type ? {productType: type} : null},
  });
  const pool = [
    item('RED1', {hard: ['共识不能做：带电电池照明电子'], veto: ['带电电池照明电子'], score: 99}),
    item('BRAND1', {hard: ['大牌（Command）：白牌不碰（商标风险）'], score: 95}),
    item('DEAD1', {hard: ['月销 10 低于 100'], sales: 10, score: 80}),
    item('TOO_MANY', {hard: ['a', 'b', 'c'], score: 90}),
    item('NEAR2', {hard: ['售价 $24.99 不在 0–20', '评论 180 超过 150'], score: 85}),
    item('NEAR1', {hard: ['履约费占售价 32.3%，超过 30%'], score: 70}),
    item('ALREADY', {hard: ['售价 $22 不在 0–20'], score: 99}),
  ];
  const out = pickNearMisses(pool, {count: 5, excludeIds: new Set(['ALREADY'])});
  assert.deepEqual(
    out.map((x) => x.row.id),
    ['NEAR1', 'NEAR2'],
    '差 1 条的排在差 2 条前面；红线/大牌/低销/差3条/已入选全部排除',
  );
});

test('targetCostOf：按平台官方佣金 + 实测履约费 + 透明假设倒推 1688 拿货+头程天花板', () => {
  // Amazon 有实测 FBA 费（今天白牌实测品 B0CG35SQSZ：$16.99，FBA $4.88，退货率 4%）
  const amz = targetCostOf({
    price: 16.99,
    currency: 'USD',
    platform: 'amazon',
    category: 'Coasters',
    fulfillmentFee: 4.88,
    returnRate: 4,
  });
  assert.equal(amz.ok, true);
  assert.equal(amz.referralPct, 15);
  assert.equal(amz.fulfillmentIncluded, true);
  assert.equal(amz.returnRateAssumed, false);
  // 16.99 - 2.55(15%) - 4.88(FBA) - 0.27(退货) - 6.80(40%) = $2.49 -> ¥18
  assert.ok(
    amz.standard.maxLandedCny >= 17 && amz.standard.maxLandedCny <= 19,
    `期望约 ¥18，实际 ${amz.standard.maxLandedCny}`,
  );
  assert.ok(
    amz.lightAd.maxLandedCny >= 29 && amz.lightAd.maxLandedCny <= 31,
    `期望约 ¥30，实际 ${amz.lightAd.maxLandedCny}`,
  );
  assert.match(amz.line, /常规 ≤¥\d+ \/ 轻广 ≤¥\d+/);
  assert.ok(!amz.line.includes('未扣履约费'));

  // 缺实测履约费时绝不编 FBA 费，显式标注「未扣履约费」
  const noFba = targetCostOf({price: 19.99, currency: 'USD', platform: 'amazon', category: 'Hooks'});
  assert.equal(noFba.ok, true);
  assert.equal(noFba.fulfillmentIncluded, false);
  assert.equal(noFba.returnRateAssumed, true);
  assert.match(noFba.line, /未扣履约费/);

  // 极低售价扣费后无利润空间：直接告警
  const squeeze = targetCostOf({price: 6.79, currency: 'USD', platform: 'amazon', fulfillmentFee: 3.5});
  assert.equal(squeeze.ok, true);
  assert.equal(squeeze.standard.viable, false);
  assert.match(squeeze.line, /无空间/);

  // Temu 核价口径不统一 → 不瞎编
  const temu = targetCostOf({price: 12, currency: 'USD', platform: 'temu'});
  assert.equal(temu.ok, false);
});

test('一页结论：没有过线品时自动把最接近的候选 + 1688 天花板端上桌', () => {
  const md = buildOnePage({
    report: {
      meta: {currency: 'USD'},
      summary: {
        markets: 3,
        rows: 120,
        byVerdict: {可做: 0, 待核: 0, 不做: 0},
        ops: {newCount: 0, scaleCount: 0, cutCount: 0, watchCount: 0},
      },
      picklist: [],
      candidates: [],
      nearMisses: [
        {
          id: 'B0GL7SFZ8L',
          market: 'Flatware Organizers',
          price: 19.99,
          salesMonthly: 269,
          reviewCount: 14,
          hard: ['履约费占售价 32.3%，超过 30%'],
          targetCost: {ok: true, line: '常规 ≤¥18 / 轻广 ≤¥32'},
        },
      ],
    },
    stats: {calls: 10},
  });
  assert.match(md, /最接近的候选/);
  assert.match(md, /B0GL7SFZ8L/);
  assert.match(md, /常规 ≤¥18 \/ 轻广 ≤¥32/);
  assert.match(md, /履约费占售价 32\.3%/);
});

test('跨 10 大行业轮询抽样 + 跨类目打散 + 类目树不再写死 Home & Kitchen', () => {
  assert.equal(Object.keys(DIRECTION_DOMAINS).length, 10);
  const sample = rotateDirections(DEFAULT_DIRECTIONS, {seed: 'seller-10m', take: 10});
  assert.equal(sample.length, 10);
  // 抽出的 10 个词应覆盖全部 10 个大行业（不扎堆家居收纳）
  const domainOf = (w) => Object.entries(DIRECTION_DOMAINS).find(([, xs]) => xs.includes(w))?.[0];
  assert.equal(new Set(sample.map(domainOf)).size, 10);

  // interleaveByMarket：同判定档内跨细分类目交错排前，避免前 3 名全是同一类目
  const rows = [
    {id: 'H1', verdict: '可做', nodeId: 'hooks'},
    {id: 'H2', verdict: '可做', nodeId: 'hooks'},
    {id: 'H3', verdict: '可做', nodeId: 'hooks'},
    {id: 'C1', verdict: '可做', nodeId: 'coasters'},
    {id: 'B1', verdict: '待核', nodeId: 'brackets'},
  ];
  assert.deepEqual(
    interleaveByMarket(rows).map((r) => r.id),
    ['H1', 'C1', 'H2', 'H3', 'B1'],
  );

  // pickDepartments + pickVerticalAttempts：横跨多个一级大类
  const tops = ['Home & Kitchen', 'Pet Supplies', 'Sports & Outdoors', 'Automotive', 'Office Products'].map(
    (name, i) => ({
      id: `d${i}`,
      name,
      children: [
        {id: `${i}-a`, name: `${name} A`},
        {id: `${i}-b`, name: `${name} B`},
      ],
    }),
  );
  const plan = pickDepartments(tops, {seed: 'seed-a', count: 4, perDepartment: 2});
  assert.equal(new Set(plan.map((x) => x.department.name)).size, 4);
  const attempts = pickVerticalAttempts(
    [
      {v: {name: 'V1'}, department: 'Home & Kitchen', score: 0.9},
      {v: {name: 'V2'}, department: 'Home & Kitchen', score: 0.85},
      {v: {name: 'V3'}, department: 'Pet Supplies', score: 0.8},
    ],
    2,
  );
  assert.deepEqual(
    attempts.map((a) => a.department),
    ['Home & Kitchen', 'Pet Supplies'],
  );
});

test('画像决定选品思路：新手/小卖/中卖/大卖 + 有没有工厂，各走各的规则（资金分界沿用仓库已有的线）', async () => {
  const {DEFAULT_PROFILE, selectionPolicyOf, sellerTierOf, policyLine} = await import('../programs/seller-profile.mjs');

  // 什么都没说 = 新手：只做无认证轻小件，带电/大件/服装/日抛整个不进；资金默认 $500 严格执行
  const newbie = selectionPolicyOf(DEFAULT_PROFILE);
  assert.equal(newbie.tier.id, 'newbie');
  assert.equal(newbie.categoryMode, 'block');
  assert.equal(newbie.strictReturnRate, true);
  assert.equal(newbie.strictChinaSeller, true);
  assert.equal(newbie.capitalCapUsd, 500);

  // 小卖家（$500–3,000）：还是整个不进
  assert.equal(selectionPolicyOf({capitalCapUsd: 2500}).categoryMode, 'block');
  assert.equal(selectionPolicyOf({capitalCapUsd: 2500}).tier.id, 'small');
  assert.equal(selectionPolicyOf({capitalCapUsd: 2500}).strictChinaSeller, false);

  // 中卖家（$3,000–20,000，没工厂）：认证类看得见但只算待核；大卖家同理
  const medium = selectionPolicyOf({capitalCapUsd: 8000});
  assert.equal(medium.tier.id, 'medium');
  assert.equal(medium.categoryMode, 'pending');
  assert.equal(medium.strictReturnRate, false);
  assert.equal(selectionPolicyOf({capitalCapUsd: 50000}).tier.id, 'large');

  // 工厂 / 自有品牌 / 授权（不管预算多少）：认证类可以进推荐
  for (const p of [{factory: true}, {ownBrand: true}, {brandAuthorized: true}, {factory: true, capitalCapUsd: 400}]) {
    assert.equal(selectionPolicyOf(p).categoryMode, 'note', JSON.stringify(p));
  }
  assert.equal(selectionPolicyOf({}, {allowRegulated: true}).categoryMode, 'note', '卖家显式声明也可以');

  // 新手自己点了品类：不删他的方向，但认证类只算待核；系统挑的词（没点名）仍然整个不进
  assert.equal(selectionPolicyOf(DEFAULT_PROFILE, {typed: true}).categoryMode, 'pending');
  assert.match(policyLine(newbie), /新手/);
  assert.equal(sellerTierOf({capitalCapUsd: 3000}).id, 'medium');
});

test('新手默认（盲扫）：带电/服装/大件/日抛全拦，IP 也拦；点名后只算待核；有工厂才进推荐', () => {
  // 类目层：盲扫挡掉，点名后保留并给提醒，Disney IP 任何情况都拦
  assert.equal(excludeCategory({name: 'LED Desk Lamps'}).excluded, true);
  const kept = excludeCategory({name: 'LED Desk Lamps'}, [], {allowRegulated: true});
  assert.equal(kept.excluded, false);
  assert.ok(kept.warnings.length > 0);
  assert.equal(excludeCategory({name: 'Disney Toys'}, [], {allowRegulated: true}).excluded, true);
  assert.equal(
    narrowMarket({name: 'LED Desk Lamps', demand: {}, competition: {}}, [], NARROW.market, {allowRegulated: true})
      .status,
    '候选',
  );

  // 单品层：同一个台灯，三种画像三种结果
  const lamp = mkRow('B0LAMP0001', {
    title: 'Rechargeable LED Desk Lamp Foldable',
    price: 24.99,
    sales: 400,
    reviews: 80,
  });
  assert.equal(viabilityOf(lamp, {adShare: 0.2}).verdict, '不做', '新手盲扫：不做');
  const typed = viabilityOf(lamp, {adShare: 0.2, regulated: 'pending'});
  assert.equal(typed.verdict, '待核', '新手点名：只算待核');
  assert.ok(typed.pending.some((x) => x.includes('当前画像下不推荐') && x.includes('带电')));
  const factory = viabilityOf(lamp, {adShare: 0.2, regulated: 'note'});
  assert.equal(factory.verdict, '可做', '有工厂：可做');
  assert.ok(factory.notes.some((n) => n.includes('行业合规/运营提醒')));

  // 大件（被褥）与服装同理；IP 任何画像都拦
  const blanket = mkRow('B0BLANKET1', {
    title: 'Queen Comforter Set Fluffy Green Gingham Plaid Bedding',
    price: 39.99,
    sales: 300,
    reviews: 60,
  });
  assert.equal(viabilityOf(blanket, {adShare: 0.2}).verdict, '不做');
  assert.equal(viabilityOf(blanket, {adShare: 0.2, regulated: 'pending'}).verdict, '待核');
  const ip = mkRow('B0DISNEY01', {title: 'Disney Mickey LED Night Light', price: 24.99, sales: 400, reviews: 80});
  assert.equal(viabilityOf(ip, {adShare: 0.2, regulated: 'note'}).verdict, '不做');
});

test('最接近候选不许端出大件/贵货：超 2kg、最长边超 50cm、售价超上限的都不进', () => {
  const item = (id, {hard = [], price = 18, sales = 200, score = 50, weightKg = null, maxSideCm = null} = {}) => ({
    verdict: '不做',
    hard,
    veto: [],
    score,
    row: {id, price, salesMonthly: sales, weightKg, maxSideCm},
  });
  const out = pickNearMisses(
    [
      item('HAMPER129', {hard: ['售价 $129.99 不在 0–20'], price: 129.99, score: 99}),
      item('HAMPER48', {hard: ['售价 $48.25 不在 0–20'], price: 48.25, score: 95}),
      item('HEAVY', {hard: ['月销售额 $2900 低于 $3000'], weightKg: 3.2}),
      item('LONG', {hard: ['月销售额 $2900 低于 $3000'], maxSideCm: 80}),
      item('OK24', {hard: ['售价 $24.99 不在 0–20'], price: 24.99, score: 60}),
    ],
    {count: 10, maxPrice: 30},
  );
  assert.deepEqual(
    out.map((x) => x.row.id),
    ['OK24'],
    '只留只差一点、且不是大件贵货的',
  );
});

test('资金上限默认执行：没说预算就是 $500，超了照拦；只有显式 --no-capital-cap 才不拦', () => {
  const over = {price: 35, capitalUsd: 1800, costUsd: 10, title: 'Storage Organizer', brand: ''};
  assert.equal(admissionOf(over).ok, false, '默认（新手 $500）：首批 $1,800 拦下');
  const noLimit = admissionOf(over, {enforceCapital: false});
  assert.equal(noLimit.ok, true);
  assert.ok(noLimit.unknowns.some((u) => u.includes('1800') && u.includes('未指定预算上限')));
  assert.equal(admissionOf({...over, capitalUsd: 400}).ok, true);
});
