// html-report.mjs — 把一轮选品结果（蓝海 blueocean.json 或通用选品 select.json）做成一份单文件 HTML 报告
//
// 用法（仓库根目录）：
//   node selection-engine/programs/html-report.mjs <运行目录>              默认写到 <运行目录>/report.html
//   node selection-engine/programs/html-report.mjs <运行目录> --out=<文件>  指定输出路径
//   node selection-engine/programs/html-report.mjs <blueocean.json 或 select.json 的路径>
//
// 特点：
//   · 不联网、不取数、0 积分：只读已经落盘的结果 JSON；缺的字段照实写“缺”。
//   · 单文件 HTML，样式和图表（内联 SVG）都在文件里，不依赖 CDN，双击就能用浏览器打开。
//   · 先说人话，再给表格和图；只做数据整理和判断参考，不写盈利承诺，不写“不侵权/安全”这类法律结论。
//   · 蓝海与选品主流程跑完会自动调用这里写 report.html；单独运行也可以（见上）。

import {isMainModule} from '../platforms/core/is-main.mjs';
import {closurePlainLines} from './blueocean/closure-report.mjs';
import {
  blueoceanCategorySection,
  blueoceanFunnelItems,
  blueoceanKpis,
  blueoceanPlainLines,
  blueoceanRows,
  blueoceanTables,
  blueoceanTokenLine,
  selectCharts,
  selectCounts,
  selectKpis,
  selectPlainLines,
  selectTables,
  selectTokenLine,
} from './html-report-model-sections.mjs';
import {dirname, join, resolve as resolvePath} from 'node:path';
import {existsSync, readFileSync, statSync, writeFileSync} from 'node:fs';

export const numOrNull = (v) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
export const fmtInt = (v) => {
  const n = numOrNull(v);
  return n === null ? '缺' : Math.round(n).toLocaleString('en-US');
};
export const fmtDec = (v, digits = 1) => {
  const n = numOrNull(v);
  if (n === null) return '缺';
  return n.toLocaleString('en-US', {maximumFractionDigits: digits, minimumFractionDigits: 0});
};
export const fmtPct = (v) => {
  const n = numOrNull(v);
  return n === null ? '缺' : `${fmtDec(n, 2)}%`;
};
export const hasText = (v) => String(v ?? '').trim().length > 0;
export const textOf = (v, fallback = '缺') => {
  if (Array.isArray(v)) return v.filter(hasText).join('；') || fallback;
  if (v === null || v === undefined || v === '') return fallback;
  return String(v);
};
export function escapeHtml(s) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch],
  );
}
export const DECISION_LABEL = Object.freeze({
  passed: '通过',
  rejected: '淘汰',
  manual: '待人工',
  pending: '待核',
  unchecked: '未检查',
  paused: '暂停',
});
export const WORKFLOW_LABEL = Object.freeze({
  ready: '已就绪',
  blocked: '被拦',
  pending: '待核',
});
export function gapTextOf(item) {
  // 已淘汰的候选不该拿旧的 ABCD/缺口当说明；有淘汰原因就先写原因。
  if ((item?.decisionStatus === 'rejected' || item?.queueStatus === 'rejected') && hasText(item?.queueReason))
    return String(item.queueReason);
  const grade = item?.grade ?? null;
  const gaps = Array.isArray(grade?.gaps)
    ? grade.gaps.map((g) => (typeof g === 'string' ? g : g?.text)).filter(hasText)
    : [];
  const conclusions = Array.isArray(grade?.conclusions)
    ? grade.conclusions.map((g) => (typeof g === 'string' ? g : g?.text)).filter(hasText)
    : [];
  // 2026-12-25：grade.reminders（1688 库存 0 等只提醒、不计等级）也要在 HTML 报告里看得到
  const reminders = Array.isArray(grade?.reminders)
    ? grade.reminders.map((g) => (typeof g === 'string' ? g : g?.text)).filter(hasText)
    : [];
  if (gaps.length || conclusions.length || reminders.length) {
    const bits = [];
    if (conclusions.length) bits.push(`已核实：${conclusions.join('；')}`);
    if (gaps.length) bits.push(`还缺：${gaps.join('；')}`);
    if (reminders.length) bits.push(`提醒：${reminders.join('；')}`);
    return bits.join('；');
  }
  if (grade && Number(grade.gapCount) === 0) return '无（证据齐全）';
  const reasons = Array.isArray(item?.qualification?.reasons) ? item.qualification.reasons.filter(hasText) : [];
  if (reasons.length) return reasons.join('；');
  return grade ? '未记录' : '缺';
}
export function gradeLabelOf(item) {
  // 淘汰后的品不再属于候选等级；即使旧数据还留着 grade，也不能在报告里写成 C 级候选。
  if (item?.decisionStatus === 'rejected' || item?.queueStatus === 'rejected') return '已淘汰';
  const g = item?.grade;
  if (g?.label) return String(g.label);
  if (g?.letter) return `${g.letter} 级`;
  if (item?.qualification?.grade) return `${item.qualification.grade} 级`;
  return '缺';
}
export function decisionTextOf(item) {
  const raw = item?.decisionStatus ?? item?.workflowStatus ?? null;
  if (!hasText(raw)) {
    if (item?.qualification?.qualified === true) return '合格';
    return '缺';
  }
  return DECISION_LABEL[raw] ?? WORKFLOW_LABEL[raw] ?? String(raw);
}
export function tokenLineFrom(value) {
  return hasText(value) ? String(value) : null;
}

const MODEL_DEPS = {
  numOrNull,
  fmtInt,
  fmtDec,
  fmtPct,
  hasText,
  textOf,
  gradeLabelOf,
  gapTextOf,
  decisionTextOf,
  tokenLineFrom,
};
/** 蓝海一轮结果 → 报告模型（纯函数；字段缺就写缺，不补 0） */
export function buildBlueoceanModel(json) {
  const j = json ?? {};
  const hasDirs = Array.isArray(j.directions);
  const hasPassed = Array.isArray(j.passedMarkets);
  const hasPicks = Array.isArray(j.picks);
  const hasCandidates = Array.isArray(j.candidates);
  const dirs = hasDirs ? j.directions : [];
  const passed = hasPassed ? j.passedMarkets : [];
  const picks = hasPicks ? j.picks : [];
  const candidates = hasCandidates ? j.candidates : [];
  const funnel = j.funnel && typeof j.funnel === 'object' ? j.funnel : {};
  const calls = numOrNull(j.calls);
  const credits = numOrNull(j.credits);

  const funnelItems = blueoceanFunnelItems(funnel, MODEL_DEPS);
  const state = {hasDirs, dirs, hasPassed, passed, hasPicks, picks, calls, credits};
  const plain = blueoceanPlainLines(j, state, MODEL_DEPS);
  const kpis = blueoceanKpis({...state, funnelItems, funnel}, MODEL_DEPS);
  const {pickRows, others, otherRows} = blueoceanRows(picks, candidates, MODEL_DEPS);
  const {catRows, categoryChart} = blueoceanCategorySection(passed, MODEL_DEPS);
  const tokenLine = blueoceanTokenLine(j, MODEL_DEPS);
  const tables = blueoceanTables(j, {hasPicks, pickRows, picks, hasCandidates, others, otherRows, catRows, passed});

  plain.push(...closurePlainLines(j));
  return {
    kind: 'blueocean',
    title: '蓝海选品报告',
    subtitle: `方向词 ${hasDirs ? dirs.length : '缺'} 个 → 过闸类目 ${hasPassed ? passed.length : '缺'} 个 → 合格候选 ${hasPicks ? picks.length : '缺'} 个`,
    generatedAt: textOf(j.generatedAt, '未记录'),
    sourceLabel: j.resumedFrom
      ? '数据来自 Sorftime 接口（接续上一轮已落盘数据 + 本轮补查）；本页由程序根据 blueocean.json 自动生成'
      : '数据来自 Sorftime 接口（本轮真实取数）；本页由程序根据 blueocean.json 自动生成',
    plain,
    kpis,
    funnel: funnelItems.length
      ? {title: '这一轮的漏斗：每一步还剩多少（件）', items: funnelItems, valueLabel: '件'}
      : null,
    charts: categoryChart ? [categoryChart] : [],
    tables,
    costRows: [
      ['接口调用', calls === null ? '缺' : `${fmtInt(calls)} 次`],
      ['积分（程序记账估算）', credits === null ? '缺' : fmtInt(credits)],
      ['AI token', tokenLineFrom(tokenLine) ?? '缺'],
    ],
    footnotes: [
      '这份报告只是把这一轮的数据整理清楚，帮你做判断参考：不保证选出来的品能赚钱，也不保证下一轮还能选出来。',
      '专利相关结果是检索与初筛线索，不是法律意见；采购、开模前请按需做正式 FTO / 咨询律师。',
    ],
  };
}

/** 通用选品一轮结果 → 报告模型（纯函数） */
export function buildSelectModel(json) {
  const j = json ?? {};
  const meta = j.meta ?? {};
  const hasPicklist = Array.isArray(j.picklist);
  const hasCandidates = Array.isArray(j.candidates);
  const hasMarkets = Array.isArray(j.markets);
  const picklist = hasPicklist ? j.picklist : [];
  const candidates = hasCandidates ? j.candidates : [];
  const markets = hasMarkets ? j.markets : [];
  const rowsSrc = picklist.length ? picklist : candidates;
  const rowsKnown = hasPicklist || hasCandidates;
  const order = {可做: 0, 待核: 1, 不做: 2};
  const sorted = rowsSrc.slice().sort((a, b) => {
    const va = order[a?.verdict] ?? 9;
    const vb = order[b?.verdict] ?? 9;
    if (va !== vb) return va - vb;
    return (numOrNull(b?.salesMonthly) ?? -1) - (numOrNull(a?.salesMonthly) ?? -1);
  });
  const {counts, countsFromRows, doable, pending, reject} = selectCounts(j, rowsSrc, rowsKnown, MODEL_DEPS);
  const calls = numOrNull(meta.callsUsed);
  const creditBefore = numOrNull(meta.creditBefore);
  const creditAfter = numOrNull(meta.creditAfter);
  const creditsDelta = creditBefore !== null && creditAfter !== null ? Math.max(0, creditBefore - creditAfter) : null;
  const currency = hasText(meta.currency) ? String(meta.currency) : null;
  const title = hasText(meta.title) ? String(meta.title) : '选品结果';
  const day = hasText(meta.day) ? String(meta.day) : null;
  const creditSkipReason = hasText(meta.creditSkipReason) ? String(meta.creditSkipReason) : null;
  const tokenLine = selectTokenLine(j, MODEL_DEPS);
  const state = {
    hasMarkets,
    markets,
    rowsKnown,
    sorted,
    counts,
    countsFromRows,
    doable,
    pending,
    reject,
    calls,
    creditsDelta,
    creditSkipReason,
  };
  const plain = selectPlainLines(state, MODEL_DEPS);
  const kpis = selectKpis(state, MODEL_DEPS);
  const tables = selectTables(sorted, {rowsKnown, hasMarkets, markets, currency}, MODEL_DEPS);
  const {verdictChart, charts} = selectCharts(sorted, state, MODEL_DEPS);

  return {
    kind: 'select',
    title,
    subtitle: [
      day ? `日期 ${day}` : null,
      hasText(meta.platform) ? `平台 ${meta.platform}` : null,
      hasText(meta.site) ? `站点 ${meta.site}` : null,
    ]
      .filter(Boolean)
      .join(' · '),
    generatedAt: textOf(meta.generatedAt ?? meta.day, '未记录'),
    sourceLabel: '数据来自 Sorftime 接口（本轮真实取数）；本页由程序根据 select.json 自动生成',
    plain,
    kpis,
    funnel: verdictChart.length ? {title: '判定分布（个）', items: verdictChart, valueLabel: '个'} : null,
    charts,
    tables,
    costRows: [
      ['接口调用', calls === null ? '缺' : `${fmtInt(calls)} 次`],
      ['积分（余额差）', creditsDelta === null ? '缺（以余额差为准）' : fmtInt(creditsDelta)],
      ['AI token', tokenLine],
    ],
    footnotes: [
      '这份报告只是把这一轮的数据整理清楚，帮你做判断参考：不保证选出来的品能赚钱，也不保证下一轮还能选出来。',
      '专利相关结果是检索与初筛线索，不是法律意见；采购、开模前请按需做正式 FTO / 咨询律师。',
    ],
  };
}

export const PALETTE = ['#2563eb', '#0ea5e9', '#14b8a6', '#f59e0b', '#8b5cf6', '#ec4899'];
/** 横向条形图（内联 SVG，不依赖任何外部资源） */
export function renderBarChart({title = '', items = [], valueLabel = ''} = {}) {
  const rows = (Array.isArray(items) ? items : []).filter((x) => numOrNull(x?.value) !== null);
  if (!rows.length) return '';
  const max = Math.max(...rows.map((x) => Number(x.value)), 1);
  const W = 820;
  const labelW = 220;
  const valueW = 90;
  const barW = W - labelW - valueW - 16;
  const rowH = 30;
  const top = 8;
  const H = top + rows.length * rowH + 4;
  const parts = [];
  parts.push(
    `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(title || '条形图')}" xmlns="http://www.w3.org/2000/svg">`,
  );
  rows.forEach((item, i) => {
    const y = top + i * rowH;
    const value = Number(item.value);
    const width = Math.max(2, Math.round((value / max) * barW));
    const color = PALETTE[i % PALETTE.length];
    const label = String(item.label ?? '');
    const shown = label.length > 24 ? `${label.slice(0, 23)}…` : label;
    parts.push(`<text x="${labelW - 8}" y="${y + 19}" text-anchor="end" class="bar-label">${escapeHtml(shown)}</text>`);
    parts.push(
      `<rect x="${labelW}" y="${y + 5}" width="${width}" height="18" rx="4" fill="${color}" opacity="0.9"></rect>`,
    );
    parts.push(
      `<text x="${labelW + width + 6}" y="${y + 19}" class="bar-value">${escapeHtml(fmtInt(value))}${valueLabel ? escapeHtml(valueLabel) : ''}</text>`,
    );
  });
  parts.push('</svg>');
  return `<figure class="chart-box"><figcaption>${escapeHtml(title)}</figcaption>${parts.join('')}</figure>`;
}
/** 单元格渲染：普通字符串照旧纯文本；{text, href} 且为 http(s) 链接时输出可点击 <a>（防 javascript: 等注入） */
export function renderCellHtml(cell) {
  if (cell && typeof cell === 'object' && !Array.isArray(cell)) {
    const href = String(cell.href ?? '').trim();
    const text = escapeHtml(cell.text ?? cell.href ?? '');
    if (/^https?:\/\//i.test(href))
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    return text;
  }
  return escapeHtml(cell);
}
/** 报告模型 → 完整单文件 HTML（纯函数） */
export function renderHtml(model) {
  const m = model ?? {};
  const esc = escapeHtml;
  const sections = [];
  sections.push(`<header class="hero">
  <div class="eyebrow">Sorftime 全自动化工作流 · 自动生成</div>
  <h1>${esc(m.title ?? '报告')}</h1>
  ${hasText(m.subtitle) ? `<p class="subtitle">${esc(m.subtitle)}</p>` : ''}
  <p class="meta">生成 / 跑批时间：${esc(m.generatedAt ?? '未记录')} ｜ ${esc(m.sourceLabel ?? '')}</p>
</header>`);

  if (Array.isArray(m.plain) && m.plain.length) {
    sections.push(`<section class="card lead">
  <h2>先说人话</h2>
  <ul class="plain-list">
    ${m.plain.map((line) => `<li>${esc(line)}</li>`).join('\n    ')}
  </ul>
</section>`);
  }

  if (Array.isArray(m.kpis) && m.kpis.length) {
    sections.push(`<section>
  <h2>这一轮的数</h2>
  <div class="kpis">
    ${m.kpis
      .map(
        (k) =>
          `<div class="kpi"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${esc(k.value)}</div><div class="kpi-hint">${esc(k.hint ?? '')}</div></div>`,
      )
      .join('\n    ')}
  </div>
</section>`);
  }

  if (m.funnel) {
    sections.push(`<section class="card">
  <h2>漏斗：从上到下看每一步</h2>
  ${renderBarChart(m.funnel)}
</section>`);
  }

  for (const chart of Array.isArray(m.charts) ? m.charts : []) {
    sections.push(`<section class="card">
  <h2>${esc(chart.title)}</h2>
  ${renderBarChart(chart)}
</section>`);
  }

  for (const table of Array.isArray(m.tables) ? m.tables : []) {
    const rows = Array.isArray(table.rows) ? table.rows : [];
    const body = rows.length
      ? `<div class="table-wrap"><table>
    <thead><tr>${(table.headers ?? []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>
      ${rows.map((r) => `<tr>${r.map((cell) => `<td>${renderCellHtml(cell)}</td>`).join('')}</tr>`).join('\n      ')}
    </tbody>
  </table></div>`
      : `<p class="empty">${esc(table.emptyText ?? '没有数据。')}</p>`;
    sections.push(`<section class="card">
  <h2>${esc(table.title)}</h2>
  ${body}
  ${hasText(table.note) ? `<p class="table-note">${esc(table.note)}</p>` : ''}
</section>`);
  }

  if (Array.isArray(m.costRows) && m.costRows.length) {
    sections.push(`<section class="card">
  <h2>花了多少</h2>
  <div class="table-wrap"><table class="cost-table">
    <thead><tr><th>项目</th><th>数值</th></tr></thead>
    <tbody>
      ${m.costRows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('\n      ')}
    </tbody>
  </table></div>
</section>`);
  }

  sections.push(`<footer class="foot">
  ${(Array.isArray(m.footnotes) ? m.footnotes : []).map((line) => `<p>${esc(line)}</p>`).join('\n  ')}
</footer>`);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(m.title ?? '报告')}</title>
<style>
  :root { color-scheme: light; --ink: #0f172a; --muted: #64748b; --line: #e2e8f0; --bg: #f8fafc; --card: #ffffff; --brand: #2563eb; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font-family: "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.65; }
  .page { max-width: 1040px; margin: 0 auto; padding: 28px 18px 56px; }
  .hero { background: linear-gradient(135deg, #0f172a, #1d4ed8); color: #fff; border-radius: 16px; padding: 26px 28px; margin-bottom: 18px; }
  .eyebrow { font-size: 12px; letter-spacing: 0.08em; opacity: 0.75; margin-bottom: 8px; }
  .hero h1 { margin: 0 0 8px; font-size: 28px; line-height: 1.25; }
  .subtitle { margin: 0 0 6px; font-size: 15px; opacity: 0.95; }
  .meta { margin: 0; font-size: 12px; opacity: 0.75; }
  section { margin-bottom: 18px; }
  h2 { font-size: 19px; margin: 0 0 12px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 20px 22px; box-shadow: 0 1px 2px rgba(15,23,42,.04); }
  .lead { border-left: 5px solid var(--brand); }
  .plain-list { margin: 0; padding-left: 20px; }
  .plain-list li { margin: 6px 0; font-size: 15px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; }
  .kpi { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
  .kpi-label { color: var(--muted); font-size: 12px; }
  .kpi-value { font-size: 26px; font-weight: 700; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
  .kpi-hint { color: var(--muted); font-size: 11px; }
  .chart-box { margin: 0; }
  .chart-box figcaption { font-size: 13px; color: var(--muted); margin-bottom: 6px; }
  svg.chart { width: 100%; height: auto; display: block; }
  svg.chart text { font-family: inherit; }
  .bar-label { font-size: 12px; fill: #334155; }
  .bar-value { font-size: 12px; fill: #0f172a; font-weight: 600; }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; white-space: nowrap; }
  tbody tr:hover { background: #f8fafc; }
  .cost-table { max-width: 620px; }
  .empty { color: var(--muted); margin: 0; }
  .table-note { color: var(--muted); font-size: 12px; margin: 10px 0 0; }
  .foot { color: var(--muted); font-size: 12px; padding: 6px 4px 0; }
  .foot p { margin: 4px 0; }
  @media (max-width: 640px) { .hero { padding: 20px 18px; } .hero h1 { font-size: 22px; } .card { padding: 16px; } }
</style>
</head>
<body>
<main class="page">
${sections.join('\n')}
</main>
</body>
</html>
`;
}

/** 读一轮结果 JSON，写 report.html（或 --out 指定的路径） */
export function writeHtmlReport(target, {out = null} = {}) {
  const resolved = resolvePath(String(target ?? ''));
  if (!existsSync(resolved)) throw new Error(`找不到这个路径：${resolved}`);
  let file;
  let dir;
  const st = statSync(resolved);
  if (st.isFile()) {
    file = resolved;
    dir = dirname(resolved);
  } else {
    dir = resolved;
    const b = join(resolved, 'blueocean.json');
    const s = join(resolved, 'select.json');
    if (existsSync(b)) file = b;
    else if (existsSync(s)) file = s;
    else throw new Error(`这个目录里没有 blueocean.json 或 select.json，生成不了网页版报告：${resolved}`);
  }
  let json;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`这个结果文件读不了（不是合法 JSON）：${file}（${String(e?.message ?? e).slice(0, 100)}）`, {
      cause: e,
    });
  }
  const base = file.replace(/\\/g, '/').split('/').pop();
  let model;
  if (base === 'blueocean.json') model = buildBlueoceanModel(json);
  else if (base === 'select.json') model = buildSelectModel(json);
  else if (json && Array.isArray(json.passedMarkets) && Array.isArray(json.picks) && !json.picklist)
    model = buildBlueoceanModel(json);
  else if (json && (Array.isArray(json.picklist) || json.summary || Array.isArray(json.markets)))
    model = buildSelectModel(json);
  else throw new Error(`这个文件看起来不是蓝海或选品结果（需要 blueocean.json 或 select.json）：${file}`);
  const html = renderHtml(model);
  const outPath = out ? resolvePath(String(out)) : join(dir, 'report.html');
  writeFileSync(outPath, html, 'utf8');
  return {path: outPath, kind: model.kind, title: model.title};
}
export const HTML_REPORT_USAGE = `把一轮选品结果做成单文件网页报告（不联网、不取数、0 积分）

用法（仓库根目录）：
  node selection-engine/programs/html-report.mjs <运行目录>              默认写到 <运行目录>/report.html
  node selection-engine/programs/html-report.mjs <运行目录> --out=<文件>  指定输出路径
  node selection-engine/programs/html-report.mjs <blueocean.json 或 select.json 的路径>
  node selection-engine/programs/html-report.mjs --help

说明：蓝海（blueocean）和通用选品（select）跑完会自动写 report.html；这个命令用来对已有结果补生成。`;
export function parseReportArgs(argv = []) {
  const out = {dir: null, outFile: null, help: false, unknown: []};
  for (const raw of argv) {
    const a = String(raw);
    if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--out=')) out.outFile = a.slice('--out='.length);
    else if (a.startsWith('--')) out.unknown.push(a);
    else if (!out.dir) out.dir = a;
    else out.unknown.push(a);
  }
  return out;
}
export async function main(argv = process.argv.slice(2)) {
  const args = parseReportArgs(argv);
  if (args.help) {
    console.log(HTML_REPORT_USAGE);
    return null;
  }
  if (args.unknown.length) {
    throw new Error(`html-report 不认识这些参数：${args.unknown.join(' ')}（--help 看用法）。什么都没做。`);
  }
  if (!args.dir)
    throw new Error(
      '要给一个运行目录或结果 JSON 的路径：node selection-engine/programs/html-report.mjs <运行目录>（--help 看用法）',
    );
  const r = writeHtmlReport(args.dir, {out: args.outFile});
  console.log(`已生成网页版报告：${r.path}`);
  console.log('用浏览器双击打开就能看；这份报告只是数据整理和参考，不保证盈利。');
  return r;
}
export const LABEL = 'html-report';

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}
