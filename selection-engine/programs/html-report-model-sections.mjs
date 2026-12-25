// html-report-model-sections.mjs — html-report.mjs 的模型分段构建 helper（不反向 import html-report，格式化函数由调用方传入）
import {resumedFromNote} from './blueocean/resume-note.mjs';
import {indexFilterReportLine} from './blueocean/index-filters.mjs';
import {stageReviewRows} from './blueocean/stage-review.mjs';
import {entryPolicyTable} from './blueocean/entry-policy.mjs';
import {supplyLeadsTableModel} from './blueocean/supply-leads-report.mjs';
import {mainKeywordShareTableModel, sellerConcentrationTableModel} from './blueocean/insight-notes.mjs';

const numText = (v) => (v === null || v === undefined ? '缺' : String(v));

export function blueoceanFunnelItems(funnel, d) {
  const {numOrNull} = d;
  const FUNNEL_KEYS = [
    ['rows', '过闸类目里的榜上行'],
    ['gatePassed', '过品级线'],
    ['deepChecked', '进了深检查'],
    ['keywordBlocked', '被关键词专利拦'],
    ['imagePaused', '被外观图搜暂停'],
    ['imageGraded', '外观风险/缺口按等级继续'],
    ['skipped', '过了品级线没轮到深检查'],
    ['released', '最终放行'],
  ];
  const funnelItems = FUNNEL_KEYS.filter(([key]) => numOrNull(funnel[key]) !== null).map(([key, label]) => ({
    label,
    value: numOrNull(funnel[key]),
  }));
  return funnelItems;
}

export function blueoceanPlainLines(j, state, d) {
  const {fmtInt} = d;
  const {hasDirs, dirs, hasPassed, passed, hasPicks, picks, calls, credits} = state;
  const plain = [];
  const lead = `这一轮方向词 ${hasDirs ? `${dirs.length} 个` : '缺'}，过了闸的类目 ${hasPassed ? `${passed.length} 个` : '缺'}，`;
  if (j.resumedFrom) {
    const note = resumedFromNote(j.resumedFrom, j.credits);
    if (note)
      plain.push(
        note
          .replace(/^> ⏯️ \*\*接续上一轮\*\*：/, '本轮是接续上一轮：')
          .replace(/\*\*/g, '')
          .replace(/`/g, ''),
      );
  }
  if (!hasPicks) {
    plain.push(`${lead}合格候选：缺（结果里没有这一项，判断不了有没有合格的品）。`);
    plain.push('结果文件不完整时不要当“没有品”读：可以看这一轮是不是中途停了，或者重新生成报告。');
  } else if (picks.length > 0) {
    plain.push(`${lead}最后有 ${picks.length} 个品通过了筛选（见下面的“合格候选”）。`);
    plain.push('“通过筛选”只表示在这一次查到的数据里没被拦下；拿货价、头程运费、关税和专利还要自己再核实。');
  } else {
    plain.push(`${lead}最后没有品通过全部筛选。`);
    plain.push('没选出来是正常结果：程序按既定门槛筛，不会为了凑数硬放行；这一轮取数花掉的积分照样扣、不会退。');
  }
  plain.push(
    credits !== null
      ? `这一轮调用 ${calls === null ? '缺' : fmtInt(calls)} 次接口，程序按单价记账约 ${fmtInt(credits)} 积分；实际扣费以 Sorftime 后台余额差为准。`
      : '这一轮没有记录到积分数据（缺）；实际扣费以 Sorftime 后台余额差为准。',
  );
  if (j.indexFilters) {
    const idxCur = {US: '$', GB: '£', DE: '€'}[String(j.profile?.site ?? 'US').toUpperCase()] ?? '$';
    const idxLine = indexFilterReportLine(j.indexFilters, idxCur);
    if (idxLine) plain.push(idxLine);
  }
  if (j.entryPolicy?.gates?.length) {
    plain.push(
      `本轮入口门槛由${j.entryPolicy.source === 'agent' ? `策略 agent${j.entryPolicy.model ? `（${j.entryPolicy.model}）` : ''}` : '固定规则回退'}按画像决定（模式/阈值/理由见下方“画像入口门槛”表）。`,
    );
  }
  return plain;
}

export function blueoceanKpis(state, d) {
  const {fmtInt} = d;
  const {hasDirs, dirs, hasPassed, passed, hasPicks, picks, funnelItems, funnel, calls, credits} = state;
  const kpis = [
    {label: '方向词', value: hasDirs ? String(dirs.length) : '缺', hint: '这轮从哪些方向词找的'},
    {label: '过闸类目', value: hasPassed ? String(passed.length) : '缺', hint: '过了类目筛选的细分市场'},
    {
      label: '进过深检查',
      value: funnelItems.find((x) => x.label === '进了深检查') ? fmtInt(funnel.deepChecked) : '缺',
      hint: '过了品级线的品',
    },
    {label: '最终合格候选', value: hasPicks ? String(picks.length) : '缺', hint: '过了全部筛选的品'},
    {label: '接口调用', value: calls === null ? '缺' : fmtInt(calls), hint: '这一轮真实调用次数'},
    {label: '积分（记账估算）', value: credits === null ? '缺' : fmtInt(credits), hint: '以余额差为准'},
  ];
  return kpis;
}

export function blueoceanRows(picks, candidates, d) {
  const {textOf, fmtDec, fmtInt, gradeLabelOf, gapTextOf, decisionTextOf} = d;
  const pickRows = picks.map((p) => [
    textOf(p.asin, '缺'),
    textOf(p.title, '缺'),
    textOf(p.brand, '缺'),
    textOf(p.market, '缺'),
    fmtDec(p.price, 2),
    fmtInt(p.sales),
    gradeLabelOf(p),
    gapTextOf(p),
  ]);
  const pickSet = new Set(picks.map((p) => String(p.asin ?? '')));
  const others = candidates.filter((c) => !pickSet.has(String(c.asin ?? '')));
  const otherRows = others
    .slice(0, 50)
    .map((c) => [
      textOf(c.asin, '缺'),
      textOf(c.title, '缺'),
      textOf(c.brand, '缺'),
      fmtDec(c.price, 2),
      fmtInt(c.sales),
      gradeLabelOf(c),
      decisionTextOf(c),
      gapTextOf(c),
    ]);
  return {pickRows, others, otherRows};
}

export function blueoceanCategorySection(passed, d) {
  const {textOf, numOrNull, fmtInt, fmtPct} = d;
  const catSorted = passed
    .slice()
    .sort((a, b) => (numOrNull(b.monthlySales) ?? -1) - (numOrNull(a.monthlySales) ?? -1));
  const catRows = catSorted.map((m) => [
    `${textOf(m.name, '缺')}${m.contrarian === true ? '（逆势配额）' : ''}`,
    fmtInt(m.monthlySales),
    fmtPct(m.top3ProductShare),
    fmtPct(m.headroomPct),
    fmtPct(m.trend?.yoy),
    fmtPct(m.returnRate),
    fmtInt(m.hits),
  ]);
  const catChart = catSorted
    .slice(0, 10)
    .filter((m) => (numOrNull(m.monthlySales) ?? 0) > 0)
    .map((m) => ({label: textOf(m.name, '未命名'), value: numOrNull(m.monthlySales) ?? 0}));
  const categoryChart = catChart.length
    ? {title: '过闸类目 · 月销 Top 10（件）', items: catChart, valueLabel: '件'}
    : null;
  return {catRows, categoryChart};
}

export function blueoceanTokenLine(j, d) {
  const {numOrNull, fmtInt} = d;
  const senseEntries = Array.isArray(j.sellerSense) ? j.sellerSense : [];
  const senseTokens = senseEntries.reduce((sum, x) => sum + (numOrNull(x?.tokens) ?? 0), 0);
  const transports = new Set();
  for (const x of senseEntries) for (const k of Object.keys(x?.transports ?? {})) transports.add(k);
  const tokenLine =
    senseTokens > 0
      ? `AI 小任务实测 ${fmtInt(senseTokens)} tokens（本地模型/云端 API 的实报汇总；harness 文件桥补做不计量）`
      : transports.size > 0
        ? `走了不计量通道（${[...transports].join('、')}），token 未计量`
        : '本轮没有记录到 token 消耗（缺；没用到 AI 或走的是不计量通道）';
  return tokenLine;
}

export function blueoceanTables(j, state) {
  const {hasPicks, pickRows, picks, hasCandidates, others, otherRows, catRows, passed} = state;
  const tables = [];
  const stageRows = stageReviewRows(picks);
  const epTable = entryPolicyTable(j.entryPolicy);
  if (epTable) tables.push(epTable);
  tables.push({
    title: '合格候选',
    headers: ['ASIN', '商品', '品牌', '类目', '(当地货币) 售价', '月销', '等级', '已核实结论 / 证据缺口 / 备注'],
    rows: pickRows,
    emptyText: hasPicks ? '这一轮没有品通过全部筛选。' : '结果里没有记录到合格候选（缺），判断不了这轮有没有。',
    note: '“合格候选”只过了这一轮流程里的门槛；A/B/C/D 是证据缺口多少的等级，估算的地方照实写着，不等于“已验证”或“保证赚钱”。',
  });
  if (stageRows.length) {
    tables.push({
      title: '最终候选逐关记录（每关只记查到 / 还缺，最后才汇总总等级）',
      headers: ['ASIN', '最终等级', '关卡', '结果', '查到了什么', '硬伤', '还缺什么'],
      rows: stageRows,
      emptyText: '没有逐关记录。',
      note: '环节不单独发 A/B/C/D。没有硬伤就继续；外观 A/B/C 是看图风险，最终 A/B/C/D 是全部未解决缺口的等级。',
    });
  }
  if (hasCandidates && others.length) {
    tables.push({
      title: `候选池里的其他品（共 ${others.length} 个${others.length > 50 ? '，这里只列前 50 个' : ''}）`,
      headers: ['ASIN', '商品', '品牌', '(当地货币) 售价', '月销', '等级', '状态', '还缺什么 / 原因'],
      rows: otherRows,
      emptyText: '没有其他候选。',
      note: '状态是程序按这一轮数据给的判定；“待核/未检查”只表示还没核完，不等于淘汰，也不等于可做。',
    });
  }
  if (catRows.length) {
    tables.push({
      title: '过闸类目',
      headers: ['类目', '月销（件）', '前三名占比', '进入余量', '同比', '退货率', '隐赚榜命中'],
      rows: catRows,
      emptyText: '没有过闸类目。',
      note: '这些是过了类目筛选的细分市场，只说明值得往里看，不代表里面的品都能做。缺的格子是接口没给到。“（逆势配额）”是仅类目同比没过、按小配额放行的类目，不是正常过闸。',
    });
    tables.push(sellerConcentrationTableModel(passed));
  }
  if (picks.length) tables.push(mainKeywordShareTableModel(picks));
  tables.push(supplyLeadsTableModel(j));
  return tables;
}

export function selectCounts(j, rowsSrc, rowsKnown, d) {
  const {numOrNull} = d;
  const rawCounts = j.summary && typeof j.summary === 'object' ? j.summary.byVerdict : null;
  let counts = null;
  let countsFromRows = false;
  if (rawCounts && typeof rawCounts === 'object') {
    counts = {可做: numOrNull(rawCounts.可做), 待核: numOrNull(rawCounts.待核), 不做: numOrNull(rawCounts.不做)};
  } else if (rowsKnown) {
    counts = {可做: 0, 待核: 0, 不做: 0};
    for (const r of rowsSrc) {
      if (r && Object.prototype.hasOwnProperty.call(counts, r.verdict)) counts[r.verdict] += 1;
    }
    countsFromRows = true;
  }
  const doable = counts ? counts.可做 : null;
  const pending = counts ? counts.待核 : null;
  const reject = counts ? counts.不做 : null;
  return {counts, countsFromRows, doable, pending, reject};
}

export function selectTokenLine(j, d) {
  const {numOrNull, fmtInt} = d;
  const localStats = j.local?.stats ?? null;
  let tokenLine = '本轮未记录（缺；没用到 AI 或走的是不计量通道）';
  if (localStats) {
    const localTokens = numOrNull(localStats.tokens) ?? 0;
    const apiTokens = numOrNull(localStats.cloudApi?.tokens) ?? 0;
    const bridgeAnswered = numOrNull(localStats.cloud?.answered) ?? 0;
    if (localTokens > 0 || apiTokens > 0) {
      tokenLine = `实测 ${fmtInt(localTokens + apiTokens)} tokens（本地 ${fmtInt(localTokens)} + 云端 API ${fmtInt(apiTokens)}）${bridgeAnswered > 0 ? `；另有 harness 文件桥作答 ${fmtInt(bridgeAnswered)} 次（未计量）` : ''}`;
    } else if (bridgeAnswered > 0) {
      tokenLine = `harness 文件桥作答 ${fmtInt(bridgeAnswered)} 次（token 未计量）`;
    } else {
      tokenLine = '本轮没用到 AI（0 tokens）';
    }
  }
  return tokenLine;
}

export function selectPlainLines(state, d) {
  const {fmtInt} = d;
  const {
    creditSkipReason,
    creditsDelta,
    calls,
    reject,
    pending,
    doable,
    countsFromRows,
    counts,
    sorted,
    rowsKnown,
    markets,
    hasMarkets,
  } = state;
  const plain = [];
  const marketsPart = hasMarkets ? `看了 ${markets.length} 个细分类目` : '细分类目数：缺';
  const rowsPart = rowsKnown ? `挑出 ${sorted.length} 个品` : '挑出的品：缺';
  if (counts) {
    plain.push(
      `这一轮${marketsPart}，${rowsPart}：可做 ${numText(doable)} 个、待核 ${numText(pending)} 个、不做 ${numText(reject)} 个${countsFromRows ? '（判定数按清单现数）' : ''}。`,
    );
  } else {
    plain.push(`这一轮${marketsPart}，${rowsPart}；判定分布：缺（结果里没有这一项）。`);
  }
  if (doable !== null && doable > 0) {
    plain.push('“可做”只是过了这一轮的筛选，还没算拿货价、头程运费、关税和专利，不等于一定值得做，更不保证赚钱。');
  } else if (doable === 0) {
    plain.push('这一轮没有“可做”的品。可以先看“待核”里缺什么，或者换个方向词 / 打法再跑一轮。');
  }
  plain.push(
    creditsDelta !== null
      ? `这一轮调用 ${calls === null ? '缺' : fmtInt(calls)} 次接口，按余额差约扣了 ${fmtInt(creditsDelta)} 积分；实际扣费以余额差为准（看 Sorftime 后台跑前跑后）。`
      : `这一轮调用 ${calls === null ? '缺' : fmtInt(calls)} 次接口；积分没有单独记账（缺${creditSkipReason ? `：${creditSkipReason}` : ''}），实际扣费以 Sorftime 后台余额差为准。`,
  );
  return plain;
}

export function selectKpis(state, d) {
  const {fmtInt} = d;
  const {hasMarkets, markets, rowsKnown, sorted, doable, pending, calls, creditsDelta} = state;
  const kpis = [
    {label: '细分类目', value: hasMarkets ? String(markets.length) : '缺', hint: '这一轮看过的细分市场'},
    {label: '挑出的品', value: rowsKnown ? String(sorted.length) : '缺', hint: '进清单的候选总数'},
    {label: '可做', value: numText(doable), hint: '过了这一轮筛选'},
    {label: '待核', value: numText(pending), hint: '缺数据，还不能下结论'},
    {label: '接口调用', value: calls === null ? '缺' : fmtInt(calls), hint: '真实调用次数'},
    {label: '积分（余额差）', value: creditsDelta === null ? '缺' : fmtInt(creditsDelta), hint: '跑前余额 − 跑后余额'},
  ];
  return kpis;
}

export function selectTables(sorted, state, d) {
  const {textOf, fmtDec, fmtInt} = d;
  const {rowsKnown, hasMarkets, markets, currency} = state;
  const rowTable = sorted
    .slice(0, 80)
    .map((r) => [
      textOf(r.id ?? r.asin, '缺'),
      textOf(r.title, '缺'),
      textOf(r.verdict, '缺'),
      fmtDec(r.price, 2),
      fmtInt(r.salesMonthly ?? r.sales),
      fmtInt(r.reviewCount ?? r.reviews),
      fmtDec(r.star ?? r.rating, 1),
      textOf(r.market ?? r.marketName ?? r.category, '缺'),
      textOf(r.why ?? r.notes ?? '', ''),
    ]);
  const tables = [
    {
      title: `候选清单${sorted.length > 80 ? '（共 ' + sorted.length + ' 个，这里只列前 80 个）' : ''}`,
      headers: [
        '编号',
        '商品',
        '结果',
        `售价${currency ? `（${currency}）` : ''}`,
        '月销',
        '评论数',
        '评分',
        '类目',
        '说明',
      ],
      rows: rowTable,
      emptyText: rowsKnown ? '这一轮没有挑出候选。' : '结果里没有记录到候选清单（缺），判断不了这轮有没有挑出候选。',
      note: '“可做 / 待核 / 不做”是这一轮数据下的判定；“待核”是缺数据，不是淘汰。“可做”只说明没被筛选拦下。',
    },
  ];
  if (hasMarkets && markets.length) {
    const catRows = markets.map((m) => [
      textOf(m.name ?? m.market ?? m.nodeName ?? m.title ?? m.id, '未命名'),
      textOf(m.status, '缺'),
      fmtInt(m.monthlySales ?? m.sales),
      textOf(m.reason ?? m.note ?? '', ''),
    ]);
    tables.push({
      title: '看过的细分类目',
      headers: ['类目', '状态', '月销（件）', '备注'],
      rows: catRows,
      emptyText: '没有类目记录。',
      note: '缺的格子是接口没给到或这一轮没查。',
    });
  }
  return tables;
}

export function selectCharts(sorted, state, d) {
  const {numOrNull, textOf} = d;
  const {counts, doable, pending, reject} = state;
  const verdictChart = counts
    ? [
        {label: '可做', value: doable ?? 0},
        {label: '待核', value: pending ?? 0},
        {label: '不做', value: reject ?? 0},
      ].filter((x) => x.value > 0)
    : [];
  const topSales = sorted
    .filter((r) => r?.verdict === '可做' && (numOrNull(r?.salesMonthly ?? r?.sales) ?? 0) > 0)
    .slice(0, 10)
    .map((r) => ({
      label: `${textOf(r.id ?? r.asin, '?')} ${String(textOf(r.title, '')).slice(0, 18)}`,
      value: numOrNull(r.salesMonthly ?? r.sales) ?? 0,
    }));
  const charts = [];
  // 判定分布只放在 funnel 一处（以前 charts 里又放了一份，同一组图出现两次）
  if (topSales.length) charts.push({title: '“可做”里月销最高的前几个（件）', items: topSales, valueLabel: '件'});
  return {verdictChart, charts};
}
