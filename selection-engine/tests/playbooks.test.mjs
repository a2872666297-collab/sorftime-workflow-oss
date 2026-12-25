// tests/playbooks.test.mjs — 四个维度：选品策略 / 供应链 / 品牌 / 履约（2026-12-01）
//
// 这些测试守的是"别再把方法论写漏"：
//   - 每条判据必须挂在 methodology 的某个阶段上（不许有编外判据）；
//   - 每条阈值必须是已经在用的数字（不许现编）；
//   - 证据不足 ≠ 否决：缺数据只能进核对清单，既不能算通过也不能算不通过。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  STRATEGIES,
  STRATEGY_IDS,
  SUPPLY_MODES,
  BRAND_MODES,
  FULFILLMENT_MODES,
  CALIBER,
  strategyGateKeys,
} from '../knowledge/playbooks.mjs';
import {allGateKeys} from '../knowledge/methodology.mjs';
import {NARROW} from '../programs/select/rules.mjs';
import {SELECT_PRESETS} from '../programs/select/presets.mjs';
import {PREMIUM_TIERS} from '../knowledge/premium-startup-costs.mjs';
import {cardOf, evaluateLine, strategyCards, renderCards, readValue} from '../programs/select/card.mjs';
import {supplyModeOf, brandModeOf, fulfillmentModeOf, planOf, platformModeOf} from '../programs/select/modes.mjs';

/** 一个"什么都够好"的候选品；各测试按需覆盖字段 */
const cand = (over = {}) => ({
  id: 'B0TEST0001',
  nodeId: '123',
  market: 'Test Market',
  title: 'test product',
  productType: 'organizer',
  price: 34.99,
  priceUsd: 34.99,
  salesMonthly: 200,
  reviewCount: 18,
  star: 4.5,
  ageMonths: 4,
  weightKg: 0.8,
  econ: {marginPct: 50, gapPt: 20, landedCost: 2.4, costBasis: 'same-offer'},
  capital: {cashRequiredUsd: 360, paybackMonths: 0.4},
  patent: {riskLevel: 'none'},
  exitRules: [{condition: '14 天无销量', action: '停补'}],
  ...over,
});

const report = (candidates, over = {}) => ({
  candidates,
  markets: [],
  meta: {platform: 'amazon', settings: {}, gapThresholds: {main: 15, trial: 10}, ...over},
});

// ── 结构：四个维度各自完整 ─────────────────────────────────────────────────

test('四种选品策略都在，且不是一个东西的别名', () => {
  assert.deepEqual([...STRATEGY_IDS].sort(), ['jingpin', 'jingpu', 'pinpai', 'puhuo']);
  const theses = new Set(STRATEGY_IDS.map((id) => STRATEGIES[id].thesis));
  assert.equal(theses.size, 4, '四种策略的"八字"不能重复');
  for (const id of STRATEGY_IDS) {
    const s = STRATEGIES[id];
    assert.ok(s.name, `${id} 要有中文名`);
    assert.ok(s.whoFor && s.winBy && s.skuBand, `${id} 要说清适合谁/靠什么赢/SKU 规模`);
    assert.ok(s.source, `${id} 要写出处`);
    assert.ok(s.lines.length >= 6, `${id} 的判据线太少`);
    assert.ok(s.lines.filter((l) => l.kind === '否决').length >= 5, `${id} 的否决线太少`);
    assert.ok(s.action && s.action.firstBatchUnits > 0, `${id} 要有首批参数`);
    assert.ok(s.exit.length >= 2, `${id} 要有退出条件`);
  }
});

test('另外三个维度各有选项，且都写了适用条件', () => {
  for (const [name, cat] of [
    ['供应链', SUPPLY_MODES],
    ['品牌', BRAND_MODES],
    ['履约', FULFILLMENT_MODES],
  ]) {
    const ids = Object.keys(cat);
    assert.ok(ids.length >= 4, `${name}维度至少 4 个选项`);
    for (const id of ids) {
      assert.ok(cat[id].name && cat[id].what && cat[id].when, `${name}.${id} 要写清是什么/什么时候用`);
      // 成本口径：品牌/履约用 costNote，供应链用模具钱区间（moldUsd）——都算写清了
      assert.ok(cat[id].costNote !== undefined || cat[id].moldUsd !== undefined, `${name}.${id} 要写成本口径`);
    }
  }
});

// ── 纪律：不许有编外判据 / 编外阈值 ─────────────────────────────────────────

test('每条策略线都挂在方法论的某个阶段上（不许编外判据）', () => {
  const known = new Set(allGateKeys());
  for (const key of strategyGateKeys()) {
    assert.ok(known.has(key), `判据 ${key} 没有出现在 methodology.mjs 的任何阶段里`);
  }
});

test('每条线的阈值都是已经在用的数字（不许现编）', () => {
  const allowed = new Set();
  for (const group of [NARROW.product, NARROW.market]) {
    for (const v of Object.values(group)) if (typeof v === 'number') allowed.add(v);
  }
  for (const p of Object.values(SELECT_PRESETS)) {
    for (const group of [p.product ?? {}, p.market ?? {}]) {
      for (const v of Object.values(group)) if (typeof v === 'number') allowed.add(v);
    }
  }
  for (const t of Object.values(PREMIUM_TIERS)) {
    if (typeof t.marginMinPct === 'number') allowed.add(t.marginMinPct);
  }
  allowed.add(500); // --capital-cap 默认值
  for (const id of STRATEGY_IDS) {
    for (const line of STRATEGIES[id].lines) {
      if (typeof line.value !== 'number') continue;
      assert.ok(
        allowed.has(line.value),
        `${id}.${line.key} 的阈值 ${line.value} 是现编的：NARROW 和预设里都没有这个数`,
      );
    }
  }
});

test('每条线都有出处、口径、依据、怎么核（缺一条就是没写清）', () => {
  const calibers = new Set(Object.values(CALIBER));
  for (const id of STRATEGY_IDS) {
    for (const line of STRATEGIES[id].lines) {
      const at = `${id}.${line.key}`;
      assert.ok(['否决', '参考'].includes(line.kind), `${at} 的 kind 只能是 否决/参考`);
      assert.ok(line.label, `${at} 要有名字`);
      assert.ok(calibers.has(line.caliber), `${at} 的口径不在 实测/估算/推算 里`);
      assert.ok(line.source, `${at} 没写出处`);
      assert.ok(line.basis, `${at} 没写"这个阈值凭什么"`);
      assert.ok(line.how, `${at} 没写"缺数据时人去哪核"`);
      assert.ok(line.ifUnverified, `${at} 没写"核不到时结论怎么说"`);
      assert.ok(line.read && line.read.from, `${at} 没写取数方式`);
    }
  }
});

test('四种策略的硬线不能完全一样（否则就是同一个打法换名字）', () => {
  const sets = STRATEGY_IDS.map((id) => ({id, keys: new Set(STRATEGIES[id].lines.map((l) => l.key))}));
  for (const a of sets) {
    for (const b of sets) {
      if (a.id === b.id) continue;
      const same = a.keys.size === b.keys.size && [...a.keys].every((k) => b.keys.has(k));
      assert.ok(!same, `${a.id} 与 ${b.id} 的硬线完全一样`);
    }
  }
});

// ── 证据不足 ≠ 否决 ───────────────────────────────────────────────────────

test('取数拿不到时返回 null，不返回 0 或默认值', () => {
  const ctx = {candidate: {}, market: null, settings: {}, meta: {}};
  for (const read of [
    {from: 'candidate', path: 'priceUsd'},
    {from: 'capital'},
    {from: 'market', path: 'headroom'},
    {from: 'supply'},
    {from: 'patent'},
  ]) {
    assert.equal(readValue(read, ctx).value, null, `${JSON.stringify(read)} 拿不到数据时必须返回 null`);
  }
});

test('缺数据判 unknown：既不算过，也不算不过', () => {
  const line = {
    key: 'product.reviewMax',
    label: '评论',
    kind: '否决',
    value: 150,
    op: 'max',
    unit: '条',
    caliber: CALIBER.MEASURED,
    source: 'x',
    basis: 'x',
    ifFail: 'x',
    how: 'x',
    ifUnverified: 'x',
    read: {from: 'candidate', path: 'reviewCount'},
  };
  const r = evaluateLine(line, {candidate: {}, market: null, settings: {}, meta: {}});
  assert.equal(r.status, 'unknown');
  assert.equal(r.value, null);
});

test('价格：本位美元时用 price，非美元站不许拿本地币种比美元阈值（回归 2026-12-01）', () => {
  const read = {from: 'candidate', path: 'priceUsd'};
  // 亚马逊美国站：priceUsd 为空，price 就是美元
  assert.equal(readValue(read, {candidate: {price: 29.99}, meta: {currency: 'USD'}}).value, 29.99);
  // 折美元存在时优先用它
  assert.equal(readValue(read, {candidate: {price: 750000, priceUsd: 29.5}, meta: {currency: 'VND'}}).value, 29.5);
  // 非美元站且没有折算值：宁缺勿错，不能把 750000 当 $750000
  assert.equal(readValue(read, {candidate: {price: 750000}, meta: {currency: 'VND'}}).value, null);
});

test('证据全缺的品：结论照样是"能做"，但硬缺口一条不少地进核对清单', () => {
  const empty = {id: 'B0EMPTY001', nodeId: '1', market: 'M'};
  const card = cardOf(empty, {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}});
  assert.equal(card.verdict, '能做', '证据不足不能被当成否决');
  assert.equal(card.failedVeto.length, 0);
  const vetoLines = STRATEGIES.jingpu.lines.filter((l) => l.kind === '否决');
  for (const line of vetoLines) {
    assert.ok(
      card.requiredVerify.some((v) => v.key === line.key),
      `否决线 ${line.key} 没进核对清单`,
    );
  }
  // 三个组合维度的缺口也要一起进来（没有报价/没有重量时它们各自也有核对项）
  assert.ok(card.requiredVerify.length > vetoLines.length, '供应链/品牌/履约的缺口也要并进同一张清单');
  for (const v of card.requiredVerify) {
    assert.ok(v.how && v.ifUnverified, `核对项 ${v.label} 要写清怎么核、核不过怎么办`);
  }
});

test('参考线缺数据只提醒，不占"硬缺口"名额', () => {
  // 品牌化的「三个月新品销量占比」是参考线：没采到要进清单，但不能当成否决
  const card = cardOf(cand(), {strategy: STRATEGIES.pinpai, market: null, settings: {}, meta: {}});
  const refOnly = card.verify.filter((v) => v.key === 'market.newShareMin');
  assert.equal(refOnly.length, 1, '参考线没数据要进核对清单');
  assert.equal(refOnly[0].required, false, '参考线不算硬缺口');
});

test('情报段：店铺画像进卡（含店铺类型与月销额），且不参与能做/不做', () => {
  const withShop = cand({
    shopProfile: {
      name: 'Tarte Cosmetics',
      shopType: '官方店铺',
      shopStar: 4.5,
      productCount: 77,
      fansCount: 2428549,
      monthlySaleAmount: 264322.5,
    },
  });
  const card = cardOf(withShop, {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}});
  const fact = card.facts.find((f) => f.label === '卖家店铺');
  assert.ok(fact, '店铺画像没进情报段');
  assert.match(fact.value, /官方店铺/);
  assert.match(fact.value, /77/);
  assert.match(fact.value, /月销额/);
  const plain = cardOf(cand(), {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}});
  assert.equal(plain.verdict, card.verdict, '加了店铺画像不能改变结论');
});

test('情报段：已经采到的对手信号要进卡，而且不参与能做/不做', () => {
  const withSignals = cand({
    signals: {
      ads: {records: 12, keywordCount: 6, campaignCount: 2, sample: ['a', 'b']},
      traffic: {count: 9, top: [{keyword: 'kw1', volume: 5000}]},
      rank: {points: 3, min: 12, max: 20, swing: 8, latest: 12},
      seller: {name: 'X Store', nationality: 'CN', productCount: 41, feedback: 900},
    },
    variations: {count: 3, variants: [{property: 'Black'}]},
    trend: {points: 6, growthPct: 25},
  });
  const facts = cardOf(withSignals, {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}}).facts;
  const labels = facts.map((f) => f.label);
  for (const want of ['对手广告投放', '流量词结构', '自然位排名', '卖家画像', '变体族', '近 3 月销量走势']) {
    assert.ok(labels.includes(want), `情报段缺 ${want}`);
  }
  const ads = facts.find((f) => f.label === '对手广告投放');
  assert.match(ads.value, /6 个词/);
  assert.equal(ads.source, 'product_sp_ad_structure');
  // 情报不参与结论：没有任何一条硬线因为情报变化
  const a = cardOf(cand(), {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}}).verdict;
  const b = cardOf(withSignals, {strategy: STRATEGIES.jingpu, market: null, settings: {}, meta: {}}).verdict;
  assert.equal(a, b, '加了情报不能改变结论');
});

test('差得远才"不做"：售价  对着  上限，超 50% 以上', () => {
  const card = cardOf(cand({priceUsd: 60, price: 60}), {
    strategy: STRATEGIES.jingpu,
    market: null,
    settings: {},
    meta: {},
  });
  assert.equal(card.verdict, '不做', '超出 50% 不是"差一点"，是方向不对');
  assert.ok(card.failedVeto.length > 0);
  assert.ok(/售价/.test(card.thesis), '一句话结论要说清是哪条线没过');
});

test('只差一点的品是"擦线"，不是"不做"（2026-12-01 改成排序优先）', () => {
  // .99 对着铺货  上限：超 40%，在 50% 以内 → 擦线，必须留在名次里
  const c = cand();
  const puhuo = strategyCards(report([c])).find((g) => g.id === 'puhuo');
  assert.equal(puhuo.cards[0].verdict, '擦线');
  assert.equal(puhuo.borderline, 1);
  assert.equal(puhuo.exhausted, false, '擦线的品不能算"这批没货"');
});

test('排序按得分：分数高的排前面，不做的一律排在后面', () => {
  const good = cand({id: 'GOOD', reviewCount: 10, priceUsd: 20, price: 20});
  const edge = cand({id: 'EDGE', reviewCount: 160, priceUsd: 20, price: 20});
  const bad = cand({id: 'BAD', reviewCount: 20, priceUsd: 200, price: 200});
  const g = strategyCards({
    candidates: [bad, good, edge],
    markets: [],
    meta: {platform: 'amazon', settings: {}, gapThresholds: {main: 15}},
  }).find((x) => x.id === 'jingpu');
  const order = g.cards.map((x) => x.id);
  assert.equal(order[0], 'GOOD', '全过的排第一');
  assert.ok(order.indexOf('EDGE') < order.indexOf('BAD'), '擦线要排在"不做"前面');
  assert.equal(g.cards.at(-1).verdict, '不做');
});

// ── 同一批数据，四种结论可以不同 ──────────────────────────────────────────

test('同一个品：铺货判不进、精铺和精品判能做（证明四个策略真的分开算）', () => {
  const c = cand();
  const groups = strategyCards(report([c]));
  const by = Object.fromEntries(groups.map((g) => [g.id, g.cards[0].verdict]));
  // 2026-12-01 改成排序优先：$34.99 超铺货 $25 上限 40%，属于"差一点"，是擦线而不是出局
  assert.equal(by.puhuo, '擦线', '$34.99 超 $25 上限 40%：擦线，留在名次里');
  assert.equal(by.jingpu, '能做');
  assert.equal(by.jingpin, '能做');
});

test('过不了精品的品，仍可能过精铺（价格带不同）', () => {
  const c = cand({price: 20, priceUsd: 20, salesMonthly: 2000});
  const groups = strategyCards(report([c]));
  const by = Object.fromEntries(groups.map((g) => [g.id, g.cards[0].verdict]));
  // $20 低于精品 $30 下限 33%：同样在 50% 以内 → 擦线，不是出局
  assert.equal(by.jingpin, '擦线', '$20 低于 $30 下限 33%：擦线');
  assert.equal(by.jingpu, '能做');
});

// ── 四维组合 ──────────────────────────────────────────────────────────────

test('四维组合：轻小件 + 有报价 + 高价 → 现货改款 / 白牌 / FBA', () => {
  const p = planOf(cand(), {strategy: 'jingpu', platform: 'amazon'});
  assert.equal(p.supply.id, 'spot');
  assert.equal(p.brand.id, 'white', '评论 18 条不该建议建品牌');
  assert.equal(p.platform.id, 'fba');
  assert.equal(p.platform.axis, '履约方式');
  assert.equal(p.strategy, 'jingpu');
});

test('平台模式轴各平台不同：Temu 托管 / TikTok 内容 / Shopee 主体 / Walmart 履约', () => {
  const axes = {
    amazon: '履约方式',
    temu: '托管与发货模式',
    tiktok: '内容与渠道模式',
    shopee: '店铺主体',
    walmart: '履约与供应链模式',
  };
  for (const [platform, axis] of Object.entries(axes)) {
    const m = platformModeOf(cand(), {platform});
    assert.equal(m.axis, axis, `${platform} 的模式轴应该是「${axis}」`);
    assert.ok(m.name && m.why, `${platform} 要给出默认模式和理由`);
    assert.ok(m.alternatives.length >= 1, `${platform} 要把其他模式与进入条件列出来`);
    for (const a of m.alternatives) assert.ok(a.need && a.risk, `其他模式 ${a.name} 要写清需要什么、代价是什么`);
  }
});

test('未知平台不套亚马逊：直接说判不了', () => {
  const m = platformModeOf(cand(), {platform: 'mercadolibre'});
  assert.equal(m.axis, null);
  assert.match(m.why, /不许套亚马逊/);
});

test('Temu 毛利太低时明确警告核价会再压一层', () => {
  const m = platformModeOf(cand({econ: {marginPct: 22}}), {platform: 'temu'});
  assert.equal(m.id, 'full');
  assert.match(m.why, /核价/);
});

test('Walmart 重大件不默认能入 WFS', () => {
  const m = platformModeOf(cand({weightKg: 5}), {platform: 'walmart'});
  assert.equal(m.id, 'sfs');
});

test('Shopee 没有当地主体时只能跨境店，并给出核对项', () => {
  const m = platformModeOf(cand(), {platform: 'shopee'});
  assert.equal(m.id, 'crossBorder');
  assert.ok(m.verify.length >= 1);
});

test('四维组合：重大件不走平台仓', () => {
  const p = planOf(cand({weightKg: 5}), {strategy: 'jingpu', platform: 'amazon'});
  assert.equal(p.platform.id, 'fbm');
});

test('四维组合：没有报价时供应链不下结论，只说"判不了"并给核对项', () => {
  const c = cand({econ: null});
  const s = supplyModeOf(c, {strategy: 'jingpu'});
  assert.match(s.why, /判不了/);
  assert.ok(s.verify.length >= 1, '没有报价必须给核对项，不能默认按现货糊过去');
});

test('四维组合：没有重量时履约不下结论', () => {
  const f = fulfillmentModeOf(cand({weightKg: null}), {platform: 'amazon'});
  assert.match(f.why, /判不了/);
  assert.ok(f.verify.length >= 1);
});

test('四维组合：Temu 走平台托管，不按 FBA 算', () => {
  const f = fulfillmentModeOf(cand(), {platform: 'temu'});
  assert.equal(f.id, 'platform');
});

test('四维组合：品牌化策略必须建议自有品牌', () => {
  const b = brandModeOf(cand({reviewCount: 20}), {strategy: 'pinpai'});
  assert.equal(b.id, 'own');
  assert.ok(b.verify.length >= 1, '品牌化要核复购与品牌词，缺数据必须写出来');
});

// ── 渲染 ─────────────────────────────────────────────────────────────────

test('渲染出来的卡包含四段：数据支撑 / 建议组合 / 核对清单 / 什么时候撤', () => {
  const md = renderCards(strategyCards(report([cand()]))).join('\n');
  assert.match(md, /## 方案卡：选品策略 × 三个组合维度/);
  for (const name of ['铺货', '精铺', '精品', '品牌化']) assert.match(md, new RegExp(`### ${name}`), `缺 ${name} 段`);
  // 品牌化是生态位，不是并列的第四种运营模式（2026-12-01 联网校正）
  assert.match(md, /### 品牌化（生态位）/);
  assert.match(md, /不是互斥标签/, '必须写明三种模式是阶段衔接、不是互斥选项');
  assert.match(md, /\*\*建议组合\*\*/);
  assert.match(md, /供应链=\*\*/);
  assert.match(md, /\*\*数据支撑/);
  assert.match(md, /\*\*你去核这几条/);
  assert.match(md, /什么时候撤/);
});

test('判不进的品不进"能做"卡，只在卡在哪的表里', () => {
  const groups = strategyCards(report([cand()]));
  const puhuo = groups.find((g) => g.id === 'puhuo');
  assert.equal(puhuo.doable, 0, '没有"能做"的品');
  assert.equal(puhuo.borderline, 1, '但有 1 个"擦线"的品，不能扔掉');
  const md = renderCards(groups).join('\n');
  assert.match(md, /擦线/, '擦线的品要出现在卡上，不能只留一句"没有能做"');
  assert.match(md, /差在哪/, '擦线卡要把差多少摆出来');
});

test('没有候选行时不渲染方案卡（空表没有信息量）', () => {
  assert.equal(renderCards([]).join('\n').trim(), '');
  const onlyTitle = renderCards(strategyCards(report([])));
  assert.deepEqual(onlyTitle.slice(0, 1), ['## 方案卡：选品策略 × 三个组合维度']);
});
