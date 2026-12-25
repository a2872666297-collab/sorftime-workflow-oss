// return-reasons.mjs — 退货归因：为什么退、能不能改、先查哪一类（2026-11-27 建）
//
// 为什么这个文件：
//   return-rate-benchmarks.mjs 只回答"这个退货率算不算高"，回答不了"高在哪、能不能救"。
//   卖家看到 12% 的第一反应是"我是不是完蛋了"，真正该问的是"这 12% 里几成能改"。
//   同样 12%，全是尺寸问题（改 listing 就能救）和全是质量崩（要换供应商），是两个完全不同的局面。
//
// ⚠️ 三条纪律：
//   1. **不编占比。** 语料是 1593 条个人经历，不是抽样调查，给不出"六成是尺寸问题"这种结论。
//      只能说"服饰类以尺寸为主"（定性），占比一律写"未测"。
//   2. **可改性是核心。** 每类原因必须给出可改 / 部分可改 / 基本无解——这决定卖家该不该继续投。
//   3. 与 failure-patterns.mjs 的分工：那边从"差评主题"反推信号，这边从"退货这个后果"往下拆。
//      两边结论冲突时以实际差评样本为准，别拿规则表硬套。
//

export const RETURN_REASONS_VERSION = '2026-11-27.1';
/** 上次核对来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。 */
export const RETURN_REASONS_AS_OF = '2026-11-27';

/**
 * 退货原因分类。按"能不能改"排序：能改的排前面，因为那是卖家真正的动作空间。
 *
 * fixable:
 *   'listing'     改图文/尺码表/描述就能改善
 *   'packaging'   改包装
 *   'supplier'    要换供应商或加抽检，动的是供应链
 *   'partial'     只能缓解，不能消除
 *   'none'        基本无解
 */
export const RETURN_REASONS = Object.freeze([
  {
    id: 'size_fit',
    label: '尺寸 / 适配不符',
    fixable: 'listing',
    what: '买家按尺码表或图片判断能装/能穿，收到发现不行。',
    whenLikely: ['服饰鞋包（首要原因）', '需要安装或适配的品（配件、收纳、鞋架）', '标题里带尺寸数字但主图没有参照物'],
    actions: [
      '尺码表改成"实际测量 + 误差范围"，别抄工厂模板',
      '主图加参照物（手、硬币、常见物品），让尺寸可感知',
      '适配类产品把"能装什么/不能装什么"写成两张对照图',
    ],
    evidence: '卖家语料多帖提到尺寸与适配退货；实操共识：改尺码表 + 加参照图是可立即执行且见效最快的动作',
    level: 'high',
  },
  {
    id: 'expectation_gap',
    label: '期望落差（图文不符）',
    fixable: 'listing',
    what: '东西本身没毛病，但买家觉得"和图片不一样"——颜色、质感、大小、配件数量。',
    whenLikely: ['主图靠渲染图/精修图的品', '低价高颜值类目', '多件装但主图只拍一件'],
    actions: [
      '主图补实拍（尤其颜色与材质），别全靠渲染',
      '多件装把件数写在主图角标，不要只写标题里',
      '降价预期：把"入门款"说清楚，能挡住一部分不匹配的买家',
    ],
    evidence:
      '差评主题里"not as pictured / smaller than expected"是最常见的一类；本仓库 failure-patterns 的 expectation_gap 与此对应',
    level: 'high',
  },
  {
    id: 'quality_defect',
    label: '质量 / 耐久问题',
    fixable: 'supplier',
    what: '用了几天就坏、掉色、脱胶、电镀褪色——这类退货还常伴差评与索赔。',
    whenLikely: ['电镀/涂装件', '五金与承重件', '带电或发热件', '低价供应链未经抽检'],
    actions: [
      '换供应商或加出货抽检（这是唯一长期有效的办法）',
      '电镀类可以用万用表验封油：做过封油的表面不导电，读数接近 0；没做封油的保色期明显更短',
      '把"质保期"写进 listing，能挡住一部分期望过高的退货',
    ],
    evidence:
      '卖家帖「令人头疼的饰品电镀问题」：电镀保色不稳定、工厂推诿售后维权难；同帖给出万用表测封油的事前验货方法；质检经验帖说明长期抽检能压低退货与差评',
    level: 'high',
  },
  {
    id: 'shipping_damage',
    label: '物流破损',
    fixable: 'packaging',
    what: '运输途中压坏、摔碎、漏液。买家收到的就是坏的，必然退。',
    whenLikely: ['易碎（玻璃/陶瓷）', '大件', '液体', '包装过薄或没有内衬'],
    actions: [
      '改包装：内衬、护角、分格，成本通常远低于退货一次',
      '大件考虑拆装设计，降低单件受冲击面',
      'FBA 仓内破损也算在退货里，别只怪头程',
    ],
    evidence: '语料里破损退货 5 条命中（占比低但后果重）；本仓库 failure-patterns 的 fragile_high_return 与此对应',
    level: 'medium',
  },
  {
    id: 'buyer_remorse',
    label: '买错 / 冲动下单',
    fixable: 'partial',
    what: '不是产品问题——买重了、颜色不喜欢、礼物没送到、冲动消费后后悔。',
    whenLikely: ['低价冲动消费品', '礼品属性强的品', '促销期（券后价刺激冲动单）'],
    actions: [
      'listing 里把使用场景讲清楚，减少"买回去发现用不上"',
      '礼品类补"送什么人的对照"，降低错买',
      '接受它：这部分退货是行业常态，不全是你的问题',
    ],
    evidence: 'reddit 有卖家发帖追问"同一件反复买又退是不是 scam"，说明该类退货真实存在；平台 30 天无理由政策放大了它',
    level: 'medium',
  },
  {
    id: 'return_abuse',
    label: '恶意 / 规则滥用',
    fixable: 'none',
    what: '穿了再退、用完再退、掉包、虚假理由。平台政策偏向买家，卖家基本只能申诉。',
    whenLikely: ['高单价', '易被消耗的品', '服饰（穿一次退）', '政策宽松站点'],
    actions: [
      '留证据（开箱视频、发货照片），申诉时用得上',
      '高单价品加序列号/防拆标，能挡住一部分掉包',
      '别为它改产品——这是规则成本，不是产品问题',
    ],
    evidence:
      'reddit 帖「Someone continuously buying and returning the same item - Scam?」；语料里恶意退货讨论频繁但多为情绪，缺可靠数据',
    level: 'medium',
  },
]);

/**
 * 按退货率和类目，给出"先查哪几类原因"的排序。
 *
 * 纪律：只排序，不给占比；每类都带"怎么验"。
 *
 * @param {object} p
 * @param {number} [p.returnRatePct]
 * @param {string} [p.category]
 * @param {string[]} [p.reviewThemes] 差评主题文本
 * @returns {{reasons: object[], note: string}}
 */
export function diagnoseReturnCauses({returnRatePct = null, category = '', reviewThemes = []} = {}) {
  const cat = String(category).toLowerCase();
  const themes = (reviewThemes ?? []).map((t) => String(t).toLowerCase());
  const has = (re) => themes.some((t) => re.test(t));

  // 先由类目与差评主题给每条打分（只用于排序，不是概率）
  const score = new Map(RETURN_REASONS.map((r) => [r.id, 0]));
  const add = (id, n) => score.set(id, (score.get(id) ?? 0) + n);

  if (/apparel|cloth|shoe|fashion|wear/.test(cat)) {
    add('size_fit', 3);
    add('return_abuse', 1);
  }
  if (/glass|ceramic|fragile|furniture/.test(cat)) add('shipping_damage', 3);
  if (/electronic|beauty|jewel/.test(cat)) add('quality_defect', 2);
  if (/home|kitchen|storage/.test(cat)) add('expectation_gap', 1);
  if (has(/size|fit|too small|too large/)) add('size_fit', 4);
  if (has(/not as pictured|described|cheap looking/)) add('expectation_gap', 4);
  if (has(/broke|stopped working|poor quality|faded/)) add('quality_defect', 4);
  if (has(/damaged|broken|leak/)) add('shipping_damage', 4);
  if (has(/scam|refund abuse|worn/)) add('return_abuse', 3);

  const reasons = [...RETURN_REASONS]
    .map((r) => ({...r, priority: score.get(r.id) ?? 0}))
    .sort((a, b) => b.priority - a.priority);

  // ⚠️ 2026-11-27 被测试抓到的坑：Number(null) === 0，
  //    直接把 null 丢进 Number.isFinite 会把"没给退货率"当成"退货率 0%"。
  //    缺数据不许当 0 是这套工作流的铁律，这里必须显式分开。
  const raw = returnRatePct;
  const rate = raw === null || raw === undefined || raw === '' ? null : Number(raw);
  const hasRate = rate !== null && Number.isFinite(rate);
  const note = hasRate
    ? `退货率 ${rate}%：下列原因按"最可能命中的"排序，**不给占比**——占比要靠实际差评样本数出来，本库不编。`
    : '没给退货率，只按类目与差评主题排序；**比例一律未测**。';

  return {reasons, note};
}

/** 渲染成报告里能贴的几行。可改性必须写在前面——那才是卖家要看的。 */
export function renderReturnReasons(diagnosis) {
  const {reasons = [], note = ''} = diagnosis ?? {};
  const lines = note ? [note] : [];
  const fixLabel = {
    listing: '改图文可救',
    packaging: '改包装可救',
    supplier: '要动供应链',
    partial: '只能缓解',
    none: '基本无解',
  };
  for (const r of reasons) {
    if (r.priority === 0 && reasons.some((x) => x.priority > 0)) continue; // 没命中的不刷屏
    lines.push(`- **${r.label}**（${fixLabel[r.fixable] ?? r.fixable}）：${r.what}`);
    if (r.actions?.length) lines.push(`    先做：${r.actions[0]}`);
  }
  return lines;
}

/** 审计入口：测试用它保证每条都有改法、证据，且不许出现占比数字。 */
export function returnReasonAudit() {
  const problems = [];
  for (const r of RETURN_REASONS) {
    if (!r.id || !r.label || !r.what) problems.push(`${r.id ?? '?'} 字段不全`);
    if (!['listing', 'packaging', 'supplier', 'partial', 'none'].includes(r.fixable))
      problems.push(`${r.id}: fixable 不合法`);
    if (!r.actions?.length) problems.push(`${r.id}: 没给改法——分类不给动作等于没做`);
    if (!r.evidence) problems.push(`${r.id}: 缺证据`);
    if (/\d{1,3}%/.test(`${r.what}${r.evidence}`)) problems.push(`${r.id}: 出现了百分比——占比一律不许编`);
  }
  return {version: RETURN_REASONS_VERSION, count: RETURN_REASONS.length, problems};
}
