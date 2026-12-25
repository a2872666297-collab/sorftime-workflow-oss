// synthesis.mjs — 一条链跑完之后，把各步的结果合起来（2026-12-08）
//
// 以前执行器只会"按顺序跑、把每步的结论标签列一遍"。把选品说的和趋势说的放在一起下结论，
// 是大模型在对话里现写的，程序不管。这里把那一步做成程序：
//   对得上的摆在一起（同一个品、同一个类目在各步里被查到了什么），对不上的单列，
//   最后按"结论先行 → 数据证据 → 风险清单 → 可执行建议 → 口径说明"出一份合并结论。
//
// 三条纪律（和 AGENTS.md 同一条口径）：
//   ① 每个数字都带"哪一步出的"：只读各步自己交回来的报告，不另取数、不算新数；
//   ② 过了初筛的对外叫"线索"，不说"值得做"；清单的先后是程序排的（先查谁），不是推荐强度；
//   ③ 对不上就是对不上：两边说的不是同一批货、或者结论相反，照实单列，不替任何一边圆场。

import {HEADROOM_TIERS} from '../analyzers/entry-headroom.mjs';
import {CROWDED_LABEL, LEAD_LABEL, crowdedWhy, isMainstream} from '../audit/picks-sheet.mjs';
import {supplySuspicion} from './net-margin.mjs';
import {categoryTrend, trendLine} from './select/trends.mjs';
import {AD_HEAVY_HINT, FEE_HEAVY_HINT, PREMIUM_HINT} from './select/rules.mjs';
import {patentHitNote} from './select/one-page.mjs';
import {COST_LABELS} from '../economics/cost-labels.mjs';

import {
  num,
  pctText,
  clip,
  normName,
  VIEW_LABEL,
  marketTrendLines,
  marketCategoryLines,
  marketKeywordLines,
  marketSocialLines,
  marketSellerLines,
  marketComplianceLines,
  marketGenericLines,
  buildSynthesisContract,
  buildCrossPlatform,
  buildSynthesisHeadline,
  buildSynthesisCaliber,
  renderSynthesisSteps,
  renderSynthesisPicks,
  renderSynthesisRisks,
  renderSynthesisActionsCaliber,
} from './synthesis-sections.mjs';

export {num, pctText, clip, normName, VIEW_LABEL};
export const GATE_LABEL = Object.freeze({pass: '通过', fail: '不通过', review: '待核'});
export const COST_LABEL = COST_LABELS;
export const HEADROOM_LABEL = Object.freeze(Object.fromEntries(HEADROOM_TIERS.map((t) => [t.key, t.label])));

/** 一步的结果归一行：跑没跑、为什么没跑、调用了几次 */
export function stepsOf(plan, chain) {
  const results = Array.isArray(chain?.results) ? chain.results : [];
  return results.map((r, i) => {
    const stage = r?.step?.stage ?? plan?.steps?.[i]?.stage ?? {};
    const args = r?.step?.args ?? plan?.steps?.[i]?.args ?? {};
    const o = r?.out ?? null;
    const status = o?.skipped === true || !o ? 'skipped' : o.label === '执行失败' ? 'failed' : 'ran';
    return {
      index: i,
      name: stage.name ?? `第 ${i + 1} 步`,
      num: stage.num ?? null,
      program: stage.program ?? null,
      view: stage.view ?? null,
      blockKey: stage.blockKey ?? null,
      platform: String(args.platform ?? plan?.profile?.platform ?? 'amazon').toLowerCase(),
      site: args.site ?? plan?.profile?.site ?? null,
      status,
      reason:
        status === 'skipped'
          ? String(o?.reason ?? '没跑')
          : status === 'failed'
            ? String(o?.error ?? '程序报错')
            : null,
      calls: status === 'ran' ? (num(o.meta?.callsUsed) ?? num(o.callsUsed) ?? num(o.calls)) : null,
      out: status === 'ran' ? o : null,
      lines: [],
    };
  });
}
// ── 每种报告"自己说了什么"：只读报告里已有的字段 ─────────────────────

export function selectLines(o) {
  const L = [];
  const meta = o.meta ?? {};
  const sum = o.summary ?? {};
  const a = o.answer ?? null;
  const v = a?.delivered?.verdicts ?? sum.byVerdict ?? null;
  if (meta.productSourceLabel) L.push(`品来源：${clip(meta.productSourceLabel, 90)}`);
  if (v) {
    const ok = num(v['可做']) ?? 0;
    const edge = num(v['擦线']) ?? 0;
    L.push(
      `${LEAD_LABEL} ${ok + edge} 个（程序内部：可做 ${ok}、擦线 ${edge}）；待核 ${v['待核'] ?? 0} 个没过初筛，不做 ${v['不做'] ?? 0} 个`,
    );
  }
  if (sum.unseen != null) L.push(`往轮没选过 ${sum.unseen} 个`);
  const ops = sum.ops;
  if (ops)
    L.push(
      `本周动作：该上新 ${ops.newCount ?? '—'}、加注 ${ops.scaleCount ?? '—'}、砍 ${ops.cutCount ?? '—'}、观察 ${ops.watchCount ?? '—'}；结论有效期 ${ops.validUntil ?? '没算'}`,
    );
  const c = meta.completion;
  if (c && c.status !== 'complete')
    L.push(
      `这一轮没跑完（${c.status}${Array.isArray(c.reasons) && c.reasons.length ? `：${c.reasons.join('；')}` : ''}）`,
    );
  if (meta.creditLineStopped) L.push('停在积分额度线上：调用没用满，这一轮的结果不完整');
  return L;
}
export function stageLines(o) {
  const L = [];
  const c = o.counts ?? {};
  L.push(`结论：${o.label ?? '没判'}（过 ${c.pass ?? 0} / 不过 ${c.fail ?? 0} / 没采到 ${c.unknown ?? 0}）`);
  for (const l of (Array.isArray(o.lines) ? o.lines : []).filter((x) => x?.status === 'fail').slice(0, 5)) {
    const now = l.value === null || l.value === undefined ? '没采到' : `${l.value}${l.unit ?? ''}`;
    L.push(
      `${l.label}：现在 ${now}${l.threshold === null || l.threshold === undefined ? '' : `（线 ${l.threshold}${l.unit ?? ''}）`}${l.fix ? ` → ${l.fix}` : ''}`,
    );
  }
  return L;
}
export function diveLines(o) {
  const L = [];
  const d = o.dossier ?? {};
  L.push(`判定：${GATE_LABEL[d.gate] ?? d.gate ?? '没判'}`);
  const t = d.totals;
  if (t) {
    if (t.complete)
      L.push(
        `售价 ${t.price}，毛利 ${t.grossProfit}（${t.grossMarginPct}%${t.fbaSharePct !== null && t.fbaSharePct !== undefined ? `，履约占 ${t.fbaSharePct}%` : ''}）`,
      );
    else
      L.push(
        `毛利没算全（缺 ${(Array.isArray(d.missing) ? d.missing : []).map((k) => COST_LABEL[k] ?? k).join('、') || '成本行'}）；售价 − 已知成本 = ${t.grossProfit ?? '—'}，这不是毛利`,
      );
  }
  const doubt = supplySuspicion(d, o.supply);
  if (doubt) L.push(`拿货价存疑（${doubt}）：这条的毛利不当真`);
  if (o.patent?.riskLevel) L.push(`专利：${o.patent.riskLevel}（${clip(o.patent.reason, 80)}）`);
  if (d.restock?.qty !== null && d.restock?.qty !== undefined)
    L.push(
      `备货：建议首批 ${d.restock.qty} 件（日均 ${d.restock.dailySales}，备货周期 ${d.restock.cycle?.low}–${d.restock.cycle?.high} 天）`,
    );
  return L;
}
export function marketLines(view, o) {
  let L;
  if (view === 'trend') {
    L = marketTrendLines(o);
  } else if (view === 'category') {
    L = marketCategoryLines(o);
  } else if (view === 'keyword') {
    L = marketKeywordLines(o);
  } else if (view === 'social') {
    L = marketSocialLines(o);
  } else if (view === 'seller') {
    L = marketSellerLines(o);
  } else if (view === 'compliance') {
    L = marketComplianceLines(o);
  } else {
    L = marketGenericLines(o);
  }
  if (view !== 'trend' && view !== 'category' && view !== 'keyword' && Array.isArray(o.notes))
    for (const n of o.notes.slice(0, 2)) L.push(`口径：${clip(n, 120)}`);
  return L;
}
export function linesOf(s) {
  const o = s.out;
  if (!o) return [];
  if (s.program === 'select') return selectLines(o);
  if (s.program === 'stage') return stageLines(o);
  if (s.program === 'dive') return diveLines(o);
  if (s.program === 'market') return marketLines(s.view, o);
  if (s.program === 'brief') {
    const files = Array.isArray(o.files) ? o.files.length : null;
    const issues = Array.isArray(o.issues) ? o.issues.length : null;
    return [`日报：${files ?? '—'} 个文件${issues ? `，${issues} 条提示` : ''}`];
  }
  return [];
}
// ── 线索行 + 提醒 ────────────────────────────────────────────────────

/** 提醒的分类名：风险清单按这个归并，一条一个名字，不许每个品各起一个 */
export const RISK_LABEL = Object.freeze({
  adHeavy: AD_HEAVY_HINT,
  feeHeavy: FEE_HEAVY_HINT,
  premium: PREMIUM_HINT,
  patent: '主词在专利库词面命中（命中≠侵权，开模 / 下单前先细查外观与发明专利）',
  crowded: `${CROWDED_LABEL}：所在类目评论不多的品分不到量（单列，不是剔除）`,
  trendUnchecked: '类目走势没查（不是查了没数据）',
  trendSevere: '所在类目判退潮',
  trendWarn: '所在类目在缩',
  headroomMissing: '类目进入余量：缺（老结果没带这个数）',
});
/** 线索行上的提醒：key 用来归类，text 是写在行上的那句（文案都来自判它的地方，这里不另写） */
export function flagsOfPick(p, market, crowdedText, platform = 'amazon') {
  const f = [];
  if (p.adHeavy) f.push({key: 'adHeavy', text: AD_HEAVY_HINT});
  if (p.feeHeavy) f.push({key: 'feeHeavy', text: FEE_HEAVY_HINT});
  if (p.premium) f.push({key: 'premium', text: PREMIUM_HINT});
  const hit = patentHitNote(p.patentScreen);
  if (hit) f.push({key: 'patent', text: clip(hit.replace(/\*\*/g, ''), 110)});
  if (crowdedText) f.push({key: 'crowded', text: crowdedText});
  const t = market?.categoryTrend ?? null;
  if (market && market.trendChecked === false) f.push({key: 'trendUnchecked', text: RISK_LABEL.trendUnchecked});
  else if (t?.severe) f.push({key: 'trendSevere', text: RISK_LABEL.trendSevere});
  else if (t?.warn) f.push({key: 'trendWarn', text: RISK_LABEL.trendWarn});
  // 进入余量只有亚马逊的类目接口给：别的平台一律没有这个数，不算提醒
  if (platform === 'amazon' && market && market.headroom?.pct == null)
    f.push({key: 'headroomMissing', text: RISK_LABEL.headroomMissing});
  return f;
}
/** 选品报告里的品 → 行。顺序照程序给的（它已经把带提醒的排在同样齐的后面），这里不再排；同一个品出现两遍只认第一次 */
export function picksOf(steps) {
  const rows = [];
  const seen = new Set();
  for (const s of steps) {
    const o = s.out;
    if (!o) continue;
    const markets = new Map((Array.isArray(o.markets) ? o.markets : []).map((m) => [String(m?.nodeId ?? ''), m]));
    for (const p of Array.isArray(o.picklist) ? o.picklist : []) {
      if (!p?.id || seen.has(`${s.platform}:${p.id}`)) continue;
      seen.add(`${s.platform}:${p.id}`);
      const market = markets.get(String(p.nodeId ?? '')) ?? null;
      const headroom = market?.headroom ?? null;
      const mainstream = isMainstream(p.title, p.market ?? market?.name);
      const crowdedText = crowdedWhy({headroom, mainstream});
      rows.push({
        id: String(p.id),
        platform: s.platform,
        site: s.site,
        step: s.name,
        title: clip(p.title, 80),
        verdict: p.verdict ?? null,
        lead: p.verdict === '可做' || p.verdict === '擦线',
        crowded: Boolean(crowdedText),
        market: p.market ?? market?.name ?? null,
        nodeId: p.nodeId ?? market?.nodeId ?? null,
        headroom:
          headroom?.pct != null && headroom.tier
            ? `${headroom.pct}% ${HEADROOM_LABEL[headroom.tier] ?? headroom.tier}${mainstream === false ? '*' : ''}`
            : '缺',
        price: num(p.price),
        salesMonthly: num(p.salesMonthly),
        reviewCount: num(p.reviewCount),
        star: num(p.star),
        mainKeyword: p.mainKeyword ?? null,
        pending: Array.isArray(p.pending) && p.pending.length ? clip(p.pending[0], 70) : null,
        flags: flagsOfPick(p, market, crowdedText, s.platform),
        ownTrend: market?.categoryTrend ?? null,
      });
    }
  }
  return rows;
}
/** 线索上"别的步骤对它说了什么"，一行一条；没有就写明没查 */
export function joinedLines(r) {
  const j = r.joined ?? {};
  const L = [];
  const d = j.dive;
  if (d) {
    if (d.totals?.complete)
      L.push(`算账（${d.step}）：售价 ${d.totals.price}，毛利 ${d.totals.grossProfit}（${d.totals.grossMarginPct}%）`);
    else
      L.push(
        `算账（${d.step}）：毛利没算全，缺 ${(d.missing ?? []).map((k) => COST_LABEL[k] ?? k).join('、') || '成本行'}`,
      );
    if (d.doubt) L.push(`拿货价存疑，这条毛利不当真`);
    if (d.patent?.riskLevel) L.push(`专利（${d.step}）：${d.patent.riskLevel}`);
  }
  if (j.stage) L.push(`环节诊断（${j.stage.step}）：${j.stage.label ?? '没判'}`);
  if (j.trendItem)
    L.push(
      `它在趋势体检的头部商品里（${j.trendItem.step}）：月销 ${j.trendItem.salesMonthly ?? '—'}，近 3 个月 ${pctText(j.trendItem.growthPct) ?? '判不了'}`,
    );
  if (j.categoryRank) L.push(`它在类目榜第 ${j.categoryRank.rank ?? '—'} 位（${j.categoryRank.step}）`);
  if (j.keywordRank)
    L.push(
      `在「${j.keywordRank.keyword ?? ''}」下自然位最好第 ${j.keywordRank.bestOrganic ?? '—'}（${j.keywordRank.step}）`,
    );
  const t = j.categoryTrend?.trend;
  if (j.categoryTrend)
    L.push(
      `所在类目的趋势体检（${j.categoryTrend.step}）：${t ? trendLine(t, {kind: 'market'}) : '没有月序列，判不了'}`,
    );
  return L;
}

/** 各步里"按品编号能对上的东西"：深挖档案、环节诊断、趋势头部商品、类目榜名次、关键词排名 */
export function joinRows(rows, steps) {
  const diveById = new Map();
  const stageById = new Map();
  const trendItemById = new Map();
  const categoryRankById = new Map();
  const keywordRankByAsin = new Map();
  const trendCategories = [];
  for (const s of steps) {
    const o = s.out;
    if (!o) continue;
    if (s.program === 'dive') {
      const id = o.product?.id ?? o.dossier?.product?.id;
      if (id)
        diveById.set(String(id), {
          step: s.name,
          gate: o.dossier?.gate ?? null,
          totals: o.dossier?.totals ?? null,
          missing: o.dossier?.missing ?? [],
          patent: o.patent ?? null,
          doubt: supplySuspicion(o.dossier ?? {}, o.supply),
          lines: s.lines,
        });
    } else if (s.program === 'stage') {
      if (o.id)
        stageById.set(String(o.id), {
          step: s.name,
          label: o.label ?? null,
          verdict: o.verdict ?? null,
          blockKey: s.blockKey,
          lines: s.lines,
        });
    } else if (s.program === 'market' && s.view === 'trend') {
      const t =
        Array.isArray(o.categoryTrend?.points) && o.categoryTrend.points.length
          ? categoryTrend(o.categoryTrend.points)
          : null;
      trendCategories.push({
        step: s.name,
        name: o.category?.name ?? o.term ?? null,
        nodeId: o.category?.id ?? null,
        trend: t,
        items: Array.isArray(o.items) ? o.items.length : 0,
      });
      for (const x of Array.isArray(o.items) ? o.items : [])
        if (x?.id)
          trendItemById.set(String(x.id), {
            step: s.name,
            salesMonthly: num(x.salesMonthly),
            growthPct: num(x.growthPct),
          });
    } else if (s.program === 'market' && s.view === 'category') {
      for (const x of Array.isArray(o.rows) ? o.rows : [])
        if (x?.id) categoryRankById.set(String(x.id), {step: s.name, rank: x.rank ?? null});
    } else if (s.program === 'market' && s.view === 'keyword') {
      if (o.ranking?.asin)
        keywordRankByAsin.set(String(o.ranking.asin), {
          step: s.name,
          keyword: o.keyword ?? null,
          bestOrganic: o.ranking.summary?.bestOrganic ?? null,
          total: o.ranking.summary?.total ?? null,
        });
    }
  }
  for (const r of rows) {
    const j = {};
    const d = diveById.get(r.id);
    if (d) j.dive = d;
    const st = stageById.get(r.id);
    if (st) j.stage = st;
    const ti = trendItemById.get(r.id);
    if (ti) j.trendItem = ti;
    const cr = categoryRankById.get(r.id);
    if (cr) j.categoryRank = cr;
    const kw = keywordRankByAsin.get(r.id);
    if (kw) j.keywordRank = kw;
    const tc =
      trendCategories.find((c) => c.nodeId && r.nodeId && String(c.nodeId) === String(r.nodeId)) ??
      (r.market ? trendCategories.find((c) => normName(c.name) === normName(r.market)) : null) ??
      null;
    if (tc) j.categoryTrend = tc;
    r.joined = j;
    r.checked = Boolean(j.dive || j.stage || j.keywordRank);
    r.joinedLines = joinedLines(r);
  }
  return {trendCategories};
}
/** 对不上的地方：只列事实相反的，不下"该信谁"的结论 */
export function conflictsOf(rows, blockLabels) {
  const C = [];
  for (const r of rows) {
    const j = r.joined ?? {};
    if (!r.lead) continue;
    if (j.dive?.gate === 'fail')
      C.push({id: r.id, title: r.title, what: '选品说可做，深挖算账判不通过', from: [r.step, j.dive.step]});
    if (j.stage && blockLabels?.[j.stage.blockKey] && blockLabels[j.stage.blockKey] === j.stage.label)
      C.push({
        id: r.id,
        title: r.title,
        what: `选品说可做，环节诊断判「${j.stage.label}」`,
        from: [r.step, j.stage.step],
      });
    const t = j.categoryTrend?.trend;
    if (t?.ok && (t.severe || t.warn) && !r.ownTrend?.severe) {
      C.push({
        id: r.id,
        title: r.title,
        what: `选品说可做，趋势体检说它所在的类目${t.severe ? '判退潮' : '在缩'}（${trendLine(t, {kind: 'market'})}）`,
        from: [r.step, j.categoryTrend.step],
      });
    }
  }
  return C;
}
/** 风险清单：同一种提醒归成一行，数它挂在几条线索上；没过初筛的品单列个数，不混进"线索有几条"里 */
export function risksOf(rows) {
  const map = new Map();
  const add = (key, r) => {
    if (!map.has(key)) map.set(key, {key, label: RISK_LABEL[key] ?? key, ids: [], pendingIds: []});
    // 2026-12-08 链上真跑：线索 0 条，风险清单却写"4 条"——数的是待核的品。标题问的是线索，就只数线索
    map.get(key)[r.lead ? 'ids' : 'pendingIds'].push(r.id);
  };
  for (const r of rows) {
    for (const f of r.flags) add(f.key, r);
  }
  return [...map.values()].sort((a, b) => b.ids.length + b.pendingIds.length - (a.ids.length + a.pendingIds.length));
}
export function actionsOf({steps, rows, conflicts}) {
  const A = [];
  const selects = steps.filter((s) => s.program === 'select' && s.status === 'ran');
  for (const s of selects) {
    const a = s.out?.answer ?? null;
    const sf = a?.shortfalls ?? {};
    const dir = s.out?.meta?.outDir ?? null;
    if (sf.products)
      A.push(
        `品不够：要 ${sf.products.need} 个，过筛 ${sf.products.got} 个，差 ${sf.products.gap} 个 → 换一批方向词再扫一轮（--seed 换个值），或多翻隐赚榜`,
      );
    if (sf.money?.note) A.push(`钱不够：${sf.money.note}`);
    if (Array.isArray(sf.data) && sf.data.length)
      A.push(`数据不够：${sf.data.map((x) => `${x.stage}（${x.why}）`).join('；')}`);
    if (sf.time?.note) A.push(`时间不够：${sf.time.note}`);
    const leads = rows.filter((r) => r.step === s.name && r.lead).length;
    if (leads) {
      A.push(
        `出清单（同一天几轮并成一份、带图、同一种货只算一条）：node selection-engine/audit/consolidate-picks.mjs ${dir ?? '<选品输出目录>'}`,
      );
      A.push(
        '挑几条线索算账（深挖花积分，一条一个独立的跑）：node selection-engine/audit/dive-leads.mjs --picks=<清单.json>',
      );
      A.push(
        '登记记分牌，过两三周再看这些线索有没有用（0 积分）：node selection-engine/audit/track-picks.mjs --baseline',
      );
    }
  }
  for (const s of steps.filter((x) => x.status === 'skipped').slice(0, 3)) A.push(`补跑「${s.name}」：${s.reason}`);
  for (const s of steps.filter((x) => x.status === 'failed').slice(0, 3))
    A.push(`重跑「${s.name}」：上一次报错（${s.reason}）`);
  if (conflicts.length) A.push('对不上的先别下单：把单列的那几处核清（先算账 / 先查专利 / 先看类目走势）');
  return [...new Set(A)];
}
/**
 * 合并一条链的结果。
 * @param {{plan:object, chain:object, day?:string, blockLabels?:object, maxPicks?:number}} p
 *   plan / chain 来自 route.mjs（planFromAsk 出的 plan、runWorkflowGraph 出的 chain）；blockLabels 是各环节"判不过"的标签
 */
export function synthesize({plan = {}, chain = {}, day = null, blockLabels = {}, maxPicks = 12} = {}) {
  const steps = stepsOf(plan, chain);
  for (const s of steps) s.lines = linesOf(s);
  const rows = picksOf(steps);
  const {trendCategories} = joinRows(rows, steps);
  const conflicts = conflictsOf(rows, blockLabels);
  const risks = risksOf(rows);
  const actions = actionsOf({steps, rows, conflicts});
  const ran = steps.filter((s) => s.status === 'ran');
  const platform = ran[0]?.platform ?? String(plan?.profile?.platform ?? 'amazon').toLowerCase();
  const site = ran[0]?.site ?? plan?.profile?.site ?? null;
  const platformLabel = `${platform}${site ? ` ${site}` : ''}`;
  const leads = rows.filter((r) => r.lead);
  const crowded = leads.filter((r) => r.crowded);
  const plainLeads = leads.filter((r) => !r.crowded);
  const pending = rows.filter((r) => !r.lead);
  const calls = ran.reduce((n, s) => n + (s.calls ?? 0), 0);
  const callsKnown = ran.every((s) => s.calls !== null);

  // 跑了的选品步骤、它们各自在哪个平台上（多平台联合选品时不止一个）
  const selectRan = ran.filter((s) => s.program === 'select');
  const platforms = [...new Set(selectRan.map((s) => s.platform))];
  const multi = platforms.length > 1;
  const contract = buildSynthesisContract(steps, multi);

  const crossPlatform = buildCrossPlatform(multi, platforms, selectRan, plainLeads, crowded, pending);
  const headline = buildSynthesisHeadline({
    ran,
    platformLabel,
    callsKnown,
    calls,
    selectRan,
    multi,
    leads,
    crowded,
    pending,
    contract,
    rows,
    trendCategories,
    crossPlatform,
    conflicts,
  });
  const caliber = buildSynthesisCaliber({
    platformLabel,
    day,
    platforms,
    selectRan,
    ran,
    steps,
    callsKnown,
    leads,
    trendCategories,
  });

  const show = [...plainLeads, ...crowded].slice(0, maxPicks);
  // 对外的行：只留渲染要用的字段（原始报告不带着走，合并结果的 json 才不会比报告本身还大）
  const omitFields = (row, fields) => {
    const copy = {...row};
    for (const f of fields) delete copy[f];
    return copy;
  };
  const outRow = (row) => {
    const keep = omitFields(row, ['ownTrend', 'joined']);
    return multi ? {...keep, platformLabel: keep.platform} : keep;
  };
  return {
    day,
    platform,
    site,
    platformLabel,
    calls,
    steps: steps.map((row) => omitFields(row, ['out'])),
    headline,
    contract,
    crossPlatform,
    picks: {
      leads: plainLeads.map(outRow),
      crowded: crowded.map(outRow),
      pendingCount: pending.length,
      pendingWhy: [...new Set(pending.map((r) => r.pending).filter(Boolean))].slice(0, 5),
      shown: show.length,
      truncated: leads.length - show.length,
    },
    conflicts,
    risks,
    actions,
    caliber,
  };
}

/** 合并结论 → Markdown（结论先行 → 数据证据 → 风险清单 → 可执行建议 → 口径说明） */
export function renderSynthesis(s) {
  const L = ['# 这轮跑完的合并结论', ''];
  L.push('## 一、结论先行', '');
  for (const h of s.headline) L.push(h, '');
  renderSynthesisSteps(s, L);
  renderSynthesisPicks(s, L);
  renderSynthesisRisks(s, L);
  renderSynthesisActionsCaliber(s, L);
  return L.join('\n');
}
/** 给终端看的几行（就是结论先行那几句），文件位置由调用方自己打 */
export function headlineOf(s) {
  return (s?.headline ?? []).filter(Boolean);
}
