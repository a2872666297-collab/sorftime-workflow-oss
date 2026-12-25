// differentiation.mjs — 差评主题 → 可改方向（纯函数：不取数、不写盘、不看时间）。
//
// 职责：
//   report.mjs 现在只把差评主题原样渲染（topNegative 的 topic 列成一串），卖家看完只知道
//   "被骂了什么"，不知道"该改哪里"。而"改哪里"最容易被模型临场发挥——所以把它固化成
//   "关键词 → 方向"的映射表：命中了才给方向，没命中就只给抱怨并写明映射表没覆盖。
//
// 复用而不是另造一套：
//   主题 id 复用 knowledge/return-reasons.mjs 的分类（size_fit / quality_defect /
//   expectation_gap / shipping_damage），basis 只引用仓库已有知识（return-reasons /
//   failure-patterns / return-rate-benchmarks）；知识层没有专项的两类（气味、清洁）也在
//   basis 里写明"没有专项"，不编行业数据、不写占比。
//
// 四条纪律：
//   1. 不改 analyzeCustomersSay：它给什么字段就用什么字段，mention/positive 缺就是 null，
//      不拿 0 补、不猜。
//   2. 方向只从 THEME_ACTIONS 来；没命中不硬编，note 里报"有 N 条抱怨没有对应方向"。
//   3. 没数据 ≠ 没有抱怨：没采到就 ok:false 并说明，complaints/hints 返回 null，
//      绝不返回 [] 冒充"没有抱怨"。
//   4. 纯函数：无 IO、无 Date、无随机、不修改入参；同一输入永远同一输出。

/** 口径：这不是改款方案 */
const CALIBER =
  '这是用户原话主题的归纳，不是改款方案：方向只说明该往哪个维度排查，改不改得动、改完有没有效，要按退货原因和实际样品验证';

/** 没数据时的唯一文案（测试与调用方都按这句识别"没采到"） */
const NO_DATA_NOTE = '评论主题没采到（product_customers_say 无返回），改款线索只能等有数据或看竞品差评';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 只认有限数字：字符串/布尔/NaN 一律当"没给"（不替接口猜） */
const finiteNumber = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * 关键词 → 方向。审计入口：导出本表，测试会核对每个维度都有方向、每条方向都带 basis。
 *
 * 匹配规则：按表内顺序，先看 topic 再看 group（topic 更具体）；同一主题命中第一条就停。
 * 因此越具体的维度放越前，quality_defect 兜底各类"质量/做工"抱怨。
 *
 * 字段：
 *   theme     主题 id（能复用 return-reasons 的就复用；新维度另起英文 id）
 *   label     人话维度名（给报告用）
 *   match     正则数组，命中 topic/group 任一即算命中（英文用词边界防误伤，中文直接匹配）
 *   action    一句可执行的中文方向（"改哪里、怎么改"，不是"注意质量"这种空话）
 *   basis     改动依据：只引用仓库已有知识，不编占比、不编行业数据
 */
export const THEME_ACTIONS = Object.freeze([
  {
    theme: 'size_fit',
    label: '尺寸 / 大小',
    match: [
      /\bsizes?\b/i,
      /\bsizing\b/i,
      /\bfits?\b/i,
      /\bfitting\b/i,
      /\btoo (?:small|big|large|tight|loose|narrow|wide)\b/i,
      /\bdimensions?\b/i,
      /\bmeasurements?\b/i,
      // "weight capacity" 归承重类，这里排除，免得尺寸类抢占
      /(?<!weight )\bcapacity\b/i,
      /\bheight\b/i,
      /\bwidth\b/i,
      /\bdepth\b/i,
      /尺寸|大小|偏小|偏大|规格|容量|装不下|放不进/,
    ],
    action: '尺寸/容量被抱怨 → 给实测尺寸表与主图参照物，规格能加一档就加一档；别只改文案',
    basis:
      'return-reasons.mjs size_fit（买家按尺码表/图片判断能装，收到发现不行；改法是实测尺码表 + 主图参照物 + 适配对照图）；failure-patterns.mjs fit_issue：差评集中在尺寸/适配不符',
  },
  {
    theme: 'quality_defect',
    label: '材质 / 做工 / 厚度',
    match: [
      /\bquality\b/i,
      /\bdurab(?:le|ility)\b/i,
      /\bmaterials?\b/i,
      /\bthickness\b/i,
      /\bthin\b/i,
      /\bflimsy\b/i,
      /\bcraftsmanship\b/i,
      /\bbroke\b/i,
      /\bstopped working\b/i,
      /\bfell apart\b/i,
      /\bcheaply made\b/i,
      /\bdefective\b/i,
      /\bpeel(?:ing|ed|s)?\b/i,
      /\bfad(?:e|ed|es|ing)\b/i,
      /质量|做工|材质|厚度|太薄|不耐用|坏了|用几次就|掉色|褪色|脱胶/,
    ],
    action: '材质/做工被抱怨 → 先抽检批次、能换供应商就换；掉色/脱胶这类表面处理，写质保挡不住，得改工艺',
    basis:
      'return-reasons.mjs quality_defect（掉色/脱胶/电镀褪色；唯一长期有效的办法是换供应商或加出货抽检）；failure-patterns.mjs durability_complaint：差评集中在"很快就坏"',
  },
  {
    theme: 'assembly',
    label: '安装 / 组装',
    match: [
      /\bassembly\b/i,
      /\bassembl(?:e|ed|ing)\b/i,
      /\binstall(?:ation|ing|ed)?\b/i,
      /\bset ?up\b/i,
      /\bput together\b/i,
      /\binstructions?\b/i,
      /\bhardware\b/i,
      /安装|组装|拼装|说明书|零件|装不上/,
    ],
    action: '安装/组装被抱怨 → 补图解说明书和安装视频，零件做防呆或预装；说明书问题改图文，装不上属结构问题',
    basis:
      'failure-patterns.mjs low_star_high_sales.verify 把"装配"列为差评要看的归因之一；return-reasons.mjs size_fit.whenLikely 把"需要安装或适配的品"列为高发',
  },
  {
    theme: 'leak_seal',
    label: '漏水 / 密封',
    match: [
      /\bleak(?:s|ed|ing|age|y)?\b/i,
      /\bseal(?:s|ed|ing)?\b/i,
      /\bwatertight\b/i,
      /\bspill(?:s|ed|ing)?\b/i,
      /漏水|漏液|渗水|密封|漏了/,
    ],
    action: '漏水/密封被抱怨 → 查密封圈材质与结构，出货前做倒置/静置测试；别只在详情页写"防漏"',
    basis:
      'return-reasons.mjs shipping_damage（what 写"运输途中漏液"，whenLikely 列"液体"）；failure-patterns.mjs fragile_high_return 用 /leak/ 命中破损类',
  },
  {
    theme: 'sturdiness',
    label: '承重 / 稳固',
    match: [
      /\bsturdy\b/i,
      /\bsturdiness\b/i,
      /\bstab(?:le|ility)\b/i,
      /\bunstable\b/i,
      /\bwobbl(?:e|es|y|ing)\b/i,
      /\bshak(?:e|es|y|ing)\b/i,
      /\btips? over\b/i,
      /\bcollaps(?:e|ed|ing)\b/i,
      /\bweight (?:capacity|limit)\b/i,
      /\bhold(?:s|ing)? (?:weight|up)\b/i,
      /\brickety\b/i,
      /承重|稳固|不稳|晃|摇晃|倾倒|塌/,
    ],
    action: '承重/稳固被抱怨 → 标清承重上限与固定方式，加宽底座或配固定件；结构撑不住别靠文案解释',
    basis:
      'return-reasons.mjs quality_defect.whenLikely 把"五金与承重件"列为质量高发；承重/稳固属结构问题，不靠 listing 文案解决',
  },
  {
    theme: 'shipping_damage',
    label: '包装 / 破损',
    match: [
      /\bpackag(?:e|es|ing)\b/i,
      /\bdamag(?:e|ed|es|ing)\b/i,
      /\bcrack(?:s|ed|ing)?\b/i,
      /\bsmash(?:ed|es|ing)?\b/i,
      /\bdent(?:ed|s|ing)?\b/i,
      /\bbent\b/i,
      /\bcrush(?:ed|es|ing)?\b/i,
      /\bbroken\b/i,
      /包装|破损|压坏|摔坏|碎裂|裂了/,
    ],
    action: '包装/破损被抱怨 → 改内衬、护角、分格，先做跌落测试；包装成本通常低于退一单',
    basis:
      'return-reasons.mjs shipping_damage（运输压坏/摔碎/漏液；改法是内衬、护角、分格）；return-rate-benchmarks.mjs 家具/大件 note：退货率高常因运输破损',
  },
  {
    theme: 'expectation_gap',
    label: '颜色 / 色差 / 图文不符',
    match: [
      /\bnot as (?:pictured|described|shown|expected)\b/i,
      /\blooks? (?:cheap|different)\b/i,
      /\bcheap looking\b/i,
      /\bcolors?\b/i,
      /\bcolours?\b/i,
      /\bsmaller than\b/i,
      /\blarger than\b/i,
      /颜色|色差|图文不符|和图片不一样|描述不符|货不对板|色不对/,
    ],
    action: '颜色/色差被抱怨 → 主图补实拍（尤其颜色），把色差范围写进详情；渲染图撑不起真实颜色',
    basis:
      'return-reasons.mjs expectation_gap（what 列"颜色、质感、大小、配件数量"；改法要求主图补实拍尤其颜色）；failure-patterns.mjs expectation_gap：差评集中在"和图片/描述不符"',
  },
  {
    theme: 'odor',
    label: '气味',
    match: [
      /\bodou?rs?\b/i,
      /\bsmell(?:s|ed|ing|y)?\b/i,
      /\bscent(?:s|ed)?\b/i,
      /\bstink(?:s|y)?\b/i,
      /气味|异味|味道|刺鼻|发臭/,
    ],
    action: '气味被抱怨 → 先查材料/助剂与批次，做开封散味测试；能改材料就改，改不了在 listing 里说清',
    basis:
      '本仓库知识层没有"气味"专项；return-reasons.mjs quality_defect 把"低价供应链未经抽检"列为质量高发，气味按材料/助剂批次问题归质量类',
  },
  {
    theme: 'cleanability',
    label: '清洁 / 难洗',
    match: [
      /\bclean(?:ing|ability|er|ers)?\b/i,
      /\bwash(?:able|ing|ed|es)?\b/i,
      /\bdishwasher\b/i,
      /清洁|清洗|难洗|洗不干净|不好打理/,
    ],
    action: '清洁/难洗被抱怨 → 能拆洗就改结构（可拆内衬/大开口），不能就在图文里写清清洁方式；别把"易清洁"当卖点硬喊',
    basis:
      '本仓库知识层没有"清洁难度"专项；按 return-reasons.mjs 的 fixable 分类，先改图文说清清洁方式，结构可拆洗再动供应链',
  },
  {
    theme: 'compatibility',
    label: '兼容 / 适配',
    match: [
      /\b(?:in)?compatib(?:le|ility)\b/i,
      /\bworks? with\b/i,
      /\breplacement (?:for|part)\b/i,
      /兼容|适配|适用于|不适配|装不进|配不上/,
    ],
    action: '兼容/适配被抱怨 → 把"能装什么/不能装什么"做成两张对照图，写清不适配的型号；别让买家自己猜',
    basis:
      'return-reasons.mjs size_fit.whenLikely 把"需要安装或适配的品"列为高发，actions 里要求把"能装什么/不能装什么"写成对照图；failure-patterns.mjs fit_issue 同组',
  },
]);

/** 从多个候选数组里取第一个非空主题数组；一个数组都没有返回 null，只有空数组返回 [] */
function pickTopicList(...candidates) {
  let sawArray = false;
  for (const list of candidates) {
    if (!Array.isArray(list)) continue;
    sawArray = true;
    if (list.length) return list;
  }
  return sawArray ? [] : null;
}

/** 按 negative 降序；同分用 mention 降序、topic 升序兜底，保证同一输入结果稳定 */
function compareComplaints(a, b) {
  if (b.negative !== a.negative) return b.negative - a.negative;
  const am = a.mention ?? -1;
  const bm = b.mention ?? -1;
  if (bm !== am) return bm - am;
  const at = String(a.topic ?? '');
  const bt = String(b.topic ?? '');
  return at < bt ? -1 : at > bt ? 1 : 0;
}

/** 一条抱怨 → 命中的方向；按 topic → group、表内顺序匹配，返回 null 表示映射表没覆盖 */
function matchTheme(complaint) {
  const fields = [
    ['topic', complaint.topic],
    ['group', complaint.group],
  ];
  for (const [field, raw] of fields) {
    if (typeof raw !== 'string' || !raw) continue;
    for (const theme of THEME_ACTIONS) {
      for (const re of theme.match) {
        const hit = raw.match(re);
        if (hit) return {theme: theme.theme, action: theme.action, matchedOn: `${field}「${hit[0]}」`};
      }
    }
  }
  return null;
}

/** 拼 note：取数口径 + 样本薄 + 未覆盖，三段都只在成立时出现 */
function buildNote({negativeTotal, shown, thinSample, totalMentions, unmatched}) {
  const bits = [];
  if (negativeTotal > 0) {
    bits.push(`负向主题共 ${negativeTotal} 条，按提及数取前 ${shown} 条`);
  } else {
    bits.push('评论主题里没有负向提及——数据在，只是这批主题没有差评可归因');
  }
  if (thinSample) {
    bits.push(
      totalMentions !== null
        ? `提及样本只有 ${totalMentions} 条，排名不能当结论`
        : '提及样本很薄（条数没给），排名不能当结论',
    );
  }
  if (unmatched > 0) bits.push(`有 ${unmatched} 条抱怨没有对应方向（映射表没覆盖）`);
  return bits.join('；');
}

/** 没采到数据：返回 null 而不是空数组，避免被读成"没有抱怨" */
function noDataResult() {
  return {
    ok: false,
    complaints: null,
    hints: null,
    thinSample: null,
    note: NO_DATA_NOTE,
    caliber: CALIBER,
  };
}

/** 采到了主题、但没有负向提及：ok:true 的空结果（与"没采到"分开） */
function emptyResult({thinSample, totalMentions}) {
  return {
    ok: true,
    complaints: [],
    hints: [],
    thinSample: thinSample === true,
    note: buildNote({negativeTotal: 0, shown: 0, thinSample, totalMentions, unmatched: 0}),
    caliber: CALIBER,
  };
}

/**
 * 把 analyzeCustomersSay 的返回压成"抱怨 TOP N + 可改方向"。
 *
 * @param {object|null} analysis analyzeCustomersSay 的返回；也认 {rec:{topics,totals}} 与
 *   {analysis:{...}} 两种嵌套形状（防御用，字段没给就不猜）
 * @param {{maxComplaints?:number, maxHints?:number}} [options]
 *   maxComplaints 抱怨最多几条（默认 3）；maxHints 方向最多几条（默认 3，同一 theme 只出一次）
 * @returns {{ok:boolean, complaints:Array<object>|null, hints:Array<object>|null,
 *   thinSample:boolean|null, note:string, caliber:string}}
 *   complaints 每项 {topic, group, negative, mention, positive}；hints 每项 {theme, action, matchedOn}。
 *   没采到数据时 complaints/hints 为 null，不是 []。
 */
export function differentiationClues(analysis, {maxComplaints = 3, maxHints = 3} = {}) {
  const outer = isObject(analysis) ? analysis : {};
  const rec = isObject(outer.rec) ? outer.rec : {};
  const inner = isObject(outer.analysis) ? outer.analysis : {};

  const topicList = pickTopicList(
    outer.topics,
    outer.topNegative,
    rec.topics,
    rec.topNegative,
    inner.topics,
    inner.topNegative,
  );
  const totalMentions =
    finiteNumber(outer.totalMentions) ??
    finiteNumber(rec.totals?.mention) ??
    finiteNumber(rec.totalMentions) ??
    finiteNumber(inner.totalMentions);
  const thinSample = [outer, rec, inner].some((o) => o.thinSample === true);

  // 没有主题数组：先分清"没采到"和"有数据但没负向"——后者可能只有正负向汇总
  if (!topicList || !topicList.length) {
    const hasPositive = [outer.topPositive, rec.topPositive, inner.topPositive].some(
      (list) => Array.isArray(list) && list.length > 0,
    );
    const hasEvidence = hasPositive || (totalMentions !== null && totalMentions > 0);
    return hasEvidence ? emptyResult({thinSample, totalMentions}) : noDataResult();
  }

  // 只认 negative > 0 的主题；mention/positive 没给就 null，不补 0
  const negativeTopics = topicList
    .map((t) => ({
      topic: t?.topic ?? null,
      group: t?.group ?? null,
      mention: finiteNumber(t?.mention),
      positive: finiteNumber(t?.positive),
      negative: finiteNumber(t?.negative),
    }))
    .filter((t) => t.negative !== null && t.negative > 0)
    .sort(compareComplaints);

  const complaintLimit = Number.isInteger(maxComplaints) && maxComplaints >= 0 ? maxComplaints : 3;
  const hintLimit = Number.isInteger(maxHints) && maxHints >= 0 ? maxHints : 3;
  const complaints = negativeTopics.slice(0, complaintLimit);

  const seenThemes = new Set();
  const hints = [];
  let unmatched = 0;
  for (const complaint of complaints) {
    const hit = matchTheme(complaint);
    if (!hit) {
      unmatched += 1;
      continue;
    }
    // 同一 theme 只出一条：高 negative 的抱怨先到先得
    if (seenThemes.has(hit.theme)) continue;
    if (hints.length >= hintLimit) continue;
    seenThemes.add(hit.theme);
    hints.push({theme: hit.theme, action: hit.action, matchedOn: hit.matchedOn});
  }

  return {
    ok: true,
    complaints,
    hints,
    thinSample: thinSample === true,
    note: buildNote({
      negativeTotal: negativeTopics.length,
      shown: complaints.length,
      thinSample: thinSample === true,
      totalMentions,
      unmatched,
    }),
    caliber: CALIBER,
  };
}
