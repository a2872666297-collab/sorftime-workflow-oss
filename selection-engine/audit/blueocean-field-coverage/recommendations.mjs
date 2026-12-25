// recommendations.mjs — 由矩阵证据生成补维建议（只建议，不改判据）
/** 规则化补维建议：只根据矩阵证据给出优先级，不修改任何选品判据或调用。 */
export function buildRecommendations(matrix) {
  const eps = matrix.endpoints;
  const fields = matrix.fields;
  const find = (toolName, scope = 'in_scope') => eps.find((e) => e.scope === scope && e.toolName === toolName);
  const fieldsOf = (endpointKey) => fields.filter((f) => f.endpointKey === endpointKey);
  const openRoles = new Set(['parsed_or_stored', 'unconsumed', 'unconfirmed']);
  const recs = [];

  const stockEp = eps.find(
    (e) => e.scope === 'in_scope' && e.platform === 'ali1688' && fieldsOf(e.key).some((f) => f.leaf === 'stock_count'),
  );
  const stockField = stockEp ? fieldsOf(stockEp.key).find((f) => f.leaf === 'stock_count') : null;
  if (stockField) {
    recs.push({
      priority: 'P0 先修口径（不是补新维）',
      title: '库存字段：0 与“未返回”必须分开',
      evidence: `${stockEp.displayName}.stock_count：观测 ${stockField.valueCount} 次，null ${stockField.nullCount}、0 ${stockField.zeroCount}、非空 ${stockField.nonNullCount}`,
      why: 'raw stock_count=0 要按既有哨兵/无货规则处理；另外 B 级相似品参考报价没有 stock 字段时，当前报告展示层存在把 null 当“库存0”的已确认 bug，会误导人工核价。',
      action: '先修展示/判定口径并补“null 不写成 0”的回归测试；这不是新增数据维度，是现有字段的质量修复。',
      guard: '0 新增接口调用；不改 1688 报价分级与硬拒规则。',
    });
  }

  const under = fields.filter((f) => f.dictionaryUnderreported);
  if (under.length) {
    const groups = new Map();
    for (const f of under) {
      const gk = `${f.tool}｜${f.dictionaryKeys.join('/')}`;
      const g = groups.get(gk) ?? {tool: f.tool, dict: f.dictionaryKeys.join('/'), leaves: [], roles: new Set()};
      if (!g.leaves.includes(f.leaf)) g.leaves.push(f.leaf);
      for (const r of f.roles) g.roles.add(r);
      groups.set(gk, g);
    }
    const ev = [...groups.values()]
      .slice(0, 5)
      .map(
        (g) =>
          `${g.tool}（字典 ${g.dict}；实际含 ${[...g.roles].join('/')}）：${g.leaves.slice(0, 4).join('、')}${g.leaves.length > 4 ? ' 等' : ''}`,
      )
      .join('；');
    recs.push({
      priority: 'P0 先修口径（不是补新维）',
      title: '数据字典漏标了若干字段的间接用途',
      evidence: `${under.length} 个字段：${ev}`,
      why: '例如 keyword_detail.sales_volume_90d 字典 usedIn 全为 false，但源码里经 derivePurchaseCvr 参与广告占比/广告账；1688 的标题/链接既用于货源匹配又用于人工核价线索，字典只标了报告线索。只看字典会误判“未使用”。',
      action: '先修字典 usedIn 或补充“直接用途/派生用途”两列，避免下一轮再做字段审计时重复误判。',
      guard: '0 积分；不改判据。',
    });
  }

  const trendEp = find('product_trend');
  if (trendEp?.support === 'latest' || trendEp?.support === 'conditional') {
    recs.push({
      priority: 'P1 先小样本实测再决定',
      title: 'product_trend 的其它 type（价格/排名/评论/星级）',
      evidence: `当前真实轮台账 product_trend 调用 ${trendEp.latestCalls} 次，源码只传 type=SalesVolume；其它 type 在本机留痕无样本、未接入。`,
      why: '已有同一接口的销量月序列进走势/窗口；价格、BSR、评论、星级趋势可能补需求拐点与竞争变化，但字段稳定性和积分成本尚未验证。',
      action: '先选 2–3 个 ASIN 做小样本实测，确认返回结构、缺失/哨兵与单价；再决定是否只进报告/排序参考。',
      guard: '小样本前先报预计积分并经同意；不建议直接进硬门。',
    });
  }

  const deepEp = eps.find(
    (e) =>
      e.scope === 'in_scope' &&
      (e.toolName === 'category_products_extended' ||
        e.endpoint === 'CategoryProductsReport' ||
        e.toolName === 'category_products_extended_report'),
  );
  recs.push({
    priority: 'P1 先离线评估增量',
    title: '类目深层榜（Top100 之外：101–200 / 201–400 / 401+）',
    evidence: deepEp
      ? `${deepEp.displayName}：蓝海支持状态=${deepEp.supportLabel}，本机观测样本 ${deepEp.observedSamples}，字段 ${deepEp.fieldCount}，文档标注单次积分 ${deepEp.creditsDocumented ?? '未标注'}`
      : '本机离线清单未见 category_products_extended / CategoryProductsReport 有效回包与调用',
    why: '阶段3 竞争结构当前只用 category_products Top100 一页；低排名探索和小卖家生存空间可能被 Top100 样本高估或低估。',
    action: '先用现有 Top100 与探索抽样结果判断是否真的缺长尾视角，再小样本拉深层榜比较；不要默认每轮全量拉。',
    guard: '若接入，只进排序参考/报告，不进硬门；单价以现查余额差为准。',
  });

  const compEp = find('competitor_product_keywords');
  if (compEp && compEp.support === 'none') {
    recs.push({
      priority: 'P2 按需补，不急',
      title: '竞品自然位关键词（competitor_product_keywords）',
      evidence: `${compEp.displayName}：蓝海支持状态=未接入；本机观测样本 ${compEp.observedSamples}，字段 ${compEp.fieldCount}`,
      why: '当前反查流量词+广告词只覆盖已查词，竞品自然词可补关键词覆盖和流量结构；但它不是成交/利润证据。',
      action: '先离线评估与 product_traffic_terms 的重叠和增量；确有增量再小样本接入，先只进需求/报告。',
      guard: '不进硬门；先小样本并报积分。',
    });
  }

  const reviewEp = find('product_reviews');
  const reviewOpen = reviewEp ? fieldsOf(reviewEp.key).filter((f) => openRoles.has(f.primaryRole)) : [];
  if (reviewOpen.length) {
    recs.push({
      priority: 'P2 先 0 新增调用扩用已取回字段',
      title: '评论里已取回但没用的字段（子体/国别/helpful 等）',
      evidence: `${reviewEp.displayName} 未消费/未确认字段 ${reviewOpen.length} 个：${reviewOpen
        .slice(0, 10)
        .map((f) => f.leaf)
        .join('、')}${reviewOpen.length > 10 ? ' 等' : ''}`,
      why: '评论页一次约 25 积分/页，已付费拿回的字段若只用于差评关键词，信息利用率偏低；variant_asin/属性可辅助多变体归因。',
      action: '先离线看已落盘评论能否支持子体/国别/helpful 维度，再决定是否写入阶段4 报告；不新增调用。',
      guard: '仍只进报告/口碑参考，不进硬门、不改排序。',
    });
  }

  const aliOpen = eps
    .filter((e) => e.scope === 'in_scope' && e.platform === 'ali1688')
    .flatMap((e) =>
      fieldsOf(e.key)
        .filter((f) => openRoles.has(f.primaryRole))
        .map((f) => ({e, f})),
    );
  if (aliOpen.length) {
    recs.push({
      priority: 'P2 先 0 新增调用扩用已取回字段',
      title: '1688 供应商资历与变体规格等辅助维度',
      evidence: `${aliOpen.length} 个字段未消费/仅映射/未确认：${[...new Set(aliOpen.map((x) => x.f.leaf))].slice(0, 12).join('、')}${aliOpen.length > 12 ? ' 等' : ''}`,
      why: '当前算账主要读报价/起订/库存；服务分、回头率、发货时效与变体规格/价格可帮助人工核价时判断供应商可靠度与规格差异，但不该冒充成本或零售需求。',
      action: '先从已落盘 1688 回包评估这些字段的缺失率与区分度，再决定是否进报告“货源可靠度”参考栏；不改报价分级。',
      guard: '1688 批发销量不得当零售月销；辅助维度不进硬门。',
    });
  }

  const highCost = eps.filter(
    (e) =>
      e.scope === 'in_scope' &&
      e.support === 'none' &&
      ['category_voc_basedata', 'ProductAssistant', 'category_voc'].includes(e.endpoint),
  );
  if (highCost.length) {
    recs.push({
      priority: 'P3 暂缓',
      title: '高成本/指令模板类维度（类目 VOC、ProductAssistant 等）',
      evidence: highCost
        .map((e) => `${e.displayName}（字段 ${e.fieldCount}，文档积分 ${e.creditsDocumented ?? '未标注/非CLI'}）`)
        .join('；'),
      why: '这些接口单次成本高或只回分析指令模板，对硬门/排序增量未证实；当前候选样本里口碑也常为空。',
      action: '暂不接入默认流程；确有单类目深挖需求时再显式单列预算。',
      guard: '不默认调用，不进硬门。',
    });
  }
  if (!recs.length) {
    recs.push({
      priority: '—',
      title: '本轮矩阵未触发补维建议',
      evidence: '未发现字典漏标、库存缺失或明显未接入的高价值端点',
      why: '数据或代码状态变化后需重跑矩阵再判断',
      action: '保持现状，先跑一轮真实选品验证',
      guard: '0 积分',
    });
  }
  return recs;
}
