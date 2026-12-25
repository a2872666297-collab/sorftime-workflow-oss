// knowledge/playbooks.mjs — 运营模式：四个独立维度（2026-12-01 重写，2026-12-01 二次校正）
//
// 上一版错在哪：只做了 `精铺 / 精品` 两个标签，把"选品策略、供应链、品牌、履约"混成了一个词。
// 用户 2026-12-01 纠正：这四个是**独立维度，可以交叉组合**——
//   ① 选品策略：铺货 / 精铺 / 精品（品牌化是"生态位"，不是并列模式，见下）
//   ② 供应链模式：现货改款 / 开模 / 私模 / 工厂直供
//   ③ 品牌策略：白牌 / 自有品牌 / 授权 / 跟卖
//   ④ 履约方式：FBA / FBM / 海外仓 / 平台托管
//
// 运营模式划分核心要点：
//   - 主流划分是**三种**：铺货 / 精铺 / 精品。
//     品牌化属于独立层级的**生态位**，与三种运营模式不是同一个分类层级，
//     所以本文件把品牌化单独标 `layer:'生态位'`，不混进三种模式里并列。
//   - 精铺 SKU 数量常见口径 **100–300 个**，并分精铺偏铺 / 精铺偏精两种子型。
//   - 铺货的判定性特征不只是低价：**多店铺、不打广告或极低竞价、靠自然流量、退货率偏高**。
//   - **三种模式不是互斥标签，是阶段衔接**——卡上写明"一个卖家可以同时跑多种"。
//   - 履约方式（全托管/半托管/海外仓/直邮）单独成维。
//
// 本文件只放**策略的判据线**（决定选什么品），四个维度的**组合建议**在 programs/select/modes.mjs。
//
// 纪律（tests/playbooks.test.mjs 会强制）：
//   ① 每条线 key 必须出现在 knowledge/methodology.mjs 的 allGateKeys() 里——不许有编外判据；
//   ② 每条线必须有 kind（否决/参考）、caliber、basis；
//   ③ 阈值只用**已经在用的数字**（NARROW 默认 / 某个预设用过 / PREMIUM_TIERS 档位），不发明；
//   ④ 缺数据一律进"核对清单"：不许当通过，也不许当否决。

export const MODE_SOURCES = Object.freeze([]);
/** 数据口径：读者必须一眼看出这个数是接口给的、平台估的、还是我算的 */
export const CALIBER = Object.freeze({
  MEASURED: '实测',
  ESTIMATED: '估算',
  DERIVED: '推算',
});
export const L = (o) => Object.freeze(o);
// ── 侦察线（--recon=N 才采；采了就必须进判断，不能只当情报摆着）──────────────
// 两条都定成"参考"线：只扣分、不判死（kind='参考' 不参与"差一半就不做"）。
export const RECON_LINE_SOURCE = 'keyword_search_results（主词自然位前 20）/ category_low_price_search';
export const RECON_LINES = Object.freeze([
  L({
    key: 'recon.serpNewFaceShare',
    label: '首页新面孔位',
    kind: '参考',
    value: 25,
    op: 'min',
    unit: '%',
    caliber: CALIBER.MEASURED,
    source: 'keyword_search_results（主词自然位前 20）',
    basis: '首页 25% 的产品评论低于 100 条，说明这个类目能接受新面孔；达不到就是首页位置被老品占住',
    ifFail: '首页低评论位子不到 25%：自然流量抢不过老 listing，要进就得靠广告硬推',
    how: '用 --recon=N 采主词搜索结果前 20 位，数评论<100 的占比',
    ifUnverified: '本轮没开 --recon：这条不进判断，报告里也不出结论',
    read: {from: 'recon', path: 'serpNewFaceShare'},
  }),
  L({
    key: 'recon.serpLowReviewRevenue',
    label: '首页低评论也能赚钱',
    kind: '参考',
    value: null,
    op: 'bool',
    unit: '个',
    caliber: CALIBER.MEASURED,
    source: 'keyword_search_results（主词自然位前 20）',
    basis: '首页上要有「评论<100 且月营收>$5,000」的品——存在就说明新面孔在这个类目真赚得到钱',
    ifFail: '首页没有"评论<100 还月销额过 $5,000"的品：新人进去也没有可复制的成功样本',
    how: '同一份搜索结果里按 评论×售价×月销 数一遍',
    ifUnverified: '本轮没开 --recon：这条不进判断',
    read: {from: 'recon', path: 'serpLowReviewRevenue'},
  }),
]);
// ── ① 选品策略 ─────────────────────────────────────────────────────────────

export const PUHUO_LINES = Object.freeze([
  ...RECON_LINES,
  L({
    key: 'product.priceMax',
    label: '售价上限',
    kind: '否决',
    value: 25,
    op: 'max',
    unit: '美元',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 price',
    basis: '铺货靠低价走量，没有品牌和内容背书，$25 以上打不动（与预设「大众款选品」同一条线）',
    ifFail: '客单超过 $25，铺货的价格优势就没了',
    how: '看前台到手价，以及同价位是否都是品牌卖家',
    ifUnverified: '售价没采到：铺货第一步就判不了',
    read: {from: 'candidate', path: 'priceUsd'},
  }),
  L({
    key: 'product.reviewMax',
    label: '评论数',
    kind: '否决',
    value: 150,
    op: 'max',
    unit: '条',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 reviewCount',
    basis:
      '铺货不做差异化，只能靠"别人评论也少"来抢新位；评论过 150 的位置铺货挤不动（与预设「白牌铺货测款选品」同一条线）',
    ifFail: '评论门槛已经堆起来了，不做差异化的品进不去',
    how: '看这个 ASIN 评论条数 + 关键词前两页的评论分布',
    ifUnverified: '评论数没采到：按"不做"处理，别赌',
    read: {from: 'candidate', path: 'reviewCount'},
  }),
  L({
    key: 'product.weightKgMax',
    label: '单件重量',
    kind: '否决',
    value: 1,
    op: 'max',
    unit: 'kg',
    caliber: CALIBER.MEASURED,
    source: 'product_detail 重量；1688 包装重量',
    basis: '铺货一上几十个 SKU，运费是最大固定成本；超过 1kg 一票否决（与预设「低门槛选品筛查」同一条线）',
    ifFail: '太重，运费会吃掉铺货的全部利润空间',
    how: '拿样称重，或问 1688 包装重量（含包装）',
    ifUnverified: '重量没采到：运费算不出，铺货不能上',
    read: {from: 'candidate', path: 'weightKg'},
  }),
  L({
    key: 'product.salesMin',
    label: '月销下限',
    kind: '否决',
    value: 100,
    op: 'min',
    unit: '件',
    caliber: CALIBER.ESTIMATED,
    source: '榜单回包 salesMonthly（平台销量模型估算）',
    basis: 'NARROW 默认月销下限 100：低于这个数，估算噪声比信号大',
    ifFail: '月销太低，分不清是真需求还是估算噪声',
    how: '看 BSR 排名走势和库存深度变化',
    ifUnverified: '月销没采到：需求真伪判不了，按"不做"处理',
    read: {from: 'candidate', path: 'salesMonthly'},
  }),
  L({
    key: 'product.revenueMin',
    label: '月销售额',
    kind: '否决',
    value: 3000,
    op: 'min',
    unit: '美元',
    caliber: CALIBER.DERIVED,
    source: '月销 × 售价（本程序算的，不是接口字段）',
    basis: '件数跨价格带不可比，钱可比（NARROW 默认 revenueMin 3000）',
    ifFail: '这个位置的单品月销售额太小，摊不开固定成本',
    how: '售价 × BSR 反推月销，自己复核一遍',
    ifUnverified: '缺价格或缺月销：算不出来，按"不做"处理',
    read: {from: 'derived', id: 'revenueUsd'},
  }),
  L({
    key: 'cap.supplyQuote',
    label: '1688 同款报价',
    kind: '否决',
    value: null,
    op: 'bool',
    unit: '',
    caliber: CALIBER.MEASURED,
    source: 'ali1688 图搜/同款报价（costBasis 有值即视为拿到）',
    basis: '没有报价就算不出到岸成本；铺货量大，成本差 $1 就是几万块',
    ifFail: '1688 找不到同款，这条路没通',
    how: '用主图去 1688 以图搜货，找到能打样的那家再谈阶梯价',
    ifUnverified: '没有报价：毛利、首单、回本全部算不出，硬缺口',
    read: {from: 'supply'},
  }),
]);
export const JINGPU_LINES = Object.freeze([
  ...RECON_LINES,
  L({
    key: 'product.priceMin',
    label: '售价下限',
    kind: '否决',
    value: 12,
    op: 'min',
    unit: '美元',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 price',
    basis: '低于 $12，头程+履约+广告三笔固定成本占比过高，测款那点毛利撑不住（与预设「轻小件选品」同一条线）',
    ifFail: '单价太低，固定成本吃掉全部毛利',
    how: '看前台到手价（含 coupon），不是划线价',
    ifUnverified: '售价没采到：按类目均价先估，上架前必须核',
    read: {from: 'candidate', path: 'priceUsd'},
  }),
  L({
    key: 'product.priceMax',
    label: '售价上限',
    kind: '否决',
    value: 40,
    op: 'max',
    unit: '美元',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 price',
    basis: '$40 以上进入品牌带，白牌精铺没有信任背书（与 NARROW 默认售价上限同一条线）',
    ifFail: '单价进了品牌带，白牌没有信任优势',
    how: '看前两页同价位是不是都是品牌卖家',
    ifUnverified: '售价没采到：按类目均价先估，上架前必须核',
    read: {from: 'candidate', path: 'priceUsd'},
  }),
  L({
    key: 'product.reviewMax',
    label: '评论数',
    kind: '否决',
    value: 150,
    op: 'max',
    unit: '条',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 reviewCount',
    basis:
      '精铺是"测出来再押"，起始位置必须便宜；评论过 150 就不是零成本能挤进去的位（与预设「白牌铺货测款选品」同一条线）',
    ifFail: '评论已经堆起来，这不是零成本能试的位置',
    how: '看前台评论条数与同词前两页的评论分布',
    ifUnverified: '评论数没采到：先按"能做"推进，上架前必须核',
    read: {from: 'candidate', path: 'reviewCount'},
  }),
  L({
    key: 'product.weightKgMax',
    label: '单件重量',
    kind: '否决',
    value: 1,
    op: 'max',
    unit: 'kg',
    caliber: CALIBER.MEASURED,
    source: 'product_detail 重量；1688 包装重量',
    basis: '精铺靠低运费摊薄风险；超过 1kg 头程+履约吃掉毛利，起订量也大（与预设「低门槛选品筛查」同一条线）',
    ifFail: '太重，运费和起订量都会把试错成本顶上去',
    how: '拿样称重，或问 1688 包装重量',
    ifUnverified: '重量没采到：分档和毛利都算不准，必须补',
    read: {from: 'candidate', path: 'weightKg'},
  }),
  L({
    key: 'product.salesMin',
    label: '月销下限',
    kind: '否决',
    value: 100,
    op: 'min',
    unit: '件',
    caliber: CALIBER.ESTIMATED,
    source: '榜单回包 salesMonthly（平台销量模型估算）',
    basis: 'NARROW 默认月销下限 100：低于这个数，估算噪声比信号大',
    ifFail: '月销太低，估不准',
    how: '看 BSR 走势与库存深度',
    ifUnverified: '月销没采到：需求真伪判不了，按"不做"处理',
    read: {from: 'candidate', path: 'salesMonthly'},
  }),
  L({
    key: 'product.revenueMin',
    label: '月销售额',
    kind: '否决',
    value: 3000,
    op: 'min',
    unit: '美元',
    caliber: CALIBER.DERIVED,
    source: '月销 × 售价（本程序算的）',
    basis: '件数跨价格带不可比，钱可比（NARROW 默认 revenueMin 3000）',
    ifFail: '这个位置的月销售额太小，摊不开固定成本',
    how: '售价 × BSR 反推月销，自己复核一遍',
    ifUnverified: '缺价格或缺月销：算不出来，按"不做"处理',
    read: {from: 'derived', id: 'revenueUsd'},
  }),
  L({
    key: 'market.headroomMin',
    label: '进入余量',
    kind: '否决',
    value: 10,
    op: 'min',
    unit: '%',
    caliber: CALIBER.ESTIMATED,
    source: 'category_report 评论分层 × 月销分布（entry-headroom 算的）',
    basis: '评论不多的品能分到多少类目月销。低于 10% = 类目被老品焊死，新人只能捡渣（与长尾预设同一条线）',
    ifFail: '类目被焊死，低评论的品分不到量',
    how: '看前两页有没有近半年上架、评论 <200 却排在首页的品',
    ifUnverified: '进入余量没算出来：类目结构判不了，这批只能当"待核"',
    read: {from: 'market', path: 'headroom'},
  }),
  L({
    key: 'cap.supplyQuote',
    label: '1688 同款报价',
    kind: '否决',
    value: null,
    op: 'bool',
    unit: '',
    caliber: CALIBER.MEASURED,
    source: 'ali1688 图搜/同款报价（costBasis 有值即视为拿到）',
    basis: '没有报价就算不出到岸成本，整条账断在第一步',
    ifFail: '1688 找不到同款，供应链这条路没通',
    how: '主图去 1688 以图搜货，找到能打样的那家再谈阶梯价',
    ifUnverified: '没有报价：毛利、首单、回本全算不出，硬缺口',
    read: {from: 'supply'},
  }),
  L({
    key: 'capital.cashRequiredUsd',
    label: '首单占用',
    kind: '否决',
    value: 500,
    op: 'max',
    unit: '美元',
    caliber: CALIBER.DERIVED,
    source: 'economics/capital-cycle.mjs（整包到岸 × 整包数）',
    basis: '精铺单 SKU 首单上限 $500（--capital-cap 默认值）：多品分摊，单个压太多就不叫精铺',
    ifFail: '首单要压超过 $500，这不是精铺能承受的单品风险',
    how: '按 150 件试水整包数自己算：整包到岸价 × 整包数',
    ifUnverified: '首单占用算不出（多半没重量或没报价）：钱算不出就不下单',
    read: {from: 'capital'},
  }),
]);

export const JINGPIN_LINES = Object.freeze([
  ...RECON_LINES,
  L({
    key: 'product.priceMin',
    label: '售价下限',
    kind: '否决',
    value: 30,
    op: 'min',
    unit: '美元',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 price',
    basis: '精品要开模/认证/投广告，$30 以下的客单撑不起这套投入（与预设「品牌精品选品」同一条线）',
    ifFail: '客单太低，撑不起精品那套投入',
    how: '看前台到手价与前两页价格带',
    ifUnverified: '售价没采到：精品账一步都算不了',
    read: {from: 'candidate', path: 'priceUsd'},
  }),
  L({
    key: 'product.revenueMin',
    label: '月销售额',
    kind: '否决',
    value: 6000,
    op: 'min',
    unit: '美元',
    caliber: CALIBER.DERIVED,
    source: '月销 × 售价（本程序算的）',
    basis: '单品月销额是"这个品撑不撑得起一个精品项目"的量级线（与预设「品牌精品选品」同一条线）',
    ifFail: '这个单品的量撑不起一个精品项目',
    how: '售价 × BSR 反推月销，自己复核',
    ifUnverified: '缺价格或缺月销：量级判不了，按"不做"处理',
    read: {from: 'derived', id: 'revenueUsd'},
  }),
  L({
    key: 'product.starMin',
    label: '评分',
    kind: '否决',
    value: 4.3,
    op: 'min',
    unit: '星',
    caliber: CALIBER.MEASURED,
    source: '榜单回包 star',
    basis: '精品要长期站住，评分低于 4.3 说明形态有结构性硬伤（与预设「品牌精品选品」同一条线）',
    ifFail: '评分低于 4.3，说明这个形态有结构性硬伤',
    how: '看差评集中在哪：结构/质量，还是物流/描述不符',
    ifUnverified: '评分没采到：去前台看',
    read: {from: 'candidate', path: 'star'},
  }),
  L({
    key: 'product.marginMin',
    label: '毛利率（售价口径）',
    kind: '否决',
    value: 'tier',
    op: 'min',
    unit: '%',
    caliber: CALIBER.DERIVED,
    source: 'economics/unit-economics.mjs（毛利 ÷ 售价，与 ACOS 同分母）',
    basis:
      '按精品档位取线：轻档（现货改造）35% / 中档（开模）45% / 重档（私模认证）55%（knowledge/premium-startup-costs.mjs）',
    ifFail: '毛利达不到这个档位的线，广告一开就亏',
    how: '拿真实报价重算：售价 − 到岸成本 − 佣金 − 履约费',
    ifUnverified: '毛利算不出（多半成本只有相似品估价）：钱算不出来就不投',
    read: {from: 'econ', path: 'marginPct'},
  }),
  L({
    key: 'capital.gapPt',
    label: '广告余量',
    kind: '否决',
    value: 'gapLine',
    op: 'min',
    unit: 'pt',
    caliber: CALIBER.DERIVED,
    source: '毛利可承受的 ACOS − 每单广告费占售价（CPC ÷ 转化率）',
    basis: 'gapPt ≥ 分档线（默认 15pt，精品预设 12pt）。负数 = 广告打不平',
    ifFail: '广告每单就亏，精品靠广告起量这条路走不通',
    how: '查这个词的 CPC 与转化率，按 CPC ÷ 转化率 ÷ 售价 重算',
    ifUnverified: 'CPC 或转化率没采到：广告能不能打平判不了，这是精品生死线',
    read: {from: 'econ', path: 'gapPt'},
  }),
  L({
    key: 'cap.patent',
    label: '专利初筛',
    kind: '否决',
    value: null,
    op: 'bool',
    unit: '',
    caliber: CALIBER.MEASURED,
    source: 'patent_search_from_keyword / 外观图搜',
    basis: '精品要开模改结构，撞外观专利等于把模具钱扔水里；命中 medium 及以上不做',
    ifFail: '专利初筛命中中高风险，开模前必须先过这一关',
    how: '拿产品图去做外观专利图搜（450 额度/次），或委托代理做 FTO',
    ifUnverified: '专利没查：没查不等于没问题，开模前必须查',
    read: {from: 'patent'},
  }),
  L({
    key: 'capital.cashRequiredUsd',
    label: '首单占用',
    kind: '否决',
    value: 1500,
    op: 'max',
    unit: '美元',
    caliber: CALIBER.DERIVED,
    source: 'economics/capital-cycle.mjs + premium-startup-costs.mjs 启动资金区间',
    basis: '精品要备 30–45 天货，$500 首单线对精品不现实（与精品预设 capitalCapUsd 同一条线）',
    ifFail: '首单占用超过 $1500，按精品预算得重算这笔钱够不够',
    how: '按档位重算：首批货款 + 模具/认证 + 首批广告预算',
    ifUnverified: '首单占用算不出：钱算不出来就不投',
    read: {from: 'capital'},
  }),
  L({
    // 变体族不再是"待核"：product_variations 已经在深挖阶段采到（c.variations），
    // 但它没有可追溯的阈值，所以移出硬线、改在卡的「情报」段呈现（card.mjs 的 factsOf）。
    key: 'cap.adData',
    label: '对手广告投放（参考）',
    kind: '参考',
    value: null,
    op: 'bool',
    unit: '',
    caliber: CALIBER.MEASURED,
    source: 'product_sp_ad_structure（深挖阶段已采）',
    basis: '对手在打几个词、几个广告组，决定新品进场要花多少钱抢位置；没有可追溯的阈值，只做情报不做否决',
    ifFail: '',
    how: '看这个 ASIN 的广告结构（已采，见情报段）',
    ifUnverified: '广告结构没采到：进场成本只能按类目 CPC 估',
    read: {from: 'signals', path: 'ads'},
  }),
]);
// 品牌化 = 精品的产品线 + 复购/品牌资产线。复购与品牌词搜索这些数据本轮大多没有，
// 所以它的卡会以"核对清单"为主——这是如实反映，不是没做完。
export const PINPAI_LINES = Object.freeze([
  ...JINGPIN_LINES.filter((l) => !['cap.variations'].includes(l.key)),
  L({
    key: 'market.returnRateMax',
    label: '类目退货率',
    kind: '否决',
    value: 5,
    op: 'max',
    unit: '%',
    caliber: CALIBER.MEASURED,
    source: 'category_report 的 return_rate',
    basis: '品牌化要建复购，退货率高的类目本身就是"买回来就退"的品；5% 是 NARROW 默认线',
    ifFail: '类目退货率偏高，说明这个品买回去容易失望，建不了复购',
    how: '看这个类目 top 品的退货原因与差评',
    ifUnverified: '退货率没采到：复购能不能建立判不了',
    read: {from: 'market', path: 'returnRate'},
  }),
  L({
    key: 'market.newShareMin',
    label: '三个月新品销量占比',
    kind: '参考',
    value: 10,
    op: 'min',
    unit: '%',
    caliber: CALIBER.MEASURED,
    source: 'category_report / extended_report 的新品分层',
    basis: '品牌化要看"这个类目还能不能长出新品牌"；新品占比低于 10% 说明位子早被焊死（NARROW 默认线）',
    ifFail: '',
    how: '看近 3 个月上架的新品销量占比，以及有没有新品牌挤进前 50',
    ifUnverified: '新品占比没采到：类目还有没有新品牌的空间判不了',
    read: {from: 'market', path: 'newShare'},
  }),
]);
/** 三种模式**不是互斥标签**：业内原话是"两套在不同阶段互相衔接的运营方法"，一个卖家可以同时跑多种。 */
export const STRATEGY_NOTE =
  '铺货/精铺/精品不是互斥标签，是阶段与资源分配：卖家通常从铺货起量、转精铺测款、再收口到精品；同一时期也可以同时跑（用不同店铺/团队）。卡上给的是"按这个打法，这批候选里哪些成立"，不是"你只能选一个"。';
/**
 * 选品策略。**策略只决定"选什么品、上多少个"，不决定供应链/品牌/履约**（那三个维度见 modes.mjs）。
 */
export const STRATEGIES = Object.freeze({
  puhuo: Object.freeze({
    id: 'puhuo',
    name: '铺货',
    layer: '运营模式',
    thesis: '大量上架 × 多店铺 × 不打广告 × 低价走量：靠自然流量和覆盖面撞出单',
    whoFor: '预算 1–3 万、以量取胜、能每周上 10–20 个 SKU、常开多个店铺的团队',
    winBy: '覆盖面 × 自然流量',
    skuBand: '几十到几百个（通常多店铺，每店几十个）',
    lines: PUHUO_LINES,
    action: Object.freeze({
      firstBatchUnits: 100,
      pace: '每周上一批，单批 10–20 个新 SKU',
      depth: '不深挖，出单再补',
      adPolicy: '不打广告或只给极低竞价，吃平台自然流量（业内口径，不是平台规则）',
      storePolicy: '常多店铺运作，分散铺货风险',
    }),
    exit: Object.freeze([
      {condition: '上架 30 天零出单', action: '下架，把预算挪给下一个'},
      {condition: '同一供货商连续 3 个品不出单', action: '换供货商'},
      {condition: '店铺退货率明显高于类目线', action: '停上新品，先查品控与描述'},
    ]),
    source: '运营模式划分 + 预设「大众款选品」「白牌铺货测款选品」',
  }),
  jingpu: Object.freeze({
    id: 'jingpu',
    name: '精铺',
    layer: '运营模式',
    thesis: '中等 SKU × 每个品都有一定运营深度 × 测款淘汰：测出来再押，卖不动就撤',
    whoFor: '预算 3–10 万、SKU 控制在 100–300 个、有淘汰纪律的团队',
    winBy: '测试速度 × 淘汰纪律',
    // 2026-12-01 校正：原先写 20–50 个，与业内口径差一个量级；精铺的定位就是"比铺货深、比精品浅"
    skuBand: '100–300 个（业内口径；子型：精铺偏铺 = SKU 更多、类目更分散；精铺偏精 = 更集中、更深）',
    lines: JINGPU_LINES,
    action: Object.freeze({
      firstBatchUnits: 150,
      pace: '每 2 周上一批，单批 ≤3 个新 SKU',
      depth: '入选品深挖算账，算不出不下单',
      adPolicy: '少量精准广告配合自然流量，不靠大规模投放起量',
    }),
    exit: Object.freeze([
      {condition: '上架 14 天无销量', action: '停止补货（黄线）'},
      {condition: '上架 60 天仍无销量', action: '清退'},
      {condition: 'ACOS > 100%', action: '停广告，转自然流量或清货'},
      {condition: '评分跌到 4.0 以下', action: '清退'},
    ]),
    source: '精铺 SKU 100–300 口径 + 精铺偏铺/偏精子型 + 预设「白牌铺货测款选品」「小而美长尾选品」',
  }),
  jingpin: Object.freeze({
    id: 'jingpin',
    name: '精品',
    layer: '运营模式',
    thesis: '少数 SKU × 全链路打磨（选品/供应链/listing/广告/评价/复购）× 广告强推',
    whoFor: '预算 30 万以上、能押 1–5 个 SKU、有改模与广告能力的团队',
    winBy: '单点突破 × 全链路深度',
    skuBand: '1–5 个（少而精，每个都做足产品力）',
    lines: JINGPIN_LINES,
    action: Object.freeze({
      firstBatchUnits: 600,
      pace: '打样 30–45 天 + 备货 30–45 天，一轮验证 3 个月起',
      depth: '必须真报价 + 打样确认',
      adPolicy: '以广告为主要起量手段，ACOS 按阶段设定上限',
    }),
    exit: Object.freeze([
      {condition: '打样 2 轮仍改不出差异点', action: '放弃这个品'},
      {condition: '上架 30 天 ACOS 仍 > 50%', action: '停投，重审视定价与卖点'},
      {condition: '专利/合规出现中高风险', action: '立即停投'},
      {condition: '上架 90 天未进类目前 100', action: '清仓退出'},
    ]),
    source: '精品与铺货的区别 + 全链路（选品/供应链/listing/广告/评价/复购）+ 预设「品牌精品选品」+ PREMIUM_TIERS',
  }),
  pinpai: Object.freeze({
    id: 'pinpai',
    name: '品牌化',
    // 2026-12-01 校正：不是并列的第四种运营模式，是"生态位"（研报口径）
    layer: '生态位',
    thesis: '产品矩阵 × 复购 × 品牌资产：不追单点爆发，追"三年还在卖"',
    whoFor: '预算 50 万以上、能接受 12–24 个月回收、有品牌与内容能力的团队',
    winBy: '复购 × 品牌溢价',
    skuBand: '不固定（围绕一个场景做矩阵）',
    lines: PINPAI_LINES,
    action: Object.freeze({
      firstBatchUnits: 1000,
      pace: '首批打样 + 包装 + 认证 2–3 个月，首年铺 3–6 个 SKU 形成矩阵',
      depth: '供应链要能长期稳定供货，换供应商要重新认证',
      adPolicy: '品牌词与品类词双线投放，长期看的是复购与品牌搜索，不看单月 ACOS',
    }),
    exit: Object.freeze([
      {condition: '12 个月未形成复购（回头客占比 < 10%）', action: '回退到精品打法'},
      {condition: '品牌词搜索量 12 个月不起量', action: '停止品牌投入，转白牌'},
      {condition: '退货率连续 3 个月高于类目线', action: '停售查产品结构'},
    ]),
    source:
      '供应链出海研报（品牌化=更稳定的生态位，但多数品类难形成产品品牌价值）+ 品牌化线：复购/品牌词/矩阵（数据多为核对项）',
  }),
});
export const STRATEGY_IDS = Object.freeze(Object.keys(STRATEGIES));
export function strategyOf(id) {
  return STRATEGIES[String(id ?? '').toLowerCase()] ?? null;
}
export function strategyGateKeys() {
  return [...new Set(Object.values(STRATEGIES).flatMap((s) => s.lines.map((l) => l.key)))];
}
// ── ②③④ 三个维度：只定义"有哪些选项"，怎么选在 modes.mjs ────────────────

/** ② 供应链模式：决定"怎么造、投多少模具钱" */
export const SUPPLY_MODES = Object.freeze({
  spot: Object.freeze({
    id: 'spot',
    name: '现货改款',
    what: '1688 现货 + 换包装/换色/加配件，不开模',
    moldUsd: [0, 0],
    leadDays: [7, 20],
    when: '重量 ≤1kg、单价 ≤$40、1688 有现成款',
  }),
  remold: Object.freeze({
    id: 'remold',
    name: '开模改结构',
    what: '改一处结构（接缝/卡扣/尺寸），小模具',
    moldUsd: [3000, 15000],
    leadDays: [30, 45],
    when: '有明确差评可改、单价 ≥$35、月销额够摊模具',
  }),
  mold: Object.freeze({
    id: 'mold',
    name: '私模定制',
    what: '整套私模 + 包装设计，独占外观',
    moldUsd: [15000, 60000],
    leadDays: [45, 90],
    when: '精品/品牌化，且专利检索干净',
  }),
  factory: Object.freeze({
    id: 'factory',
    name: '工厂直供',
    what: '直接对接工厂做 ODM，最小起订量大',
    moldUsd: [0, 20000],
    leadDays: [30, 60],
    when: '量大、能压起订量、要长期稳定供货',
  }),
});
/** ③ 品牌策略：决定"要不要建品牌资产" */
export const BRAND_MODES = Object.freeze({
  white: Object.freeze({
    id: 'white',
    name: '白牌',
    what: '无品牌或通用品牌，靠价格与 listing 竞争',
    costNote: '无品牌投入',
    when: '评论 <100、无品牌词搜索、走铺货/精铺',
  }),
  own: Object.freeze({
    id: 'own',
    name: '自有品牌',
    what: '注册商标 + 品牌旗舰店 + A+ 内容',
    costNote: '商标 $300–800 + 内容制作',
    when: '精品/品牌化，且类目有复购',
  }),
  licensed: Object.freeze({
    id: 'licensed',
    name: '授权品牌',
    what: '拿 IP/品牌授权做联名',
    costNote: '授权金通常 8–15% 销售额',
    when: '有 IP 资源；无授权一律不做（侵权风险）',
  }),
  follow: Object.freeze({
    id: 'follow',
    name: '跟卖',
    what: '跟随已有品牌 listing 卖同款',
    costNote: '无品牌投入，但价格战',
    when: '有价格优势与稳定货源；跟卖无差异化',
  }),
});

/** ④ 履约方式：决定"谁发货、运费谁承担" */
export const FULFILLMENT_MODES = Object.freeze({
  fba: Object.freeze({
    id: 'fba',
    name: 'FBA / 平台仓',
    what: '入平台仓，平台拣配发货',
    costNote: '仓储费 + 履约费（按尺寸重量分档）',
    when: '轻小件、单价 ≥$15、要 Prime 标',
  }),
  fbm: Object.freeze({
    id: 'fbm',
    name: 'FBM 自发货',
    what: '国内/海外仓直发，自己承担时效',
    costNote: '头程 + 尾程，退货成本自己扛',
    when: '重大件（>2kg）或单价 >$80，平台仓费不划算',
  }),
  overseas: Object.freeze({
    id: 'overseas',
    name: '海外仓',
    what: '先备货到海外仓，本地发货',
    costNote: '仓储 + 本地派送，压货资金大',
    when: '要 3–5 天时效、做复购、重货',
  }),
  platform: Object.freeze({
    id: 'platform',
    name: '平台托管',
    what: 'Temu 全托管 / 半托管等，平台核价与履约',
    costNote: '定价权在平台，毛利被核价压缩',
    when: 'Temu 类平台；要自主定价就走半托管',
  }),
});
