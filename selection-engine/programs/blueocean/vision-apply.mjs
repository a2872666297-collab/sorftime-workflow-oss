// vision-apply.mjs — 外观专利视觉复核结果的落账（2026-12-13 从 blueocean.mjs 搬出来）
//
// 两个来源：
//   · 桥接文件 out/vision-bridge/<ASIN>.result.json（带视觉的 AI 看图后写的）
//   · 用户自己的 OpenAI 兼容视觉接口（VISION_*，当场调）
// 这里只负责"读/调 → 写 review/confirmed → 记 stats"，不碰判定（判定在 design-decision.mjs）。
// 行为必须和搬家前一致：C 且置信度 ≥0.6 才 confirmed，A/B/C 都记分级，unknown 只算调用次数。
import fs from 'node:fs';
import path from 'node:path';
import {APPEARANCE_VISION_INSTRUCTIONS} from '../../compliance/vision-prompt.mjs';

export const VISION_MIN_CONFIDENCE = 0.6;

const normConfidence = (v) => {
  if (v === null || v === undefined || v === '') return null;
  // 只认数值或纯数字字符串；true/数组/对象不能被 Number() 强转成置信度
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const ensureStats = (s = {}) => {
  s.calls ??= 0;
  s.cReviews ??= 0;
  s.failed ??= 0;
  s.tokens ??= 0;
  return s;
};

/**
 * 把一批视觉判定写进 review / confirmed。
 * @param {{rows?:Array, review?:object, confirmed?:Set, stats?:object, minConfidence?:number}} input
 * @returns {{review:object, confirmed:Set, stats:object, applied:number, skipped:number}}
 */
export function applyVisionRows({
  rows = [],
  review = {},
  confirmed = new Set(),
  stats = {},
  minConfidence = VISION_MIN_CONFIDENCE,
} = {}) {
  const nextReview = review ?? {};
  const nextConfirmed = confirmed ?? new Set();
  const nextStats = ensureStats(stats ?? {});
  let applied = 0;
  let skipped = 0;
  for (const r of rows) {
    const no = String(r?.no ?? '').trim();
    if (!no) {
      skipped += 1;
      continue;
    }
    nextStats.calls = (nextStats.calls ?? 0) + 1;
    const verdict = String(r?.verdict ?? '');
    const confidence = normConfidence(r?.confidence);
    // 2026-12-18：C 要能 confirmed，必须有明确置信度且 ≥ 0.6；缺置信度不能算已确认（防止 null 混进独立复核）
    const confidentEnough = confidence !== null && Number.isFinite(confidence) && confidence >= minConfidence;
    if (verdict === 'C' && confidentEnough) {
      nextReview[no] = 'C';
      nextConfirmed.add(no);
      nextStats.cReviews = (nextStats.cReviews ?? 0) + 1;
      applied += 1;
    } else if (verdict === 'A' || verdict === 'B' || verdict === 'C') {
      nextReview[no] = verdict;
      skipped += 1;
    } else {
      skipped += 1;
    }
  }
  return {review: nextReview, confirmed: nextConfirmed, stats: nextStats, applied, skipped};
}

/**
 * 桥接模式：读 out/vision-bridge/<ASIN>.result.json。
 * 文件不存在/坏了只记日志，不抛错、不判风险。
 */
export function applyBridgeVision({
  asin,
  blocking = [],
  review = null,
  confirmed = null,
  stats = {},
  dir = 'out/vision-bridge',
  log = () => {},
  readFileSync = fs.readFileSync,
} = {}) {
  if (!blocking.length) return {found: false, rows: [], review, confirmed, stats, applied: 0, skipped: 0};
  const file = path.join(dir, `${asin}.result.json`);
  try {
    const pack = JSON.parse(readFileSync(file, 'utf8'));
    const rawRows = Array.isArray(pack.results) ? pack.results : [];
    // 归一成固定形状回传，调用方落 patentImage.visionReview 时不必再解析文件
    const rows = rawRows
      .map((r) => ({
        no: String(r?.no ?? '').trim(),
        verdict: String(r?.verdict ?? '').toUpperCase(),
        confidence: normConfidence(r?.confidence),
        notes: r?.notes ?? null,
      }))
      .filter((r) => r.no);
    const r = applyVisionRows({rows, review: review ?? {}, confirmed: confirmed ?? new Set(), stats});
    log(`   视觉复核（桥接）${asin}：读了 ${rows.length} 件结果`);
    return {found: true, rows, ...r};
  } catch {
    log(`   视觉复核（桥接）${asin}：没找到 ${file}，看图缺口写进等级继续`);
    return {found: false, rows: [], review, confirmed, stats, applied: 0, skipped: 0};
  }
}

/**
 * 桥接模式没有结果文件时：把"要看哪些图"写成 <ASIN>.request.json，带视觉的 AI 填 <ASIN>.result.json 即可。
 * 已有结果 / 没有商品图 / 没有带附图的在权命中 → 不写，返回 false。
 */
export function writeBridgeRequest({
  asin,
  productImage,
  productTitle = '',
  blocking = [],
  dir = 'out/vision-bridge',
  existsSync = fs.existsSync,
  mkdirSync = fs.mkdirSync,
  writeFileSync = fs.writeFileSync,
} = {}) {
  const id = String(asin ?? '').trim();
  if (!id || !productImage || !Array.isArray(blocking) || !blocking.length) return false;
  if (existsSync(path.join(dir, `${id}.result.json`))) return false;
  const patents = blocking
    .map((h) => ({
      no: String(h?.publicationNo ?? h?.no ?? '').trim(),
      title: String(h?.title ?? '').slice(0, 80) || null,
      image: h?.photo ?? h?.image ?? null,
      similarity: h?.similarity ?? null,
    }))
    .filter((h) => h.no && h.image);
  if (!patents.length) return false;
  mkdirSync(dir, {recursive: true});
  const request = {
    asin: id,
    title: productTitle ?? null,
    instructions: APPEARANCE_VISION_INSTRUCTIONS,
    productImage,
    patents,
    results: patents.map((x) => ({no: x.no, verdict: 'unknown', confidence: null, notes: '待带视觉的 AI 填写'})),
  };
  writeFileSync(path.join(dir, `${id}.request.json`), `${JSON.stringify(request, null, 1)}\n`, 'utf8');
  return true;
}

/** 多张附图里取最坏（风险最高）的一个分级：A > B > C > unknown。 */
const VERDICT_RANK = {A: 3, B: 2, C: 1, unknown: 0};

/**
 * API 模式：只对"还没有 A/B/C 分级或没被 confirmed"的在权命中调视觉。
 * callVision 由调用方注入（便于离线测试），签名同 vision-review.mjs。
 *
 * 2026-12-22 深度：designPhotos（默认 1 = 旧行为，只用搜索命中带回的那张图）。
 *   · deep = 6 → 每件在权外观最多看 6 张 patent_request 返回的附图；
 *   · max = 0 → 全部附图（patent_request 的 photos，上限 24 张）。
 * 逐张独立比对后按最坏分级汇总（A > B > C）；只有全部附图都看图成功才记 allFiguresReviewed=true。
 * 某张失败不会抹掉其他图的结论：verdict 仍取成功图里的最坏值，同时 allFiguresReviewed=false。
 */
export async function applyApiVision({
  asin,
  blocking = [],
  productImage,
  productTitle = '',
  review = null,
  confirmed = null,
  stats = {},
  config = null,
  callVision,
  log = () => {},
  minConfidence = VISION_MIN_CONFIDENCE,
  designPhotos = 1,
} = {}) {
  const nextReview = review ?? {};
  const nextConfirmed = confirmed ?? new Set();
  const nextStats = ensureStats(stats ?? {});
  const visionRows = [];
  if (!config || !blocking.length) return {review: nextReview, confirmed: nextConfirmed, stats: nextStats, visionRows};
  const missing = blocking.filter(
    (h) => h.photo && (!nextReview[h.publicationNo] || !nextConfirmed.has(String(h.publicationNo))),
  );
  const photoLimit = Number(designPhotos);
  for (const h of missing) {
    const no = String(h.publicationNo ?? '');
    // quick/standard（designPhotos=1）逐字沿用旧行为：只看搜索命中带回的那张图。
    const allPhotos = Array.isArray(h.photos) ? h.photos.filter((x) => typeof x === 'string' && x) : [];
    const photosKnown = allPhotos.length > 0;
    // "全套附图"的分母：patent_request 回包 photos 的**总张数**（不是截断后要看的张数）。
    // photos 缺失（旧缓存/旧详情）时只能退回搜索命中那张图，但不算看过全套。
    const fullTotal = photosKnown ? allPhotos.length : 1;
    const figures =
      photoLimit === 1
        ? [h.photo]
        : photosKnown
          ? photoLimit > 1
            ? allPhotos.slice(0, photoLimit)
            : allPhotos
          : [h.photo];
    const uniqueFigures = [...new Set(figures.filter(Boolean))];
    const photoResults = [];
    let model = null;
    let tokens = 0;
    for (const figure of uniqueFigures) {
      try {
        const vr = await callVision({config, productImage, patentImage: figure, productTitle, asin});
        nextStats.calls = (nextStats.calls ?? 0) + 1;
        const usedTokens = Number(vr?.usage?.total_tokens ?? 0) || 0;
        nextStats.tokens = (nextStats.tokens ?? 0) + usedTokens;
        tokens += usedTokens;
        model = vr?.model ?? model;
        const v = vr?.verdict ?? {};
        const verdict = ['A', 'B', 'C'].includes(v.verdict) ? v.verdict : 'unknown';
        photoResults.push({
          verdict,
          confidence: normConfidence(v.confidence),
          reason: typeof v.reason === 'string' ? v.reason.slice(0, 120) : null,
        });
      } catch (e) {
        nextStats.failed = (nextStats.failed ?? 0) + 1;
        const error = String(e?.message ?? e).slice(0, 160);
        photoResults.push({verdict: 'unknown', confidence: null, error});
        log(`   视觉复核 ${asin} ${no} 第 ${photoResults.length} 张失败：${error.slice(0, 60)}`);
      }
    }
    // 多张图：取风险最高的一张（A > B > C）；同等级取最高置信度。
    let verdict = 'unknown';
    let confidence = null;
    let reason = null;
    for (const r of photoResults) {
      const rank = VERDICT_RANK[r.verdict] ?? 0;
      const curRank = VERDICT_RANK[verdict] ?? 0;
      if (rank > curRank) {
        verdict = r.verdict;
        confidence = r.confidence;
        reason = r.reason ?? null;
      } else if (rank === curRank && rank > 0) {
        if (confidence === null || (r.confidence !== null && r.confidence > confidence)) {
          confidence = r.confidence;
          reason = r.reason ?? reason;
        }
      }
    }
    const errors = photoResults.filter((r) => r.error).map((r) => r.error);
    const figuresReviewed = photoResults.filter((r) => !r.error).length;
    // 必须是 photos 里的全部附图都成功调用过才算；deep 只看 6/10、或 photos 缺失只看了搜索图 → false。
    const allFiguresReviewed =
      photosKnown && uniqueFigures.length === fullTotal && figuresReviewed === fullTotal && fullTotal > 0;
    // 单张图失败的旧语义：verdict=unknown + error 保留；多张里部分失败：按成功图的最坏分级，
    // 但不标 allFiguresReviewed（缺口由 FTO 底稿照实写）。
    const firstError = errors[0] ?? null;
    const isSingleFailure = errorOnly(photoResults);
    if (firstError && isSingleFailure) {
      visionRows.push({
        no,
        verdict: 'unknown',
        confidence: null,
        error: firstError,
        model: config?.model ?? null,
        tokens: null,
      });
      log(`   视觉复核 ${asin} ${no} 失败：${firstError.slice(0, 60)}`);
      continue;
    }
    const confidentEnough = confidence !== null && Number.isFinite(confidence) && confidence >= minConfidence;
    if (verdict === 'C' && confidentEnough) {
      nextReview[no] = 'C';
      nextConfirmed.add(no);
      nextStats.cReviews = (nextStats.cReviews ?? 0) + 1;
    } else if (verdict === 'A' || verdict === 'B' || verdict === 'C') {
      nextReview[no] = verdict;
    }
    const row = {
      no,
      verdict,
      confidence,
      reason,
      model,
      tokens: tokens || null,
      figuresReviewed,
      figuresTotal: fullTotal,
      allFiguresReviewed,
      ...(uniqueFigures.length > 1 ? {photoResults} : {}),
      ...(firstError ? {figureError: firstError} : {}),
    };
    visionRows.push(row);
    log(
      `   视觉复核 ${asin} ${no}：${verdict}${confidence != null ? ` (${confidence})` : ''}｜看了 ${figuresReviewed}/${
        fullTotal
      } 张图${allFiguresReviewed ? '' : '（未看完 / 无全套附图记录）'}`,
    );
  }
  return {review: nextReview, confirmed: nextConfirmed, stats: nextStats, visionRows};
}

/** 是否一个有效分级都没有、全是失败/unknown（旧代码的“调用失败”语义）。 */
function errorOnly(photoResults = []) {
  if (!photoResults.length) return false;
  return photoResults.every((r) => r.error || r.verdict === 'unknown');
}
