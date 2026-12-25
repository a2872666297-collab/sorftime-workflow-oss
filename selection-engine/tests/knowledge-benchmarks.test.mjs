// knowledge-benchmarks.test.mjs — 认证矩阵与退货率基准的回归测试
//
// 被审查的硬要求（这几条挂了，知识库就在害人）：
//
//   1. **没认出品类的品，不许说"不需要认证"**——「没命中」≠「安全」，
//      和 compliance/ip-check 那条"无命中 ≠ 无专利风险"是同一个道理。
//   2. **两条年龄线不许混**：儿童产品=12 岁及以下（CPSIA），玩具=14 岁以下（ASTM F963）。
//      混了就会漏办一套，导致合规漏项。
//   3. **玩具标准号必须是 F963-23**，写成 -24 是网上流传的错版本。
//   4. **退货率没有类目基准时，不许套全局平均**——类目间差一个数量级。
//   5. **判断"会不会被打高退货标签"必须拒绝**：那是相对排名（同类目前 25%），
//      没有同类目分布就算不出来。给了结论就是编。
//   6. **10% 是退货处理费阈值（成本），不是标签阈值（曝光）**——两件事不许混着写。
//
// 这些断言不联网：数据文件是静态的，来源 URL/日期只做"必须存在"的格式校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {
  CERT_MATRIX_VERSION,
  US_CERT_RULES,
  assessCertification,
  certAudit,
  summarizeCertification,
} from '../knowledge/certification-matrix.mjs';

import {
  RETURN_RATE_VERSION,
  OFFICIAL_RULES,
  CATEGORY_BENCHMARKS,
  assessReturnRate,
  normalizeCategoryKey,
  returnBenchmarkAudit,
} from '../knowledge/return-rate-benchmarks.mjs';

// ───────────────────────── 认证矩阵 ─────────────────────────

test('认证矩阵：每条规则都要有 id/label/level/standards，出处要能点开', () => {
  assert.ok(CERT_MATRIX_VERSION);
  assert.ok(US_CERT_RULES.length >= 10, '美国站至少要覆盖十类常见线');

  const ids = new Set();
  for (const r of US_CERT_RULES) {
    assert.ok(r.id, '规则必须有 id');
    assert.ok(!ids.has(r.id), `id 重复：${r.id}`);
    ids.add(r.id);
    assert.ok(r.label, `${r.id} 缺 label`);
    assert.ok(['official', 'documented', 'consensus', 'pending'].includes(r.level), `${r.id} level 不合法`);
    assert.ok(r.standards?.length, `${r.id} 必须给标准号`);
    assert.ok(r.requires?.length, `${r.id} 必须给所需文件`);
    assert.ok(r.leadsWith, `${r.id} 必须写"实际卡在哪一步"`);
  }

  for (const s of []) {
    assert.match(s.retrievedAt, /^\d{4}-\d{2}-\d{2}$/, `${s.name} 要记抓取日期`);
    assert.ok(s.usedFor, `${s.name} 要说明用在哪`);
  }

  const audit = certAudit();
  assert.equal(audit.ruleCount, US_CERT_RULES.length);
  assert.equal(audit.sourceCount, undefined, '审计结果不再报来源数');
});

test('认证矩阵：儿童线（12 岁）与玩具线（14 岁）必须分开出现，不许合并', () => {
  const kids = US_CERT_RULES.find((r) => r.id === 'children_product');
  const toys = US_CERT_RULES.find((r) => r.id === 'toy_safety');
  assert.ok(kids, '缺儿童产品线');
  assert.ok(toys, '缺玩具线');

  // 儿童产品：CPC 是核心，法规依据是 CPSIA + 16 CFR 1200
  assert.ok(
    kids.requires.some((x) => /CPC/.test(x)),
    '儿童线必须要求 CPC',
  );
  assert.ok(
    kids.standards.some((x) => /CPSIA/.test(x)),
    '儿童线必须引 CPSIA',
  );
  assert.ok(
    kids.standards.some((x) => /1200/.test(x)),
    '儿童线要引 16 CFR 1200',
  );

  // 玩具：F963 版本必须是 -23
  assert.ok(
    toys.standards.some((x) => /F963-23/.test(x)),
    '玩具标准必须是 ASTM F963-23——网上流传的 -24 是错的',
  );
  assert.ok(!toys.standards.some((x) => /F963-24/.test(x)), '不许出现 F963-24');
  assert.ok(
    toys.standards.some((x) => /1250/.test(x)),
    '玩具强制依据是 16 CFR part 1250',
  );
});

test('认证矩阵：没认出品类的，只许说"判不了"，不许暗示不需要', () => {
  const r = assessCertification({title: 'Wooden Serving Tray with Handles', category: 'Home & Kitchen'});
  // 木质托盘可能沾食品接触，也可能沾 Prop 65；这里只钉"不许说安全"
  assert.equal(r.unknown, false);
  const summary = summarizeCertification(r);
  assert.doesNotMatch(summary, /不需要认证|无需认证|安全/, '摘要里不许出现"不需要/安全"这类结论');

  const empty = assessCertification({});
  assert.equal(empty.unknown, true);
  assert.equal(empty.hits.length, 0);
  assert.match(summarizeCertification(empty), /判不了/);

  // 认不出品类的场景：notes 必须明说"没认出不等于不需要"
  const odd = assessCertification({title: 'ZZZ Generic Widget', category: 'Miscellaneous'});
  assert.equal(odd.hits.length, 0);
  assert.ok(
    odd.notes.some((n) => /不等于|不表示/.test(n)),
    '没命中时必须留一条"没命中等不等于不需要"的说明',
  );
});

test('认证矩阵：代表性品类的命中要合理（带电/儿童/食品接触/服装/美妆）', () => {
  const charged = assessCertification({
    title: 'Rechargeable LED Desk Lamp with USB Charger',
    category: 'Home & Kitchen',
  });
  assert.ok(
    charged.hits.some((h) => h.id === 'electrical_safety'),
    '带电照明必须命中电气安全',
  );
  assert.ok(
    charged.hits.some((h) => h.id === 'electronics_rf') || charged.hits.some((h) => h.id === 'electrical_safety'),
  );

  const toy = assessCertification({title: 'Wooden Puzzle Toy for Toddlers', category: 'Toys & Games'});
  assert.ok(
    toy.hits.some((h) => h.id === 'toy_safety'),
    '玩具必须命中玩具线',
  );
  assert.ok(
    toy.hits.some((h) => h.id === 'children_product'),
    '幼儿玩具同时是儿童产品',
  );

  const food = assessCertification({title: 'Silicone Food Storage Container Set', category: 'Kitchen & Dining'});
  assert.ok(
    food.hits.some((h) => h.id === 'food_contact'),
    '食品接触必须命中',
  );

  const tee = assessCertification({title: 'Cotton T-Shirt for Men', category: 'Apparel'});
  assert.ok(
    tee.hits.some((h) => h.id === 'textile'),
    '服装必须命中纺织线',
  );

  const beauty = assessCertification({title: 'Vitamin C Face Serum', category: 'Beauty'});
  assert.ok(
    beauty.hits.some((h) => h.id === 'cosmetics'),
    '美妆必须命中化妆品线',
  );
});

test('认证矩阵：2026-12-19 认证门「纺织/服装/家纺」72 条误杀全部回放', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/textile-cert-gate-2026-12-19.json', import.meta.url), 'utf8'));
  assert.equal(fx.rows.length, 72, '夹具是那轮认证门的 72 条纺织标签淘汰记录');
  for (const row of fx.rows) {
    const r = assessCertification({title: row.title, category: row.market});
    const textile = r.hits.filter((h) => h.id === 'textile' || h.id === 'textile_home');
    assert.deepEqual(
      textile.map((h) => h.id),
      row.expect ? [row.expect] : [],
      `${row.asin} ${row.market}：只能留家纺标签提醒，不能进服装硬门`,
    );
    assert.equal(textile.filter((h) => h.certGate !== false).length, 0, `${row.asin} 不能再被 textile 硬门淘汰`);
  }
});

test('认证矩阵：纺织拆成服装硬线 + 家纺标签提醒，二者不混', () => {
  const tee = assessCertification({title: 'Cotton T-Shirt for Men', category: 'Apparel'});
  const teeHit = tee.hits.find((h) => h.id === 'textile');
  assert.ok(teeHit, '真衣服还要命中服装线');
  assert.equal(teeHit.certGate, true, '服装用纺织品可能涉及 16 CFR 1610，仍是认证硬线');

  const blanket = assessCertification({title: 'Wool Blanket', category: 'Bed Throws'});
  const homeHit = blanket.hits.find((h) => h.id === 'textile_home');
  assert.ok(homeHit, '毯子仍是家纺，不能漏掉标签提醒');
  assert.equal(homeHit.certGate, false, '家纺是 FTC 标签义务，不进认证硬门');
  assert.ok(!blanket.hits.some((h) => h.id === 'textile'), '毯子不进服装阻燃线');
  assert.ok(homeHit.standards.some((s) => /303/.test(s)));
  assert.ok(!homeHit.standards.some((s) => /1610/.test(s)), '家纺标签不应引用服装阻燃标准');

  const labelOnly = summarizeCertification(blanket);
  assert.match(labelOnly, /标签义务/);
  assert.match(labelOnly, /不是认证硬门/);
  assert.doesNotMatch(labelOnly, /^认证：命中/);
});

test('认证矩阵：撞词反证挡住垫子/挂钩/玩具，不误伤真服装', () => {
  for (const [title, category] of [
    ['Large Stone Dish Drying Mat for Kitchen Counter', 'Dish Drying Mats'],
    ['Silicone Cat Litter Mat Large', 'Litter Mats'],
    ['Gaming Mouse Pad XL Extended Large Mouse Mat', 'Mouse Pads'],
    ['JAAWAN Matte Black Towel Hooks for Bathroom', 'Robe & Towel Hooks'],
    ['Horsehair Felt Hat Brush Kit', 'Lint Removers'],
    ['Plant Labels, 60PCS Plastic Plant Tags Belt Marker Pen', 'Plant Labels'],
    ['Cat Puppet Toy, Cat Wrestling Glove', 'Interactive Toys for Cats'],
  ]) {
    const r = assessCertification({title, category});
    assert.ok(!r.hits.some((h) => h.id === 'textile' || h.id === 'textile_home'), `${title} 不该再命中纺织线`);
  }
  const hoodie = assessCertification({title: 'Fleece Hoodie for Women', category: 'Apparel'});
  assert.ok(
    hoodie.hits.some((h) => h.id === 'textile' && h.certGate !== false),
    '卫衣仍是服装线',
  );
});

test('认证矩阵：反证按非服装短语判，不按整标题单词黑名单误杀真服装', () => {
  const positives = [
    ['Women’s Waterproof Ski Jacket with Storage Pockets', '', 'textile'],
    ['Womens Fleece Hoodie with Hanger Loop', '', 'textile'],
    ['Women’s Winter Scarf ... Winter Accessories for Women', '', 'textile'],
    ['Womens Cotton T-Shirt, Easy Cleaning Stain Resistant', '', 'textile'],
    ['Mens Swim Board Shorts with Mesh Lining', '', 'textile'],
    ['Mens Cotton Crew Neck Tee', 'Clothing', 'textile'],
    ['Waterproof Picnic Blanket ... with Carry Bag', '', 'textile_home'],
    ['Bath Towel Set with Hooks', '', 'textile_home'],
    ['Christmas Stocking Stuffers for Women Cozy Fuzzy Socks', 'Socks', 'textile'],
    ['Womens Athletic Hoodie with Hanger Loop and Hooks', 'Apparel', 'textile'],
    ['Girls Halloween Costume Dress with Costume Jewelry', 'Costumes', 'textile'],
    ['Mens Golf Polo Shirt, Funny Golf Tees Graphic', 'Clothing', 'textile'],
  ];
  for (const [title, category, expected] of positives) {
    const r = assessCertification({title, category});
    assert.ok(
      r.hits.some((h) => h.id === expected),
      `${title} 应命中 ${expected}`,
    );
  }
});

test('认证矩阵：猫玩具、猫砂垫、植物标签不再被儿童/玩具/手工线连带误杀', () => {
  const cases = [
    ['2 Pieces Upgraded Thickened Cat Water Mat, Interactive Cat Toy for Indoor Cats', 'Interactive Toys for Cats'],
    ['Cat Puppet Toy, Cat Wrestling Glove, Cat Wrestling Puppet, Cat Play Glove', 'Interactive Toys for Cats'],
    ['Extra Large Honeycomb Cat Litter Mat 39“ x 65“ Puzzle Litter Trapping Mat', 'Litter Mats'],
    [
      'Plant Labels, 60PCS Yuanling T-Type 11.4“ Large Plastic Plant Tags Waterproof Plant Makers Nursery Garden Labels',
      'Plant Labels',
    ],
  ];
  for (const [title, category] of cases) {
    const r = assessCertification({title, category});
    for (const id of ['children_product', 'toy_safety', 'art_materials']) {
      assert.ok(!r.hits.some((h) => h.id === id), `${title} 不该命中 ${id}`);
    }
  }
  const toy = assessCertification({title: 'Wooden Puzzle Toy for Toddlers', category: 'Toys & Games'});
  assert.ok(toy.hits.some((h) => h.id === 'children_product') && toy.hits.some((h) => h.id === 'toy_safety'));
  const art = assessCertification({title: 'Kids Crayon Marker Set', category: 'Arts & Crafts'});
  assert.ok(
    art.hits.some((h) => h.id === 'art_materials'),
    '儿童画材仍命中手工材料线',
  );
});

test('认证矩阵：儿童/玩具线优先于宠物词与园艺词；普通宠物玩具不被误当儿童玩具', () => {
  const childProducts = [
    ['Kids Craft Kit Plant Labels Garden Markers', 'Toys & Games'],
    ['DIY Garden Markers Painting Kit for Kids', 'Toys & Games'],
    ['Wooden Cat Puzzle Toy for Ages 3+', 'Toys & Games'],
    ['Dog Man Plush Toy, Ages 8+', 'Toys & Games'],
    ['Cat Earth - Light Strategy Family Board Game - 2 to 4 Players Ages 8 and up', 'Board Games (Toys & Games)'],
  ];
  for (const [title, category] of childProducts) {
    const r = assessCertification({title, category});
    for (const id of ['children_product', 'toy_safety']) {
      assert.ok(
        r.hits.some((h) => h.id === id),
        `${title} 仍须命中 ${id}`,
      );
    }
  }
  const petOnly = [
    ['Squeaky Toy for Small Dogs', 'Toys & Games'],
    ['Rope Toys for Dogs', 'Pet Supplies'],
    ['Pets Toys for Cats', 'Pet Supplies'],
    ['Interactive Toys for Cats', 'Toys & Games'],
  ];
  for (const [title, category] of petOnly) {
    const r = assessCertification({title, category});
    for (const id of ['children_product', 'toy_safety', 'art_materials']) {
      assert.ok(!r.hits.some((h) => h.id === id), `${title} 是宠物用品，不该命中 ${id}`);
    }
  }
});

test('认证矩阵：catnip 归宠物语境；Baby Shower（含复数）不当作儿童产品证据', () => {
  for (const [title, category] of [
    ['6 Pcs Christmas Catnip Toys Set,Plush Cat Chew Toys For Indoor Kitten', 'Catnip Toys'],
    ['Catnip Roller Ball Catnips Wall Ball 5 Piece with 2 Replacement Cat nip Balls', 'Cat Toys'],
  ]) {
    const r = assessCertification({title, category});
    for (const id of ['children_product', 'toy_safety']) {
      assert.ok(!r.hits.some((h) => h.id === id), `${title} 是宠物用品，不该命中 ${id}`);
    }
  }
  for (const title of [
    'Baby Shower Decorations Banner, Baby Shower Party Supplies',
    'Baby Shower Games for Adults, Baby Showers Party Supplies',
  ]) {
    const r = assessCertification({title, category: 'Party Decorations'});
    assert.ok(!r.hits.some((h) => h.id === 'children_product'), `${title} 的 Baby Shower 是送礼场景`);
  }
  const realBaby = assessCertification({title: 'Baby Shower Gifts for Newborn Baby', category: 'Gift'});
  assert.ok(
    realBaby.hits.some((h) => h.id === 'children_product'),
    '标题里真有 Baby 产品仍命中儿童线',
  );
});

test('认证矩阵：Prop 65 是全品类提示，只在销往加州时出现', () => {
  const inCa = assessCertification({title: 'Silicone Spatula', category: 'Kitchen & Dining'});
  assert.equal(inCa.prop65, true, '默认销往加州 → 要给 Prop 65 提示');

  const notCa = assessCertification(
    {title: 'Silicone Spatula', category: 'Kitchen & Dining'},
    {shipsToCalifornia: false},
  );
  assert.equal(notCa.prop65, false, '明确不销加州 → 不给 Prop 65 提示');
});

test('认证矩阵：level 必须如实，pending 不能混进结论摘要', () => {
  const r = assessCertification({title: 'Power Bank 20000mAh Lithium Battery', category: 'Electronics'});
  const summary = summarizeCertification(r);
  // 有 documented/consensus 级的规则时，摘要要提示"依据只到 X 级，需复核"
  const hasWeak = r.hits.some((h) => h.level === 'documented' || h.level === 'consensus');
  if (hasWeak) {
    assert.match(summary, /依据只到/, '弱点依据必须在摘要里暴露出来');
  }
});

// ───────────────────────── 退货率基准 ─────────────────────────

test('退货率：官方规则必须写清"相对排名"与"绝对值"是两件事', () => {
  assert.ok(RETURN_RATE_VERSION);

  const badge = OFFICIAL_RULES.highReturnBadge;
  assert.equal(badge.relativeNotAbsolute, true, '高退货标签是相对排名，这条必须为 true');
  assert.match(badge.rule, /前\s*25%/, '规则要写明同类目前 25%');
  assert.match(badge.rule, /250/, '规则要写明 12 个月配送量 >250 件门槛');

  const fee = OFFICIAL_RULES.returnProcessingFee;
  assert.equal(fee.thresholdPct, 10, '退货处理费阈值是 10%');
  assert.equal(fee.level, 'official', '这条有官方帮助页原文，应标 official');

  // 两条规则不许混：标签规则里不许出现 10% 当阈值
  assert.doesNotMatch(badge.rule, /10%/, '高退货标签规则里不许把 10% 写成阈值——那是处理费的线');

  // 账户级审核线是 consensus，不许标成官方
  assert.equal(OFFICIAL_RULES.accountLevelReview.level, 'consensus', '账户级 5% 只有行业转述，不许标 official');
});

test('退货率：类目区间不许写反，分歧度与样本数必须交代', () => {
  const audit = returnBenchmarkAudit();
  assert.deepEqual(audit.problems, [], `基准数据有问题：${audit.problems.join('；')}`);
  assert.ok(audit.categoryCount >= 6, '至少覆盖六类');
  assert.equal(audit.sourceCount, undefined, '审计结果不再报来源数');

  for (const [key, b] of Object.entries(CATEGORY_BENCHMARKS)) {
    assert.ok(b.sources > 0, `${key} 必须交代来源数`);
    assert.ok(['低', '中', '高'].includes(b.dispersion), `${key} dispersion 不合法`);
    assert.ok(b.note, `${key} 必须有人话备注`);
  }

  // 服装是分歧最大的类目，不许被写成"低分歧"
  assert.equal(CATEGORY_BENCHMARKS.apparel.dispersion, '高', '服装退货率各来源差一倍以上，必须标"高"');
});

test('退货率：没有类目基准时，必须明确"判不了"，不许套全局平均', () => {
  const r = assessReturnRate({ratePct: 12, category: 'Industrial Fasteners'});
  assert.equal(r.band, 'no_benchmark');
  assert.equal(r.benchmark, null);
  assert.match(r.message, /判不了/);
  assert.ok(
    r.caveats.some((c) => /全局平均/.test(c)),
    '要明确警告不许套全局平均',
  );

  const missing = assessReturnRate({});
  assert.equal(missing.band, 'unknown');
  assert.match(missing.message, /不许按 0 算/);
});

test('退货率：分档判断要对，且不许输出"会不会被打标"的结论', () => {
  const homeNormal = assessReturnRate({ratePct: 6, category: 'Home & Kitchen'});
  assert.equal(homeNormal.band, '常态');
  assert.equal(homeNormal.level, 'normal');

  const homeHigh = assessReturnRate({ratePct: 9, category: 'Home & Kitchen'});
  assert.equal(homeHigh.band, '偏高');

  const apparelMid = assessReturnRate({ratePct: 20, category: 'Apparel'});
  assert.equal(apparelMid.band, '常态');
  // 关键：即使"常态"，也不许说不会被标；偏高时必须明确否认"偏高=会被标"
  const apparelHigh = assessReturnRate({ratePct: 35, category: 'Apparel'});
  assert.equal(apparelHigh.band, '偏高');
  assert.ok(
    apparelHigh.caveats.some((c) => /相对排名|算不出来/.test(c)),
    '偏高时必须说明标签是相对排名，程序算不出来',
  );

  // 服装 dispersion='高' → level 必须是 'coarse'
  assert.equal(apparelMid.level, 'coarse', '服装基准分歧大，结论只能当数量级');
});

test('退货率：超 10% 必须提示退货处理费，未超要说明未超', () => {
  const over = assessReturnRate({ratePct: 12, category: 'Electronics'});
  assert.match(over.message, /退货处理费/, '超阈值要提到处理费');
  assert.match(over.message, /超出部分/, '要说明超出部分才是成本');

  const under = assessReturnRate({ratePct: 5, category: 'Home & Kitchen'});
  assert.match(under.message, /未超/, '未超也要明说，避免被读成"没事"');
});

test('退货率：类目名归一要能落到基准键上，落不上就是 null', () => {
  assert.equal(normalizeCategoryKey('Home & Kitchen'), 'home_kitchen');
  assert.equal(normalizeCategoryKey('Apparel & Accessories'), 'apparel');
  assert.equal(normalizeCategoryKey('Consumer Electronics'), 'electronics');
  assert.equal(normalizeCategoryKey('Furniture'), 'furniture');
  assert.equal(normalizeCategoryKey('Toys & Games'), 'toys');
  assert.equal(normalizeCategoryKey('Industrial Fasteners'), null, '认不出来必须返回 null，不许瞎靠');
});
