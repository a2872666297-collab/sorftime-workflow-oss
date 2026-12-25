// report-common.mjs — 选品报告公共格式化、生命周期字段与口径行
import {isMissing} from './rules.mjs';

export const cell = (v, text = '缺') => (isMissing(v) ? text : String(v));

/** 判据的中文名（报告里"本平台缺哪些判据"用）；新增 cap 要同步加在这里 */
export const CAP_LABELS = Object.freeze({
  opportunityBoard: '机会榜（隐赚指数）',
  bestSellers: '畅销榜',
  keywords: '关键词量',
  keywordCpc: '关键词 CPC/转化率（算每单广告费）',
  adData: '广告费占比',
  fulfillmentShare: '平台履约费占比',
  productFacts: '单品事实（重量/尺寸：算到岸成本用）',
  chinaSeller: '中国卖家占比',
  ownedShare: '品牌集中度',
  launchDate: '上架日期',
  seasonFlag: '旺季标记',
  subCategoryRank: '细分类目名次',
  supplyQuote: '1688 货源报价',
  patent: '专利初筛',
  signals: '对手侧信号',
  salesHistory: '日销历史',
  categoryTrend: '类目走势',
  reviews: '差评主题/评论原文',
  variations: '变体族',
  patentImage: '外观专利图搜',
  sellerProfile: '卖家画像',
});

/** caps → 缺失判据的中文清单（true/未声明都算有；只有明确 false 才算缺） */
export function missingCaps(caps) {
  if (!caps || typeof caps !== 'object') return [];
  return Object.entries(caps)
    .filter(([, v]) => v === false)
    .map(([k]) => CAP_LABELS[k] ?? k);
}
export const list = (xs) => (xs?.length ? xs.join('；') : '无');

export function table(head, rows) {
  const line = (xs) => `| ${xs.join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

// ---- 生命周期字段（2026-11-30）：分层 / 动作 / 阶段 / 退出线 / 资金占用 / 结论有效期 ----
// 全部是"别的程序写进来的值"，这里只负责排版。缺项统一"待核"。
export const PENDING = '待核';
export const LAYER_LABELS = {core: '核心层', secondary: '次要层', test: '测试层'};
// 分组顺序固定：核心 → 次要 → 测试 → 没写 layer 的单独一组
export const LAYER_GROUPS = [
  ['core', '核心层'],
  ['secondary', '次要层'],
  ['test', '测试层'],
  ['pending', PENDING],
];
export const ACTION_LABELS = {new: '上新', scale: '加注', hold: '持有', cut: '砍掉', watch: '观察'};
export const STAGE_LABELS = {candidate: '候选', trial: '试销', scale: '加注', watch: '观察', exit: '清退'};

export const textOf = (v) =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
/** 只认数字（0 是有效值，不能当缺失）；空串 / 布尔 / 非数字一律当没写 */
export const numOf = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim()) return Number.isFinite(Number(v)) ? Number(v) : null;
  return null;
};
/** 短别名：精品评审等段落里大量判数值 */
export const num = numOf;
/** 压成一行并转义竖线：标题 / 理由会把 Markdown 表撑破 */
export const oneLine = (s) => String(s).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
export const truncate = (s, n = 30) => {
  const t = oneLine(s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 字段可能写在候选行本身，也可能写在它底下的原始商品行（row.row）上：两处都认 */
export function fieldOf(c, key) {
  if (!c || typeof c !== 'object') return null;
  if (c[key] !== undefined && c[key] !== null) return c[key];
  const inner = c.row;
  if (inner && typeof inner === 'object' && inner[key] !== undefined && inner[key] !== null) return inner[key];
  return null;
}

/**
 * 候选行可能来自 report.finalists / report.candidates / report.picklist / report.portfolio
 * （不同入口把字段写在不同数组）。按 id 合并成一张表：字段取第一个写了的；不重排、不补值、不算数。
 */
export function candidateRows(report) {
  const rows = [];
  const byId = new Map();
  for (const rowList of [report.finalists, report.candidates, report.picklist, report.portfolio]) {
    if (!Array.isArray(rowList)) continue;
    for (const x of rowList) {
      if (!x || typeof x !== 'object') continue;
      const id = textOf(x.id) ?? textOf(x.asin);
      if (!id) continue;
      if (!byId.has(id)) {
        const row = {...x};
        byId.set(id, row);
        rows.push(row);
        continue;
      }
      const row = byId.get(id);
      for (const [k, v] of Object.entries(x)) {
        if ((row[k] === undefined || row[k] === null) && v !== undefined && v !== null) row[k] = v;
      }
    }
  }
  return rows;
}

export const idOf = (c) => textOf(fieldOf(c, 'id')) ?? textOf(fieldOf(c, 'asin')) ?? PENDING;
export const layerKeyOf = (c) => {
  const raw = textOf(fieldOf(c, 'layer'));
  return raw && Object.hasOwn(LAYER_LABELS, raw) ? raw : 'pending';
};
/** 动作：没写 / 写了不认识的 kind 都返回 null（渲染成"待核"），reason 仍尽量带出来 */
export function actionOf(c) {
  const a = fieldOf(c, 'action');
  if (!a || typeof a !== 'object') return null;
  const kind = textOf(a.kind);
  return {kind: kind && Object.hasOwn(ACTION_LABELS, kind) ? kind : null, reason: textOf(a.reason)};
}
export const stageOf = (c) => STAGE_LABELS[textOf(fieldOf(c, 'stage'))] ?? PENDING;
export const capitalOf = (c) => {
  const v = fieldOf(c, 'capital');
  return v && typeof v === 'object' ? v : {};
};

/**
 * 退出线压成一句，如"14天无转化 / 退货>15%"。
 * window 当前缀；threshold 只在带比较符时直接贴着 label，否则空一格——不替它补 > 或 <。
 */
export function exitRulesLine(rules) {
  const xs = Array.isArray(rules) ? rules : rules === null || rules === undefined || rules === '' ? [] : [rules];
  const parts = [];
  for (const r of xs) {
    if (typeof r === 'string') {
      if (r.trim()) parts.push(oneLine(r));
      continue;
    }
    if (!r || typeof r !== 'object') continue;
    const label = textOf(r.label);
    const threshold = typeof r.threshold === 'number' ? String(r.threshold) : textOf(r.threshold);
    const window = textOf(r.window);
    if (!label && !threshold) continue;
    let core = label ?? '';
    // 标签里已经带了阈值（如"退货率超过类目惩罚线（默认 10%）"）就别再拼一个 10，否则读起来像两个数。
    const labelHasThreshold = threshold && core.includes(threshold);
    if (threshold && !labelHasThreshold)
      core = core ? (/^[<>≥≤=]/.test(threshold) ? `${core}${threshold}` : `${core} ${threshold}`) : threshold;
    parts.push(oneLine(`${window ?? ''}${core}`));
  }
  return parts.length ? parts.join(' / ') : PENDING;
}

/** 数据有效期：先看 summary.ops.validUntil，再看候选行里最早的那个 validUntil；都没有"待核" */
export function validityOf(report) {
  const fromOps = textOf(report.summary?.ops?.validUntil);
  if (fromOps) return {value: fromOps, note: ''};
  const dates = candidateRows(report)
    .map((c) => textOf(fieldOf(c, 'validUntil')))
    .filter(Boolean);
  if (dates.length) {
    const [first] = dates.slice().sort((a, b) => {
      const ta = Date.parse(a);
      const tb = Date.parse(b);
      if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    return {value: first, note: '（取候选行里最早的）'};
  }
  return {value: PENDING, note: '（本轮没有写入结论有效期）'};
}
export function localeLine(s) {
  const cloud = s.stats?.cloud ?? null;
  const cloudNote = cloud?.answered
    ? `本机没装本地模型：${cloud.answered} 个机械任务由云端 AI 补做（token 未计量）${cloud.timeouts ? `，另有 ${cloud.timeouts} 个等超时没做` : ''}。`
    : '';
  const cloudApi = s.stats?.cloudApi ?? null;
  const apiNote = cloudApi?.ok
    ? `云端 AI 补做 ${cloudApi.ok} 个任务（实测 ${cloudApi.promptTokens + cloudApi.evalTokens} tokens，接口 usage 实报）。`
    : '';
  const notes = `${cloudNote}${apiNote}`;
  if (!s.used) return `这次没有用上本地模型：${s.reason}。${notes}`;
  const parts = Object.entries(s.stats.byTask ?? {})
    .map(([name, t]) => `${name} ${t.calls} 次${t.failed ? `（失败 ${t.failed}）` : ''}`)
    .join('，');
  // 2026-11-27 修：used 表示"启用了"，不等于"真调用了"。
  // 启用但这一轮没有需要打标的内容时 byTask 是空的，原来的写法会吐出一行以"；"开头的残句。
  if (!parts) {
    return notes || '本地模型已启用，但这次没有需要它加工的内容（实测 0 tokens）。数字全部由程序算。';
  }
  return `${parts}；实测 ${s.stats.promptTokens + s.stats.evalTokens} tokens（提示 ${s.stats.promptTokens} + 生成 ${s.stats.evalTokens}，llama-server 实报）。本地模型只出标签，数字全部由程序算。${notes}`;
}
