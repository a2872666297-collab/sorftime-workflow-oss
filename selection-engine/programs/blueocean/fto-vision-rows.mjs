// fto-vision-rows.mjs — FTO facts 的视觉行归一（2026-12-22 三次复评拆出）
// 数据源：patentImage.visionReview（VISION_* / bridge）与 patentImage.vision（旧 SORFTIME_VISION_*，
// 只有 level 字段）。两处都读、同号先用 visionReview；旧行归一成 verdict 口径并按 no 去重。
export function ftoVisionRows(img) {
  const s = (v) =>
    String(v ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const raw = [
    ...(Array.isArray(img?.visionReview) ? img.visionReview : []).map((r) => ({
      no: r?.no,
      verdict: r?.verdict,
      confidence: r?.confidence,
      notes: r?.notes,
    })),
    ...(Array.isArray(img?.vision) ? img.vision : []).map((r) => ({
      no: r?.no,
      verdict: r?.level ?? r?.verdict,
      confidence: r?.confidence,
      notes: r?.notes ?? r?.reason,
    })),
  ];
  const seen = new Set();
  return raw
    .map((r) => ({
      no: s(r?.no),
      verdict: s(r?.verdict).toUpperCase(),
      confidence: num(r?.confidence),
      notes: s(r?.notes),
    }))
    .filter((r) => {
      if (!r.no || seen.has(r.no)) return false;
      seen.add(r.no);
      return true;
    });
}
