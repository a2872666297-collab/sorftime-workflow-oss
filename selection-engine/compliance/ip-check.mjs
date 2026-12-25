// compliance/ip-check.mjs — 上线前 IP 闸（专利 / TRO 风险筛查）
//
// 为什么需要这道闸：选品数据再漂亮，一上架被外观专利投诉/TRO 冻结资金就是净亏。
//
// ⚠️ 本模块最重要的一条规则：**无命中 ≠ 安全**。
//    专利检索打不到任何专利，只说明"这次检索没查到"，不说明"这个品没专利"：
//      - 图像相似检索只看图，覆盖不到未公开申请、未入库、非同图的外观专利；
//      - 关键词检索只覆盖标题/摘要命中，换个叫法就打不到；
//      - 工具本身可能直接报错（不带 refresh 的 patent_request 实测一律报错，见下条）。
//    所以：0 条命中 → riskLevel:'unknown'，永远不允许返回 'low'/'safe'。
//    唯一能判 low 的路径是：**每一条命中都核实为已过期**；只要有一条法律状态核实不了，就是 medium。
//
// 实测事实（2026-11-24 真实调用，见 fixtures/README.md）：
//   1. `patent_search_from_image` 必须用 `image` + `query_mode` 两个参数（旧实现用 `image_url`，
//      85 次调用全部失败）；本次用 amazon 主图 URL + query_mode:1 成功返回 100 条。
//   2. 检索响应**不带法律状态**（字段只有 photo/title/publication_no/applicant/application_date/
//      publication_date/similarity），要状态只能逐件调 patent_request。
//   3. `patent_request` **能查，必须带 `refresh: true`**（2026-12-10 更正）：不带 refresh 实测一律回
//      "An error occurred invoking 'patent_request'."；带上立刻回完整详情（连试两次都成，8328 字节）。
//      代价是每次都计费、没有"同号 15 天内免费复用"。所以状态核实必须限次数（默认最多 3 件），失败一次就停。
//      CLI 侧 `PatentRequest`（`{publicationNo}`）也可用、回 LegalStatus，首次 150、之后同号免费。
//   4. 专利工具按次计费：patent_search_from_image 450 / patent_search_from_keyword 60 /
//      patent_request 150（额度）。因此状态核实必须限次数（默认最多 3 件），失败一次就停。

import {CREDIT_PER_TOOL_MANIFEST} from '../platforms/core/budget.mjs';
import {num, provenance} from '../platforms/core/schema.mjs';
import {countRiskBuckets} from './legal-bucket.mjs';

// 图搜候选排序用的标题词重合（2026-12-11）：图搜相似度最高的常是货架/展示架，
// 标题和本品对不上的先核，会把真正同类的"Hanging storage bag"漏掉。
export const TITLE_STOP = new Set([
  'for',
  'the',
  'with',
  'and',
  'over',
  'door',
  'clear',
  'display',
  'removable',
  'project',
  'caddy',
  'compartments',
  'zippered',
  'pockets',
  'beige',
]);
export const titleTokens = (text) =>
  new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !TITLE_STOP.has(w)),
  );
export function titleOverlapScore(productTitle, patentTitle) {
  if (!productTitle || !patentTitle) return 0;
  const mine = titleTokens(productTitle);
  if (!mine.size) return 0;
  let n = 0;
  for (const w of titleTokens(patentTitle)) if (mine.has(w)) n += 1;
  return n;
}
/** 合法风险等级。故意没有 'safe'：IP 筛查给不出"安全"这种结论 */
export const IP_RISK_LEVELS = ['high', 'medium', 'low', 'unknown'];
/** 专利工具计费（额度/次），来自 MCP 工具清单说明。表只有一份，放在额度守卫里——逐次记账和这里的预算估算读同一个数 */
export const PATENT_TOOL_CREDITS = CREDIT_PER_TOOL_MANIFEST;
export const BLOCKING_WORDS = /^(active|effective|granted|in[- ]?force|有效|维持有效|授权|在权)$/i;
export const PENDING_WORDS = /(pending|审查中|审中|实审|pct pending)/i;
export const EXPIRED_WORDS = /(expir|失效|过期|届满|终止|未缴年费|lapsed)/i;
export const UNKNOWN_WORDS = /(unconfirm|unknown|未知|待确认|未核|无数据)/i;
/**
 * 法律状态归一化。
 * 输入可能是数字编码（工具清单：1 过期 / 2 有效 / 3 审中 / 4 PCT 过期 / 5 PCT 审中 / 6 未确认）、
 * 也可能是英文/中文文字。认不出的一律 undetermined —— 认不出不等于没问题。
 * @returns {{bucket:'blocking'|'expired'|'undetermined', normalized:string, code:number|null, raw:*}}
 */
export function classifyLegalStatus(raw) {
  if (raw === null || raw === undefined) return {bucket: 'undetermined', normalized: 'unknown', code: null, raw};

  // 数字编码（含 "-1"、字符串 "2"）
  const asNum =
    typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
  if (asNum !== null) {
    if (asNum === 1 || asNum === 4)
      return {bucket: 'expired', normalized: asNum === 1 ? 'expired' : 'pct-expired', code: asNum, raw};
    if (asNum === 2 || asNum === 3 || asNum === 5) {
      return {
        bucket: 'blocking',
        normalized: asNum === 2 ? 'active' : asNum === 3 ? 'pending' : 'pct-pending',
        code: asNum,
        raw,
      };
    }
    return {bucket: 'undetermined', normalized: asNum === 6 ? 'unconfirmed' : 'unknown', code: asNum, raw};
  }

  const s = String(raw).trim();
  if (!s) return {bucket: 'undetermined', normalized: 'unknown', code: null, raw};
  // 先判"未核实/未确认"，避免 'unconfirmed' 被当成 'confirmed'
  if (UNKNOWN_WORDS.test(s)) return {bucket: 'undetermined', normalized: 'unconfirmed', code: null, raw};
  if (EXPIRED_WORDS.test(s)) return {bucket: 'expired', normalized: 'expired', code: null, raw};
  if (BLOCKING_WORDS.test(s)) return {bucket: 'blocking', normalized: 'active', code: null, raw};
  if (PENDING_WORDS.test(s)) return {bucket: 'blocking', normalized: 'pending', code: null, raw};
  return {bucket: 'undetermined', normalized: 'unknown', code: null, raw};
}
/**
 * 专利类型识别（只用于解释命中，不用于判风险等级）。
 * US 外观设计：USD1050655S / USD1050655S1；中国外观：CN308683395S；
 * 其余带 A/B 的公开号按发明/实用新型处理（US8966666B2、US20250018271A1）。
 */
export function detectPatentType(publicationNo, explicitType = null) {
  if (explicitType !== null && explicitType !== undefined && explicitType !== '') {
    const s = String(explicitType).trim().toLowerCase();
    if (s === '4' || s === 'design' || s === '外观' || s === '外观设计') return 'design';
    if (s === '1' || s === '2' || s === '3' || s === 'utility' || s === 'invention' || s === '实用新型' || s === '发明')
      return 'utility';
  }
  const p = String(publicationNo ?? '')
    .trim()
    .toUpperCase();
  if (!p) return 'unknown';
  if (/^[A-Z]{2}D\d{5,}/.test(p)) return 'design'; // USD…
  if (/^[A-Z]{2}\d{6,}S\d*$/.test(p)) return 'design'; // CN…S
  if (/^[A-Z]{2}\d{7,}[A-Z]\d*$/.test(p)) return 'utility'; // US8966666B2 / US2025…A1
  return 'unknown';
}
/** 单条检索结果 → 命中对象。字段缺失就 null，不补默认值。 */
export function normalizeHit(raw, {tool = null} = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const publicationNo = raw.publication_no ?? raw.publicationNo ?? null;
  const status = raw.legal_status ?? raw.legalStatus ?? raw.status ?? null;
  return {
    publicationNo: publicationNo ? String(publicationNo).trim() : null,
    title: raw.title ?? null,
    applicant: raw.applicant ?? null,
    applicationDate: raw.application_date ?? null,
    publicationDate: raw.publication_date ?? null,
    similarity: num(raw.similarity),
    photo: raw.photo ?? raw.figure ?? null,
    patentType: detectPatentType(publicationNo, raw.patent_type ?? raw.patentType),
    legalStatus: classifyLegalStatus(status),
    sourceTool: tool,
    raw,
  };
}
/**
 * 检索响应 → {hits, dataAvailable, error}。
 * 响应是错误字符串 / 缺 data / data 是"暂无相关数据"字符串 → dataAvailable:false。
 * 这不是"没有专利"，是"没有数据"，下游必须走 unknown。
 */
export function hitsFromResponse(raw, {tool = null} = {}) {
  if (raw === null || raw === undefined) return {hits: [], dataAvailable: false, error: '空响应', tool};
  if (typeof raw === 'string') return {hits: [], dataAvailable: false, error: raw, tool};
  const data = raw.data;
  if (data === null || data === undefined) return {hits: [], dataAvailable: false, error: '响应缺 data 字段', tool};
  if (typeof data === 'string') return {hits: [], dataAvailable: false, error: data, tool};
  if (!Array.isArray(data)) return {hits: [], dataAvailable: false, error: 'data 不是数组', tool};
  const hits = data.map((x) => normalizeHit(x, {tool})).filter(Boolean);
  return {hits, dataAvailable: true, error: null, tool};
}
/**
 * 判定风险等级。**这是本模块唯一的判定入口，所有规则集中在这里。**
 *
 * 分级规则（顺序敏感）：
 *   1) 没有可用数据 → unknown
 *   2) 0 条命中 → unknown（无命中也未知，绝不 low）
 *   3) 有 blocking（有效/审中）→ high
 *   4) 全部命中都已核实为过期 → low（唯一能降级的路径）
 *   5) 其余（有未核实的命中）→ medium
 */
export function judgeRisk(hits, {dataAvailable = true} = {}) {
  const list = Array.isArray(hits) ? hits.filter(Boolean) : [];
  // 桶名统一走 legal-bucket：patent-legal 的 active/unknown 与这里的 blocking/undetermined
  // 是两套叫法，直接比字符串会把"已核出有效"漏掉（2026-12-11 审计的 P0）。
  const buckets = countRiskBuckets(list);
  const counts = {
    totalCount: list.length,
    blockingCount: buckets.blocking,
    expiredCount: buckets.expired,
    undeterminedCount: buckets.undetermined,
    designCount: list.filter((h) => h.patentType === 'design').length,
  };

  if (!dataAvailable) {
    return {
      riskLevel: 'unknown',
      reason:
        '专利检索没有拿到可用数据（工具报错/空响应/格式不支持），本次筛查没有结论；不能当安全放行，需重试或改人工检索',
      ...counts,
      needsManualReview: true,
    };
  }

  if (list.length === 0) {
    return {
      riskLevel: 'unknown',
      reason:
        '检索无命中（0 条）。无命中不等于安全：图像相似检索覆盖不到未公开申请、未入库、非同图的外观专利；关键词检索只覆盖标题/摘要命中。必须人工复核后才能放行',
      ...counts,
      needsManualReview: true,
    };
  }

  const blocking = list.filter((h) => h.legalStatus?.bucket === 'blocking');
  if (blocking.length) {
    const ids = blocking
      .slice(0, 3)
      .map((h) => h.publicationNo)
      .filter(Boolean);
    return {
      riskLevel: 'high',
      reason: `命中 ${blocking.length} 件有效/审中的专利（${ids.join('、') || '公开号缺失'}）；本次共命中 ${list.length} 条（外观设计 ${counts.designCount} 件）。上架即暴露在投诉/TRO 风险下，除非拿到授权或改设计，否则不要上`,
      ...counts,
      needsManualReview: false,
    };
  }

  if (counts.undeterminedCount === 0 && counts.expiredCount === list.length) {
    return {
      riskLevel: 'low',
      reason: `命中的 ${list.length} 件专利已逐件核实为过期/失效（expired ${counts.expiredCount} 件），外观这一路没有阻断项`,
      ...counts,
      needsManualReview: false,
    };
  }

  return {
    riskLevel: 'medium',
    reason: `命中 ${list.length} 条，其中 ${counts.undeterminedCount} 条法律状态未核实、${counts.expiredCount} 条已过期；有命中就不能判安全，需人工核实未定状态或改设计`,
    ...counts,
    needsManualReview: true,
  };
}
/** 从 patent_request 响应里取法律状态；取不到（含工具报错）返回 null */
export function legalStatusFromDetailResponse(res) {
  if (res === null || res === undefined) return null;
  if (typeof res === 'string') return null; // "An error occurred invoking ..." 之类
  const d = res.data ?? res;
  if (!d || typeof d !== 'object') return null;
  const v = d.legal_status ?? d.legalStatus ?? d.status ?? d.law_status ?? null;
  if (v === null || v === undefined || v === '' || v === -1) return null;
  return v;
}
/** 默认检索调用：走 core/budget.mjs 的 guardedCall（额度上限 + 逐次记账 + 留痕）
 *  2026-11-27 改：原来直接调 mcp.mjs 的 callTool，属裸调——铁律 7 明确禁止。 */
export async function defaultQuery(tool, args) {
  const {guardedCall} = await import('../platforms/core/budget.mjs');
  return guardedCall(tool, args);
}
/** 默认状态核实调用：patent_request **必须带 refresh:true**（2026-12-10 实测：不带一律回
 *  "An error occurred invoking 'patent_request'."，带上立刻回完整详情；代价是每次都计费、没有同号免费复用） */
export async function defaultStatusOf(publicationNo) {
  const {guardedCall} = await import('../platforms/core/budget.mjs');
  return guardedCall('patent_request', {publication_no: publicationNo, refresh: true});
}

/**
 * IP 风险筛查。
 *
 * @param {object} input
 * @param {string} [input.imageUrl] 产品图（公网可访问 URL）；图搜模式必填
 * @param {string} [input.keyword] 品名/关键词；关键词模式必填
 * @param {'image'|'keyword'} [input.mode] 默认按 imageUrl 是否存在推断
 * @param {string[]} [input.country=['US']] 专利局（US/CN/…）
 * @param {number} [input.queryMode=1] 图搜模式 1=智能关联 2=以图搜图
 * @param {Function} [input.query] 注入检索函数 (tool, args) => response，测试用
 * @param {Function} [input.statusOf] 注入状态核实函数 (publicationNo) => patent_request 响应
 * @param {number} [input.maxStatusLookups=3] 最多核实几件（每件 150 额度，失败一次即停）
 * @param {Function} [input.relevanceOf] 关键词模式：按标题筛相关命中的回调 ({productTitle, hits}) => {applied, byNo, error}
 * @returns {Promise<object>} {riskLevel, hits, reason, provenance, caveats, statusLookup, creditEstimate, ...}
 */
async function filterHitsByRelevance({hits, dataAvailable, mode, relevanceOf, productTitle, caveats}) {
  // ── 关键词模式先按标题筛相关性（2026-12-18）：只把相关命中拿去核法律状态、计入风险；
  //    AI 复核没跑成时退回标题实词口径（不把"没判到"当成"无关"）。图搜/老调用方不传 relevanceOf，行为不变。
  let considered = hits;
  let relevanceFilter = null;
  if (
    dataAvailable &&
    hits.length > 0 &&
    mode === 'keyword' &&
    typeof relevanceOf === 'function' &&
    String(productTitle ?? '').trim()
  ) {
    let byNo = null;
    let relError = null;
    try {
      const out = await relevanceOf({productTitle, hits});
      if (out?.applied && out.byNo) byNo = out.byNo;
      else if (out?.error) relError = String(out.error).slice(0, 120);
    } catch (err) {
      relError = String(err?.message ?? err).slice(0, 120);
    }
    let judged = 0;
    let same = 0;
    let related = 0;
    let unrelated = 0;
    if (byNo) {
      for (const h of hits) {
        const v = typeof byNo.get === 'function' ? byNo.get(h.publicationNo) : byNo[h.publicationNo];
        const verdict = String(v?.verdict ?? '').toLowerCase();
        if (!['same', 'related', 'unrelated'].includes(verdict)) continue;
        h.aiRelevance = {verdict, reason: String(v?.reason ?? '').slice(0, 80)};
        judged += 1;
        if (verdict === 'same') same += 1;
        else if (verdict === 'related') related += 1;
        else unrelated += 1;
      }
    }
    if (judged > 0) {
      // AI 判过的按 AI 口径；没判到的退回标题实词（有重合才留下）
      const fallbackHits = hits.length - judged;
      considered = hits.filter((h) =>
        h.aiRelevance ? h.aiRelevance.verdict !== 'unrelated' : titleOverlapScore(productTitle, h.title) > 0,
      );
      relevanceFilter = {
        appliedBy: 'ai',
        totalHits: hits.length,
        relevantHits: considered.length,
        unrelatedHits: hits.length - considered.length,
        judged,
        same,
        related,
        unrelated,
        fallbackHits,
      };
      if (fallbackHits > 0)
        caveats.push(`AI 标题相关性只判了 ${judged}/${hits.length} 条，未判到的 ${fallbackHits} 条按标题实词口径筛`);
    } else {
      considered = hits.filter((h) => titleOverlapScore(productTitle, h.title) > 0);
      relevanceFilter = {
        appliedBy: 'title_words',
        totalHits: hits.length,
        relevantHits: considered.length,
        unrelatedHits: hits.length - considered.length,
        error: relError ?? 'AI 标题相关性没有给出有效判定',
      };
      caveats.push(`AI 标题相关性复核没跑成（${relError ?? '未知原因'}），退回标题实词口径筛相关命中`);
    }
  }
  return {considered, relevanceFilter};
}

async function lookupPatentStatuses({
  considered,
  dataAvailable,
  mode,
  productTitle,
  statusOf,
  maxStatusLookups,
  statusLookup,
  prov,
  caveats,
}) {
  // 先核**最相关**的几件：关键词检索按相关度排，但前面多是十几年前的老专利，逐件核它们只会得到"已过期"，
  // 真正有威胁的是近几年申请、还在保护期内的那些（2026-12-10 真跑：核前 3 条全是 2002–2003 年的，3 条全过期，
  // 看着像“没问题”，其实只是核错了对象）。
  // 图搜不一样（2026-12-11 修）：图搜按相似度排，最相似的才是要看的；按公告日期排会把最像的那件漏掉
  // （实测 B0HHDQQ6MH：默认核 2 件，按日期核到的是 Cabinet liner / Retail display，最像的 Hanging storage bag 没核）。
  // 只按相似度排也不行：相似度最高的是货架/展示架，标题和本品不是一类。所以图搜按
  // **标题词重合 → 相似度 → 公告日期** 排；关键词仍按日期优先。
  const candidates = considered
    .filter((h) => h.legalStatus.bucket === 'undetermined' && h.publicationNo)
    .sort((a, b) => {
      if (mode === 'image') {
        const oa = titleOverlapScore(productTitle, a.title);
        const ob = titleOverlapScore(productTitle, b.title);
        if (oa !== ob) return ob - oa;
        const simDiff = Number(b.similarity ?? 0) - Number(a.similarity ?? 0);
        if (simDiff !== 0) return simDiff;
      }
      return String(b.publicationDate ?? '').localeCompare(String(a.publicationDate ?? ''));
    });
  const budget = Math.max(0, Number(maxStatusLookups) || 0);

  if (dataAvailable && budget > 0 && candidates.length) {
    for (const h of candidates) {
      if (statusLookup.requested >= budget) {
        statusLookup.skipped += 1;
        continue;
      }
      // 工具已经证明不可用时不再重试：一次失败就停，把剩余件标成未核实
      if (statusLookup.failures > 0) {
        statusLookup.skipped += 1;
        continue;
      }
      statusLookup.requested += 1;
      let res;
      try {
        res = await statusOf(h.publicationNo);
      } catch (err) {
        res = String(err?.message ?? err);
      }
      const status = legalStatusFromDetailResponse(res);
      prov.push(provenance('patent_request', {publication_no: h.publicationNo}));
      if (status === null) {
        statusLookup.failures += 1;
        caveats.push(`patent_request 对 ${h.publicationNo} 未返回法律状态（工具报错或字段缺失），该件按"未核实"处理`);
        continue;
      }
      h.legalStatus = classifyLegalStatus(status);
      statusLookup.resolved += 1;
      // 2026-12-22 深度：patent_request 的详情自带 photos（全套附图）与预估到期日；
      // 之前只留法律状态，外观视觉复核只能用图搜带回的第一张图。这里原样留在命中上，
      // 深挖/挖到底档位才由流程使用（quick/standard 仍只看第一张，行为不变）。
      const detailRaw = res?.data ?? res;
      if (detailRaw && typeof detailRaw === 'object') {
        if (Array.isArray(detailRaw.photos)) {
          const photos = detailRaw.photos.filter((x) => typeof x === 'string' && x.trim()).slice(0, 24);
          if (photos.length) h.photos = photos;
        }
        if (detailRaw.estimated_expiry_date) h.expiryDate = detailRaw.estimated_expiry_date;
        if (detailRaw.pdf_url) h.pdfUrl = detailRaw.pdf_url;
      }
    }
  }
}

function judgeFilteredIpRisk({hits, considered, relevanceFilter, dataAvailable}) {
  const baseJudgement = judgeRisk(considered, {dataAvailable});
  const allFilteredOut = Boolean(relevanceFilter && hits.length > 0 && considered.length === 0);
  const judgement = allFilteredOut
    ? {
        ...baseJudgement,
        riskLevel: 'unknown',
        reason: `关键词命中 ${hits.length} 条，按标题相关性筛出相关 0 条（全部 ${hits.length} 条均未判为相关，未核法律状态、不计入风险）；这不等于安全，仍需人工复核`,
        needsManualReview: true,
      }
    : baseJudgement;
  const reason =
    relevanceFilter && considered.length > 0 && considered.length !== hits.length
      ? `关键词命中 ${hits.length} 条，按标题相关性筛出相关 ${considered.length} 条（无关 ${hits.length - considered.length} 条不核状态、不计入风险）；${judgement.reason}`
      : judgement.reason;
  return {judgement, reason};
}

export async function screenIpRisk(input = {}) {
  const {
    imageUrl = null,
    keyword = null,
    productTitle = null,
    country = ['US'],
    queryMode = 1,
    query = defaultQuery,
    statusOf = defaultStatusOf,
    maxStatusLookups = 3,
    relevanceOf = null,
  } = input;

  const mode = input.mode ?? (imageUrl ? 'image' : keyword ? 'keyword' : null);
  if (mode !== 'image' && mode !== 'keyword') {
    throw new Error('screenIpRisk 需要 imageUrl 或 keyword 之一：没有检索目标就不该给出任何风险结论');
  }
  if (mode === 'image' && !imageUrl) throw new Error('image 模式需要 imageUrl');
  if (mode === 'keyword' && !keyword) throw new Error('keyword 模式需要 keyword');

  const tool = mode === 'image' ? 'patent_search_from_image' : 'patent_search_from_keyword';
  const args = mode === 'image' ? {image: imageUrl, query_mode: queryMode, country} : {keyword, country};

  const prov = [];
  let raw;
  try {
    raw = await query(tool, args);
  } catch (err) {
    raw = String(err?.message ?? err);
  }

  const {hits, dataAvailable, error} = hitsFromResponse(raw, {tool});
  prov.push(provenance(tool, args));

  const caveats = [
    '图像相似度不等于权利要求覆盖：命中的是"看起来像"，不是"构成侵权"',
    '无命中也不等于安全：未公开申请、未入库、非同图的外观专利检索不到',
  ];

  const {considered, relevanceFilter} = await filterHitsByRelevance({
    hits,
    dataAvailable,
    mode,
    relevanceOf,
    productTitle,
    caveats,
  });

  // ── 法律状态核实（按次计费，限次数；失败一次即停，别烧额度）────────────────
  const statusLookup = {
    tool: 'patent_request',
    requested: 0,
    resolved: 0,
    failures: 0,
    skipped: 0,
    max: maxStatusLookups,
  };
  await lookupPatentStatuses({
    considered,
    dataAvailable,
    mode,
    productTitle,
    statusOf,
    maxStatusLookups,
    statusLookup,
    prov,
    caveats,
  });

  const {judgement, reason} = judgeFilteredIpRisk({hits, considered, relevanceFilter, dataAvailable});

  const searchCredits = PATENT_TOOL_CREDITS[tool] ?? 0;
  const requestCredits = statusLookup.requested * PATENT_TOOL_CREDITS.patent_request;
  const creditEstimate = {
    breakdown: {
      [tool]: searchCredits,
      patent_request: requestCredits,
    },
    total: searchCredits + requestCredits,
    source: 'mcp-tool-manifest',
    note: '按工具清单标价估算的额度消耗；实际扣费以 Sorftime 账单为准',
  };

  if (statusLookup.failures > 0) {
    caveats.push('patent_request 在本环境实测不可用，法律状态无法前置核实；结论停在 medium，需人工到专利局/智慧芽核对');
  }

  return {
    riskLevel: judgement.riskLevel,
    reason,
    hits,
    counts: {
      totalCount: judgement.totalCount,
      blockingCount: judgement.blockingCount,
      expiredCount: judgement.expiredCount,
      undeterminedCount: judgement.undeterminedCount,
      designCount: judgement.designCount,
      ...(relevanceFilter ? {hitsTotal: hits.length, unrelatedCount: hits.length - considered.length} : {}),
    },
    dataAvailable,
    ...(relevanceFilter ? {relevanceFilter} : {}),
    error,
    mode,
    query: {tool, args},
    statusLookup,
    creditEstimate,
    caveats,
    needsManualReview: judgement.needsManualReview,
    provenance: prov,
  };
}
