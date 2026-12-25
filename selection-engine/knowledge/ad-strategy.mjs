// ad-strategy.mjs — 广告怎么烧、什么时候不该烧、烧不动时按什么顺序查（2026-11-27 建）
//
// 为什么这个文件：
//   程序早就算得出"每单广告费占售价 54%，算不通账"（economics 的广告费闸）。
//   但算不通之后呢？卖家真正问的是"那我该怎么调"——这一步之前完全没有。
//   更关键的是：**有些局面广告根本救不了**，先劝住比给技巧值钱。
//
//   本文件的核心判断来自一条 47★ 的真实案例复盘（红海灯类、评论个位数、评分 5 分、
//   不让降价、不让做评价，公司还要求冲一万美金/月），以及 26★ 的 CPC 调优帖、44★ 的流量词帖。
//
// ⚠️ 三条纪律：
//   1. **语料是个人经历，不是实验数据。** 只能说"很多卖家这么判断"，不给任何提升幅度。
//   2. **观点冲突要摆出来**，不许只挑一种说。例：有人主张"多开广告活动冲量"，也有人主张
//      "别频繁动，越调越差"——两种说法都有真实案例支撑，适用条件不同。
//   3. 这一层**不参与选品否决**，只产出"怎么打/该不该打"的建议。能不能做归产品判据。

export const AD_STRATEGY_VERSION = '2026-11-27.1';
/** 上次核对来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。 */
export const AD_STRATEGY_AS_OF = '2026-11-27';

/**
 * 广告烧不动时的排查顺序。
 * 顺序本身就是知识：先判死局，再调参数——顺序搞反就是白烧钱。
 *
 * stage：'stop'（先劝停）/ 'diagnose'（查原因）/ 'tune'（再调参）
 */
export const AD_DIAGNOSIS = Object.freeze([
  {
    id: 'dead_end',
    stage: 'stop',
    title: '先判死局：红海标品 + 没评价 + 不让降价',
    signal: '类目红海、评论个位数、评分不错但没人信、价格动不了——这时广告再好也救不回来',
    reading:
      '广告是放大器，不是发动机。没有评价撑转化、又不能靠价格拿点击，' +
      '广告只会把"没人买"这个事实放大成"烧了钱还是没人买"。',
    action: '别调广告了，先解决评价或价格。两样都动不了，就是产品/类目选错了，换品比调参划算。',
    evidence:
      '卖家经验：红海灯类链接、评论个位数、评分 5 分、公司不让降价也不让做评价，要求冲一万美金/月——高赞回答直接说"这不是你怎么调广告的问题，是公司在让你背锅"',
    level: 'high',
  },
  {
    id: 'broad_match_high_cpc',
    stage: 'diagnose',
    title: '红海类目拿高价打广泛匹配，基本就是送钱',
    signal: '广泛匹配 CPC 很高（那个案例是 2.96 刀）、点击率极低（0.7%）、花了几百刀只出几单',
    reading: '广泛匹配在红海里会把你的钱花在大量不相关的搜索词上。CPC 越高，浪费越贵。',
    action: '先把广泛匹配砍掉或压到最低预算；把钱挪给跑得动的精准词。',
    evidence: '卖家实操数据：广泛匹配 CPC 2.96 刀、点击率 0.7%、500 多刀出 5 单',
    level: 'high',
  },
  {
    id: 'too_few_keywords',
    stage: 'diagnose',
    title: '精准组只有几个点击，那还不叫跑广告',
    signal: '精准广告组的点击量只有个位数——不是效果差，是样本根本不够判断',
    reading: '几个点击的转化率没有任何统计意义。用它下"这个品不行"或"这个词不行"的结论都是错的。',
    action: '先把词量和点击量铺起来再谈优化；没有样本时的"优化"都是瞎猜。',
    evidence: '卖家经验：「你的精准组跑了 5 个点击，这不叫跑广告，这叫闹着玩，词太少了」',
    level: 'high',
  },
  {
    id: 'conversion_collapse',
    stage: 'diagnose',
    title: '转化率突然暴跌，先查流量质量，别急着改出价',
    signal: '曝光小涨或持平、点击微降、转化率掉了三四成',
    reading:
      '这通常不是出价问题，是**转化承载力**变了：竞对降价、新品低价冲位、站内券变多、' +
      '或者归因窗口造成的短期波动。光改 CPC 治标不治本。',
    action: '按顺序查：竞对有没有降价/上新 → 自己有没有断货/变体变动 → 站内券环境 → 最后才动出价。',
    evidence: '卖家复盘帖：曝光 21991→24263、点击 390→370、出单 29→17，结论是"不是出价高低问题，是转化承载力衰退"',
    level: 'high',
  },
  {
    id: 'dont_fiddle',
    stage: 'tune',
    title: '别天天动：频繁调整会把链接调坏',
    signal: '每天改 bid、每天加否定词、每周换结构',
    reading:
      '广告变差有一部分是归因和周期造成的局部波动。动太多会影响链接的流量稳定性，' +
      '销量波动加剧又会伤稳定性权重，结果越调越差。',
    action: '先看整体广告花费占比是否可接受；可接受就别动，"该浪费就浪费"。调整要按周看，不按天。',
    evidence: '卖家经验：「动太多可能会影响链接的流量稳定性，导致销量波动加剧…导致越调越差」',
    level: 'high',
  },
  {
    id: 'volume_from_target',
    stage: 'tune',
    title: '预算从目标倒推，不是从"我敢花多少"正推',
    signal: '不知道一天该花多少广告费',
    reading:
      '正确顺序是：目标销售额 → 需要多少单 → 按转化率需要多少点击 → 按 CPC 需要多少钱。反过来拍预算，目标就是空话。',
    action: '用程序的广告费闸算出来的"每单广告费"反推：目标单量 × 每单广告费 = 日预算量级。',
    evidence: '卖家实操给的就是这个倒推法（1 万美金销售额 → 一天几单 → 需要多少点击 → 一天花多少钱）',
    level: 'medium',
  },
  {
    id: 'traffic_entry',
    stage: 'diagnose',
    title: '销量差好几倍，差的常常是流量入口，不是页面',
    signal: '产品和价格看着差不多，竞品销量是你几倍',
    reading:
      '差距主要在"有效成交词"的覆盖：竞品多出来的词里，有多少有真实搜索量、有多少排进前三页、' +
      '有多少真的带来成交。光数词没意义——几百个没人搜的词堆着，销量照样不动。',
    action:
      '把两边 ASIN 放同一周期比：自然词数、核心词排名区间、各词搜索量、点击份额、购买份额、自然订单占比。先筛掉低搜索量低相关的词再谈铺词。',
    evidence:
      '卖家经验：「那组数很能说明问题，2250 对 1090，入口差了一倍多…但别光数词，得看词有没有排进前三页、有没有真实搜索量」',
    level: 'high',
  },
]);

/**
 * 观点分歧（必须一起摆，不许只挑一种说）。
 * 这些都是真实卖家在语料里的相反主张——适用条件不同，不是谁对谁错。
 */
export const AD_DEBATES = Object.freeze([
  {
    id: 'more_campaigns',
    issue: '广告活动是不是越多越好',
    sideA: '多开：三个活动一个月点一两百次出不了几单，应该按目标单量把活动铺到十几个、把 SBV/定投/类目都开起来',
    sideB: '少动：频繁改结构会伤流量稳定性，"该浪费就浪费"，问题不大就别动',
    howToDecide:
      '看瓶颈在哪：**没量**的时候要铺（活动太少、点击样本不够）；**有量但转化崩**的时候要稳（别乱动结构）。先判断你缺的是量还是效率。',
    evidence: 'A 侧主张开 20 个活动；B 侧主张别天天动。两条都是真实经验，条件不同',
    level: 'consensus',
  },
  {
    id: 'negative_reviews',
    issue: '评分好但评论少，到底该不该继续投',
    sideA: '投：好运营都是花钱烧出来的，抗住压力烧一个月再说',
    sideB: '收：没评价的红海标品，广告只会放大"没人买"',
    howToDecide:
      '看有没有"能让买家信"的东西：评分够但评论个位数时，转化撑不住；这时先解决信任（评论/品牌/差异化），不是加大投放。',
    evidence: 'A 侧来自 9★ 的"烧一个月再跑"；B 侧来自 47★ 的高赞复盘。B 侧的场景更具体（红海标品+不让降价）',
    level: 'consensus',
  },
]);

/**
 * 给一个广告局面，输出该先做什么。
 *
 * 纪律：**这里不预测效果**，只给排查顺序。能救不能救取决于评价与价格这两件事能不能动。
 *
 * @param {object} p
 * @param {number} [p.cpc]              该词 CPC（美元）
 * @param {number} [p.purchaseCvr]      购买转化率（%）
 * @param {number} [p.price]            售价
 * @param {number} [p.reviewCount]      评论数
 * @param {number} [p.star]             评分
 * @param {boolean} [p.canChangePrice]  价格能不能动
 * @returns {{verdict: string, order: object[], note: string, debates: object[]}}
 */
export function diagnoseAds({
  cpc = null,
  purchaseCvr = null,
  price = null,
  reviewCount = null,
  star = null,
  canChangePrice = true,
} = {}) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const c = num(cpc);
  const cvr = num(purchaseCvr);
  const p = num(price);
  const reviews = num(reviewCount);
  const s = num(star);

  const hit = [];
  const reasons = [];

  // 死局：红海特征（CPC 高）+ 没评价 + 价格不能动
  const highCpc = c !== null && c >= 1.5;
  const fewReviews = reviews !== null && reviews < 50;
  if (highCpc && fewReviews && !canChangePrice) {
    hit.push(AD_DIAGNOSIS.find((x) => x.id === 'dead_end'));
    reasons.push(`CPC $${c} 属高价竞争，评论只有 ${reviews} 条，价格还动不了——三条同时成立`);
  } else if (c !== null) {
    reasons.push(highCpc ? `CPC $${c} 偏高：广泛匹配要压预算` : `CPC $${c} 不算高：先看词覆盖够不够`);
    // ⚠️ 括号必须留着：`x.id === a ? b : c` 会被解析成 `(x.id === a) ? b : c`，
    //    字符串永不等于布尔，find 会返回数组第一个元素（死局那条），后果非常隐蔽。2026-11-27 测试逮到。
    hit.push(AD_DIAGNOSIS.find((x) => x.id === (highCpc ? 'broad_match_high_cpc' : 'traffic_entry')));
  }

  if (fewReviews && s !== null && s >= 4.5) {
    hit.push(AD_DIAGNOSIS.find((x) => x.id === 'too_few_keywords'));
    reasons.push(`评分 ${s} 不错但只有 ${reviews} 条评论：样本太少，别急着下"品不行"的结论`);
  }
  if (c !== null && cvr !== null && p !== null && cvr > 0) {
    const perOrder = c / (cvr / 100);
    if (perOrder / p > 0.5) {
      hit.push(AD_DIAGNOSIS.find((x) => x.id === 'conversion_collapse'));
      reasons.push(
        `每单广告费 $${Math.round(perOrder * 100) / 100} 占售价 ${Math.round((perOrder / p) * 100)}%：先查转化承载力，不是出价`,
      );
    }
  }
  hit.push(AD_DIAGNOSIS.find((x) => x.id === 'dont_fiddle'));

  // 去重 + 按阶段排序（stop → diagnose → tune）
  const order = [...new Set(hit.filter(Boolean))].sort((a, b) => {
    const rank = {stop: 0, diagnose: 1, tune: 2};
    return rank[a.stage] - rank[b.stage];
  });

  const verdict = order.some((x) => x.id === 'dead_end') ? '别调广告，先解决评价或价格' : '可以调，按顺序来';

  return {
    verdict,
    order,
    reasons,
    debates: AD_DEBATES,
    note: '这些是排查顺序，不是效果承诺。语料给的是判断框架，没有可复用的提效幅度。',
  };
}

/** 渲染成报告能贴的几行。 */
export function renderAdNotes(diagnosis) {
  const {verdict = '', order = [], reasons = [], note = ''} = diagnosis ?? {};
  const lines = [];
  if (verdict) lines.push(`**广告判断**：${verdict}`);
  for (const r of reasons) lines.push(`- ${r}`);
  for (const x of order) {
    lines.push(
      `- 【${x.stage === 'stop' ? '先停' : x.stage === 'diagnose' ? '查原因' : '再调参'}】${x.title}：${x.action}`,
    );
  }
  if (note) lines.push(`- ${note}`);
  return lines;
}

/** 审计入口。 */
export function adStrategyAudit() {
  const problems = [];
  for (const x of AD_DIAGNOSIS) {
    if (!x.id || !x.title || !x.action) problems.push(`${x.id ?? '?'} 字段不全`);
    if (!['stop', 'diagnose', 'tune'].includes(x.stage)) problems.push(`${x.id}: stage 不合法`);
    if (!x.evidence) problems.push(`${x.id}: 缺证据`);
    // 不许承诺效果幅度（"能提升 30%"这种）；引用原帖的真实数据（"点击率 0.7%"）不算
    if (/(提升|提高|增加|降低|下降到|涨)\s*\d{1,3}\s*%/.test(x.reading + x.action)) {
      problems.push(`${x.id}: 出现效果承诺幅度——语料给不了这个，别写`);
    }
  }
  for (const d of AD_DEBATES) {
    if (!d.sideA || !d.sideB || !d.howToDecide) problems.push(`${d.id}: 分歧要写全两面和判断法`);
  }
  return {
    version: AD_STRATEGY_VERSION,
    asOf: AD_STRATEGY_AS_OF,
    ruleCount: AD_DIAGNOSIS.length,
    debateCount: AD_DEBATES.length,
    problems,
  };
}
