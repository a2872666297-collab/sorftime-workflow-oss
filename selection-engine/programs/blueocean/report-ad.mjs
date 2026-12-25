// report-ad.mjs — 蓝海报告广告账与外观专利分节（从 report.mjs 拆出）
import {money, pct} from './report-format.mjs';

export const AD_SITE_LABEL = {US: '美国站', GB: '英国站', DE: '德国站'};
/**
 * 广告验证能不能做、做不了时怎么记（2026-12-17）：
 * 英德数据源不给转化率 → 广告盈利能力未验证；美国站显式关掉完整广告账 → 同样未验证。
 * 两种情况都记 pending，原因是“没验证到”，不是“产品不合格”。
 */
export function adValidationRequirement({site = 'US', adAuditN = 100, siteLabel = null} = {}) {
  const code = String(site ?? 'US').toUpperCase();
  const label = siteLabel ?? AD_SITE_LABEL[code] ?? code;
  if (code !== 'US') {
    return {
      mode: 'source_unsupported',
      status: 'pending',
      code: 'AD_SOURCE_UNSUPPORTED',
      reason: `${label}数据源没有转化率，广告盈利能力尚未验证（不是产品不合格）。`,
      notice: `⚠️ ${label}：数据源不支持广告转化验证。广告证据缺口会写进候选等级，继续按 A/B/C/D 级披露。`,
      completed: ['市场与供应链核查', '采购、成本与基础毛利核算'],
      pending: ['广告盈利能力'],
    };
  }
  if (!(Number(adAuditN) > 0)) {
    return {
      mode: 'disabled',
      status: 'pending',
      code: 'AD_AUDIT_DISABLED',
      reason: '本轮 --ad-audit=0，完整广告账没查；主词广告估算不能冒充完整广告验证（不是产品不合格）。',
      notice:
        '⚠️ 本轮 --ad-audit=0，关闭了完整广告账：证据缺口写进候选等级继续，不再停在待人工。主词广告估算不能冒充完整广告验证。',
      completed: ['市场与供应链核查', '采购、成本与基础毛利核算'],
      pending: ['广告盈利能力'],
    };
  }
  return {
    mode: 'required',
    status: 'required',
    code: null,
    reason: null,
    notice: null,
    completed: [],
    pending: [],
  };
}
/**
 * 把“广告未验证”的候选单独摆出来：它们不是最终候选，但也不能写成产品不合格。
 * @param {{candidates?:Array}} input
 * @returns {string[]}
 */
export function adPendingLines({candidates = []} = {}) {
  const rows = (Array.isArray(candidates) ? candidates : []).filter((p) => p?.adValidation?.status === 'pending');
  if (!rows.length) return [];
  const L = ['## 广告证据有缺口的候选（已按等级继续）', ''];
  L.push(
    '> 这些候选的完整广告账没查完，缺口已写进 A/B/C/D 等级；它们没有停在人工，仍继续核了后续阶段。**广告估算不能冒充完整验证，也不代表保证盈利。**',
    '',
  );
  L.push('| ASIN | 已验证 | 尚未验证 | 原因 | 原因码 |', '| --- | --- | --- | --- | --- |');
  for (const p of rows) {
    const d = p.adValidation;
    const done = (d.completed ?? ['市场与供应链核查', '采购、成本与基础毛利核算']).join('；');
    const pending = (d.pending ?? ['广告盈利能力']).join('；');
    L.push(
      `| ${p.asin} | ${done} | ${pending} | ${String(d.reason ?? p.queueReason ?? '').replace(/\|/g, '／')} | ${d.code ?? '—'} |`,
    );
  }
  L.push('', '> 广告缺口不是产品不合格。等级只说明当前证据强弱，不把缺数据写成已证明能做。', '');
  return L;
}
/**
 * 外观复核后的展示口径（2026-12-18 复核修正）：图搜在权命中如果同轮视觉复核全部判 C（置信度 ≥0.6）且候选已 cleared / passed，
 * 就不再在候选表/红灯里写“拦下”（那是图搜阶段的结论），改写“在权 N 件·视觉复核 C（单遍，未看全套附图）”。
 * 视觉复核不是法律意见；单遍、未看全套附图仍要在 FTO 底稿里保留为缺口。
 */
export function patentImageEffective(p = {}) {
  const x = p?.patentImage;
  if (!x) return null;
  const rows = Array.isArray(x.visionReview) ? x.visionReview : [];
  const cRows = rows.filter((r) => r?.verdict === 'C' && Number(r?.confidence) >= 0.6);
  const allC = rows.length > 0 && cRows.length === rows.length;
  // 2026-12-21：规则改成“缺证据按等级继续”后，queueStatus/decisionStatus=passed 不再等于专利核清；
  // 只有 cleared / cleared_with_notes 才能写“视觉复核 C”。带缺口候选要显示风险等级/未完成，不能冒充拦下。
  const cleared = p?.patentStatus === 'cleared' || p?.patentStatus === 'cleared_with_notes';
  // 2026-12-18 复核修：视觉复核必须覆盖全部在权命中才算“在权 N 件均视觉复核 C”，复核行数 < blocking 不算。
  // blockingHits 可能只记前几件（真实轮次：在权 5 件，blockingHits 3 件、allBlocking 5 件）：优先用覆盖 blocking 数的清单。
  const hitLists = [x.blockingHits, x.allBlocking].filter(Array.isArray);
  const nBlocking =
    Number(x.blocking ?? [...hitLists].sort((a, b) => b.length - a.length)[0]?.length ?? rows.length) || 0;
  const hitList =
    hitLists.find((l) => l.length >= nBlocking) ?? [...hitLists].sort((a, b) => b.length - a.length)[0] ?? [];
  const blockingNos = hitList.map((h) => String(h?.no ?? h?.publicationNo ?? h ?? '')).filter(Boolean);
  const cSet = new Set(cRows.map((r) => String(r?.no ?? '')).filter(Boolean));
  const covered = blockingNos.length
    ? blockingNos.filter((no) => cSet.has(no)).length
    : Math.min(cRows.length, nBlocking);
  const fullCoverage = nBlocking > 0 && covered >= nBlocking;
  const visionCleared = x.level === 'high' && allC && cleared && fullCoverage;
  const graded = p?.patentStatus === 'graded' || p?.commercialStatus === 'graded';
  const riskLevels = [
    ...new Set(rows.map((r) => String(r?.verdict ?? '')).filter((v) => ['A', 'B', 'C'].includes(v))),
  ].sort();
  // 2026-12-21：A/B/C 是已核实风险结论，候选即使 cleared/passed 也要展示等级，不能回落成“拦下”；
  // 只有真的没看完/无有效分级才写缺口。
  const riskConcluded = riskLevels.length > 0 && (cleared || graded);
  const validReviewedNos = new Set(
    rows
      .filter((r) => ['A', 'B', 'C'].includes(String(r?.verdict ?? '')) && Number(r?.confidence) >= 0.6)
      .map((r) => String(r?.no ?? ''))
      .filter(Boolean),
  );
  const reviewedRiskCount = blockingNos.length
    ? blockingNos.filter((no) => validReviewedNos.has(no)).length
    : Math.min(validReviewedNos.size, nBlocking);
  const partialNote =
    reviewedRiskCount < nBlocking ? `（已看 ${reviewedRiskCount}/${nBlocking}；未看的是证据缺口）` : '';
  return {
    level: visionCleared ? 'vision-cleared' : x.level,
    visionCleared,
    covered,
    blocking: nBlocking,
    tableResult: visionCleared
      ? `在权 ${nBlocking} 件·视觉复核 C ${covered}/${nBlocking}（单遍，未看全套附图）`
      : riskConcluded
        ? `在权 ${nBlocking} 件·看图复核 ${riskLevels.join('/')}（风险结论，不是法律结论）${partialNote}`
        : graded && x.level === 'high'
          ? `在权 ${nBlocking} 件·看图复核未完成（证据缺口）`
          : graded
            ? '外观证据缺口（按等级继续）'
            : ({high: '拦下（有在权）', medium: '要人工核', low: '全部过期', unknown: '判不了'}[x.level] ?? x.level),
    cell: visionCleared
      ? `在权 ${nBlocking} 件·视觉复核 C（单遍）`
      : riskConcluded
        ? `在权·${riskLevels.join('/')}${reviewedRiskCount < nBlocking ? `（${reviewedRiskCount}/${nBlocking}）` : ''}`
        : graded && x.level === 'high'
          ? '在权·待图'
          : graded
            ? '风险缺口'
            : ({high: '拦下', medium: '要核', low: '无在权', unknown: '判不了'}[x.level] ?? x.level),
  };
}
/** 广告账判读的一格文字（候选表里用） */
export function adBillLabel(bill) {
  if (!bill) return '没查';
  if (bill.partial) return '没查完';
  return {bad: '过不去', watch: '要注意', ok: '还行', unknown: '算不出'}[bill.level] ?? '算不出';
}
/**
 * 广告账一节（报告正文）。口径与能算/不能算都写在这里，调用方只管传数据。
 * @param {{picks?:Array, dropped?:Array, audited?:number, limit?:number, stopped?:string|null, site?:string, siteLabel?:string}} input
 * @returns {string[]} markdown 行
 */
export function adBillReportLines({
  picks = [],
  dropped = [],
  audited = 0,
  limit = 0,
  stopped = null,
  site = 'US',
  siteLabel = '美国站',
} = {}) {
  const L = [];
  const auditedPicks = picks.filter((p) => p.adBill);
  L.push('## 广告账（查过才写，查不出就写查不出）', '');
  L.push(
    '以前只有"主词每单广告费"一条粗线，蓝海结论里没有全貌。现在排在前面的候选各自查一遍：反查流量词 → 每个词的点击价和转化率 → 广告结构 → 词下广告位。',
    '',
  );
  if (site !== 'US') {
    const v = adValidationRequirement({site, adAuditN: limit, siteLabel});
    L.push(
      `这一站（${siteLabel}）数据源没有转化率，广告账算不出：${v.reason} 广告缺口写进候选 A/B/C/D 等级继续，**不是完整验证**，也不是"广告打得动"（和主词广告闸同一个口径）。`,
      '',
    );
    return L;
  }
  if (limit === 0) {
    const v = adValidationRequirement({site, adAuditN: 0, siteLabel});
    L.push(
      `这一轮 \`--ad-audit=0\`，**完整广告账没查**：${v.reason} 证据缺口写进候选 A/B/C/D 等级继续，不转人工；主词广告估算不能冒充完整广告验证。`,
      '',
    );
    return L;
  }
  if (!picks.length && !dropped.length) {
    L.push('这一轮没有候选，没有广告账可查。', '');
    return L;
  }
  if (!audited) {
    L.push(
      `这一轮有 ${picks.length} 个候选，广告账一个都没查成${stopped ? `（${stopped}）` : ''}——没查不等于没问题。`,
      '',
    );
    return L;
  }
  if (!auditedPicks.length) {
    L.push('查过的候选全被广告账拿掉了，明细见下面"广告账过不去"那张表。', '');
  } else {
    L.push(
      '| # | ASIN | 广告点击占比 | 每单广告费（加权） | 每单都靠广告时占售价 | 估算 TACOS | 参与加权词 | 判读 |',
      '| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    );
    let n = 0;
    for (const p of auditedPicks) {
      n += 1;
      const b = p.adBill;
      L.push(
        `| ${n} | ${p.asin} | ${pct(b.adWordSharePct)} | ${money(b.blendedCostPerAdOrder)} | ${pct(b.allAdSharePct)} | ${pct(b.tacosPct)} | ${b.pricedWordCount ?? 0} | ${adBillLabel(b)} |`,
      );
    }
  }
  const unaudited = picks.filter((p) => !p.adBill).length;
  if (unaudited > 0)
    L.push(
      '',
      `还有 ${unaudited} 个候选没轮到查（--ad-audit 只查前几个）：它们只有主词那一层估算，别当成广告账已经查过。`,
    );
  L.push(
    '',
    '> 判读是自定线（不是平台规则）：每单广告费 ≥ 售价、或估算 TACOS 超过广告线（默认 35%，和主词广告闸同一条线）= **过不去**；广告点击占比 ≥ 60%、或有词"打一单亏一单"= **要注意**；缺转化率或点击份额 = **算不出**。',
    '',
  );
  L.push(
    '> 算法：每单广告费 = CPC ÷ 购买转化率，按广告点击量加权；全广告占售价 = 每单广告费 ÷ 售价；TACOS = 广告点击占比 × 全广告占售价。**实际花费、实际 TACOS、广告单占比、实际 CPC 查不到**——只在卖家后台，接口给的是对手侧结构和市场侧出价。',
    '',
  );
  // CLI 实时搜索页（--ad-audit-cli）：只有 CLI 有；经常没数据，照实写
  const withCli = auditedPicks.find((p) => p.adBill?.cliSerp);
  if (withCli) {
    const c = withCli.adBill.cliSerp;
    L.push(
      `> CLI 实时搜索页（${c.keyword}）：${c.ok ? (c.asinFound ? '第一页有这个品' : '第一页没看到这个品') : `没取到（${c.reason ?? c.error ?? '未知'}）`}`,
      '',
    );
  }

  // 逐词：每个查过的品单独一张表，只列有广告点击的词
  for (const p of auditedPicks) {
    const words = (p.adBill.words ?? [])
      .filter((w) => Number(w.adClicks) > 0)
      .sort((a, b) => Number(b.adClicks) - Number(a.adClicks))
      .slice(0, 6);
    if (!words.length) continue;
    L.push(`### ${p.asin} 逐词（有广告点击的词，按广告点击排）`, '');
    L.push(
      '| 词 | 词内广告占比 | 月搜 | 点击份额 | 广告点击 | CPC | 转化率 | 每单广告费 | 理论 ACOS |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const w of words) {
      L.push(
        `| ${w.keyword} | ${pct(w.adRatioPct)} | ${w.monthlySearchVolume ?? '缺'} | ${pct(w.clickSharePct)} | ${w.adClicks ?? 0} | ${w.cpc ?? '缺'} | ${pct(w.cvrPct)} | ${money(w.costPerOrder)} | ${pct(w.acosDerived)}${Number(w.acosDerived) > 100 ? '（打不动）' : ''} |`,
      );
    }
    L.push('', '> 理论 ACOS 是平台按类目均价算的，不是按本品价；标"打不动"的是花一单亏一单的词。', '');
  }

  if (dropped.length) {
    L.push('**广告账过不去、已经从候选里拿掉的**：', '');
    L.push('| ASIN | 品 | 为什么 |', '| --- | --- | --- |');
    for (const d of dropped)
      L.push(`| ${d.asin} | ${String(d.title ?? '').slice(0, 30)} | ${(d.reasons ?? []).join('；') || '—'} |`);
    L.push('', '> 拿掉是因为账算不过来，不是数据出错。要重新考虑，先把广告账改用长尾词重算，别直接放回候选。', '');
  }
  if (stopped) L.push(`> 广告账没查完：${stopped}。没查到的候选按"没查"记，不当作过了关。`, '');
  return L;
}
/** 候选表里的"红旗"格：只给条数，明细进"硬信号"一节，避免把表格撑爆 */
