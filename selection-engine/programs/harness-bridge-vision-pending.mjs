// harness-bridge-vision-pending.mjs — 计算外观桥接中「还没给出有效复核结论」的候选与专利明细（0 积分）
import fs from 'node:fs';
import path from 'node:path';
import {applyVisionRows} from './blueocean/vision-apply.mjs';

const VISION_MIN_CONF = 0.6;

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readJsonSafeText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function imageBlockingHits(c) {
  const pi = c?.patentImage;
  if (!pi) return [];
  if (Array.isArray(pi.allBlocking) && pi.allBlocking.length) return pi.allBlocking;
  if (Array.isArray(pi.blockingHits) && pi.blockingHits.length) return pi.blockingHits;
  return [];
}

function isDoneVisionRow(row) {
  if (!row || typeof row !== 'object') return false;
  const v = String(row.verdict ?? '')
    .trim()
    .toUpperCase();
  if (!['A', 'B', 'C'].includes(v)) return false;
  const conf =
    row.confidence === null || row.confidence === undefined || row.confidence === '' ? NaN : Number(row.confidence);
  return Number.isFinite(conf) && conf >= VISION_MIN_CONF;
}

export function loadReviewPair(runDir, reviewPath, confirmedPath, globalReviewPath, globalConfirmedPath) {
  const localReview = reviewPath ?? path.join(runDir, 'patent-review.snapshot.json');
  const localConfirmed = confirmedPath ?? path.join(runDir, 'patent-review-confirmed.snapshot.json');
  const reviewSrc = fs.existsSync(localReview) ? localReview : globalReviewPath;
  const confirmedSrc = fs.existsSync(localConfirmed) ? localConfirmed : globalConfirmedPath;
  const review = readJsonSafe(reviewSrc) ?? {};
  const rawConfirmed = readJsonSafe(confirmedSrc);
  const confirmedArr = Array.isArray(rawConfirmed)
    ? rawConfirmed
    : rawConfirmed && typeof rawConfirmed === 'object'
      ? Object.keys(rawConfirmed)
      : [];
  return {review: {...review}, confirmed: new Set(confirmedArr.map(String)), reviewSrc, confirmedSrc};
}

/**
 * 待看图项。
 * 传 runDir 时按该轮真实候选外观 blocking + 落盘 review/confirmed + 已有 .result.json 综合判定谁还没排除
 * （即使 .request.json 被清理或还没生成也能列全）；不传 runDir 时只扫描 visionDir 下的 .request.json。
 * 口径：unknown 与低置信 C（<0.6）不算排除；明确给出 A/B 的不反复催。
 */
export function listVisionPending({
  visionDir = 'out/vision-bridge',
  runDir = null,
  globalReviewPath = 'out/patent-review.json',
  globalConfirmedPath = 'out/patent-review-confirmed.json',
} = {}) {
  if (runDir) {
    const candFile = path.join(runDir, 'candidates.jsonl');
    if (!fs.existsSync(candFile)) return [];
    let {review, confirmed} = loadReviewPair(runDir, null, null, globalReviewPath, globalConfirmedPath);
    const cands = fs
      .readFileSync(candFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => readJsonSafeText(l))
      .filter(Boolean);
    const merged = [];
    for (const c of cands) {
      const asin = String(c?.asin ?? '');
      if (!asin || !imageBlockingHits(c).length) continue;
      const res = readJsonSafe(path.join(visionDir, `${asin}.result.json`));
      const rows = (Array.isArray(res?.results) ? res.results : [])
        .filter((r) => r?.no)
        .map((r) => ({
          no: String(r.no).trim(),
          verdict: String(r.verdict ?? '')
            .trim()
            .toUpperCase(),
          confidence: r.confidence ?? null,
          notes: r.notes ?? null,
        }));
      const m = applyVisionRows({rows, review, confirmed, stats: {}});
      review = m.review;
      confirmed = m.confirmed;
      merged.push({asin, c, resRows: Array.isArray(res?.results) ? res.results : []});
    }
    const out = [];
    for (const {asin, c, resRows} of merged) {
      const hits = imageBlockingHits(c);
      const reqFile = path.join(visionDir, `${asin}.request.json`);
      const req = readJsonSafe(reqFile) ?? {};
      const reqPatents = new Map((Array.isArray(req.patents) ? req.patents : []).map((p) => [String(p?.no), p]));
      const byResNo = new Map(resRows.map((r) => [String(r?.no ?? ''), r]));
      const pendingPatents = [];
      const alreadyDone = [];
      for (const h of hits) {
        const no = String(h?.no ?? h?.publicationNo ?? '').trim();
        if (!no) continue;
        const inReviewDone = review[no] === 'A' || review[no] === 'B' || (review[no] === 'C' && confirmed.has(no));
        const rowInRes = byResNo.get(no);
        if (inReviewDone || isDoneVisionRow(rowInRes)) {
          if (rowInRes) alreadyDone.push(rowInRes);
        } else {
          const rp = reqPatents.get(no);
          pendingPatents.push({
            no,
            title: rp?.title ?? h?.title ?? null,
            image: rp?.image ?? h?.photo ?? h?.image ?? null,
            similarity: rp?.similarity ?? h?.similarity ?? null,
          });
        }
      }
      if (!pendingPatents.length) continue;
      out.push({
        kind: 'vision',
        asin,
        title: c.title ?? req.title ?? null,
        requestFile: fs.existsSync(reqFile) ? reqFile : null,
        resultFile: path.join(visionDir, `${asin}.result.json`),
        productImage: req.productImage ?? c.image ?? c.main_image ?? null,
        pendingNos: pendingPatents.map((p) => p.no),
        patents: pendingPatents,
        alreadyDone,
      });
    }
    return out;
  }

  let files;
  try {
    files = fs.readdirSync(visionDir).filter((f) => f.endsWith('.request.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    const reqFile = path.join(visionDir, f);
    const req = readJsonSafe(reqFile);
    if (!req) continue;
    const asin = String(req.asin ?? f.replace('.request.json', '')).trim();
    if (!asin) continue;
    const resultFile = path.join(visionDir, `${asin}.result.json`);
    const res = readJsonSafe(resultFile);
    const resRows = Array.isArray(res?.results) ? res.results : [];
    const byNo = new Map(resRows.map((r) => [String(r?.no ?? ''), r]));
    const allPatents = Array.isArray(req.patents) ? req.patents : [];
    const pendingPatents = allPatents.filter((p) => !isDoneVisionRow(byNo.get(String(p?.no ?? ''))));
    if (!pendingPatents.length) continue;
    out.push({
      kind: 'vision',
      asin,
      title: req.title ?? null,
      requestFile: reqFile,
      resultFile,
      productImage: req.productImage ?? null,
      pendingNos: pendingPatents.map((p) => String(p.no)),
      patents: pendingPatents.map((p) => ({
        no: p.no,
        title: p.title ?? null,
        image: p.image ?? null,
        similarity: p.similarity ?? null,
      })),
      alreadyDone: allPatents.filter((p) => isDoneVisionRow(byNo.get(String(p.no)))).map((p) => byNo.get(String(p.no))),
    });
  }
  return out;
}
