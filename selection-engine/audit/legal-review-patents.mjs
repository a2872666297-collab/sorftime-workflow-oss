// legal-review-patents.mjs — 专利状态复核、外观详情缓存抓取与权利要求对照表构建（2026-12-18 由 legal-review.mjs 按 F-008 拆分）。
import fs from 'node:fs';
import path from 'node:path';

/** 用 Google Patents 页面上的状态字段复核（best-effort；503/改版时返回 error，不编） */
export async function googlePatentStatus(no, fetchTextWithProxy) {
  try {
    const r = await fetchTextWithProxy(`https://patents.google.com/patent/${no}/en`, {timeoutMs: 15000});
    if (!r.ok) return {ok: false, error: `HTTP ${r.status}`};
    const t = await r.text();
    const m = t.match(
      /legal conclusion\.\)\s*([A-Za-z][A-Za-z -]{2,40}?)\s*(?:Application number|Inventor|Current Assignee)/,
    );
    return m ? {ok: true, status: m[1].trim()} : {ok: false, error: '没解析到状态字段'};
  } catch (e) {
    return {ok: false, error: String(e?.name === 'TimeoutError' ? 'timeout' : (e?.message ?? e)).slice(0, 80)};
  }
}

/** 外观专利逐件取官方详情并写缓存（原地更新 designHits） */
export async function resolveDesignDetails({designHits, USE_SORFTIME, guardedCall, cacheDir, DETAIL_TTL_MS}) {
  // 外观专利：逐件取官方详情（全部附图 + 法律状态），缓存 7 天；150 积分/件
  if (USE_SORFTIME) {
    for (const d of designHits) {
      const df = path.join(cacheDir, `${d.no}.json`);
      if (fs.existsSync(df)) {
        try {
          const c = JSON.parse(fs.readFileSync(df, 'utf8'));
          if (c.detail && Date.now() - Date.parse(c.fetchedAt) < DETAIL_TTL_MS) {
            d.detail = c.detail;
            continue;
          }
        } catch {
          /* 重取 */
        }
      }
      try {
        const res = await guardedCall('patent_request', {publication_no: d.no, refresh: true});
        const det = res?.data ?? res;
        if (det && typeof det === 'object' && det.publication_no) {
          d.detail = det;
          fs.writeFileSync(
            df,
            `${JSON.stringify({fetchedAt: new Date().toISOString(), detail: det}, null, 1)}\n`,
            'utf8',
          );
        }
      } catch (e) {
        d.error = String(e?.message ?? e).slice(0, 100);
      }
    }
  }
}

/** 拉取发明专利详情与权利要求，构建逐特征词面对照表 */
export async function buildCharts(input) {
  const {utilityRanked, cand, brand, cacheDir} = input;
  const {DETAIL_TTL_MS, guardedCall, DEPTH, splitClaims} = input;
  const {featureOverlap, claimsFromGooglePatents, claimsFromPdf, classifyLegalStatus} = input;
  const {fetchTextWithProxy} = input;
  const charts = [];
  for (const h of utilityRanked) {
    // 专利详情：缓存 7 天内直接复用，否则用 Sorftime patent_request 取（150 积分/件）
    let detail = null;
    let detailFrom = null;
    let error = null;
    const cacheFile = path.join(cacheDir, `${h.no}.json`);
    if (fs.existsSync(cacheFile)) {
      try {
        const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (c.detail && Date.now() - Date.parse(c.fetchedAt) < DETAIL_TTL_MS) {
          detail = c.detail;
          detailFrom = 'cache';
        }
      } catch {
        /* 缓存坏了就重取 */
      }
    }
    if (!detail && guardedCall) {
      try {
        const res = await guardedCall('patent_request', {publication_no: h.no, refresh: true});
        const d = res?.data ?? res;
        if (d && typeof d === 'object' && d.publication_no) {
          detail = d;
          detailFrom = 'sorftime';
          fs.writeFileSync(
            cacheFile,
            `${JSON.stringify({fetchedAt: new Date().toISOString(), detail}, null, 1)}\n`,
            'utf8',
          );
        } else {
          error = 'patent_request 没返回详情';
        }
      } catch (e) {
        error = `patent_request 失败：${String(e?.message ?? e).slice(0, 100)}`;
      }
    }
    const status = detail ? classifyLegalStatus(detail.legal_status) : null;
    let googleStatus = null;
    if (
      DEPTH.verifyConflicts &&
      detail &&
      status?.bucket === 'expired' &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(detail.estimated_expiry_date ?? '')) &&
      String(detail.estimated_expiry_date) > new Date().toISOString().slice(0, 10)
    ) {
      googleStatus = await googlePatentStatus(h.no, fetchTextWithProxy);
    }
    let claimsText = null;
    let claimsSource = null;
    // 先走 Google Patents（文本干净、快；本机需系统代理，fetchTextWithProxy 会自动读）
    try {
      const cr = await claimsFromGooglePatents(h.no);
      if (cr?.ok) {
        claimsText = cr.text;
        claimsSource = 'Google Patents';
      } else if (!error) {
        error = String(cr?.reason ?? '没拉到权利要求').slice(0, 120);
      }
    } catch (e) {
      if (!error) error = String(e?.message ?? e).slice(0, 120);
    }
    // Google 不可用 → 官方 PDF（文字层或 OCR）
    if (!claimsText && detail?.pdf_url) {
      try {
        const cr = await claimsFromPdf({pdfUrl: detail.pdf_url, outDir: cacheDir, no: h.no});
        if (cr?.ok) {
          claimsText = cr.text;
          claimsSource = `PDF（${cr.source}）`;
        } else if (!error) {
          error = String(cr?.reason ?? 'PDF 里没抽出权利要求').slice(0, 120);
        }
      } catch (e) {
        if (!error) error = String(e?.message ?? e).slice(0, 120);
      }
    }
    const claims = claimsText ? splitClaims(claimsText) : [];
    const independent = claims.filter((c) => !/\b(?:according to|of|in)\s+claim\s+\d+/i.test(c));
    const toCheck = independent.length ? independent : claims;
    const chart = toCheck.map((claim, idx) => {
      const fo = featureOverlap({claim, productFeatures: [cand.title ?? '', cand.market ?? '', brand ?? '']});
      return {
        claimNo: idx + 1,
        overlap: fo.overlap,
        matched: fo.matched,
        missing: fo.missing,
        claimExcerpt: claim.slice(0, 800),
      };
    });
    charts.push({
      ...h,
      detail: detail
        ? {
            legal_raw: detail.legal_status ?? null,
            legal_bucket: status?.bucket ?? null,
            legal_normalized: status?.normalized ?? null,
            estimated_expiry_date: detail.estimated_expiry_date ?? null,
            status_conflict:
              status?.bucket === 'expired' &&
              /^\d{4}-\d{2}-\d{2}$/.test(String(detail.estimated_expiry_date ?? '')) &&
              String(detail.estimated_expiry_date) > new Date().toISOString().slice(0, 10),
            google_status: googleStatus,
            data_updated_at: detail.data_updated_at ?? null,
            pdf_url: detail.pdf_url ?? null,
            detail_source: detailFrom,
          }
        : null,
      claimsSource,
      claimsAvailable: Boolean(claimsText),
      claimsCount: claims.length,
      error,
      chart,
    });
  }
  return charts;
}
