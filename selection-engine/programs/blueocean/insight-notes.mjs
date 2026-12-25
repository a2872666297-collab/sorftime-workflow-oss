// insight-notes.mjs — 蓝海报告纯展示与人工提醒文案（只读：不进筛选、不进排序、不进打分/加减分）
//
// 依据（2026-12-24 用户批准）：离线回放发现 Top3 转化份额、类目 Top3 卖家份额虽有一定参考价值，
// 但与现有广告占比门/品牌份额门重叠度高、样本不足以支撑硬门，用户定调只加「展示 + 人工提醒」。
// 纪律：
//   · 绝不写进 marketRisks / signalRisks / softWarnings（它们会进风险计数、逆势排序或软门排序）。
//   · 缺数据写「缺」，不当 0；品牌份额缺失时不硬算差值、不乱提醒。
//   · 提示阈值是自定提示线（非平台规则、非淘汰线），用户可通过 gapLinePct 参数改。

/** 卖家前三份额比品牌前三份额高出多少个百分点触发人工提醒（自定提示线，默认 5，可传参改） */
export const SELLER_GAP_NOTE_DEFAULT_PCT = 5;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const sharePct = (v) => {
  const n = num(v);
  return n !== null && n >= 0 && n <= 100 ? n : null;
};
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const fmtShare = (v) => {
  const n = sharePct(v);
  return n === null ? '缺' : `${round2(n)}%`;
};
const cleanCell = (v) =>
  String(v ?? '')
    .replace(/\|/g, '/')
    .replace(/\s+/g, ' ')
    .trim() || '缺';

/**
 * 从已反查回的流量词行里，按主力词（与广告占比同一个词）取出 Top3 点击/转化份额。
 * 兼容 adapter 归一化行（shareClickRate + raw）与原始回包行；不改 adapter 结构、不新调接口。
 * @param {Array} terms 流量词行（es.trafficByAsin 里存的数组）
 * @param {string|null} adKeyword 主力词
 * @returns {{keyword:string, clickSharePct:number|null, convSharePct:number|null}|null}
 */
export function extractMainKeywordShare(terms, adKeyword) {
  const kw = typeof adKeyword === 'string' ? adKeyword.trim() : '';
  if (!kw) return null;
  const list = Array.isArray(terms) ? terms : [];
  const hit = list.find(
    (t) =>
      t &&
      String(t.keyword ?? '')
        .trim()
        .toLowerCase() === kw.toLowerCase(),
  );
  return {
    keyword: cleanCell(hit?.keyword ?? kw),
    clickSharePct: hit ? sharePct(hit.shareClickRate ?? hit.raw?.share_click_rate) : null,
    convSharePct: hit
      ? sharePct(hit.shareConversionRate ?? hit.top3ConversionShare ?? hit.raw?.share_conversion_rate)
      : null,
  };
}

/**
 * 自定提示线的唯一解析口径：判定比较与报告说明文案必须共用同一个结果（负数/非有限数回退默认 5）。
 */
export function resolveGapLinePct(gapLinePct) {
  const n = num(gapLinePct);
  return n !== null && n >= 0 ? n : SELLER_GAP_NOTE_DEFAULT_PCT;
}

/**
 * 卖家集中度人工提醒（纯文案判断，绝不进 risks/门槛）。
 * @returns {{diffPct:number, text:string}|null} 未达提示线或缺数据时返回 null
 */
export function sellerGapHint(sellerShare, brandShare, gapLinePct = SELLER_GAP_NOTE_DEFAULT_PCT) {
  const s = sharePct(sellerShare);
  const b = sharePct(brandShare);
  if (s === null || b === null) return null;
  const line = resolveGapLinePct(gapLinePct);
  const diff = s - b;
  if (diff + 1e-9 < line) return null;
  return {
    diffPct: round2(diff),
    text: `可能是一个老板开多个牌子，人工看一眼（卖家前三份额比品牌份额高 ${round2(diff)} 个百分点，自定提示线 ${round2(line)} 个百分点；只提醒，不自动刷掉）`,
  };
}

function sellerRowsOf(markets, gapLinePct) {
  const list = (Array.isArray(markets) ? markets : []).filter(Boolean);
  return list.map((m) => {
    const ms = m.marketSignals ?? {};
    const seller = sharePct(ms.top3SellerShare ?? m.top3SellerShare);
    const brand = sharePct(ms.top3BrandShare ?? m.top3BrandShare);
    return {
      name: cleanCell(m.name),
      sellerText: fmtShare(seller),
      brandText: fmtShare(brand),
      hintText: sellerGapHint(seller, brand, gapLinePct)?.text ?? '—',
    };
  });
}

function keywordShareRowsOf(items) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  return list.map((p) => {
    const info = p.mainKeywordShare ?? null;
    const kw = info?.keyword ?? p.adKeyword ?? null;
    return {
      asin: cleanCell(p.asin),
      keywordText: kw ? cleanCell(kw) : '缺',
      clickText: fmtShare(info?.clickSharePct),
      convText: fmtShare(info?.convSharePct),
    };
  });
}

const sellerNoteText = (gapLinePct) =>
  `只展示与人工提醒：不进入筛选、不进入排序与打分。取已采回的类目报告份额；提醒用自定提示线（卖家前三份额比品牌前三份额高 ≥${round2(resolveGapLinePct(gapLinePct))} 个百分点，非平台规则、非淘汰线），品牌份额缺失时不硬比。`;

const keywordNoteText =
  '只展示数字：不进入筛选、排序或加减分。取入口主力词（与广告占比同一个词）的前 3 名点击份额与订单（转化）份额，接口没采到写「缺」，不当 0。';

/** @param {Array} markets 过闸类目数组 */
export function sellerConcentrationMdLines(markets, {gapLinePct = SELLER_GAP_NOTE_DEFAULT_PCT} = {}) {
  const rows = sellerRowsOf(markets, gapLinePct);
  if (!rows.length) return [];
  const L = [
    '',
    '### 卖家集中度参考（只展示与人工提醒，不筛选、不排序）',
    '',
    `> ${sellerNoteText(gapLinePct)}`,
    '',
    '| 类目 | 前 3 个卖家占了多少 | 前 3 个品牌占了多少 | 提示（只提醒，不自动刷掉） |',
    '| --- | ---: | ---: | --- |',
  ];
  for (const r of rows) L.push(`| ${r.name} | ${r.sellerText} | ${r.brandText} | ${r.hintText} |`);
  L.push('');
  return L;
}

/** @param {Array} items 候选/入选品数组（读 mainKeywordShare 展示字段） */
export function mainKeywordShareMdLines(items) {
  const rows = keywordShareRowsOf(items);
  if (!rows.length) return [];
  const L = [
    '',
    '### 主力词前 3 名份额（只展示数字，不筛选、不排序）',
    '',
    `> ${keywordNoteText}`,
    '',
    '| ASIN | 主力词 | 前 3 名拿走点击 | 前 3 名拿走订单 |',
    '| --- | --- | ---: | ---: |',
  ];
  for (const r of rows) L.push(`| ${r.asin} | ${r.keywordText} | ${r.clickText} | ${r.convText} |`);
  L.push('');
  return L;
}

export function sellerConcentrationTableModel(markets, {gapLinePct = SELLER_GAP_NOTE_DEFAULT_PCT} = {}) {
  const rows = sellerRowsOf(markets, gapLinePct).map((r) => [r.name, r.sellerText, r.brandText, r.hintText]);
  return {
    title: '卖家集中度参考（只展示与人工提醒，不筛选、不排序）',
    headers: ['类目', '前 3 个卖家占了多少', '前 3 个品牌占了多少', '提示（只提醒，不自动刷掉）'],
    rows,
    emptyText: '没有可展示的类目。',
    note: sellerNoteText(gapLinePct),
  };
}

export function mainKeywordShareTableModel(items) {
  const rows = keywordShareRowsOf(items).map((r) => [r.asin, r.keywordText, r.clickText, r.convText]);
  return {
    title: '主力词前 3 名份额（只展示数字，不筛选、不排序）',
    headers: ['ASIN', '主力词', '前 3 名拿走点击', '前 3 名拿走订单'],
    rows,
    emptyText: '没有可展示的单品。',
    note: keywordNoteText,
  };
}
