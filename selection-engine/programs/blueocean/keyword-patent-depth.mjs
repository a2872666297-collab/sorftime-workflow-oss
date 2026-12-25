// keyword-patent-depth.mjs — 关键词专利的"多轮检索"（2026-12-22 从 run-keyword-patent.mjs 拆出）
//
// 只在 deep / max 档位跑（depth.expandQueries + extraQueryCap>0）：
//   · 主词、标题短语、申请人都按同一翻页规则：上一页满 30 条才翻下一页（pageCap 限住）、
//     接口忽略页码/没新号就停；
//   · extraQueryCap 是"主词第 1 页之外"的全部调用次数上限（翻页也占名额）；
//   · 每次调用照旧走 guardedCall（逐次记账 + 本轮 credit-budget 到线停）；
//   · 每轮都写 searchLog，FTO 底稿据此如实写检索范围（失败行标 error，不算查过）。
import {planTitlePhraseQueries, pickApplicantQuery, mergeHitLists, hitKey} from './ip-depth-search.mjs';

export async function expandKeywordSearch({p, depth, wordUsed, list, searchLog, runSearch, noteSeen, isBudgetStop}) {
  const extraLists = [];
  const extraCap = Math.max(0, Math.trunc(Number(depth?.extraQueryCap) || 0));
  if (!Array.isArray(list) || !list.length || !depth?.expandQueries || extraCap <= 0) {
    return {list, changed: false};
  }
  let left = extraCap;
  let lastLen = list.length;
  const pageCap = Math.max(1, Math.trunc(Number(depth.pageCap) || 1));
  for (let pg = 2; pg <= pageCap && left > 0 && lastLen >= 30; pg += 1) {
    try {
      const rr = await runSearch(wordUsed, {page: pg, kind: 'page'});
      const arr = Array.isArray(rr.l) ? rr.l : [];
      const added = noteSeen(arr);
      searchLog.push({kind: 'page', keyword: wordUsed, page: pg, hits: rr.hits, newHits: added});
      left -= 1;
      lastLen = arr.length;
      if (arr.length) extraLists.push(arr);
      if (added === 0) break;
    } catch (e) {
      if (isBudgetStop(e)) throw e;
      searchLog.push({kind: 'page', keyword: wordUsed, page: pg, error: String(e?.message ?? e).slice(0, 120)});
      left -= 1;
      break;
    }
  }

  // 通用：一个扩展词也按页取（上一页满 30 且带回新号才继续），并且不越过 minReserve 留给后面角度的名额。
  async function runPagedExtension(keyword, kind, minReserve) {
    for (let pg = 1; pg <= pageCap && left > minReserve; pg += 1) {
      let rr;
      try {
        rr = await runSearch(keyword, {page: pg, kind});
      } catch (e) {
        if (isBudgetStop(e)) throw e;
        left -= 1;
        searchLog.push({kind, keyword, page: pg, error: String(e?.message ?? e).slice(0, 120)});
        return;
      }
      const arr = Array.isArray(rr.l) ? rr.l : [];
      const added = noteSeen(arr);
      searchLog.push({kind, keyword, page: pg, hits: rr.hits, newHits: added});
      left -= 1;
      if (arr.length) extraLists.push(arr);
      if (arr.length < 30 || added === 0) return;
    }
  }

  // 同一申请人先留一个名额（只有申请人扩展档位才留）
  const applicantReserve = depth.applicantExpand ? 1 : 0;
  const phraseCap = Math.max(0, left - applicantReserve);
  if (phraseCap > 0) {
    const plan = planTitlePhraseQueries({
      title: String(p.title ?? ''),
      brand: p.brand ?? null,
      primary: wordUsed,
      adKeyword: String(p.adKeyword ?? ''),
      cap: phraseCap,
    });
    for (const q of plan) {
      if (left <= applicantReserve) break;
      await runPagedExtension(q.keyword, q.kind, applicantReserve);
    }
  }
  if (depth.applicantExpand && left > 0) {
    const soFar = mergeHitLists([list, ...extraLists]);
    const aq = pickApplicantQuery(soFar, {title: String(p.title ?? ''), brand: p.brand ?? null});
    if (aq) await runPagedExtension(aq.keyword, 'applicant', 0);
  }

  if (!extraLists.length) return {list, changed: false};
  const beforeKeys = new Set(list.map((h) => hitKey(h)));
  const merged = mergeHitLists([list, ...extraLists]);
  // 用"有没有出现新 key"判定，不能看 merged.length > list.length（首页本身可能带重复公开号）。
  const changed = merged.some((h) => !beforeKeys.has(hitKey(h)));
  return changed ? {list: merged, changed: true} : {list, changed: false};
}
