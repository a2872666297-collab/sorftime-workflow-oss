// audit/dive-summary.mjs — 把几份深挖档案并成一页账：每条线索扣完成本还剩多少、卡在哪（纯函数，不发请求）。
// "线索"过了初筛只说明没被排除；到这里才算账：拿货价、关税、头程、佣金、FBA 费、退货、广告，一项项扣。
// 读法：
//   · 扣广告后 = 毛利 − 每单广告费（主词的保守估算，假设每单都靠广告带来；自然单不花这笔钱）；
//   · 判定是深挖程序自己的闸（毛利为正 / 履约占售 / 关税已计 / 同款已盘 / 专利 / 全年走势），专利没核就不会"通过"；
//   · "拿货价存疑"：1688 那条报价按整包重量折成每公斤，比最便宜的海运还便宜——没人把货卖得比运费还便宜，多半不是同款，这条的毛利不能当真。
//   · "类目难进"：所在类目评论 ≤500 的品分不到量（验类目时接口给的数，和清单里单列的那一组是同一条线）。
// 更正（2026-12-07）：以前"同款最高评论过千"就叫红海，可批量深挖没给款式词，深挖把整个类目头部都算成了同款——
//   那个数说的是"类目里有人评论过万"，什么类目都过线。现在对手先按词找（audit/competitors-by-word.mjs：拿线索自己的流量词去搜，
//   搜出来的就是它的对手），没按词找过的再按款式从类目扫描行里重新配（见 audit/same-style.mjs），前几名列出来给人看，
//   不替人下"红海"的结论；档里的"类目难进"只按类目余量分。
import fs from 'node:fs';
import {FREIGHT_CHANNELS} from '../economics/freight-rates.mjs';
import {SELLING_MONTHLY, sameStyleKind} from './same-style.mjs';
import {CROWDED_LABEL, RIVAL_QUIET_MAX, crowdedWhy, headroomText, thumbUrl} from './picks-sheet.mjs';

export const COST_NAMES = Object.freeze({
  goods: '拿货',
  duty: '关税',
  freight: '头程',
  referral: '佣金',
  fulfillment: 'FBA 费',
  returns: '退货预提',
  ad: '广告',
  other: '其他',
});
const SEA = FREIGHT_CHANNELS.海运普船;
const GATE_NAMES = {pass: '通过', fail: '不通过', review: '待核'};

export const dossierFile = (dir, asin, platform = 'amazon', site = 'US') => `${dir}/${platform}-${site}-${asin}.json`;

export function readDossier(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 拿货价按整包重量折成每公斤多少元，和海运普船的价目下限比 */
export function quotePlausibility(d) {
  const quote = d?.supply?.quote;
  const unit = d?.dossier?.unit;
  const floor = Array.isArray(SEA.priceCnyPerKg) ? SEA.priceCnyPerKg[0] : null;
  const perPack =
    quote?.unitPriceCny != null && unit?.itemsPerPackage ? quote.unitPriceCny * unit.itemsPerPackage : null;
  const kg = unit?.packageWeightKg ?? null;
  if (!perPack || !kg || !floor) return {cnyPerKg: null, suspect: false, note: '没有 1688 报价或没有重量，折不出来'};
  const cnyPerKg = perPack / kg;
  const suspect = cnyPerKg < floor;
  return {
    cnyPerKg: Math.round(cnyPerKg * 10) / 10,
    suspect,
    note: suspect
      ? `拿货价按重量折算 ${Math.round(cnyPerKg * 10) / 10} 元/kg，比海运普船下限 ${floor} 元/kg 还便宜：这条报价多半不是同款，货款算低了`
      : '',
  };
}

/**
 * 一份档案 → 一行账。card 是清单里的那条线索（带主图、初筛时的月销、所在类目的进入余量），缺了也不影响。
 * byWord：按它自己的流量词搜出来的对手（audit/competitors-by-word.mjs），最直接，有它就用它。
 * 按图（2026-12-09）：深挖带了 --image-similar 时档案里有一份按主图搜出来的相似品局面，排在按词找的后面、按类目配的前面
 * （"看着相似"要人看图定）；图搜不回上架日期和月销，"新面孔卖不卖得动"那一格留空。
 * sameStyle：按款式从类目扫描行里配出来的同款局面（audit/same-style.mjs）。没有 byWord 时用它；
 * 再没有，档案里的同款盘点按款式筛过就用档案里的；没按款式筛的（扫的是整类目）不当同款用，写明"没按款式盘"。
 */
export function summarizeDossier(d, card = {}, {sameStyle = undefined, byWord = undefined} = {}) {
  const dos = d?.dossier ?? {};
  const cost = Object.fromEntries((dos.costLines ?? []).map((l) => [l.key, l.usd]));
  const t = dos.totals ?? {};
  const comp = dos.competition ?? {};
  const pat = dos.patent ?? {};
  const sea = dos.demand?.seasonality ?? {};
  const q = quotePlausibility(d);
  const checks = dos.checks ?? [];
  // 档案里的"同款"没给款式词时，深挖把整个类目头部都算成了同款：那个数说的不是这个品
  const unfiltered = (comp.warnings ?? []).some((w) => String(w).includes('没给样式关键词'));
  const byWordOk = byWord?.structure?.n > 0 ? byWord.structure : null;
  const byImage = dos.imageSimilar?.ok && dos.imageSimilar.structure?.n > 0 ? dos.imageSimilar.structure : null;
  const style =
    byWordOk ??
    byImage ??
    sameStyle ??
    (!unfiltered && comp.ok
      ? {
          n: comp.sameStyleCount,
          maxReviews: comp.maxReviews,
          fresh: comp.newEntrants?.count ?? null,
          freshSelling: null,
          top: comp.top ?? [],
        }
      : null);
  const sameBasis = byWordOk
    ? 'word'
    : byImage
      ? 'image'
      : sameStyle
        ? 'node'
        : !unfiltered && comp.ok
          ? 'dossier'
          : 'none';
  const kind = sameStyleKind(style);
  const sameWhy =
    sameBasis === 'word'
      ? kind.why.replace(/^同款/, '按词找的对手')
      : sameBasis === 'image'
        ? kind.why.replace(/^同款/, '按图找的相似品')
        : kind.why;
  // 按词找的对手里老链接评论过千、近一年上架还卖得动的不到 3 个：老人焊死，新人进不去
  const quiet = byWordOk && kind.kind === 'red' && (byWordOk.freshSelling ?? RIVAL_QUIET_MAX + 1) <= RIVAL_QUIET_MAX;
  const crowded = crowdedWhy(card);
  const flags = [];
  if (q.suspect) flags.push('拿货价存疑');
  if (!t.complete)
    flags.push(`账没算全（缺${(dos.missing ?? []).map((k) => COST_NAMES[k] ?? k).join('、') || '不详'}）`);
  if (kind.kind === 'red') {
    flags.push(
      sameBasis === 'word'
        ? '按词找的对手里有评论过千的老链接'
        : sameBasis === 'image'
          ? '按图找的相似品里有评论过千的老链接（先看图确认是不是同一种货）'
          : '同款里有评论过千的老链接',
    );
  }
  if (quiet) flags.push('按词找的对手里几乎没有新面孔卖得动');
  if (kind.kind === 'niche') flags.push('类目头部没有同款，局面判不了');
  if (byWord && !byWordOk) {
    flags.push(
      byWord.offWords?.length
        ? `按词找对手没找成（搜「${byWord.offWords.join('」「')}」回来的都不是它的对手）`
        : '按词找对手没找成（挑不出词或没搜到）',
    );
  }
  if (sameBasis === 'none' && unfiltered) flags.push('同款没按款式盘（档案里扫的是整类目）');
  if (crowded) flags.push(`所在类目新人难进（${headroomText(card).replace(/\*$/, '')}）`);
  if (pat.counts?.blockingCount > 0 || pat.riskLevel === 'high') flags.push('专利有未过期命中');
  if (d?.errors?.length) flags.push(`没取到：${d.errors.map((e) => e.step).join('、')}`);
  if (d?.skipped?.length) flags.push(`调用上限用完，跳过：${d.skipped.join('、')}`);
  if (dos.salesAttribution?.blocked) flags.push('月销是父体/变体聚合量，不能归到单个SKU');
  if (dos.listingClaimEvidence?.packCount?.conflict) flags.push('标题/属性/评论件数冲突');
  if (dos.listingClaimEvidence?.material?.conflict) flags.push('标题/属性材质冲突');
  const failed = checks.filter((c) => c.status === 'fail').map((c) => c.label);
  if (failed.length) flags.push(`没过：${failed.join('、')}`);
  return {
    asin: dos.product?.id ?? card.id ?? null,
    title: dos.product?.title ?? card.title ?? '',
    image: card.image ?? d?.supply?.imageUrl ?? null,
    market: card.market ?? null,
    hints: card.hints ?? [],
    headroom: card.headroom ?? null,
    mainstream: card.mainstream ?? null,
    crowded,
    price: t.price ?? dos.product?.price ?? null,
    // 多子体时 ASIN 级月销不能当这个 SKU 的销量；保留期在 salesAttribution.blocked 里。
    monthly: dos.salesAttribution?.blocked ? null : (dos.demand?.recommendedMonthlySales ?? null),
    qoq: sea.qoqPct ?? null,
    season: sea.level ?? null,
    cost,
    goodsCny: d?.supply?.quote?.unitPriceCny ?? null,
    quoteTitle: d?.supply?.quote?.title ?? null,
    quoteMatch: d?.supply?.supplyMatch?.why ?? null,
    quote: q,
    gross: t.grossProfit ?? null,
    grossPct: t.grossMarginPct ?? null,
    afterAd: t.netProfitAfterAd ?? null,
    adCost: dos.ads?.adCostPerOrderUsd ?? null,
    adShare: dos.ads?.shareOfPrice ?? null,
    adKeyword: dos.ads?.keyword ?? null,
    fbaShare: t.fbaSharePct ?? null,
    same: style?.n ?? null,
    maxReviews: style?.maxReviews ?? null,
    freshSelling: style?.freshSelling ?? null,
    sameKind: kind.kind,
    sameLabel: kind.label,
    sameWhy,
    // word = 按它自己的流量词搜出来的对手；image = 按本品主图搜出来的相似品；node = 从类目扫描行里按款式配的；dossier = 档案里按款式筛过的；none = 没盘
    sameBasis,
    rivalWords: (byWord?.words ?? []).map((w) => ({
      word: w.word,
      volume: w.volume ?? null,
      scanned: w.scanned ?? null,
    })),
    sameTop: style?.top ?? [],
    // 档案里那份没按款式筛的数（整个类目头部的最高评论），留着对照
    categoryMaxReviews: unfiltered ? (comp.maxReviews ?? null) : null,
    patent: pat.riskLevel ?? null,
    patentWhy: pat.reason ?? null,
    patentBlocking: pat.counts?.blockingCount ?? null,
    gate: dos.gate ?? null,
    checks,
    flags,
    calls: d?.calls ?? null,
    errors: d?.errors ?? [],
    skipped: d?.skipped ?? [],
  };
}

/** 这条线索算完账算什么档（只按账面分，不是推荐强度）。"类目难进"和清单里单列的那一组是同一条线 */
export function verdictClass(row) {
  if (row.flags.some((f) => f.startsWith('账没算全') || f.startsWith('拿货价存疑'))) return '账不全';
  if (row.afterAd == null) return '账不全';
  if (row.afterAd <= 0) return '扣广告后为负';
  if (row.crowded) return `为正但${CROWDED_LABEL}`;
  return '为正';
}

const money = (v, digits = 2) => (v == null ? '缺' : `$${Number(v).toFixed(digits)}`);
const cell = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');
const clip = (s, n) => ([...String(s ?? '')].length > n ? `${[...String(s)].slice(0, n).join('')}…` : String(s ?? ''));
/** 对手是怎么盘出来的（写在"对手局面"格子里） */
const BASIS_LABEL = {word: '按词找的', image: '按图找的', node: '按类目配的', dossier: '档案里的', none: ''};
const QUIET_FLAG = '按词找的对手里几乎没有新面孔卖得动';

/** 一页账（Markdown）：先一句话，再两张表（账 / 局面），再逐条读法和口径 */
export function renderDiveMd(rows, {day, spent = null, diveDir = ''} = {}) {
  const usable = rows.filter((r) => !r.flags.some((f) => f.startsWith('账没算全') || f.startsWith('拿货价存疑')));
  const positive = usable.filter((r) => (r.afterAd ?? 0) > 0);
  const crowded = positive.filter((r) => r.crowded);
  const redStyle = rows.filter((r) => r.sameKind === 'red');
  const unknownStyle = rows.filter((r) => r.sameKind === 'niche' || r.sameKind === 'unknown');
  const byWordRows = rows.filter((r) => r.sameBasis === 'word');
  const quiet = rows.filter((r) => r.flags.includes(QUIET_FLAG));
  const L = [];
  L.push(`# 隐赚榜线索 · 算账结果（${day}）`, '');
  L.push(
    `挑了 ${rows.length} 条线索做深挖，每条一份档案（\`${diveDir}\`）。${spent ? `一共 ${spent.calls} 次调用，实扣 ${spent.credits} 积分（跑前跑后免费查余额的差），用时 ${Math.round(spent.seconds / 60)} 分钟。` : ''}`,
    '',
  );
  L.push(
    `**一句话：${usable.length} 条账算全了的里，扣广告后每件还剩钱的 ${positive.length} 条，其中 ${crowded.length} 条所在类目新人难进；账不全或拿货价存疑的 ${rows.length - usable.length} 条。对手局面：${byWordRows.length} 条按它自己的流量词找过对手，${redStyle.length} 条的对手里有评论过千的老链接（其中 ${quiet.length} 条几乎没有新面孔卖得动），${unknownStyle.length} 条判不了。**`,
    '',
  );
  L.push(
    `这是账面，不是推荐：拿货价是 1688 的一条报价、广告费是主词的保守估算、专利只是词面命中，下面每一条的"要注意"都写了它卡在哪。`,
    '',
  );
  const head = [
    'ASIN',
    '图',
    '品',
    '售价',
    '月销',
    '拿货价',
    '关税',
    '头程',
    '佣金',
    'FBA 费',
    '退货预提',
    '毛利/件',
    '毛利率',
    '扣广告后/件',
    '广告占售',
  ];
  const align = head.map((_, i) => (i < 3 ? '---' : '---:'));
  const moneyCell = (v) => (v == null ? '缺' : `$${Number(v).toFixed(2)}`);
  L.push('| ' + head.join(' | ') + ' |', '| ' + align.join(' | ') + ' |');
  for (const r of rows) {
    L.push(
      `| ${r.asin} | ${r.image ? `![主图](${thumbUrl(r.image, 120)})` : '没图'} | ${cell(clip(r.title, 48))} | ${moneyCell(r.price)} | ${r.monthly ?? '缺'} | ${moneyCell(r.cost.goods)} | ${moneyCell(r.cost.duty)} | ${moneyCell(r.cost.freight)} | ${moneyCell(r.cost.referral)} | ${moneyCell(r.cost.fulfillment)} | ${moneyCell(r.cost.returns)} | ${money(r.gross)} | ${r.grossPct == null ? '缺' : `${r.grossPct}%`} | ${moneyCell(r.afterAd)} | ${r.adShare == null ? '缺' : `${Math.round(r.adShare * 100)}%`} |`,
    );
  }
  L.push(
    '',
    '## 局面：类目余量、对手、专利、走势、判定',
    '',
    '| ASIN | 图 | 品 | 类目余量 | 对手数 | 对手最高评论 | 新面孔卖得动 | 对手局面 | 专利 | 近 3 月走势 | 程序判定 | 档 | 要注意 |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | ---: | --- | --- | --- |',
  );
  for (const r of rows) {
    L.push(
      `| ${r.asin} | ${r.image ? `![主图](${thumbUrl(r.image, 120)})` : '没图'} | ${cell(clip(r.title, 36))} | ${headroomText(r)} | ${r.same ?? '缺'} | ${r.maxReviews ?? '缺'} | ${r.freshSelling ?? '缺'} | ${r.sameLabel}${BASIS_LABEL[r.sameBasis] ? `（${BASIS_LABEL[r.sameBasis]}）` : ''}${r.sameKind === 'red' ? '' : `：${cell(clip(r.sameWhy, 26))}`} | ${r.patent ?? '没查成'} | ${r.qoq == null ? '缺' : `${r.qoq > 0 ? '+' : ''}${r.qoq}%`} | ${GATE_NAMES[r.gate] ?? r.gate ?? '缺'} | ${verdictClass(r)} | ${cell(r.flags.join('；')) || '—'} |`,
    );
  }
  L.push('', '## 逐条读法', '');
  for (const r of rows) {
    const bits = [];
    const hr = headroomText(r);
    if (hr !== '缺')
      bits.push(
        `所在类目评论 ≤500 的品分到 ${hr.replace(/\*$/, '')} 的销量${r.mainstream === false ? '；品名和类目名对不上，这个数不一定说的是它的对手' : ''}`,
      );
    if (r.sameKind === 'niche' || r.sameKind === 'unknown') bits.push(`同款局面：${r.sameWhy}`);
    const topLine = (t) =>
      `${t.title}｜$${t.price ?? '缺'}｜月销 ${t.monthlySales}｜评论 ${t.reviews ?? '缺'}｜上架 ${t.launchedAt ?? '缺'}`;
    if (r.sameBasis === 'word') {
      bits.push(
        `按词找的对手（${r.rivalWords.map((w) => `搜「${w.word}」${w.scanned != null ? `${w.scanned} 条` : ''}`).join('、')}；几个词搜到同一个品只算一次，共 ${r.same} 个；近一年上架、月销 ${SELLING_MONTHLY} 以上的 ${r.freshSelling ?? '缺'} 个）：`,
      );
      for (const t of r.sameTop.slice(0, 3)) bits.push(topLine(t));
    } else if (r.sameTop.length) {
      bits.push(
        `同款前几名（按标题词组配的${r.categoryMaxReviews != null ? `；档案里那份没按款式筛的数把整个类目都算进去了，最高评论 ${r.categoryMaxReviews}` : ''}）：`,
      );
      for (const t of r.sameTop.slice(0, 3)) bits.push(topLine(t));
    }
    if (r.quoteTitle)
      bits.push(`1688 报价：${clip(r.quoteTitle, 36)}，¥${r.goodsCny}/件（${r.quoteMatch ?? '没写为什么是同款'}）`);
    if (r.quote?.note) bits.push(r.quote.note);
    if (r.adKeyword && r.adCost != null) bits.push(`广告费按主词「${r.adKeyword}」估，每单 $${r.adCost.toFixed(2)}`);
    if (r.patentWhy) bits.push(`专利：${clip(r.patentWhy, 70)}`);
    const pending = r.checks.filter((c) => c.status !== 'pass' && c.status !== 'fail').map((c) => c.label);
    if (pending.length) bits.push(`待核的检查：${pending.join('、')}`);
    L.push(`- **${r.asin}** ${clip(r.title, 60)}（${verdictClass(r)}）`);
    for (const b of bits) L.push(`  - ${cell(b)}`);
  }
  L.push(
    '',
    '## 口径',
    '',
    '- 每条档案是深挖程序出的（`selection-engine/programs/dive.mjs`），数字来自 Sorftime 接口、1688 报价和美国海关税表（税号与税率是程序联网查的，归类以报关行为准）。',
    '- 头程是价目表的参考价（海运普船，未核实的公开报价），按采购组数分摊整票最低收费；FBA 费按官方规则和实重的档位估。',
    '- 广告费 = 主词建议点击价 ÷ 购买转化率，是"每单都靠广告带来"的保守估算；本品的长尾词和自然单没算进去。',
    `- "类目余量" = 所在类目里评论 ≤500 的品分到的销量占比（验类目时接口给的数）：三成以上"松"、两三成"有缝"、一到两成"偏紧"、不到一成"被焊死"。档位线是我们按样本定的自定线、没验证过；"${CROWDED_LABEL}"按它分（它就是所在类目的主流款，而类目偏紧 / 被焊死的）。`,
    `- "对手"先按词找：拿这条线索自己的流量词（买家搜什么词找到它）去搜，各搜前 20 名合在一起去掉重复（\`audit/competitors-by-word.mjs\`）。流量词会跑偏（装饰假书的词搜回来的是毯子），所以每个词由本地模型判过对口不对口，对手只算对口的词搜回来的；全不对口的拿它的货名补搜一次。`,
    `- 没按词找过的用"同款"：类目节点销量前 160 名里标题和它像的（按标题词组配，是下限），会配进近似的品，所以前几名列出来给人看，不替人下结论。类目头部一个同款都没有的，多半是大类里的小众款，真对手在榜外，写"判不了"。`,
    `- "对手里有评论过千的老链接""几乎没有新面孔卖得动"（老链接评论过千、近一年上架且月销 ${SELLING_MONTHLY} 以上的不到 ${RIVAL_QUIET_MAX + 1} 个）是我们自己的判断线，没验证过：只提醒、不改档。`,
    '- 专利只按关键词查了美国库：命中不等于侵权，没命中也不等于安全；有未过期命中程序直接判不通过，状态没核实的判待核。',
    `- "档"只按账面分（为正 / 为正但${CROWDED_LABEL} / 扣广告后为负 / 账不全），不是推荐强度，排序也不代表谁更值得做。`,
  );
  return `${L.join('\n')}\n`;
}
