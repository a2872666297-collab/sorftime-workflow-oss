// listing-optimization.mjs — Listing 与流量诊断：平台硬规则（会变的）+ 归因顺序（经验）。
//
// 定位：
//   ① Listing 硬规则是**有期限的合规线**——亚马逊 2026-07-27 起标题限 75 字符，
//      过线的标题会被 AI 建议自动替换。不知道这条就会照着旧经验写长标题。
//   ② "销量差"这件事，语料里 44★ 那条说得最准：**先别动页面**。销量差距多半不是页面和价格，
//      是流量入口和有效成交词没铺开。归因顺序错了，改一百遍主图也没用。
//
// 与另外两份的区别：
//   data-caliber.mjs  → 接口给的字是不是真的（哨兵/窗口）
//   comparability.mjs → 跨平台能不能比
//   本文件           → 页面该怎么看、改之前先查什么
//
// 纪律：
//   ① 官方硬规则标日期与来源，**过期日期不许当规则用**（标题字符数是"某日起生效"，不是永久真理）；
//   ② 没有官方规定的平台，写"平台没规定/未核实"，不许套亚马逊的数；
//   ③ 经验条目来自卖家语料，**只给方向和顺序，不给占比**（语料是个人经历，不是统计样本）。

export const LISTING_AS_OF = '2026-11-27';
export const LISTING_VERSION = 1;

/**
 * 平台硬规则。from 里的日期是**生效日**，不是抓取日；复核时要连同生效日一起核。
 * @type {ReadonlyArray<object>}
 */
export const LISTING_HARD_RULES = Object.freeze([
  {
    id: 'amazon-title-75',
    platform: 'amazon',
    area: '标题',
    rule: '除媒体类目外，标题不超过 75 个字符（含空格）',
    from: '2026-07-27',
    confidence: 'official',
    consequence: '过线标题会被逐步替换成 AI 推荐版本——不是"不展示"，是"你写的标题不再是最终那个"',
  },
  {
    id: 'amazon-item-highlights-125',
    platform: 'amazon',
    area: 'Item Highlights',
    rule: 'Item Highlights 不超过 125 个字符',
    from: '2026-07-27',
    confidence: 'official',
    consequence: '和标题一起按 75 / 125 两条线自动收敛',
  },
  {
    id: 'amazon-title-rollout',
    platform: 'amazon',
    area: '标题',
    rule: '2026-02-12 到 2026-05-31 按类目分批切换到新标题格式',
    from: '2026-02-12',
    confidence: 'official',
    consequence: '新旧格式并存的窗口已经过去；现在看到的类目差异属于历史残留，不是"我的类目例外"',
  },
  {
    id: 'amazon-main-image-bg',
    platform: 'amazon',
    area: '主图',
    rule: '纯白背景 RGB(255,255,255)，无渐变、无背景投影、无道具',
    from: null,
    confidence: 'official',
    consequence: '主图不合格直接影响展示资格，不是"转化差一点"的问题',
  },
  {
    id: 'amazon-main-image-fill',
    platform: 'amazon',
    area: '主图',
    rule: '商品占画面 85%（部分页面写 85–100%），整品在框内、不裁切',
    from: null,
    confidence: 'official',
    consequence: '填充率不足是最常见的"明明拍了却不像官方图"的原因',
  },
  {
    id: 'amazon-main-image-px',
    platform: 'amazon',
    area: '主图',
    rule: '最长边 ≥1000 像素才有放大镜（zoom）',
    from: null,
    confidence: 'official',
    consequence: '不到 1000px 就没有放大功能，等于把细节体验让给对手',
  },
  {
    id: 'amazon-main-image-clean',
    platform: 'amazon',
    area: '主图',
    rule: '主图不许出现文字、水印、logo、边框、促销信息',
    from: null,
    confidence: 'official',
    consequence: '第二张以后可以加信息图，主图不行',
  },
  {
    id: 'amazon-affiliate-vine',
    platform: 'amazon',
    area: '评价',
    rule: '品牌备案且评论少于 30 条的 ASIN 可以报 Vine（官方渠道）',
    from: null,
    confidence: 'official',
    consequence: '被要求"不能刷评"时，这是合规的替代路径，别把"不能买评"理解成"不能有评价"',
  },
]);

/** 各平台标题有没有公开字符上限。**没核实的写 null，不许套亚马逊的数** */
export const TITLE_LIMITS = Object.freeze({
  amazon: {chars: 75, from: '2026-07-27', itemHighlights: 125, confidence: 'official'},
  walmart: null, // 未核实：不要拿亚马逊的 75 去量 Walmart
  shopee: null, // 未核实
  tiktok: null, // 未核实
  temu: null, // 未核实
});

const norm = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * 量一下标题。到日子了才按新线判，没到日子按"即将生效"提示。
 *
 * @param {object} p
 * @param {string} p.title
 * @param {string} [p.platform='amazon']
 * @param {Date|string} [p.today]
 * @returns {{ok:boolean|null, length:number, limit:number|null, status:string, note:string}}
 *   status: ok / over / not_yet / unknown / empty
 */
export function checkTitle({title, platform = 'amazon', today = new Date()} = {}) {
  const text = norm(title);
  const length = [...text].length;
  if (!text) return {ok: null, length: 0, limit: null, status: 'empty', note: '没有标题，判不了'};
  const limit = TITLE_LIMITS[String(platform).toLowerCase()];
  if (!limit) {
    return {
      ok: null,
      length,
      limit: null,
      status: 'unknown',
      note: `${platform} 的标题字符上限本次没核实，不套亚马逊的 75 —— 要用就先查官方页并回填 TITLE_LIMITS`,
    };
  }
  const now = today instanceof Date ? today : new Date(today);
  const effective = new Date(`${limit.from}T00:00:00`);
  if (Number.isNaN(now.getTime()))
    return {ok: null, length, limit: limit.chars, status: 'unknown', note: '日期无效，判不了'};
  if (now < effective) {
    return {
      ok: length <= limit.chars,
      length,
      limit: limit.chars,
      status: 'not_yet',
      note: `新标题规范 ${limit.from} 才生效，现在量的是"上线后会不会过线"（当前 ${length} 字符 / 上限 ${limit.chars}）`,
    };
  }
  if (length > limit.chars) {
    return {
      ok: false,
      length,
      limit: limit.chars,
      status: 'over',
      note: `标题 ${length} 字符，超 ${length - limit.chars} 个；${limit.from} 起上限 ${limit.chars}，过线的会被 AI 推荐标题逐步替换`,
    };
  }
  return {ok: true, length, limit: limit.chars, status: 'ok', note: `标题 ${length} 字符，在上限 ${limit.chars} 以内`};
}

/**
 * 主图自检。只判"给了的事实"，没给的写"没给"——不猜。
 * @param {{whiteBackground?:boolean, fillPct?:number, longestPx?:number, hasText?:boolean}} p
 */
export function checkMainImage({whiteBackground = null, fillPct = null, longestPx = null, hasText = null} = {}) {
  const findings = [];
  if (whiteBackground === false) findings.push({level: 'hard', id: 'bg', msg: '主图不是纯白底：不合规，影响展示资格'});
  if (fillPct !== null && Number.isFinite(fillPct) && fillPct < 85) {
    findings.push({
      level: 'hard',
      id: 'fill',
      msg: `商品占画面 ${fillPct}%，低于 85% 下限（官方要求 85%，部分页面写 85–100%）`,
    });
  }
  if (longestPx !== null && Number.isFinite(longestPx) && longestPx < 1000) {
    findings.push({level: 'hard', id: 'px', msg: `最长边 ${longestPx}px，不到 1000 就没有放大镜`});
  }
  if (hasText === true)
    findings.push({level: 'hard', id: 'text', msg: '主图带文字/水印/促销信息：不合规（第二张以后才可以）'});
  const known = [whiteBackground, fillPct, longestPx, hasText].filter((v) => v !== null).length;
  return {
    findings,
    checked: known,
    ok: findings.length === 0 && known > 0,
    note:
      known === 0
        ? '主图的合规要素一项都没给，判不了（不是"合规"）'
        : findings.length
          ? '有硬项不合格'
          : '已给的项都合格',
  };
}

/**
 * 销量差的归因顺序（经验，来自卖家语料 44★ 那条：产品/价格/页面都差不多，销量却差几倍）。
 *
 * 关键纪律：**别把"自然词数量多"直接等同于销量原因**。要放到同一个完整周期里比这几项，
 * 页面和价格排在后面——顺序错了，改一百遍主图也没用。
 */
export const DIAGNOSIS_ORDER = Object.freeze([
  {
    step: 1,
    key: 'trafficEntries',
    what: '流量入口：自然词数量、核心词排名区间',
    why: '销量差距最先出在能被搜到的词上，不在页面上',
    ask: '两个链接放进同一个完整周期比，不要拿这周对那周',
  },
  {
    step: 2,
    key: 'keywordQuality',
    what: '词的成色：每个词的搜索量、点击份额、购买份额',
    why: '竞品多一千个词，如果多是低搜索量、低相关，那不是原因',
    ask: '看份额，不看条数',
  },
  {
    step: 3,
    key: 'organicOrderShare',
    what: '自然订单占比',
    why: '自然单占比低说明还在靠广告买流量，页面不是瓶颈',
    ask: '广告占比高的先把广告结构查完再看页面',
  },
  {
    step: 4,
    key: 'page',
    what: '页面本身：主图、标题、五点、A+、视频、评价质量',
    why: '前面三项都排除了才轮到页面',
    ask: '近期评价权重比历史评价高（新的评论算法），带图差评对转化杀伤最大',
  },
]);

/** 常见误区：照着这些改，等于把预算花在不是原因的地方 */
export const LISTING_FALLACIES = Object.freeze([
  {
    id: 'word-count',
    claim: '竞品自然词多，所以它卖得好',
    why: '词多不等于词有效；低搜索量、低相关的词不带来成交',
    instead: '比同周期下的核心词排名区间、点击份额、购买份额',
  },
  {
    id: 'page-first',
    claim: '卖不动先改主图和标题',
    why: '页面只影响"点进来之后"，影响不了"能不能被搜到"',
    instead: '先查流量入口与有效成交词，再谈页面',
  },
  {
    id: 'review-count-only',
    claim: '对手评论多所以赢',
    why: '新评论权重高于历史评论，数量不是全部',
    instead: '看近期评论质量与是否带图差评',
  },
  {
    id: 'no-discount',
    claim: '不让降价就没法拉动',
    why: '券标和专享折扣对红海标品的点击有帮助，且不用改标价',
    instead: '先谈优惠券 / 专享折扣 / Vine（品牌备案且评论 <30 条）',
  },
]);

/**
 * 给一份档案/报告用的 Listing 提示：哪些是硬线、哪些只是经验。
 * @param {{platform?:string, title?:string, mainImage?:object, today?:Date|string}} p
 */
export function renderListingNotes({platform = 'amazon', title = null, mainImage = null, today = new Date()} = {}) {
  const L = [];
  const t = title ? checkTitle({title, platform, today}) : null;
  if (t) L.push(`- 标题：${t.note}`);
  if (mainImage) {
    const m = checkMainImage(mainImage);
    for (const f of m.findings) L.push(`- 主图（硬线）：${f.msg}`);
    if (!m.findings.length) L.push(`- 主图：${m.note}`);
  }
  const rules = LISTING_HARD_RULES.filter((r) => r.platform === platform);
  if (rules.length)
    L.push(
      `- 这个平台有 ${rules.length} 条已核实的 Listing 硬规则（标题 ${TITLE_LIMITS[platform]?.chars ?? '未核实'} 字符 / 主图规范），写操作建议前先对一遍`,
    );
  if (platform !== 'amazon') L.push(`- 注意：非亚马逊平台的标题上限本次没核实，**不要套亚马逊的 75 字符**`);
  return L;
}

/** 自检：硬规则不挂出处字段、有后果说明，经验条目都不是百分比 */
export function listingAudit() {
  const problems = [];
  for (const r of LISTING_HARD_RULES) {
    if (r.source !== undefined) problems.push(`${r.id} 不该再挂 source 字段（出处已移除）`);
    if (!['official', 'documented', 'consensus'].includes(r.confidence))
      problems.push(`${r.id} 的 confidence 不合法：${r.confidence}`);
    if (!r.consequence) problems.push(`${r.id} 没写"违反了会怎样"——没后果的规则没人会守`);
  }
  for (const [platform, limit] of Object.entries(TITLE_LIMITS)) {
    if (limit && !limit.confidence) problems.push(`${platform} 的标题上限没标置信度`);
  }
  // 语料派生的条目一律不许出现百分比：那是"编占比"，本项目明令禁止
  const corpusish = [...LISTING_FALLACIES, ...DIAGNOSIS_ORDER]
    .map((x) => `${x.why ?? ''}${x.instead ?? ''}${x.what ?? ''}`)
    .join(' ');
  if (/\d+\s*%/.test(corpusish)) problems.push('经验条目里出现了百分比——语料是个人经历，不是统计样本，不许编占比');
  return {ok: problems.length === 0, problems, asOf: LISTING_AS_OF, count: LISTING_HARD_RULES.length};
}
