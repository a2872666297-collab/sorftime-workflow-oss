// review-pain.mjs — 差评原文痛点主题规则归类（阶段 4 纯函数，0 接口调用）
// 数字全部由正则对原评论可复算；词典是自定规则（非平台分类、非 AI 语义），非英文评论可能漏匹配。
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const sliceText = (s, n) => {
  const str = String(s ?? '').trim();
  return str.length > n ? `${str.slice(0, n)}…` : str || null;
};

// 英文词边界正则（不带 g flag，保证反复 test 无 lastIndex 状态污染）
export const PAIN_THEMES = Object.freeze([
  {
    key: 'durability',
    label: '易坏/断裂/开胶',
    re: /\b(broke|broken|shatter\w*|crack\w*|split\w*|snap(?:ped|s)?|fell apart|fall(?:s|ing)? apart|breaks? (?:easily|apart)|came apart|coming apart|peeling|peeled)\b/i,
  },
  {
    key: 'material_quality',
    label: '材质单薄/做工廉价/不结实',
    re: /\b(flimsy|thin plastic|thin material|cheaply made|poor quality|low quality|cheap quality|weak material|not sturdy|sturdy enough|cheap plastic|deformed|deformation|too soft|warped)\b/i,
  },
  {
    key: 'size_fit',
    label: '尺寸/适配不符',
    re: /\b(too small|too big|too large|too short|too tall|wrong size|doesn'?t fit|do not fit|did not fit|does not fit|not fit|smaller than (?:expected|pictured|advertised)|larger than (?:expected|pictured|advertised)|shorter than|narrower than|only \d+(?:\.\d+)?\s*(?:cm|mm|inches?))\b/i,
  },
  {
    key: 'assembly_parts',
    label: '难安装/缺零件/说明不清',
    re: /\b(assembl\w*|instructions?|installation|installing|hard to (?:install|put together)|difficult to (?:install|assemble)|missing (?:part|parts|piece|pieces|screw|screws|hardware)|no instructions)\b/i,
  },
  {
    key: 'functionality',
    label: '功能失效/达不到预期效果',
    re: /\b(doesn'?t work|does not work|do not work|not working|stopped working|stop working|no longer work\w*|won'?t (?:turn|open|close|stay|hold|work)|fails? to|malfunction\w*|useless)\b/i,
  },
  {
    key: 'packaging_damage',
    label: '包装简陋/到货破损/划痕凹陷',
    re: /\b(packaging (?:was|is|poor|bad)|poor packaging|terrible packaging|packing was|arrived (?:broken|damaged)|damaged in (?:shipping|transit|the box)|dented|scratched|crushed)\b/i,
  },
  {
    key: 'lid_seal',
    label: '盖合/密封/漏水漏气',
    re: /\b(lids? (?:don'?t|doesn'?t|won'?t|do not|does not)|doesn'?t (?:close|seal|stay closed)|won'?t (?:close|stay closed)|not airtight|leaks?|leaking|leaked|pops open|keeps? (?:popping|coming) open)\b/i,
  },
  {
    key: 'odor',
    label: '异味/刺鼻气味',
    re: /(?<!no )(?<!not )\b(smells? (?:bad|awful|terrible|strong|weird|chemicals?|plastic)|smells? like (?:chemicals?|plastic)|horrible smell|bad smell|strong smell|smelly|stinks?|stinky|strong odou?r|bad odou?r|chemical odou?r|foul odou?r)\b/i,
  },
  {
    key: 'not_as_described',
    label: '与图片/描述/预期不符',
    re: /\b(not as (?:described|pictured|shown|advertised)|misleading|false advertising|not what (?:i|we) (?:expected|thought)|nothing like the picture|different colou?r (?:than|from)|colou?r is (?:different|off)|not (?:a |an )?(?:true|real|full))\b/i,
  },
  {
    key: 'value_return',
    label: '不值这个价/退货意向',
    re: /\b(waste of money|overpriced|not worth (?:the|it)|wouldn'?t recommend|do not recommend|returning (?:it|this)|sending (?:it|this) back|want a refund|money back)\b/i,
  },
]);

/** 差评原文痛点主题归类（分母 = 本页评论里 1–3 星的条数；非互斥规则，数字可复算） */
export function analyzeReviewPainPoints(rec, opts = {}) {
  if (!rec || !Array.isArray(rec.reviews)) {
    return {state: 'unavailable', ok: false, reason: rec?.reason ?? '未取到评论原文', themes: []};
  }
  const totalReturned = rec.reviews.length;
  const lowStar = rec.reviews.filter((r) => typeof r.star === 'number' && r.star >= 1 && r.star <= 3);
  const base = {
    reviewType: rec.reviewType ?? null,
    totalReturned,
    lowStarCount: lowStar.length,
    starDistribution: {
      s1: lowStar.filter((r) => r.star === 1).length,
      s2: lowStar.filter((r) => r.star === 2).length,
      s3: lowStar.filter((r) => r.star === 3).length,
    },
  };
  if (!totalReturned) {
    return {...base, state: 'unavailable', ok: false, reason: '本页接口未返回评论（写缺，不当 0 痛点）', themes: []};
  }
  if (!lowStar.length) {
    return {
      ...base,
      state: 'pending',
      ok: false,
      reason: `本页取回 ${totalReturned} 条但无 1–3 星差评，差评痛点判不了（不拿好评凑数）`,
      themes: [],
    };
  }
  const baseCount = lowStar.length;
  const themeRows = PAIN_THEMES.map((t) => {
    const hits = lowStar.filter((r) => t.re.test(`${r.title ?? ''}\n${r.body ?? ''}`));
    return {
      key: t.key,
      label: t.label,
      count: hits.length,
      shareOfLowStarPct: round1((hits.length / baseCount) * 100),
      examples: hits.slice(0, 2).map((r) => ({
        date: r.date ?? null,
        star: r.star,
        title: sliceText(r.title, 80),
        quote: sliceText(r.body, 180),
      })),
    };
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const unmatched = lowStar.filter((r) => !PAIN_THEMES.some((t) => t.re.test(`${r.title ?? ''}\n${r.body ?? ''}`)));
  const th =
    Number.isFinite(Number(opts.thinSampleThreshold)) && Number(opts.thinSampleThreshold) >= 0
      ? Number(opts.thinSampleThreshold)
      : 30;
  return {
    ...base,
    state: 'passed',
    ok: true,
    baseCount,
    thinSample: baseCount < th,
    matchedAnyCount: baseCount - unmatched.length,
    unmatchedCount: unmatched.length,
    themes: themeRows.filter((t) => t.count > 0),
    allThemes: themeRows,
    unmatchedExamples: unmatched
      .slice(0, 3)
      .map((r) => ({date: r.date ?? null, star: r.star, title: sliceText(r.title, 80), quote: sliceText(r.body, 180)})),
    basis:
      `分母 = 本次取回的一页评论中 1–3 星共 ${baseCount} 条（非商品全部评论；星级分布也是这页样本分布，不当整体星级分布）；` +
      `归类为英文关键词/短语自定规则（非互斥：一条评论可命中多个主题，所以各主题条数相加可大于 ${baseCount}；未命中任何规则 ${unmatched.length} 条如实单列，不硬编原因）；` +
      (baseCount < th ? `样本少于 ${th} 条（自定线），比例只作弱线索；` : '') +
      '非英文评论可能漏匹配，举例为接口原句截取未改写。',
  };
}
