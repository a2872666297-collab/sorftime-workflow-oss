// patent-image-evidence.mjs — 外观图搜的证据落盘与真视觉比对（2026-12-13）
//
// 从 blueocean.mjs 的 imagePatentScreen 里搬出来：
//   · recordScreenEvidence：把图搜 + 法律状态的派生证据写进账本（写失败不拦判定）
//   · collectVisionComparisons：真视觉模型逐件比对附图，记录可用/不可用和分级
// 只做"采集 + 落账"，不做风险判定；判定在 design-decision.mjs。

/**
 * 图搜证据落盘；recordEvidence 抛错也不影响判定。
 * @returns {{recorded:boolean, error?:string}}
 */
export function recordScreenEvidence({
  asin,
  image,
  title = '',
  risk = {},
  blockingRows = [],
  creditPerTool = {},
  runId = null,
  recordEvidence,
} = {}) {
  if (typeof recordEvidence !== 'function') return {recorded: false, error: 'no recordEvidence'};
  const cost =
    (creditPerTool.patent_search_from_image ?? 450) +
    (risk.statusLookup?.resolved ?? 0) * (creditPerTool.patent_request ?? 150);
  try {
    recordEvidence({
      asin,
      tool: 'screen_ip_risk',
      args: {image, title: String(title ?? '').slice(0, 80)},
      response: {level: risk.riskLevel, counts: risk.counts, blocking: blockingRows, reason: risk.reason},
      cost,
      runId,
      note: 'blueocean image',
    });
    return {recorded: true};
  } catch (e) {
    return {recorded: false, error: String(e?.message ?? e).slice(0, 120)};
  }
}

/**
 * 真视觉逐件比对（最多 3 件设计专利）。
 * 视觉不可用 / 没有附图 / 调用失败都记一行，不抛错、不伪造分级。
 * @returns {{rows:Array, levels:string[], recorded:number}}
 */
export async function collectVisionComparisons({
  asin,
  image,
  productTitle = '',
  blocking = [],
  visionCompare,
  designLevelFromVision,
  recordEvidence,
  runId = null,
  limit = 3,
  designPhotos = 1,
} = {}) {
  const rows = [];
  let recorded = 0;
  const designHits = blocking.filter((h) => h.patentType === 'design');
  if (!designHits.length || typeof visionCompare !== 'function') return {rows, levels: [], recorded};
  const photoLimit = Number.isFinite(Number(designPhotos)) ? Number(designPhotos) : 1;
  const record = (figure, v) => {
    if (typeof recordEvidence !== 'function') return;
    try {
      recordEvidence({
        asin,
        tool: 'vision_compare',
        args: {productImage: image, patentFigure: figure},
        response: v,
        cost: 0,
        runId,
        note: `vision ${v.model} costUsd=${v.costUsd ?? '?'}`,
      });
      recorded += 1;
    } catch {
      /* 留痕失败不拦判定 */
    }
  };
  const RANK = {A: 3, B: 2, C: 1};
  for (const h of designHits.slice(0, limit)) {
    // quick/standard（designPhotos=1）：逐字沿用旧行为 —— 只看搜索命中那张图。
    if (photoLimit === 1) {
      if (!h.photo) {
        rows.push({no: h.publicationNo, available: false, reason: '没有专利附图'});
        continue;
      }
      try {
        const v = await visionCompare({
          productImage: image,
          patentFigure: h.photo,
          productTitle: String(productTitle ?? ''),
          patentTitle: String(h.title ?? ''),
        });
        if (!v.available) {
          rows.push({no: h.publicationNo, available: false, reason: v.reason});
          continue;
        }
        const level = designLevelFromVision(v);
        rows.push({
          no: h.publicationNo,
          available: true,
          level,
          similarity: v.similarity,
          confidence: v.confidence,
          model: v.model,
          version: v.version,
          costUsd: v.costUsd,
          sharedFeatures: v.sharedFeatures,
          differences: v.differences,
        });
        record(h.photo, v);
      } catch (e) {
        rows.push({no: h.publicationNo, available: false, reason: String(e?.message ?? e).slice(0, 80)});
      }
      continue;
    }
    // deep/max：逐张看 patent_request 回包的 photos（deep 限 6 张；0=全套）；缺失就退回搜索图但不冒充全套。
    const allPhotos = Array.isArray(h.photos) ? h.photos.filter((x) => typeof x === 'string' && x) : [];
    const photosKnown = allPhotos.length > 0;
    const fullTotal = photosKnown ? allPhotos.length : 1;
    const figures = photosKnown ? (photoLimit > 0 ? allPhotos.slice(0, photoLimit) : allPhotos) : [h.photo];
    const uniqueFigures = [...new Set(figures.filter(Boolean))];
    if (!uniqueFigures.length) {
      rows.push({no: h.publicationNo, available: false, reason: '没有专利附图'});
      continue;
    }
    const results = [];
    for (const figure of uniqueFigures) {
      try {
        const v = await visionCompare({
          productImage: image,
          patentFigure: figure,
          productTitle: String(productTitle ?? ''),
          patentTitle: String(h.title ?? ''),
        });
        if (!v.available) {
          results.push({available: false, reason: v.reason});
          continue;
        }
        results.push({
          available: true,
          level: designLevelFromVision(v),
          similarity: v.similarity,
          confidence: v.confidence,
          model: v.model,
          version: v.version,
          costUsd: v.costUsd,
          sharedFeatures: v.sharedFeatures,
          differences: v.differences,
        });
        record(figure, v);
      } catch (e) {
        results.push({available: false, reason: String(e?.message ?? e).slice(0, 80)});
      }
    }
    const available = results.filter((r) => r.available);
    if (!available.length) {
      rows.push({no: h.publicationNo, available: false, reason: results[0]?.reason ?? '比对失败'});
      continue;
    }
    // 多张图取风险最高（A>B>C）；同等级取置信度最高的那张的细节。
    const graded = available.filter((r) => ['A', 'B', 'C'].includes(r.level));
    let chosen = graded[0] ?? available[0];
    for (const r of graded) {
      const rank = RANK[r.level] ?? 0;
      const cur = RANK[chosen.level] ?? 0;
      if (rank > cur || (rank === cur && Number(r.confidence ?? 0) > Number(chosen.confidence ?? 0))) chosen = r;
    }
    rows.push({
      no: h.publicationNo,
      available: true,
      ...chosen,
      figuresReviewed: available.length,
      figuresTotal: fullTotal,
      allFiguresReviewed:
        photosKnown && uniqueFigures.length === fullTotal && available.length === fullTotal && fullTotal > 0,
    });
  }
  const levels = rows.map((r) => r.level).filter((x) => x === 'A' || x === 'B' || x === 'C');
  return {rows, levels, recorded};
}
