// comparability.mjs — 跨平台指标到底能不能比（2026-11-27 建）
//
// 为什么这个文件：
//   brief 的跨平台对比一直很老实——"口径不同，只能看量级"。但老实的下一步应该是
//   **告诉人哪些指标其实能比、怎么比**，而不是所有列一起打问号。
//   把能比的挑出来、不能比的说清为什么，比整张表都标"参考"有用。
//
// ⚠️ 核心纪律：**绝对销量永远不归一。**
//   亚马逊 category_report 是整类目统计；TikTok 是 Top-300 窗口；Temu / Walmart 是 Top-100 窗口；
//   Shopee 是近 30 天滚动。这些分母根本不同，乘个系数拉平就是造数。
//   能跨平台比的只有**比例、均价与同一量表的评分**——而且每一项都要带上它的限定条件。
//
// 等级：
//   'direct'    定义一致，直接比（目前只有评分）
//   'with_note' 定义一致但窗口/币种不同，标清楚再比（均价、新品占比）
//   'never'     口径根本不同，不归一（需求体量、集中度份额、商品数）

export const COMPARABILITY_VERSION = '2026-11-27.1';
/** 上次核对来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。 */
export const COMPARABILITY_AS_OF = '2026-11-27';

/**
 * 逐个指标定可比性。
 * why 写"为什么不能比"，不是"建议谨慎"——含糊的建议等于没建议。
 */
export const METRIC_COMPARABILITY = Object.freeze([
  {
    id: 'avgStar',
    label: '平均评分',
    level: 'direct',
    how: '都是 1–5 星，同一量表，可以直接比高低。',
    caveat: 'TikTok 的 star=0 是"无评分"哨兵，不是 0 星——比之前必须先把 0 剔掉，否则会把它算成极差。',
    basis: '各平台 productRecord.star 口径一致；TikTok 哨兵见 AGENTS.md「参数陷阱」',
  },
  {
    id: 'avgPrice',
    label: '均价',
    level: 'with_note',
    how: '换成同一币种后可比数量级；同类目的价格带位置比绝对值更有意义。',
    caveat:
      '① 币种不同必须换汇，不换就是在比不同单位；② 各平台均价覆盖的商品范围不同（整类目 / Top300 / Top100），高价长尾多的窗口均价会偏高。',
    basis: '各平台都回 avg_price，但统计窗口见 platforms.mjs 的 marketScope',
  },
  {
    id: 'newShare',
    label: '新品占比',
    level: 'with_note',
    how: '看"这个市场还有没有新人进来"，方向可比。',
    caveat:
      '窗口不同：亚马逊可能给整类目的 3 个月新品占比，TikTok 是 Top-300 里的占比。窗口越小，越容易显得新品多。比的时候必须带上窗口。',
    basis: 'Amazon product/search 回 new_product_ratio；TikTok 需按上架日期在 Top300 内算',
  },
  {
    id: 'avgReviewCount',
    label: '平均评论数',
    level: 'with_note',
    how: '能看"评论门槛高低"的相对方向。',
    caveat: '各平台评论合并策略不同（变体是否合并、Vine 是否计入），只能当数量级参考，别拿来定"我要刷多少评"。',
    basis: '评论口径各平台文档未统一说明',
  },
  {
    id: 'demand',
    label: '需求体量（月销 / 月销售额）',
    level: 'never',
    whatWouldBeFake: '按窗口比例折算成"整类目月销"',
    why:
      '分母根本不同：亚马逊是整类目统计，TikTok 是 Top-300 窗口，Temu / Walmart 是 Top-100 窗口，' +
      'Shopee 是近 30 天滚动。它们统计的**不是同一个集合**，所以任何"乘个系数拉平"都是在造数。',
    howInstead: '只看量级（差一个数量级就有意义），或者各自跟自己比（这个月的自己 vs 上个月的自己）。',
    basis: 'AGENTS.md「参数陷阱」：各平台"类目月销"口径不同，只在同平台内比',
  },
  {
    id: 'concentration',
    label: '集中度（Top3 / Top10 份额）',
    level: 'never',
    whatWouldBeFake: '把 TikTok 的 Top10 份额和亚马逊的 Top3 份额并排成"垄断度对比"',
    why:
      '① 名次口径不同：TikTok 只有 Top10，没有 Top3；' +
      '② 分母口径也不同（Top-100 窗口 vs 整类目）；' +
      '③ 亚马逊 category_report 的 Top3 产品 / 品牌 / 卖家份额回的是同一个数（实测），本身就不能当三个指标。',
    howInstead: '在单个平台内看相对位置；跨平台只定性说"这个平台更集中"，不给具体数字对比。',
    basis: 'AGENTS.md「参数陷阱」：亚马逊 Top3 三份额同值；platforms.mjs 记录 TikTok 只有 top10 口径',
  },
  {
    id: 'productCount',
    label: '商品数 / 类目体量',
    level: 'never',
    whatWouldBeFake: '拿"亚马逊这个类目 5 万个商品"去和"Walmart Top100 里的 100 个"比丰富度',
    why: '一个是从整类目拉的，一个是接口固定窗口。比商品数等于比接口的翻页上限。',
    howInstead: '不用这个指标做跨平台判断；要判断类目深度，各自站内看。',
    basis: '接口窗口差异，非市场差异',
  },
  {
    id: 'profit',
    label: '利润 / 利润率',
    level: 'never',
    whatWouldBeFake: '把各平台原生利润锚点排个名，说"这个平台更赚钱"',
    why:
      '各平台的利润锚点来源不同：亚马逊是平台回的成本结构，其他平台多半是"缺"。' +
      '有的平台根本没有利润字段，能算的只是少数——拿一两个平台的原生口径排名，会误导成"平台优势"。',
    howInstead: '用 economics 的**自己的成本模型**统一算（同一套费率假设），那才是可比的；平台原生口径只做方向参考。',
    basis: 'brief/compare.mjs 原注释：「各平台利润锚点都是平台原生口径（非我们的成本模型）」',
  },
]);

/** 只取能比的指标。 */
export function comparableMetrics(level = null) {
  const ok = METRIC_COMPARABILITY.filter((m) => m.level !== 'never');
  return level ? ok.filter((m) => m.level === level) : ok;
}

/** 取不能比的指标。 */
export function nonComparableMetrics() {
  return METRIC_COMPARABILITY.filter((m) => m.level === 'never');
}

/**
 * 给报告用的说明：哪些能比、哪些不能。
 * 顺序很重要——先给能比的部分（有行动价值），再说不能比的（防误读）。
 */
export function renderComparabilityNote() {
  const direct = comparableMetrics('direct');
  const noted = comparableMetrics('with_note');
  const never = nonComparableMetrics();
  const lines = [];

  if (direct.length) {
    lines.push(`**可直接比**：${direct.map((m) => m.label).join('、')}。${direct.map((m) => m.how).join(' ')}`);
  }
  if (noted.length) {
    lines.push(`**标清楚再比**：${noted.map((m) => m.label).join('、')}。${noted[0].caveat}`);
  }
  if (never.length) {
    lines.push(
      `**不做跨平台归一**：${never.map((m) => m.label).join('、')}。` +
        `原因是口径不同（${never[0].why.slice(0, 60)}…）——任何"折算成同口径"的做法都是在造数。`,
    );
    lines.push(`替代做法：${never[0].howInstead}`);
  }
  return lines;
}

/** 审计入口：测试用它保证等级合法、'never' 必须写清"为什么"和"不归一该怎么办"。 */
export function comparabilityAudit() {
  const problems = [];
  for (const m of METRIC_COMPARABILITY) {
    if (!m.id || !m.label) problems.push(`${m.id ?? '?'} 字段不全`);
    if (!['direct', 'with_note', 'never'].includes(m.level)) problems.push(`${m.id}: level 不合法`);
    if (!m.basis) problems.push(`${m.id}: 缺依据`);
    if (m.level === 'never') {
      if (!m.why) problems.push(`${m.id}: 不可比必须写清为什么`);
      if (!m.howInstead) problems.push(`${m.id}: 不可比必须给替代做法`);
      if (!m.whatWouldBeFake) problems.push(`${m.id}: 要写明"折算会变成什么假数"`);
    } else if (!m.how) {
      problems.push(`${m.id}: 可比必须写清怎么比`);
    }
  }
  return {
    version: COMPARABILITY_VERSION,
    asOf: COMPARABILITY_AS_OF,
    total: METRIC_COMPARABILITY.length,
    direct: comparableMetrics('direct').length,
    withNote: comparableMetrics('with_note').length,
    never: nonComparableMetrics().length,
    problems,
  };
}
