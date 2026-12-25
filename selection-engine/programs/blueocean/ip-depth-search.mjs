// ip-depth-search.mjs — 深度的"多轮检索"：商品标题短语 + 同一申请人 + 去重合并（纯函数，不发请求）。
//
// 口径（2026-12-22）：
//   · 只用 Sorftime patent_search_from_keyword 的一个真实能力——按词/公司名/人名检索；
//   · 商品标题短语从 p.title 现生成（词面扩展，不冒充人工同义词）；
//   · 申请人用命中里的 applicant 字段再查一轮，结果仍要过 AI 标题相关性；
//   · 排序：标题相邻二元词 → 三元词 → 单词；都去掉品牌词、通用停用词；
//   · 调用次数由 ip-depth.mjs 的 extraQueryCap / pageCap 限住，预算仍由 guardedCall 管。
// 不做：CPC 分类号检索、同族检索（Sorftime 专利检索接口不回这两个可检索字段）。

const STOP = new Set([
  'with',
  'from',
  'for',
  'and',
  'the',
  'that',
  'this',
  'into',
  'onto',
  'your',
  'our',
  'are',
  'you',
  'its',
  'per',
  'pack',
  'pcs',
  'set',
  'sets',
  'kit',
  'kits',
  'new',
  'large',
  'small',
  'extra',
  'heavy',
  'duty',
  'premium',
  'best',
  'sale',
  'home',
  'use',
  'using',
  'style',
  'color',
  'black',
  'white',
  'blue',
  'green',
  'red',
  'pink',
  'gray',
  'grey',
]);

/** 商品标题 → 核心词（小写、长度≥3、去停用词与品牌词，保序去重）。 */
export function titleCoreTokens(title, brand = null) {
  const brandWords = new Set(
    String(brand ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
  const seen = new Set();
  const out = [];
  for (const w of String(title ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w) || brandWords.has(w) || /^\d+$/.test(w)) continue;
    if (seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

/**
 * 商品标题短语 → 扩展关键词（不含 primary 本身；调用方按 cap 截断）。
 * @returns {{keyword:string, kind:'title_phrase'|'ad_keyword'}[]}
 */
export function planTitlePhraseQueries({title, brand = null, primary = '', adKeyword = '', cap = 0}) {
  const n = Math.max(0, Math.trunc(Number(cap) || 0));
  if (!n) return [];
  const toks = titleCoreTokens(title, brand);
  const seen = new Set(
    [
      String(primary ?? '')
        .trim()
        .toLowerCase(),
    ].filter(Boolean),
  );
  const out = [];
  const add = (keyword, kind) => {
    const kw = String(keyword ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const key = kw.toLowerCase();
    if (!kw || key.length < 4 || seen.has(key) || out.length >= n) return;
    seen.add(key);
    out.push({keyword: kw, kind});
  };
  add(adKeyword, 'ad_keyword');
  // 相邻二元词（更像一个可检索的品类短语）
  for (let i = 0; i + 1 < toks.length; i += 1) add(`${toks[i]} ${toks[i + 1]}`, 'title_phrase');
  // 相邻三元词
  for (let i = 0; i + 2 < toks.length; i += 1) add(`${toks[i]} ${toks[i + 1]} ${toks[i + 2]}`, 'title_phrase');
  // 还有名额就补单词
  for (const w of toks) add(w, 'title_phrase');
  return out.slice(0, n);
}

/**
 * 命中里的申请人（只取标题有核心词重合的命中）→ 一轮"同一申请人"检索词。
 * 找不到候选人返回 null；不编申请人。
 */
export function pickApplicantQuery(hits, {title = '', brand = null} = {}) {
  const toks = titleCoreTokens(title, brand);
  if (!toks.length) return null;
  const counts = new Map();
  for (const h of Array.isArray(hits) ? hits : []) {
    const app = String(h?.applicant ?? h?.applicantName ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!app || app.length < 3) continue;
    const t = String(h?.title ?? '').toLowerCase();
    if (!toks.some((w) => t.includes(w))) continue;
    counts.set(app, (counts.get(app) ?? 0) + 1);
  }
  if (!counts.size) return null;
  const [applicant, basedOnHits] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return {keyword: applicant, kind: 'applicant', applicant, basedOnHits};
}

/** 命中的去重键：有公开号用公开号（大写），没有就退回 标题+公开日 —— merge 与 countNewHits 共用。 */
export function hitKey(h) {
  const no = String(h?.publication_no ?? h?.publicationNo ?? '')
    .trim()
    .toUpperCase();
  if (no) return no;
  return `T:${String(h?.title ?? '')}|${String(h?.publication_date ?? h?.publicationDate ?? '')}`;
}

/** 多份命中列表去重合并（键同 hitKey）。保序。 */
export function mergeHitLists(lists = []) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const h of Array.isArray(list) ? list : []) {
      const key = hitKey(h);
      if (!key.trim() || key === 'T:|') continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(h);
    }
  }
  return out;
}

/** 一份新命中里有多少是此前没见过的（扩展检索记账用；键与 mergeHitLists 相同）。 */
export function countNewHits(seen, list = []) {
  let added = 0;
  for (const h of Array.isArray(list) ? list : []) {
    const key = hitKey(h);
    if (!key.trim() || key === 'T:|') continue;
    if (!seen.has(key)) {
      seen.add(key);
      added += 1;
    }
  }
  return added;
}

/** 搜索日志 → 给 FTO 底稿用的可读摘要（没做过的不写已做）。 */
export function summarizeSearchLog(log = []) {
  const rows = Array.isArray(log) ? log.filter((x) => x && typeof x === 'object') : [];
  // 2026-12-22 复评修：失败的调用不能算"查过"。did* 只看无 error 的成功行；
  // 失败行单独统计并保留给报告写"调用失败"，对应角度仍留在 FTO 的"未查/缺口"里。
  const ok = rows.filter((r) => !r.error);
  const kinds = new Set(ok.map((r) => String(r.kind ?? '')));
  const pages = Math.max(1, ...ok.map((r) => Number(r.page) || 1));
  const expanded = rows.filter((r) => ['title_phrase', 'ad_keyword', 'applicant'].includes(String(r.kind)));
  const errors = rows.filter((r) => r.error);
  return {
    attempts: ok.length,
    attemptedTotal: rows.length,
    queries: new Set(
      ok
        .map((r) =>
          String(r.keyword ?? '')
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean),
    ).size,
    pages,
    didTitlePhrase: kinds.has('title_phrase'),
    didAdKeyword: kinds.has('ad_keyword'),
    didApplicant: kinds.has('applicant'),
    didPages: pages > 1,
    expanded: expanded.map((r) => ({
      keyword: r.keyword ?? null,
      kind: r.kind ?? null,
      page: r.page ?? 1,
      hits: r.hits ?? null,
      added: r.newHits ?? null,
      ...(r.error ? {error: String(r.error).slice(0, 120)} : {}),
    })),
    errors: errors.length,
    failed: errors.map((r) => ({
      keyword: r.keyword ?? null,
      kind: r.kind ?? null,
      page: r.page ?? 1,
      error: String(r.error).slice(0, 120),
    })),
  };
}
