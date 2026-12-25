// legal-review-evidence.mjs — 候选/同轮底稿/外观复核/关键词命中/商标证据读取（2026-12-18 由 legal-review.mjs 按 F-008 拆分，保持原行为）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const mod = (rel) => pathToFileURL(path.join(REPO, rel)).href;

/** 找这个 ASIN 最近一条候选记录 */
export function findCandidate(ASIN, runs) {
  let cand = null;
  let candRun = null;
  for (const dir of runs) {
    const f = path.join(dir, 'candidates.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) {
      try {
        const c = JSON.parse(line);
        if (String(c.asin) === ASIN) {
          cand = c;
          candRun = dir;
          break;
        }
      } catch {
        /* 坏行跳过 */
      }
    }
    if (cand) break;
  }
  return {cand, candRun};
}

export function loadRoundPick(candRun, ASIN) {
  // 2026-12-18 审计修 F-017：同轮 blueocean.json 的 picks 里有 AI 关键词相关性判定、桥接视觉复核和 FTO triage。
  // 以前这里只读全局 out/patent-review.json 与 out/patent-evidence/<ASIN>/ledger.jsonl（最新候选是空的），
  // 于是同轮 FTO 底稿有 30 条关键词命中、5 件视觉 C，legal-review 却输出“关键词命中 0 件、5 件未核”。
  let pick = null;
  try {
    const boFile = path.join(candRun, 'blueocean.json');
    if (fs.existsSync(boFile)) {
      const roundJson = JSON.parse(fs.readFileSync(boFile, 'utf8'));
      pick = (roundJson.picks ?? []).find((p) => String(p.asin) === ASIN) ?? null;
    }
  } catch {
    /* 同轮 JSON 读不了就按旧路径走 */
  }
  return pick;
}

/** 外观分级 + 同轮桥接视觉复核合并 + 同轮实用专利复核读取 */
export async function loadDesignEvidence(pick) {
  // 外观专利复核分级
  let review = fs.existsSync(path.join(REPO, 'out/patent-review.json'))
    ? JSON.parse(fs.readFileSync(path.join(REPO, 'out/patent-review.json'), 'utf8'))
    : {};
  let confirmed = new Set(
    fs.existsSync(path.join(REPO, 'out/patent-review-confirmed.json'))
      ? JSON.parse(fs.readFileSync(path.join(REPO, 'out/patent-review-confirmed.json'), 'utf8'))
      : [],
  );
  // 把同轮桥接视觉复核（picks[].patentImage.visionReview）合并进分级：规则同 vision-review.mjs（只有 C 且置信度 ≥0.6 才写 C + confirmed）
  const {applyVisionResults} = await import(mod('selection-engine/programs/blueocean/vision-review.mjs'));
  let visionApplied = [];
  if (Array.isArray(pick?.patentImage?.visionReview) && pick.patentImage.visionReview.length) {
    const merged = applyVisionResults({results: pick.patentImage.visionReview, review, confirmed: [...confirmed]});
    review = merged.review;
    confirmed = new Set(merged.confirmed);
    visionApplied = merged.applied;
  }
  const utilityReview = fs.existsSync(path.join(REPO, 'out/utility-review.json'))
    ? JSON.parse(fs.readFileSync(path.join(REPO, 'out/utility-review.json'), 'utf8'))
    : {};
  return {review, confirmed, visionApplied, utilityReview};
}

/** 关键词专利命中（证据账本 + 同轮相关性判定） */
export function loadUtilityHits(ASIN, pick) {
  // 关键词专利命中（读证据账本里的原始回包）
  const evDir = path.join(REPO, 'out/patent-evidence', ASIN);
  const utilityHits = new Map();
  const ledgerFile = path.join(evDir, 'ledger.jsonl');
  if (fs.existsSync(ledgerFile)) {
    for (const line of fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').filter(Boolean)) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.tool !== 'patent_search_from_keyword') continue;
      const rawFile = path.join(REPO, rec.rawPath ?? '');
      if (!fs.existsSync(rawFile)) continue;
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
      } catch {
        continue;
      }
      for (const h of raw.data ?? raw ?? []) {
        const no = String(h.publication_no ?? '');
        if (!no || utilityHits.has(no)) continue;
        if (/^USD\d+S$/i.test(no) || /^US\d{6,}S\d?$/i.test(no)) continue; // 外观另列
        utilityHits.set(no, {
          no,
          title: h.title ?? '',
          applicant: h.applicant ?? '',
          publicationDate: h.publication_date ?? '',
          applicationDate: h.application_date ?? '',
        });
      }
    }
  }
  // 2026-12-18 审计修 F-017：同轮 picks 的专利相关性判定（patentRelevanceReview.rows）也是关键词命中证据；
  // 只把 AI 判为 same/related 的行并进命中表（无关条数照实写进摘要），避免“关键词命中 0 件”。
  const relevance = pick?.patentRelevanceReview ?? null;
  if (relevance && Array.isArray(relevance.rows)) {
    for (const h of relevance.rows) {
      const verdict = String(h.verdict ?? '');
      if (verdict !== 'same' && verdict !== 'related') continue;
      const no = String(h.no ?? '');
      if (!no || utilityHits.has(no)) continue;
      utilityHits.set(no, {
        no,
        title: h.title ?? '',
        applicant: '',
        publicationDate: '',
        applicationDate: '',
        relevance: verdict,
        relevanceReason: h.reason ?? '',
        statusFromRound: h.status ?? null,
      });
    }
  }
  return {utilityHits, relevance};
}

/** 商标证据读取 */
export function loadTrademark(ASIN) {
  // 商标证据
  const tmFile = path.join(REPO, 'out/trademark-evidence', `${ASIN}.json`);
  const tmRaw = fs.existsSync(tmFile) ? JSON.parse(fs.readFileSync(tmFile, 'utf8')) : null;
  const trademark = tmRaw
    ? {
        brand: tmRaw.brand ?? tmRaw.mark ?? '',
        liveCount: tmRaw.liveCount ?? tmRaw.live ?? 0,
        total: tmRaw.total ?? 0,
        exactLive: tmRaw.exactLive ?? [],
        ownBrands: tmRaw.ownBrands ?? [],
        note: tmRaw.note ?? (tmRaw.risk ? `初筛风险档：${tmRaw.risk}` : ''),
      }
    : null;
  return trademark;
}
