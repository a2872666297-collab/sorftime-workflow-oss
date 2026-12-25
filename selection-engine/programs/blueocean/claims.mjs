// claims.mjs — 权利要求文本的纯函数（2026-12-11 第十五阶段 PR-B）
//
// 只做"把权利要求拆开"和"特征对照"的文本处理，不下载、不调接口；
// PDF 下载与解析由调用方负责（解析失败 → claimsText=null → evidence partial）。
const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'said',
  'wherein',
  'having',
  'into',
  'onto',
  'about',
  'this',
  'thereof',
]);

/** 把专利全文里"权利要求"段落拆成独立权利要求（1. 2. …）；读不出返回 [] */
export function splitClaims(text) {
  const s = String(text ?? '');
  if (!s.trim()) return [];
  // 优先取 "What is claimed" / "Claims" 之后
  const start = s.search(/(what is claimed|claims?\s*:)/i);
  const body = start >= 0 ? s.slice(start) : s;
  let parts = body
    .split(/\n\s*(?=\d{1,3}\s*[.)]\s)/)
    .map((x) => x.trim())
    .filter((x) => x.length > 40);
  // 网页抽出来的权利要求常被压成一行；换行分不开时按"数字. "再切一次
  if (parts.length <= 1) {
    parts = body
      .split(/(?=(?:^|\s)\d{1,3}\s*[.)]\s)/)
      .map((x) => x.trim())
      .filter((x) => x.length > 40);
  }
  return parts;
}

/**
 * 从属权利要求：常见写法 "The X of claim 1" / "according to claim 1" / "as claimed in claim 1" /
 * "according to any one of claims 1 to 3" / "as recited in claim 1" / "defined by claim 1"。
 * 只用于把"独立权利要求"挑出来送对照，不用于法律判断。
 */
export function isDependentClaim(claim) {
  const s = String(claim ?? '').slice(0, 500);
  return new RegExp(
    // 引导词 + （可选的 "any one of"）+ claim(s) + 编号
    String.raw`\b(?:according\s+to|as\s+(?:claimed|defined|recited)\s+in|as\s+set\s+forth\s+in|defined\s+(?:by|in)|claimed\s+in|of|in|to)\s+(?:any\s+(?:one|two|three|of)\s+)?(?:of\s+)?claims?\s+\d+`,
    'i',
  ).test(s);
}

/**
 * 决策送哪几项权利要求：
 *   · allIndependent=false（quick/standard）：自动第二遍只看权利要求 1（旧行为）；
 *     词面重合仍看前 4 项（旧行为，overlapClaims）
 *   · allIndependent=true（deep/max）：该专利的全部独立权利要求；一项都没认出来时退回全部
 * @returns {{forReview:string[], overlapClaims:string[], independentCount:number}}
 */
export function claimsForReview(claims, {allIndependent = false} = {}) {
  const list = Array.isArray(claims) ? claims.filter(Boolean) : [];
  const independent = list.filter((c) => !isDependentClaim(c));
  if (!allIndependent) {
    return {
      forReview: list[0] ? [list[0]] : [],
      overlapClaims: list.slice(0, 4),
      independentCount: independent.length,
    };
  }
  const picked = independent.length ? independent : list;
  return {forReview: picked, overlapClaims: picked, independentCount: independent.length};
}

/**
 * 把要送审的权利要求拼成一段 claimText；超过 charLimit 时显式截断并报告
 * 送了几项、漏了几项（不静默截断，调用方把 claimsTruncated 写进候选/FTO 缺口）。
 * @returns {{text:string, included:number, omitted:number, truncated:boolean}}
 */
export function composeClaimText(claims, charLimit = 12000) {
  const list = Array.isArray(claims) ? claims.filter(Boolean).map((c) => String(c)) : [];
  const limit = Math.max(1, Number(charLimit) || 12000);
  let out = '';
  let included = 0;
  for (const c of list) {
    const next = out ? `${out}\n\n${c}` : c;
    if (next.length > limit) break;
    out = next;
    included += 1;
  }
  return {text: out, included, omitted: list.length - included, truncated: included < list.length};
}

/** 把一段权利要求拆成技术特征短语（按分号/逗号/and 粗切） */
export function claimFeatures(claimText) {
  const s = String(claimText ?? '');
  return s
    .split(/[;；]|,\s*(?:and\s+)?|\band\b/gi)
    .map((x) => x.trim().replace(/^\d+[.)]\s*/, ''))
    .filter((x) => x.length >= 8 && !STOP.has(x.toLowerCase()));
}

/** 特征对照：商品特征文本 vs 权利要求特征（词面重合，只作初判，不作法律结论） */
export function featureOverlap({claim, productFeatures = []} = {}) {
  const cf = claimFeatures(claim);
  const pt = new Set(
    String(productFeatures.join(' '))
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4),
  );
  const matched = [];
  const missing = [];
  for (const f of cf) {
    const words = String(f)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);
    const hit = words.length > 0 && words.every((w) => pt.has(w));
    (hit ? matched : missing).push(f);
  }
  return {matched, missing, overlap: cf.length ? Math.round((matched.length / cf.length) * 100) / 100 : null};
}
