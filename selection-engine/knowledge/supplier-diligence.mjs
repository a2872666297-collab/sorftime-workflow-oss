// supplier-diligence.mjs — 货源判断：从"报价多少"到"这个供应商能不能用"（2026-11-27 建）
//
// 为什么这个文件：
//   程序早就能从 1688 图搜拿回一串报价、按阶梯价从低到高排。但卖家真正决定生死的那一步——
//   **这个供应商靠不靠谱、这批货会不会出事**——之前一个字都没有。
//   比价只能回答"哪家便宜"，回答不了"便宜那家会不会把你坑死"。
//
// 知识来源（全部来自 1593 条真实卖家语料，不是我们编的）：
//   货源主题命中 177 条（11.1%），是语料里**最大**的一块，也是本仓库之前最空的一块。
//
// ⚠️ 用这份知识的纪律：
//   1. **语料是个人经历，不是抽样调查。** 只能说"很多卖家这么讲"，绝不能说"80% 的供应商会怎样"。
//      每条都标了 evidence（命中的帖子数 / 最高赞），按证据强度用，别当统计结论。
//   2. 这些判断**不参与选品否决**——它们是"下单前的动作清单"，不是"这个品不能做"。
//   3. 跟 Sorftime 接口给的市场数字严格分开：这里全是行为建议，一个市场数字都没有。
//
// 来源级别：
//   'high'    = 多条独立语料 + 高赞印证，方向一致（可以直接当提醒）
//   'medium'  = 有语料支撑但样本少，或有条件成立（要带上适用条件）
//   'low'     = 单条经验，当线索，别当规矩

export const SUPPLIER_VERSION = '2026-11-27.1';
/** 上次核对这些外部来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。 */
export const SUPPLIER_AS_OF = '2026-11-27';

/**
 * 判断清单。按"什么时候做"分四段，因为卖家最容易犯的错是在错的时间做对的事。
 *
 * stage：
 *   'before_pick' 选供应商之前（定策略）
 *   'before_order' 下单之前（验人）
 *   'on_receive'  收货时（验货）
 *   'ongoing'     长期（养关系/做备份）
 */
export const SUPPLIER_CHECKS = Object.freeze([
  {
    id: 'never_trust_qc',
    stage: 'on_receive',
    title: '永远不要相信工厂的出货品质——老品新品都要抽',
    what: '每批抽检，别因为"合作久了"或"这是老品"就免检。量大的话全检。',
    why:
      '工厂的账算得很清楚：把不良品混进去一起发出去，工厂就没有不良品了。' +
      '这是他们降低成本最省事的办法，跟你关系好不好无关。',
    signals: ['工厂主动提出"帮你发货"或"帮你质检"', '说"老客户了不用这么麻烦"', '报告永远合格但退货率在涨'],
    evidence:
      '十年老卖家原话：「永远不能相信工厂的出货品质，无论是老品还是新品，每次要认真抽查，不可松懈」；该卖家至今坚持全检，退货率低、产品线做多年不用换',
    level: 'high',
  },
  {
    id: 'factory_ships',
    stage: 'before_order',
    title: '让工厂代发货 = 把质检权交出去',
    what: '哪怕麻烦，也别让工厂直接发 FBA/海外仓。货必须过你（或你信任的第三方）的手。',
    why: '工厂代发时你没有抽检机会，不良品直接到买家手里，退货和差评算你的。',
    signals: ['"我们支持一件代发/直接入仓"', '报价里含"代发服务费"却不肯做发货前抽检'],
    evidence: '卖家经验：「工厂提出很多次帮我们发货，我们都不答应」——十年老卖家宁可自己扛质检也不让工厂代发',
    level: 'high',
  },
  {
    id: 'two_or_three_suppliers',
    stage: 'ongoing',
    title: '一个产品养 2–3 家供应商，别被一家拿捏',
    what: '主供应商之外，至少再谈一家备选。可以是不同品牌/不同店铺分开合作。',
    why: '单一供应商的风险不是"他涨价"，是"他出事你就断货"——断货掉排名，比涨价贵得多。',
    signals: ['只有一家能供货', '对方知道你没有替代方案', '开始拖交期或临时加价'],
    evidence:
      '卖家经验：「正常一个产品 2～3 家供应商是很有必要的」；同帖给出的手法是开新店铺用不同品牌与第二家合作，降低被第一家发现的风险',
    level: 'high',
  },
  {
    id: 'first_price_ceiling',
    stage: 'before_order',
    title: '起始价就是天花板——别指望"以后量大了再谈"',
    what: '第一批就要把价格谈到能接受的位置。谈不下来，说明这个搭配本身有问题。',
    why:
      '订单量确实决定话语权，但**第一步接受高价之后再谈价极难**——' +
      '对方已经把你的利润空间算进去了，链接推起来后你更不敢换供应商。',
    signals: ['"先做起来再说价"', '报价比同款明显高但解释是"我们质量好"（而质量没有证据）'],
    evidence: '卖家原话：「如果第一步就接受高价，后面链接推起来了，再去谈价难度也是很高」',
    level: 'high',
  },
  {
    id: 'avoid_bad_supplier',
    stage: 'before_pick',
    title: '有苗头的供应商直接避开，合同救不了',
    what: '沟通中已经让你不舒服（拖延、含糊、频繁改口）的，换一家，别想着靠合同约束。',
    why: '供应链问题不是合同问题。跨国追责成本远高于换供应商。',
    signals: ['报价反复变', '样品和大货描述不一致', '问细节不耐烦', '付款条件只肯接受对他单边有利的'],
    evidence: '卖家经验：「尽量避免有问题的供应商，无论是口头约定，合同限制，都无法从根本上解决供应链的问题」',
    level: 'high',
  },
  {
    id: 'match_sourcing_mode_to_category',
    stage: 'before_pick',
    title: '货源模式要跟类目阶段匹配，不是越"重"越好',
    what:
      '类目平缓期（不白热化、有利润、迭代慢、搅局者少）→ 先走包销 / 公模微改，跑通再想开私模；' +
      '类目已经白热化 → 别用开模去硬碰，先靠细分或成本活下来。',
    why: '开私模是"份额起来之后建壁垒"的动作，不是"一开始就靠它破局"的动作。顺序反了就是拿现金换库存。',
    signals: ['新手一上来就谈"独家开模"', '类目 Top10 全是品牌且都在打价格战'],
    evidence:
      '卖家经验：「如果类目本身并不白热化，有利润，产品更新迭代慢，搅局者少…可以先从包销以及微改观这个线路去尝试…等初代产品对标差不多，再考虑走开私模」',
    level: 'medium',
  },
  {
    id: 'avoid_small_moq_custom',
    stage: 'before_pick',
    title: '新手最耗人的坑：小起订量 + 轻定制',
    what: '起步阶段优先选"共性泛品类"，让落地流程简单成：选品 → 打样 → 下单 → 发货。',
    why:
      '小起订量 + 轻定制的组合，每一个品都要重新找厂、重新谈、重新打样，' +
      '做了大量无用功还不一定有结果——这是新人倦怠的主因，不是选品不行。',
    signals: ['每个候选品都要单独开模', '供应商说"这个量我们不做"', '一个品谈了三周还没定样'],
    evidence: '卖家经验：「起订量小、又要求做差异化轻定制，非常容易有做了很多无用功的倦怠感」',
    level: 'medium',
  },
  {
    id: 'small_volume_logistics',
    stage: 'before_order',
    title: '小批量阶段的物流现实：便宜只有普船卡派',
    what:
      '量少时别指望快递派的价格；外箱先凑合（离你近的纸箱厂/来货箱能用的先用），量起来再定做；' +
      '想省入库配置费可以混箱，但要满足"箱内产品一致 + 总量过五箱"这类条件。',
    why: '小批量没有议价权，强求低价只会换来更慢的时效或隐性收费。',
    signals: ['货代承诺"小批量也给你快递派的价格"', '混箱但每箱杂着好几个 SKU'],
    evidence: '卖家经验：「发货量不多的情况下这个基本上无解，要便宜只能走普船卡派，快递派有单箱要求」',
    level: 'medium',
  },
  {
    id: 'quality_is_a_moat',
    stage: 'ongoing',
    title: '质检做得住，链接才做得久',
    what: '把抽检当成长期成本，不是一次性动作。退货率下降的收益会滚很多年。',
    why: '十年老卖家的原话是「因为一直坚持全检，所以我们的产品线一做就能够做好多年，不会做了两三年就得换了」。',
    signals: ['靠换品维持增长（一年换三个主推）', '同一产品线反复因质量问题重开'],
    evidence: '资深卖家质检经验：长期坚持全检，产品线能做多年不用换',
    level: 'high',
  },
]);

const STAGE_LABELS = Object.freeze({
  before_pick: '选供应商之前（定策略）',
  before_order: '下单之前（验人）',
  on_receive: '收货时（验货）',
  ongoing: '长期（养关系、做备份）',
});

/**
 * 取判断清单。可以按阶段过滤。
 * @param {object} [opts]
 * @param {string} [opts.stage] 只取某一段
 * @returns {object[]}
 */
export function supplierChecklist({stage = null} = {}) {
  const all = SUPPLIER_CHECKS.map((x) => ({...x, stageLabel: STAGE_LABELS[x.stage] ?? x.stage}));
  return stage ? all.filter((x) => x.stage === stage) : all;
}

/**
 * 把清单压成报告里能直接贴的几行。
 * 纪律：每条必须带证据强度；'low' 的不许写成规矩。
 */
export function renderSupplierNotes(checks = SUPPLIER_CHECKS) {
  const lines = [];
  const byStage = new Map();
  for (const c of checks) {
    const label = STAGE_LABELS[c.stage] ?? c.stage;
    if (!byStage.has(label)) byStage.set(label, []);
    byStage.get(label).push(c);
  }
  for (const [stage, items] of byStage) {
    lines.push(`【${stage}】`);
    for (const c of items) {
      const conf = c.level === 'high' ? '多源印证' : c.level === 'medium' ? '有条件成立' : '单条线索';
      lines.push(`  · ${c.title}（${conf}）→ ${c.what}`);
      if (c.signals?.length) lines.push(`    危险信号：${c.signals.join(' / ')}`);
    }
  }
  return lines;
}

/**
 * 从 1688 比价结果里挑"需要额外警惕"的候选。
 * 注意：**这里不判"这家不行"**——只用价格结构提示"要问什么"。
 *
 * @param {object[]} offers 报价行（至少含 price；可选 minOrderQty / supplier / title）
 * @returns {object[]} 提示列表
 */
export function sourcingWarnings(offers = []) {
  const rows = Array.isArray(offers) ? offers.filter((x) => x && typeof x === 'object') : [];
  if (!rows.length) return [];
  const warnings = [];

  const prices = rows.map((x) => Number(x.price)).filter((p) => Number.isFinite(p) && p > 0);
  if (prices.length >= 3) {
    const sorted = [...prices].sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    // 报价差 5 倍以上：不是"有便宜可捡"，是"这里面不是同一种货"
    if (max / min >= 5) {
      warnings.push({
        id: 'price_spread',
        level: 'warn',
        message: `报价区间 ${min}–${max}，相差 ${Math.round(max / min)} 倍——这么大的价差通常不是"同一批货不同价"，而是不同规格/材质/工艺。拿样前先对齐规格，别按最低价算成本。`,
      });
    }
  }

  // 起订量过低：便宜但可能不做小单，或者用低 MOQ 钓询盘
  const lowMoq = rows.filter((x) => Number(x.minOrderQty) > 0 && Number(x.minOrderQty) <= 2);
  if (lowMoq.length) {
    warnings.push({
      id: 'low_moq',
      level: 'info',
      message: `${lowMoq.length} 个报价起订量 ≤2 件——常见钓询盘手法。真下单时可能改口"这个量要加价"或"要排单"，问清最低真实起订量与对应单价。`,
    });
  }

  // 价格 0：接口经常把"没给价"回成 0，不是免费
  if (rows.some((x) => !(Number(x.price) > 0))) {
    warnings.push({
      id: 'missing_price',
      level: 'info',
      message: '有报价没给价格（接口回 0 是"没给"不是"免费"）——这些行不能参与比价，要逐个点详情核。',
    });
  }

  return warnings;
}

/** 审计入口：测试用它保证每条都有证据、阶段合法、"low"不冒充规矩。 */
export function supplierAudit() {
  const problems = [];
  for (const c of SUPPLIER_CHECKS) {
    if (!c.id || !c.title || !c.what || !c.why) problems.push(`${c.id ?? '?'} 字段不全`);
    if (!Object.keys(STAGE_LABELS).includes(c.stage)) problems.push(`${c.id}: stage 不合法`);
    if (!['high', 'medium', 'low'].includes(c.level)) problems.push(`${c.id}: level 不合法`);
    if (!c.evidence) problems.push(`${c.id}: 缺证据来源——没有出处的经验不许进库`);
  }
  return {
    version: SUPPLIER_VERSION,
    asOf: SUPPLIER_AS_OF,
    count: SUPPLIER_CHECKS.length,
    stages: Object.keys(STAGE_LABELS),
    byLevel: {
      high: SUPPLIER_CHECKS.filter((c) => c.level === 'high').length,
      medium: SUPPLIER_CHECKS.filter((c) => c.level === 'medium').length,
      low: SUPPLIER_CHECKS.filter((c) => c.level === 'low').length,
    },
    problems,
  };
}
