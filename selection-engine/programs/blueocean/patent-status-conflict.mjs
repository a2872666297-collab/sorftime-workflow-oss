// patent-status-conflict.mjs — 法律状态与预估到期日矛盾时的免费复核（2026-12-22，deep/max 档用）
//
// 为什么：patent_request 回的 legal_status 说"已过期"，但 estimated_expiry_date 还在未来——
// 这两个字段互相矛盾，不能自己挑一个信。deep/max 时去公开专利页再读一次状态，
// 只看得到什么就写什么；拿不到就写"核对失败，仍按待核"。
// 不是法律意见，也不改判定（仍由律师/官方记录核）。
import {fetchTextWithProxy} from '../../platforms/core/proxy.mjs';

/** 从 lookedUp 里挑出"状态=expired 但预估到期日在 today 之后"的命中（纯函数）。 */
export function conflictCandidates(lookedUp, today = new Date().toISOString().slice(0, 10)) {
  return (Array.isArray(lookedUp) ? lookedUp : [])
    .filter((x) => x && x.status === 'expired')
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x.expiryDate ?? '')))
    .filter((x) => String(x.expiryDate) > String(today))
    .map((x) => ({
      no: x.no ?? x.publicationNo ?? null,
      title: String(x.title ?? '').slice(0, 120),
      expiryDate: x.expiryDate,
      legalRaw: x.legalRaw ?? null,
    }))
    .filter((x) => x.no);
}

/** Google Patents 页上的 "Legal status" 结论行 → 状态文本；没有就 null。 */
export function parseGoogleLegalStatus(html) {
  const text = String(html ?? '');
  const m = text.match(
    /legal conclusion\.\)\s*([A-Za-z][A-Za-z -]{2,40}?)\s*(?:Application number|Inventor|Current Assignee)/,
  );
  return m ? m[1].trim() : null;
}

/**
 * 逐件复核。fetchText 可注入（测试用）；不注入就走 fetchTextWithProxy。
 * @returns {Promise<{no:string,title:string,expiryDate:string,sorftimeStatus:'expired',
 *   crossCheck:{ok:boolean,status?:string,error?:string}, needsReview:boolean}[]>}
 */
export async function checkStatusConflicts(
  lookedUp,
  {today = new Date().toISOString().slice(0, 10), fetchText = null, log = () => {}} = {},
) {
  const candidates = conflictCandidates(lookedUp, today);
  if (!candidates.length) return [];
  const fetcher =
    fetchText ??
    (async (url) => {
      const res = await fetchTextWithProxy(url, {timeoutMs: 15000});
      if (res && res.ok === false) throw new Error(`HTTP ${res.status}`);
      return res.text();
    });
  const out = [];
  for (const c of candidates) {
    let crossCheck;
    try {
      const html = await fetcher(`https://patents.google.com/patent/${encodeURIComponent(c.no)}/en`);
      const status = parseGoogleLegalStatus(html);
      crossCheck = status ? {ok: true, status} : {ok: false, error: '没解析到状态字段'};
    } catch (e) {
      crossCheck = {ok: false, error: String(e?.message ?? e).slice(0, 120)};
    }
    out.push({
      ...c,
      sorftimeStatus: 'expired',
      needsReview: true,
      crossCheck,
    });
    log(
      `   专利状态矛盾 ${c.no}：你说已过期，但预估到期日 ${c.expiryDate} 还在未来` +
        (crossCheck.ok ? `；公开页写「${crossCheck.status}」，仍需律师核` : `；公开页复核失败（${crossCheck.error}）`),
    );
  }
  return out;
}
