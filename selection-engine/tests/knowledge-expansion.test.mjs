// knowledge-expansion.test.mjs — 2026-11-27 补的六份知识文件的离线测试
// （库存健康 / 头程选择 / 专利风险 / 定价促销 / 非美国站合规 / 平台红线）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGING_TIERS,
  agingTier,
  diagnoseOverstock,
  inventoryAudit,
  liquidationPlan,
} from '../knowledge/inventory-health.mjs';
import {
  chargeableWeight,
  chooseMode,
  cartonCheck,
  logisticsAudit,
  TRANSPORT_MODES,
} from '../knowledge/logistics-choice.mjs';
import {assessPatentRisk, patentAudit, renderPatentNotes} from '../knowledge/patent-risk.mjs';
import {priceDecision, pricingAudit, promoCheck} from '../knowledge/pricing-promo.mjs';
import {
  NON_US_RULES,
  VERIFIED_REGIONS,
  nonUsAudit,
  nonUsChecks,
  renderNonUsNotes,
} from '../knowledge/certification-non-us.mjs';
import {
  MARKETPLACE_REDLINES,
  penaltyAudit,
  penaltyReadiness,
  redlineCoverage,
} from '../knowledge/marketplace-penalties.mjs';
import {checkKnowledgeFreshness, pickReviewTargets} from '../knowledge/freshness.mjs';

test('六份新知识文件自检全绿', () => {
  for (const [name, audit] of [
    ['库存健康', inventoryAudit()],
    ['头程选择', logisticsAudit()],
    ['专利风险', patentAudit()],
    ['定价与促销', pricingAudit()],
    ['非美国站合规', nonUsAudit()],
    ['平台红线', penaltyAudit()],
  ]) {
    assert.ok(audit.ok, `${name}：${audit.problems.join('；')}`);
    assert.equal(audit.asOf, '2026-11-27');
  }
});

// ---------------------------------------------------------------- 库存健康

test('库龄分档：边界值落在哪一档', () => {
  assert.equal(agingTier(90).key, 'fresh');
  assert.equal(agingTier(91).key, 'slow');
  assert.equal(agingTier(180).key, 'slow');
  assert.equal(agingTier(181).key, 'stale');
  assert.equal(agingTier(270).key, 'stale');
  assert.equal(agingTier(271).key, 'dead');
  assert.equal(agingTier(9999).key, 'dead');
  // 没给天数就返回 null，不猜一个档
  assert.equal(agingTier(null), null);
  assert.equal(agingTier(-1), null);
});

test('库存档位不带金额：费率年年调，写死就是错', () => {
  for (const t of AGING_TIERS) assert.equal(/[$]|元/.test(t.reading), false, `${t.key} 里出现了金额`);
});

test('滞销归因：能救的与救不了的分开列，一项信号都没有就写待核', () => {
  const r = diagnoseOverstock({daysOnHand: 200, sellThroughPct: 10, returnRatePct: 15, seasonEnded: true});
  assert.equal(r.tier.key, 'stale');
  assert.ok(r.hits.some((h) => h.id === 'traffic'));
  assert.ok(r.hits.some((h) => h.id === 'quality'));
  assert.ok(r.hits.some((h) => h.id === 'season'));
  assert.ok(r.fixable.every((h) => h.fixable === true));
  assert.ok(r.notFixable.every((h) => h.fixable === false));

  const empty = diagnoseOverstock({});
  assert.equal(empty.hits.length, 0);
  assert.match(empty.note, /待核/);
});

test('清货方案：没有归因结果就不给方案', () => {
  assert.equal(liquidationPlan({}).ok, false);
  const plan = liquidationPlan({
    diagnosis: diagnoseOverstock({daysOnHand: 120, sellThroughPct: 8}),
    canStillSell: true,
  });
  assert.equal(plan.ok, true);
  assert.ok(plan.steps.length >= 2);
  assert.match(plan.note, /不是"能清掉多少"的预测/);
});

// ---------------------------------------------------------------- 头程

test('抛重：体积重超过实重就按体积计费，并提示压包装', () => {
  // 50×40×40 cm = 80000 cm³ ÷ 6000 ≈ 13.33kg；实重 8kg → 按体积 13.33
  const byVolume = chargeableWeight({lengthCm: 50, widthCm: 40, heightCm: 40, actualWeightKg: 8});
  assert.equal(byVolume.ok, true);
  assert.equal(byVolume.billedByVolume, true);
  assert.equal(byVolume.chargeableKg, 13.33);
  assert.match(byVolume.note, /轻抛货/);

  const byActual = chargeableWeight({lengthCm: 20, widthCm: 15, heightCm: 10, actualWeightKg: 8});
  assert.equal(byActual.billedByVolume, false);
  assert.equal(byActual.chargeableKg, 8);

  assert.equal(chargeableWeight({lengthCm: 0, widthCm: 10, heightCm: 10, actualWeightKg: 1}).ok, false);
});

test('选运输方式：按"离上架还有几天"倒推，赶不上就说赶不上', () => {
  const plenty = chooseMode({daysUntilOnShelf: 90});
  assert.equal(plenty.ok, true);
  assert.ok(plenty.options.length >= 2);
  // 排序：慢的在前，给"最省钱的选项"
  assert.equal(plenty.options[0].id, 'sea-slow');

  // 30 天扣掉 10 天缓冲只剩 20 天：海运慢船/快船都赶不上，只剩空派/空运
  const tight = chooseMode({daysUntilOnShelf: 30});
  assert.equal(tight.ok, true);
  assert.ok(tight.options.every((o) => o.transitDays[1] <= 20));

  const impossible = chooseMode({daysUntilOnShelf: 12});
  assert.equal(impossible.ok, false);
  assert.match(impossible.note, /赶不上/);

  assert.equal(chooseMode({}).ok, false);
});

test('装箱体检：混箱/单箱重量/整票量/原产地标识都能报出来', () => {
  const bad = cartonCheck({
    skuCount: 8,
    cartonCount: 5,
    sameSkuPerCarton: false,
    kgPerCarton: 25,
    totalKg: 40,
    hasOriginMark: false,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.warnings.length >= 4);
  assert.ok(bad.warnings.some((w) => /Made in China/.test(w)));
  assert.ok(
    cartonCheck({
      sameSkuPerCarton: true,
      kgPerCarton: 12,
      totalKg: 100,
      hasOriginMark: true,
      skuCount: 1,
      cartonCount: 8,
    }).ok,
  );
});

test('运输方式都写了风险：只说好不说坏，选型会跑偏', () => {
  for (const m of TRANSPORT_MODES) assert.ok(m.risk, `${m.id} 没写风险`);
});

// ---------------------------------------------------------------- 专利

test('专利风险：没查过不许写成"无风险"', () => {
  const un = assessPatentRisk({searchDone: false});
  assert.equal(un.key, 'unsearched');
  assert.equal(un.ok, false);
  assert.match(un.note, /没查专利就不给"通过"/);
});

test('专利风险：有有效命中不给通过，且明说程序不下法律结论', () => {
  const risk = assessPatentRisk({searchDone: true, hits: 5, activeHits: 2, expiredHits: 3});
  assert.equal(risk.key, 'risk');
  assert.equal(risk.ok, false);
  assert.match(risk.note, /律师/);

  const watch = assessPatentRisk({searchDone: true, hits: 3, activeHits: 0, expiredHits: 3});
  assert.equal(watch.key, 'watch');
  assert.equal(watch.ok, true);

  const clear = assessPatentRisk({searchDone: true, hits: 0});
  assert.equal(clear.key, 'clear');
  assert.match(clear.note, /不等于没有专利/);
});

test('专利渲染：必须带"不给法律结论"的口径行', () => {
  const lines = renderPatentNotes({searchDone: true, hits: []}).join('\n');
  assert.match(lines, /不给法律结论/);
});

// ---------------------------------------------------------------- 定价

// 这条防的是 Number(null) === 0：会让"没给毛利率"读成"毛利率 0%"
test('定价：没给毛利率要问，不许当成 0% 去劝人别做促销', () => {
  const r = priceDecision({marginPct: null, priceVsCategory: null});
  assert.ok(r.steps.some((s) => /先算清当前毛利率/.test(s)));
  assert.equal(
    r.steps.some((s) => /让利空间很薄/.test(s)),
    false,
    '没给毛利率时不许说"让利空间很薄"',
  );
  assert.equal(r.overpriced, false);
  assert.equal(r.underpriced, false);
});

test('定价：标价不能动时给的是不动标价的三条路', () => {
  const r = priceDecision({canCutPrice: false, marginPct: 30, priceVsCategory: 1.3});
  assert.match(r.steps.join(' '), /券|专享折扣/);
  assert.match(r.steps.join(' '), /都不动标价/);

  const cheap = priceDecision({canCutPrice: true, marginPct: 30, priceVsCategory: 0.7});
  assert.equal(cheap.underpriced, true);
  assert.match(cheap.steps.join(' '), /别再往下打/);
});

test('促销体检：折扣超过毛利率要直接说这一单是亏的', () => {
  const r = promoCheck({discountPct: 40, marginPct: 25});
  assert.ok(r.warnings.some((w) => /这一单是亏的/.test(w)));
  // 没给折扣或毛利时不许瞎判
  const empty = promoCheck({});
  assert.equal(
    empty.warnings.some((w) => /这一单是亏的/.test(w)),
    false,
  );
});

// ---------------------------------------------------------------- 非美国站合规

test('非美国站合规：四个地区都核到了硬线规则，不再挂出处字段', () => {
  assert.deepEqual([...VERIFIED_REGIONS].sort(), ['AU', 'EU', 'JP', 'UK']);
  const unverified = NON_US_RULES.filter((r) => r.confidence === 'unverified');
  assert.equal(unverified.length, 0, '不应该再有"只确认存在、细节未核"的条目');
  for (const r of NON_US_RULES) {
    assert.equal(r.source, undefined, `${r.id} 不该再挂 source 字段（出处已移除）`);
  }
});

test('非美国站合规：「关于市场的官方事实」不算合规硬线', () => {
  // uk-scope（UKCA 不覆盖皇家属地）和 uk-note（英国站后台不能填欧盟责任人）都是事实，不是"你要办的事"
  const c = nonUsChecks({sites: ['UK']});
  assert.ok(
    c.hard.every((h) => !['uk-scope', 'uk-note'].includes(h.id)),
    '事实条目不许混进 hard',
  );
  assert.ok(c.info.some((i) => i.id === 'uk-scope'));
  assert.ok(c.info.some((i) => i.id === 'uk-note'));
});

test('英国：CE 仍被承认——别以为脱欧就必须换 UKCA', () => {
  const uk = NON_US_RULES.find((r) => r.id === 'uk-ukca-ce');
  assert.equal(uk.confidence, 'official');
  assert.match(uk.what.join(' '), /继续承认 CE/);
  assert.match(uk.caveat, /别以为脱欧就必须换 UKCA/);
});

test('日本：菱形/圆形 PSE 取决于品目，并给了 116 / 341 的分项', () => {
  const jp = NON_US_RULES.find((r) => r.id === 'jp-pse');
  assert.match(jp.what.join(' '), /116/);
  assert.match(jp.what.join(' '), /341/);
  assert.match(jp.caveat, /菱形还是圆形取决于品目/);
});

test('澳洲：责任供应商必须是本地实体持 ABN，代理不能注册', () => {
  const au = NON_US_RULES.find((r) => r.id === 'au-rcm');
  assert.match(au.what.join(' '), /ABN/);
  assert.match(au.what.join(' '), /不能.*注册/);
});

test('非美国站合规渲染：硬线、事实、未建规则三种情况要分开说', () => {
  const lines = renderNonUsNotes({sites: ['DE', 'JP']}).join('\n');
  assert.match(lines, /GPSR/);
  assert.match(lines, /PSE/);
  assert.match(lines, /美国站在 certification-matrix/);
  // 没建规则的站点要提醒"别当成不需要合规"
  assert.match(renderNonUsNotes({sites: ['SG']}).join('\n'), /别当成"不需要合规"/);
});

// ---------------------------------------------------------------- 平台红线

test('平台红线：Temu 官方罚则未核实，不许拿卖家吐槽当条款', () => {
  const c = redlineCoverage('temu');
  assert.equal(c.confidence, 'unverified');
  assert.equal(c.ok, false);
  assert.match(c.note, /未核到|未核实/);
});

test('平台红线：Shopee 各站阈值分开写，不许合成一个数', () => {
  const shopee = MARKETPLACE_REDLINES.find((p) => p.platform === 'shopee');
  const lsr = shopee.metrics.find((m) => m.key === 'LSR');
  const sites = new Set(lsr.siteThresholds.map((t) => t.site));
  assert.ok(sites.has('MY') && sites.has('SG'));
  assert.equal(new Set(lsr.siteThresholds.map((t) => t.line)).size > 1, true, '各站阈值必须不同');
  // 最容易踩的坑写在哪都行（trap 或 measure），但必须有——"点了发货不等于发出去了"
  assert.match(`${lsr.measure}${lsr.trap}`, /扫描/);
});

test('平台红线评估：没给指标就不许当 0% 判（Number(null) 陷阱）', () => {
  const empty = penaltyReadiness({platform: 'shopee', site: 'SG'});
  assert.equal(
    empty.alerts.some((a) => /LSR \d/.test(a.msg)),
    false,
    '没给 LSR 不许编一个 LSR 出来',
  );

  const risky = penaltyReadiness({platform: 'shopee', site: 'SG', lsr: 12});
  assert.ok(risky.alerts.some((a) => a.level === 'high'));

  const tiktok = penaltyReadiness({platform: 'tiktok', ahr: 140});
  assert.ok(tiktok.alerts.some((a) => /150 分节点/.test(a.msg)));

  assert.ok(penaltyReadiness({platform: 'temu'}).alerts.some((a) => a.level === 'unknown'));
});

// ---------------------------------------------------------------- 复核轮转

// 这条盯的是修掉的那个活口子：定时任务的提示词里手写了"四个文件"，
// 知识层涨到 18 个之后 9 个文件永远不会被复核。现在由程序现算。
test('复核名单由程序现算：过期的优先，全部新鲜也要按"最接近过期"轮转', () => {
  const today = new Date('2026-11-27T00:00:00');
  const fresh = pickReviewTargets({today, limit: 2});
  const total = checkKnowledgeFreshness({today}).items.length;
  assert.equal(fresh.total, total, '程序要知道知识库一共有几个文件');
  assert.equal(fresh.mustReview.length, 0, '刚建完的文件全在保质期内');
  assert.equal(fresh.rotate.length, 2, '全部新鲜时也要轮转，否则轮转永远不启动');
  assert.match(fresh.message, new RegExp(`共 ${total} 个文件`));

  // 一年半以后：快变的那几个必然过期，必须排在最前面
  const later = pickReviewTargets({today: new Date('2028-05-01T00:00:00')});
  assert.ok(later.mustReview.length > 0, '一年半后必须有到点的文件');
  assert.ok(later.mustReview.every((it) => ['stale', 'due', 'unknown'].includes(it.status)));
  // 先 stale 再 due
  const firstStale = later.mustReview.findIndex((it) => it.status === 'stale');
  const firstDue = later.mustReview.findIndex((it) => it.status === 'due');
  if (firstStale > -1 && firstDue > -1) assert.ok(firstStale < firstDue, 'stale 要排在 due 前面');
  assert.match(later.message, /这轮先复核它们/);
});

test('复核名单覆盖全部知识文件：没有哪个文件永远轮不到', () => {
  const items = checkKnowledgeFreshness({today: new Date('2026-11-27T00:00:00')}).items;
  // 每个文件都登记了 recheck（要给复核者"要查什么"），否则轮到了也不知道干什么
  for (const it of items) assert.ok(it.recheck, `${it.file} 没写要查什么`);
  // 快变的文件保质期必须短：这类东西过期了不报错，只会让结论悄悄变错
  const byKey = Object.fromEntries(items.map((i) => [i.key, i.shelfLife]));
  assert.ok(byKey.penalties <= 90, '平台罚分改得最勤，保质期不能超过 90 天');
  assert.ok(byKey.planning <= 90, '入仓截止每年变，保质期不能超过 90 天');
  assert.ok(byKey.platformPolicies <= 90, '账户绩效线变得快');
  assert.ok(byKey.patent >= 365, '专利判断框架很稳，不必频繁复核');
});
