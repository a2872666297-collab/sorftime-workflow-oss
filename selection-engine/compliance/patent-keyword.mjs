// compliance/patent-keyword.mjs — 官方 MCP 关键词专利检索（2026-12-01 平台修复后接入）
//
// 这条路的接口状态：`patent_search_from_keyword` 修复前一直回 "No data available."，
// 2026-12-01 平台修复后能返回真专利（标题 / 公开号 / 申请人 / 申请日 / 公开日 / 图片）。
//
// 用途：免费 Google Patents 初筛（compliance/patent-screen.mjs）给出「疑似命中」之后，
// 用官方源核对一次，把申请人、公开号、日期写进报告——免费源打不准的词，官方标题匹配更直接。
//
// ⚠️ 计费：patent_search_from_keyword 60 额度/次（见 ip-check.mjs 的 PATENT_TOOL_CREDITS），
//    所以调用方必须限次数（默认 0 = 不查），不能按候选数无脑循环。
// ⚠️ 口径：关键词检索只覆盖标题/摘要命中，换个叫法就打不到；**0 命中不等于没有专利**。
import {guardedCall} from '../platforms/core/budget.mjs';
import {provenance} from '../platforms/core/schema.mjs';

export const OFFICIAL_PATENT_TOOL = 'patent_search_from_keyword';
export const OFFICIAL_PATENT_CREDITS = 60;

/** 官方关键词检索回包 → 统一结构（只留判断要用的字段，最多留 3 条） */
export function fromPatentKeywordSearch(raw, {keyword = '', keep = 3} = {}) {
  const rows = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const items = rows
    .map((r) => ({
      title: r?.title ?? null,
      publicationNo: r?.publication_no ?? null,
      applicant: r?.applicant ?? null,
      applicationDate: r?.application_date ?? null,
      publicationDate: r?.publication_date ?? null,
      photo: r?.photo ?? null,
    }))
    .filter((x) => x.publicationNo || x.title);
  // 0 命中单独标 ok:false：跟"查到了 0 条"分开写，读者才不会把空结果当"没问题"
  if (!items.length) {
    const rawNote = typeof raw === 'string' ? raw.slice(0, 80) : null;
    return {
      ok: false,
      source: `mcp:${OFFICIAL_PATENT_TOOL}`,
      keyword: String(keyword ?? ''),
      total: 0,
      items: [],
      note: `官方源这次没有命中${rawNote ? `（平台原文：${rawNote}）` : ''}：只说明这个词没查到，不等于没有专利`,
      provenance: provenance(OFFICIAL_PATENT_TOOL, {keyword: String(keyword ?? '')}),
    };
  }
  return {
    ok: true,
    source: `mcp:${OFFICIAL_PATENT_TOOL}`,
    keyword: String(keyword ?? ''),
    total: items.length,
    items: items.slice(0, Math.max(0, keep)),
    note: null,
    provenance: provenance(OFFICIAL_PATENT_TOOL, {keyword: String(keyword ?? '')}),
  };
}

/**
 * 按关键词查官方专利库。
 * 不抛异常：查不成也返回 {ok:false, note}，让调用方照常写报告。
 */
export async function searchPatentsByKeyword(keyword, {pageIndex = 1, keep = 3} = {}) {
  const kw = String(keyword ?? '').trim();
  if (!kw) {
    return {
      ok: false,
      source: `mcp:${OFFICIAL_PATENT_TOOL}`,
      keyword: '',
      total: null,
      items: [],
      note: '没有关键词，不查',
    };
  }
  try {
    const raw = await guardedCall(OFFICIAL_PATENT_TOOL, {keyword: kw, page_index: pageIndex});
    return fromPatentKeywordSearch(raw, {keyword: kw, keep});
  } catch (err) {
    return {
      ok: false,
      source: `mcp:${OFFICIAL_PATENT_TOOL}`,
      keyword: kw,
      total: null,
      items: [],
      note: `没查成：${String(err?.message ?? err).slice(0, 120)}`,
    };
  }
}
