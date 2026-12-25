// platform-policies.mjs — 平台红线：账号绩效、类目审核、被跟卖（2026-11-27 建）
//
// 为什么这个文件：
//   前面几块知识回答"这个品值不值得做"，这一块回答"**做之前会不会先被平台拦住**"。
//   卖家最容易忽略的顺序错误是：先花钱备货，才发现类目要审核、账号绩效有历史问题。
//   这类风险不在选品数据里，也不在成本表里，但它是**一票否决级**的——所以必须单独成篇。
//
// ⚠️ 三条纪律：
//   1. **只覆盖亚马逊美国站。** TikTok/Shopee/Temu 的封店与资金扣留是另一套逻辑，
//      语料里有大量真实吐槽（54 条命中），但官方条款我们没核全，宁可不写，不许拿亚马逊的套过去。
//   2. **政策会变。** 每条都标依据级别；具体阈值以平台当天的页面为准。
//   3. **不参与选品排序。** 这里只产出"上架前的检查项"，不改任何品级判定。
//
// 来源级别：
//   'official'   = 亚马逊官方帮助页/官方 PDF 原文
//   'documented' = 多源独立一致（官方论坛回复、服务商、行业媒体）
//   'consensus'  = 行业普遍做法，缺官方确认

export const POLICY_VERSION = '2026-12-01.1';
/**
 * 上次核对来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。
 *
 * 2026-12-01 复核：ODR 1% / LSR 4% / 售前取消 2.5% 三条全站线**无变化**；
 * 补上自配送（FBM）专属的两条交付线——OTDR ≥ 90%、VTR > 95%，其中 OTDR 在 2026-02-28
 * 改了执法方式（先停影响最大的 listing，而不是一次停全部自配送 listing）。
 * 类目审核名单与受限品牌**未获取官方页原文变更**，维持原样，不许凭二手清单瞎加。
 */
export const POLICY_AS_OF = '2026-12-01';

/** 账号绩效三条全站硬线（任何账号都看）：超了不是"表现不好"，是可能被停用。 */
export const ACCOUNT_METRICS = Object.freeze([
  {
    id: 'odr',
    label: '订单缺陷率（ODR）',
    thresholdPct: 1,
    official: '必须低于 1%',
    practical: '实际要压到 0.5% 以下；月单量 <200 的账号建议 0.3% 以下，因为一单缺陷就能把百分比顶过线',
    whatCounts: 'A-to-z 索赔 + 信用卡拒付 + 一星/二星差评，三者合计算比例',
    level: 'official',
    basis: '平台账号绩效规则：ODR 高于 1% 可能导致账号停用',
  },
  {
    id: 'lsr',
    label: '迟发率（LSR）',
    thresholdPct: 4,
    official: '必须低于 4%',
    practical: '按"确认发货时间超过承诺时效"的订单占比算；预售/长交期品最容易踩',
    whatCounts: '超过承诺发货时间才确认发货的订单',
    level: 'documented',
    basis: '多来源一致（官方论坛回复 + 服务商文档）；未拿到帮助页原文逐字核对',
  },
  {
    id: 'pre_fulfillment_cancel',
    label: '售前取消率',
    thresholdPct: 2.5,
    official: '必须低于 2.5%',
    practical: '断货、定价错误、审核卡住都会推高它——这三个原因里有两个是可以在上架前避免的',
    whatCounts: '买家下单后、发货前由卖家取消的订单',
    level: 'documented',
    basis: '多来源一致；未拿到帮助页原文逐字核对',
  },
  {
    // 2026-12-01 补：原来只写三条全站线，把自配送最容易被停用的一条漏了
    id: 'otdr',
    label: '准时送达率（OTDR）',
    thresholdPct: 90,
    direction: 'min',
    appliesTo: 'FBM',
    official: '自配送：必须不低于 90%',
    practical:
      '按"签收日晚于承诺送达日"的订单占比算，承运商迟到也算在你头上——用 Buy Shipping 才能把责任推回给亚马逊；' +
      '2026-02-28 起不达标先停影响最大的那几个 listing，不再一次停全部自配送 listing，但"显著低于 90%"或反复犯仍可能全停',
    whatCounts: '承诺送达日之后才送达的自配送订单',
    level: 'documented',
    basis:
      '现有 90% 要求自 2024-09 起固定；执法方式见 Amazon 卖家论坛公告' +
      '《Update to OTDR listing deactivation process as of February 28, 2026》（2026-02-11 发布）',
  },
  {
    id: 'vtr',
    label: '有效追踪率（VTR）',
    thresholdPct: 95,
    direction: 'min',
    appliesTo: 'FBM',
    official: '自配送：必须高于 95%',
    practical: '发货就得带能查的追踪号；2025-01 起追踪覆盖范围扩到全部承运商，自己贴面单还不上传追踪的直接算不达标',
    whatCounts: '带有效追踪号、且承运商有首扫记录的自配送订单占比',
    level: 'documented',
    basis: 'Amazon 卖家博客《Account Health: How to Protect and Grow your Business》（2025-08）写明 VTR > 95%',
  },
]);

/**
 * 常见需要审核（gating）的类目。
 * ⚠️ 名单会变，且同一类目下还有品牌级、ASIN 级审核——这里只说"大概率会碰到"。
 */
export const GATING_CATEGORIES = Object.freeze([
  {
    name: '食品 / 杂货（Grocery & Gourmet Food）',
    needs: '批发或厂家发票、成分与保质期信息',
    note: '非食品子类有时能自动放开',
    level: 'documented',
  },
  {
    name: '美妆 / 个护（Beauty & Personal Care）',
    needs: '发票；功效类（防晒、祛痘）可能按 OTC 药审',
    note: '基础美妆子类对健康账号常自动解锁',
    level: 'documented',
  },
  {
    name: '外用药品 / 局部用药（Topicals）',
    needs: '更严的资质与成分证明',
    note: '这一档基本没有"自动放开"',
    level: 'documented',
  },
  {
    name: '玩具与游戏（Toys & Games）',
    needs: '发票；旺季（Q4）审核明显收紧',
    note: '非 Q4 常可自动审核通过',
    level: 'documented',
  },
  {
    name: '服装鞋包（部分子类）',
    needs: '发票；部分子类需 3–6 个月账号历史后自动放开',
    note: '子类差异大',
    level: 'documented',
  },
  {name: '珠宝 / 手表', needs: '发票 + 可能的品牌授权', note: '高仿风险类目，审核偏严', level: 'consensus'},
  {
    name: '大牌商品（任一品牌）',
    needs: '品牌授权书 + 进货发票（通常要求 180 天内）',
    note: '受限品牌名单随时变，Adidas/Disney/LEGO/Marvel 这类常年受限',
    level: 'documented',
  },
]);

/** 审核的三个粒度：申请前必须知道你要过的是哪一层。 */
export const GATING_LEVELS = Object.freeze([
  {id: 'category', label: '类目级', what: '一次覆盖该节点下很多 ASIN', how: '上传发票/资质'},
  {id: 'brand', label: '品牌级', what: '覆盖一个品牌，可能横跨多个 ASIN', how: '授权书 + 发票'},
  {id: 'asin', label: 'ASIN 级', what: '只针对单个 listing，要逐个过', how: '按提示逐个申请'},
]);

/**
 * 被跟卖时的处置顺序。**不承诺结果**——平台流程会变，这里只给顺序。
 */
export const HIJACK_PLAYBOOK = Object.freeze([
  {
    step: 1,
    action: '先确认是不是真跟卖：查 Buy Box 归属、FBA 报价是否来自你的货、有没有新卖家挂同 ASIN',
    why: '有时只是别的卖家挂了同款不同 ASIN，不是跟卖，处理方式完全不同',
    level: 'consensus',
  },
  {
    step: 2,
    action: '有品牌备案的走 Brand Registry 举报；没有的，先补品牌备案',
    why: '品牌备案是被跟卖后最有效的通道，没有它只能走普通举报，成功率低得多',
    level: 'documented',
  },
  {
    step: 3,
    action: 'Test Buy：买一件对方货，比对实物与你的差异（材质、包装、序列号）',
    why: '平台判定需要证据；纯投诉"他是假的"通常不处理',
    level: 'consensus',
  },
  {
    step: 4,
    action: '考虑 Transparency（透明计划）或品牌防伪码，把 ASIN 焊死',
    why: '这是事前防御，对已经在售的 ASIN 见效慢，但能挡住后来的',
    level: 'consensus',
  },
  {
    step: 5,
    action: '长期：把品牌注册、专利、包装差异化三件事做在前面',
    why: '跟卖本质是"你的链接没有不可替代性"。产品层面的差异化比事后举报值钱',
    level: 'consensus',
  },
]);

/**
 * 给一个类目/品牌，列出上架前要过的平台关卡。
 *
 * 纪律：**这里不出"能不能过"的结论**——过不过取决于你的资质与账号历史，只有你能提供。
 *
 * @param {object} p
 * @param {string} [p.category]
 * @param {string} [p.brand]
 * @param {boolean} [p.hasBrandRegistry]
 * @returns {{checks: object[], note: string}}
 */
export function policyChecks({category = '', brand = '', hasBrandRegistry = false} = {}) {
  const cat = String(category).toLowerCase();
  const checks = [];

  // 类目审核
  // ⚠️ 2026-11-27 被测试抓到的坑：类目名是"中文（English）"格式，
  //    拿 split('（')[0] 只取到中文，而下面用的是英文正则 → 一个都匹配不上。
  //    必须整串参与匹配（中文保留也无妨，正则可断言到括号里的英文）。
  const gate = GATING_CATEGORIES.find((g) => {
    const key = g.name.toLowerCase();
    if (/food|grocery/.test(key) && /grocery|food|snack|beverage/.test(cat)) return true;
    if (/beauty/.test(key) && /beauty|cosmetic|personal care|skincare/.test(cat)) return true;
    if (/topical/.test(key) && /topical|sunscreen|acne/.test(cat)) return true;
    if (/toys/.test(key) && /toy|game/.test(cat)) return true;
    if (/服装/.test(key) && /apparel|clothing|shoe|fashion/.test(cat)) return true;
    if (/珠宝/.test(key) && /jewel|watch/.test(cat)) return true;
    if (/大牌/.test(key) && String(brand).trim()) return true;
    return false;
  });
  if (gate) {
    checks.push({
      id: 'category_gating',
      label: `类目审核：${gate.name}`,
      detail: `大概率要审核。要准备：${gate.needs}。${gate.note}`,
      level: gate.level,
    });
  }
  if (brand) {
    checks.push({
      id: 'brand_gating',
      label: `品牌审核：${brand}`,
      detail: '卖非自有品牌基本都要授权书 + 180 天内的进货发票；受限品牌名单随时会变，上架前查一次。',
      level: 'documented',
    });
  }

  // 账号绩效：不管什么类目都要看（三条全站线 + 自配送两条交付线）
  const fbmOnly = ACCOUNT_METRICS.filter((m) => m.appliesTo === 'FBM');
  checks.push({
    id: 'account_health',
    label: '账号绩效线',
    detail:
      ACCOUNT_METRICS.map((m) => `${m.label} ${m.official}`).join('；') +
      '。月单量小的账号要把 ODR 压得更低，因为一单缺陷就能顶过线。' +
      (fbmOnly.length
        ? `带"自配送"的 ${fbmOnly.length} 条只对 FBM 生效；纯 FBA 不看这 ${fbmOnly.length} 条，但退货与差评照样算你的。`
        : ''),
    level: 'official',
  });

  // 跟卖防御
  if (!hasBrandRegistry) {
    checks.push({
      id: 'hijack_defense',
      label: '跟卖防御：还没品牌备案',
      detail: '被跟卖时最有效的通道是 Brand Registry，没有它只能走普通举报。上新前先想清楚要不要现在备案。',
      level: 'documented',
    });
  }

  return {
    checks,
    note: '这是**上架前的平台关卡清单**，不是"能不能过"的结论——过不过取决于你的资质与账号历史。具体阈值以平台当天页面为准。',
  };
}

/** 审计入口：测试用它保证阈值与级别不乱写。 */
export function policyAudit() {
  const problems = [];
  for (const m of ACCOUNT_METRICS) {
    if (!(m.thresholdPct > 0 && m.thresholdPct < 100)) problems.push(`${m.id}: 阈值不合法`);
    if (!['official', 'documented', 'consensus'].includes(m.level)) problems.push(`${m.id}: level 不合法`);
    if (!m.basis) problems.push(`${m.id}: 缺依据`);
  }
  for (const g of GATING_CATEGORIES) {
    if (!g.name || !g.needs) problems.push(`${g.name ?? '?'}: 缺材料清单`);
  }
  return {
    version: POLICY_VERSION,
    asOf: POLICY_AS_OF,
    metricCount: ACCOUNT_METRICS.length,
    gatingCount: GATING_CATEGORIES.length,
    hijackSteps: HIJACK_PLAYBOOK.length,
    problems,
  };
}
