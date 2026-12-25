// quote-fit.mjs — 报价和商品是不是同一档规格（只看件数，纯函数）
//
// 2026-12-12：皮革 88PCS 配到 33Pcs 报价、骰子 42PCS/6 袋配到 7 个一套，
// 毛利按小包装算，虚高。这里只判"件数明显对不上"，不做文本相似度；
// 判不了（任一侧没写件数）返回 unknown，不误杀。
export function quoteFit(offerTitle = '', productTitle = '') {
  const nums = (s) => [...String(s ?? '').matchAll(/\d+/g)].map((m) => Number(m[0])).filter((n) => n >= 2 && n <= 5000);
  const pn = new Set(nums(productTitle));
  const on = new Set(nums(offerTitle));
  const single = /单只|单个|单件|1只|1个|1件|one piece/i.test(String(offerTitle ?? ''));
  if (pn.size === 0) return {fit: 'unknown', reasons: ['商品标题里没有件数']};
  if (on.size === 0 && single) return {fit: 'mismatch', reasons: ['商品有件数，报价是单只/单件']};
  if (on.size === 0) return {fit: 'unknown', reasons: ['报价标题里没有件数']};
  const common = [...pn].some((n) => on.has(n));
  if (common) return {fit: 'ok', reasons: []};
  return {fit: 'mismatch', reasons: [`商品件数 ${[...pn].join('/')}，报价件数 ${[...on].join('/')}，没有重合`]};
}

/**
 * 材质对照：商品是玻璃/陶瓷，1688 报价是竹木，就不是同一种货。
 * 只认明确写出的材质词；两侧都没写或一侧没写 → unknown，不误杀。
 * @returns {{fit:'ok'|'mismatch'|'unknown', product?:string, offer?:string, reasons:string[]}}
 */
const MATERIALS = [
  {key: 'glass', re: /玻璃|glass/i},
  {key: 'ceramic', re: /陶瓷|ceramic|porcelain/i},
  {key: 'wood', re: /木质|木头|实木|竹木|木制|竹制|\bwood\b|wooden|bamboo/i},
  {key: 'metal', re: /不锈钢|金属|铁制|steel|metal|stainless/i},
  {key: 'leather', re: /真皮|皮革|leather/i},
  {key: 'fabric', re: /绒布|天鹅绒|布料|帆布|velvet|canvas|fabric/i},
  {key: 'silicone', re: /硅胶|silicone/i},
  {key: 'acrylic', re: /亚克力|acrylic/i},
];

export function materialFit(offerTitle = '', productTitle = '') {
  const find = (s) => {
    const text = String(s ?? '');
    const hits = MATERIALS.filter((m) => m.re.test(text)).map((m) => m.key);
    // 标题没写材质、但能明确推断的：melted wine bottle / 熔瓶 → 玻璃
    if (!hits.length && /melted.*bottle|bottle.*melted|熔.*瓶|熔融.*瓶/i.test(text)) hits.push('glass');
    return hits;
  };
  const p = find(productTitle);
  const o = find(offerTitle);
  if (!p.length || !o.length)
    return {fit: 'unknown', product: p[0] ?? null, offer: o[0] ?? null, reasons: ['材质信息不全']};
  const common = p.some((x) => o.includes(x));
  if (common) return {fit: 'ok', product: p[0], offer: o[0], reasons: []};
  return {
    fit: 'mismatch',
    product: p[0],
    offer: o[0],
    reasons: [`商品材质 ${p.join('/')}，报价材质 ${o.join('/')}，对不上`],
  };
}
export function packMultiplier(offerTitle = '', productTitle = '') {
  // 只认带件数单位的数字（pcs / 件 / 个 / 颗 / 袋 / 套），尺寸 14mm、12 孔 这类不算件数，
  // 否则会把 14mm 当成 14 颗、把 12 孔当成 12 件，乘出离谱的倍数。
  const counts = (s) => {
    const out = [];
    const re = /(\d{1,4})\s*(pcs?|pieces?|件|个|颗|只|套|袋|bags?|packs?)/gi;
    let m;
    while ((m = re.exec(String(s ?? ''))) !== null) out.push(Number(m[1]));
    return out.filter((n) => n >= 2 && n <= 5000);
  };
  const pn = counts(productTitle);
  const on = counts(offerTitle);
  const candidates = [];
  for (const p of new Set(pn))
    for (const o of new Set(on)) {
      if (p > o && p % o === 0) {
        const m = p / o;
        if (m >= 2 && m <= 12) candidates.push({p, o, m});
      }
    }
  if (!candidates.length) return null;
  // 取倍数最小的那对（6 袋×7 颗=42 时，42/7=6；也避免拿 42/2=21 这种离谱解）
  candidates.sort((a, b) => a.m - b.m || b.o - a.o);
  return candidates[0].m;
}
