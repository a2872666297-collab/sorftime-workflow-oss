// accounted.mjs — 日报的「算过账的品」一节：把最近几天各轮选品算出来的单件账摆进日报
//
// 为什么有这一节（2026-12-08）：选品的深挖算账（stageEconomics）从这天起亚马逊以外也能算了
// （退货率按行业基准估、广告数据没有只提醒、重量 / 履约费可人工给，见 docs/架构欠账.md 第十五节），
// 但这些账只落在各轮选品的输出目录（out/boards/<日期>/select-<名字>/select.json 的 candidates[].econ）里，
// 日报看不到。利润看板（profit.mjs）只收平台原生利润锚点（实测），模型估的账不能混进去——
// 所以单独一节，标题和首句写明"模型估的，不是平台实测"，与实测榜物理分开。
//
// 数据全部本地读，0 积分：只扫 select-<名字>/select.json，不发任何请求。
// 只收"账算成了"的行（status=ok 且毛利率、毛利额都是数）。毛利为负也算算成了——账算出来是亏的也是结果，
// 摆在各平台表的最后、标上"亏"，行上的假设照列（负毛利多半是重量 / 费用被放大出来的，看假设就知道该不该当真；
// 2026-12-08 真跑：沃尔玛两行账因为货架 listing 上的重量 18–50kg 算成大负数，只计数不进表的话，这天唯一的非亚马逊账就看不见了）。
// 没算成的（撞调用上限、缺货源报价等）单列计数并写原因，不混进来。
//
// 纪律：只摆事实，不下"值得做"的结论；过筛的品叫"线索"；先后不是推荐强度；
// 按平台分组，不同币种不混、不折算（毛利额按美元口径——非美元站的售价在选品算账时已按
// economics/config.mjs 带日期的汇率假设折成美元，本节不做任何换算，只把单位印清楚）；
// 跨平台不横比绝对值（见 knowledge/comparability.mjs，各平台样本窗口与口径不同）。

import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fmtMoney, fmtPct, mdTable} from './format.mjs';

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 往回看几天的选品轮次（含报告日）。天数是常量，改这里就改口径；报告里会把这个范围印出来 */
export const ACCOUNTED_WINDOW_DAYS = 3;
/** 本节的标题：自检按这段文字认节，改了标题要同步改 brief/flow.mjs 的自检清单 */
export const ACCOUNTED_HEADING = '## 算过账的品（模型估的，不是平台实测）';
/** 报告日 + 往前 days-1 天，升序的 yyyy-MM-dd 列表（按 UTC 算，避免时区把日期挪一天） */
export function windowDates(asOf, days) {
  if (!DAY_RE.test(asOf ?? '')) throw new Error(`算账一节的报告日要是 yyyy-MM-dd，收到 ${asOf}`);
  const n = Math.max(1, days);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(end - i * 86400000).toISOString().slice(0, 10));
  return out;
}
export const short = (v, n = 60) => {
  const s = String(v ?? '').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
/**
 * 一行算账用到的人工假设，归纳成几条短话（让人一眼看出这是估的）。
 * 来源只有行上的 caveats 与 returnRate：选品行没存"退货率来源"这个结构化字段，
 * 能认出的就认，认不出的不硬猜——按三个来源的优先级（卖家给的 > 平台实测 > 行业基准）
 * 反推：有"退货率按行业基准…"的提醒就是基准估；没提醒且类目回过退货率就是平台实测；
 * 两者都不是，剩下的只有卖家给的数。
 */
export function assumptionTags(c) {
  const e = c?.econ ?? {};
  const caveats = (Array.isArray(e.caveats) ? e.caveats : []).map((s) => String(s));
  const tags = [];
  // Temu 全托管供货价账（2026-12-09）：这本账里没有退货率、广告那些口径，标签只说"账是什么账、数是谁给的、没扣什么"
  if (e.temu) {
    return [
      'Temu 全托管供货价账：收入是供货价、不是零售价',
      '供货价 / 后台扣点率 / 国内段运费是你给的数（平台没有公开费率表）',
      ...(caveats.some((s) => s.startsWith('重量按你给的假设')) ? ['重量按人工假设'] : []),
      ...(caveats.some((s) => s.includes('平台运费没给')) ? ['平台运费没给：扣点按零售价全额算（偏高估）'] : []),
      '没扣包材、售后扣款、滞销损失、资金占用',
    ];
  }
  const returnCaveat = caveats.find((s) => s.startsWith('退货率按'));
  if (returnCaveat) tags.push(/行业/.test(returnCaveat) ? '退货率按行业基准估（不是平台实测）' : '退货率按给定的假设');
  else if (isNum(c.returnRate)) tags.push('退货率按平台实测（类目接口回的）');
  else tags.push('退货率按卖家给的数');
  if (caveats.some((s) => s.startsWith('重量按你给的假设'))) tags.push('重量按人工假设');
  else if (caveats.some((s) => s.startsWith('运费按本品实测重量'))) tags.push('重量按 listing 实测');
  if (caveats.some((s) => s.includes('履约费按你给的假设'))) tags.push('履约费按人工假设');
  if (!isNum(e.adCostPerOrder)) tags.push('账里没扣广告费（平台没给广告数据）');
  else if (
    isNum(e.impliedAcosPct) &&
    (caveats.some((s) => s.includes('广告费按你给的假设算')) || String(e.adReason ?? '').includes('广告费按假设'))
  )
    tags.push(`广告费按售价 × ${e.impliedAcosPct}% 假设扣`);
  else tags.push('广告费按主词点击价 ÷ 转化率扣（假设每单都靠广告）');
  return tags;
}
/** 一行候选 → 算账行（算成了，含毛利为负的）或没算成行（带原因）。旧版 select.json 缺字段要容得住 */
export function classifyCandidate(c) {
  const e = c?.econ ?? null;
  if (e && e.status === 'ok' && isNum(e.marginPct) && isNum(e.grossProfit)) {
    return {ok: true, row: c};
  }
  if (!e || e.status === null || e.status === undefined) {
    return {ok: false, fail: {reason: '没算账（没轮到：没开深挖、撞调用上限或趋势前置跳过）', detail: null}};
  }
  if (e.status === 'ok') {
    // Temu 供货价账缺卖家给的数：1688 报价那一步是成的，账没成——原因要写缺的是哪几个数
    if (e.temu && Array.isArray(e.temu.missing) && e.temu.missing.length) {
      return {
        ok: false,
        fail: {reason: `账没算成（供货价账缺 ${short(e.temu.missing.join('、'), 40)}）`, detail: null},
      };
    }
    return {ok: false, fail: {reason: '账不完整（毛利额或毛利率缺）', detail: null}};
  }
  const why = e.error ?? (Array.isArray(e.missing) && e.missing.length ? `缺 ${e.missing.join('、')}` : '原因没记录');
  return {ok: false, fail: {reason: `账没算成（${short(why, 40)}）`, detail: null}};
}
/** 精铺跑法的三档（buildTrialPlan：主力 ≥15pt / 试款 10–15pt / 观察）按 id 回填到行上；没跑精铺就是"没分档" */
export function tierOf(trialPlan, id) {
  if (
    !trialPlan ||
    !Array.isArray(trialPlan.main) ||
    !Array.isArray(trialPlan.trial) ||
    !Array.isArray(trialPlan.watch)
  )
    return null;
  const hit = (list) => list.some((x) => String(x?.id ?? '') === String(id));
  if (hit(trialPlan.main)) return {tier: '主力'};
  if (hit(trialPlan.trial)) return {tier: '试款'};
  const w = trialPlan.watch.find((x) => String(x?.id ?? '') === String(id));
  if (w) return {tier: '观察', planReason: w.planReason ?? null};
  return null;
}
/** 一份 select.json → {rows, failed}。只认 candidates（深挖过的行）；nearMisses 没算过账，不扫 */
export function rowsOfRun(run, rel) {
  const meta = run.meta ?? {};
  const currency = meta.currency ?? 'USD';
  const base = {
    platform: meta.platform ?? 'unknown',
    preset: meta.preset ?? short(rel, 24),
    day: meta.day ?? null,
    currency,
  };
  const rows = [];
  const failed = [];
  const cands = Array.isArray(run.candidates) ? run.candidates : [];
  for (const c of cands) {
    const res = classifyCandidate(c);
    if (res.ok) {
      const e = c.econ;
      const t = tierOf(run.trialPlan, c.id) ?? {tier: '没分档'};
      const d = c.decision ?? null;
      rows.push({
        ...base,
        id: String(c.id ?? ''),
        title: short(c.title, 40),
        market: c.market ?? null,
        price: isNum(c.price) ? c.price : null,
        priceUsd: isNum(c.priceUsd) ? c.priceUsd : null,
        grossProfitUsd: e.grossProfit,
        marginPct: e.marginPct,
        // 毛利为负：账算成了、结果是亏。表里排最后、标"亏"，不算"没算成"
        loss: e.marginPct < 0,
        gapPt: isNum(e.gapPt) ? e.gapPt : null,
        adLabel: e.adLabel ?? null,
        adCostPerOrder: isNum(e.adCostPerOrder) ? e.adCostPerOrder : null,
        costBasis: e.costBasis ?? null,
        caveats: (Array.isArray(e.caveats) ? e.caveats : []).map((s) => String(s)),
        assumptions: assumptionTags(c),
        tier: t.tier,
        planReason: t.planReason ?? null,
        trialReady: c.trial?.ready === true,
        trialReason: c.trial?.reason ?? null,
        verdict: d?.verdict ?? null,
        admissionBlocked: d?.admissionBlocked === true,
        admissionReasons: Array.isArray(d?.admissionReasons) ? d.admissionReasons.map((s) => String(s)) : [],
      });
    } else {
      failed.push({...base, ...res.fail});
    }
  }
  return {rows, failed, candidateCount: cands.length};
}
/**
 * 扫 boards 根目录下最近 days 天的选品输出（out/boards/<日期>/select-<名字>/select.json），本地读，0 积分。
 * 自检产物（meta.selfcheck = true）不算进轮次：那是"走流程"的产物，不是真跑出来的账。
 * @returns {{days:number, from:string, to:string, runCount:number, selfcheckRuns:number, readErrors:string[],
 *            platforms:Map<string,{platform, label:string|null, runCount:number, rows:object[], failed:object[]}>}}
 */
export function collectAccounted({boardsRoot, asOf, days = ACCOUNTED_WINDOW_DAYS} = {}) {
  const dates = windowDates(asOf, days);
  const collected = {
    days: Math.max(1, days),
    from: dates[0],
    to: dates[dates.length - 1],
    runCount: 0,
    selfcheckRuns: 0,
    readErrors: [],
    platforms: new Map(),
  };
  if (!boardsRoot || !existsSync(boardsRoot)) {
    collected.readErrors.push(`选品输出目录不存在（${boardsRoot ?? '没给'}），这节空着——不算错，是没跑过`);
    return collected;
  }
  const group = (platform) => {
    if (!collected.platforms.has(platform))
      collected.platforms.set(platform, {platform, label: null, runCount: 0, rows: [], failed: []});
    return collected.platforms.get(platform);
  };
  for (const date of dates) {
    const dayDir = join(boardsRoot, date);
    if (!existsSync(dayDir)) continue;
    let entries;
    try {
      entries = readdirSync(dayDir, {withFileTypes: true});
    } catch (err) {
      collected.readErrors.push(`${date}/ 读不了：${short(err?.message ?? err, 80)}`);
      continue;
    }
    for (const ent of entries) {
      // 目录名 select-* 才是选品轮次；日期目录下还有 brief-selfcheck 一类别的产物，不碰
      if (!ent.isDirectory() || !ent.name.startsWith('select-')) continue;
      const file = join(dayDir, ent.name, 'select.json');
      let run;
      try {
        run = JSON.parse(readFileSync(file, 'utf8'));
      } catch (err) {
        collected.readErrors.push(`${date}/${ent.name}/select.json 读不了：${short(err?.message ?? err, 80)}`);
        continue;
      }
      if (run?.meta?.selfcheck === true) {
        collected.selfcheckRuns += 1;
        continue;
      }
      const rel = `${date}/${ent.name}`;
      const {rows, failed} = rowsOfRun(run, rel);
      const byPlatform = new Map();
      const add = (list, key) => {
        for (const r of list) {
          if (!byPlatform.has(r.platform)) byPlatform.set(r.platform, {rows: [], failed: []});
          byPlatform.get(r.platform)[key].push(r);
        }
      };
      add(rows, 'rows');
      add(failed, 'failed');
      // meta 连平台都没有的一轮（老版本输出）记到 unknown，别静默丢
      for (const [platform, lists] of byPlatform) {
        const g = group(platform);
        g.runCount += 1;
        g.rows.push(...lists.rows);
        g.failed.push(...lists.failed);
      }
      if (!byPlatform.size) {
        // 一轮没跑到深挖（candidates 空）：也记一轮，别让"跑过但没出账"看起来像"没跑过"
        const g = group(run?.meta?.platform ?? 'unknown');
        g.runCount += 1;
      }
      collected.runCount += 1;
    }
  }
  return collected;
}
/** 没算成的行按"平台 + 原因"归组计数，每档带两个具体例子（数字不能丢，但一行一个原因） */
export function groupFailed(failed) {
  const map = new Map();
  for (const f of failed) {
    const key = f.reason;
    const g = map.get(key) ?? {reason: key, count: 0, samples: []};
    g.count += 1;
    if (g.samples.length < 2 && f.detail) g.samples.push(f.detail);
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}
export const adCell = (r) => {
  const gap = isNum(r.gapPt) ? `${r.gapPt > 0 ? '+' : ''}${r.gapPt}pt` : null;
  const label = r.adLabel ?? '不可判定';
  return gap ? `${label}（${gap}）` : label;
};
export const verdictCell = (r) => {
  if (!r.verdict) return '没下结论';
  return r.admissionReasons.length ? `${r.verdict}（${r.admissionReasons.join('、')}）` : r.verdict;
};
export const priceCell = (r) => {
  const base = fmtMoney(r.price, {currency: r.currency});
  // 非美元站：售价是站点币种，账是美元口径——两个数都印，换算用的汇率假设写在节尾，不在这里折算
  if (r.currency !== 'USD' && isNum(r.priceUsd)) return `${base}（折 ${fmtMoney(r.priceUsd)}）`;
  return base;
};
export const rowCell = (r) => `${r.title}（${r.id}）`;
/** 单个平台（单币种）的行表。同平台混到两个币种时分开各一张，不混；每张表最多 limit 行，截断了要让人知道 */
export function rowsTable(rows, label, limit) {
  const currencies = [...new Set(rows.map((r) => r.currency))];
  const lines = [];
  let truncated = false;
  // 被条数上限截掉的亏行数：亏行排在最后，最容易被截没，截了要让人知道
  let hiddenLoss = 0;
  for (const cur of currencies) {
    // 毛利率降序：赚的在前、亏的（loss）自然沉到最后——只是先看谁，不是推荐强度
    const sorted = rows
      .filter((r) => r.currency === cur)
      .sort((a, b) => b.marginPct - a.marginPct || (b.gapPt ?? -1e9) - (a.gapPt ?? -1e9));
    const inCur = sorted.slice(0, Math.max(1, limit));
    if (sorted.length > inCur.length) truncated = true;
    hiddenLoss += sorted.slice(inCur.length).filter((r) => r.loss).length;
    const title = currencies.length > 1 ? `#### ${label}（${cur}）` : null;
    if (title) lines.push(title, '');
    lines.push(
      mdTable(
        ['线索', '预设', '售价', '毛利/件', '毛利率', '广告余量', '分档', '判定', '这行账的假设'],
        inCur.map((r) => [
          rowCell(r),
          r.preset,
          priceCell(r),
          fmtMoney(r.grossProfitUsd),
          `${fmtPct(r.marginPct)}${r.loss ? '（亏）' : ''}`,
          adCell(r),
          r.tier,
          verdictCell(r),
          r.assumptions.join('；'),
        ]),
      ),
      '',
    );
    for (const r of inCur) {
      const bits = [];
      if (r.loss) bits.push('账算出来是亏的：先看这行账的假设站不站得住（重量、费用是不是被放大了）');
      if (r.tier === '观察' && r.planReason) bits.push(`观察档原因：${r.planReason}`);
      if (r.trialReady === false && r.trialReason) bits.push(`没进试水清单：${r.trialReason}`);
      if (bits.length) lines.push(`- ${rowCell(r)}：${bits.join('；')}`);
    }
    if (inCur.some((r) => r.loss || (r.tier === '观察' && r.planReason) || r.trialReady === false)) lines.push('');
  }
  return {lines, truncated, hiddenLoss};
}

/**
 * 组装「算过账的品」一节（纯函数：吃 collectAccounted 的结果）。
 * @param {object} collected collectAccounted 的返回
 * @param {{all?:object[], limit?:number}} [opts] all = loadPlatforms 的结果（拿平台中文名）；limit = 每张表最多几行
 * @returns {{heading:string, conclusion:string, markdown:string, json:object}}
 */
export function buildAccountedSection(collected, {all = [], limit = 10} = {}) {
  const {days, from, to, runCount, selfcheckRuns, readErrors} = collected;
  const labelOf = new Map(all.map((d) => [d.platform, d.label]));
  const groups = [...collected.platforms.values()].map((g) => ({...g, label: labelOf.get(g.platform) ?? g.platform}));
  const rowCount = groups.reduce((n, g) => n + g.rows.length, 0);
  // 亏行（毛利为负）是算成了的账，算在 rowCount 里；单独数出来是为了在标题和首句里说清
  const lossCount = groups.reduce((n, g) => n + g.rows.filter((r) => r.loss).length, 0);
  const failedCount = groups.reduce((n, g) => n + g.failed.length, 0);
  const noAccount = all
    .filter((d) => !collected.platforms.has(d.platform))
    .map((d) => ({platform: d.platform, label: d.label}));

  const parts = [];
  parts.push(
    `最近 ${days} 天（${from} ~ ${to}）扫到 ${runCount} 轮选品输出，${rowCount} 行账算成了${lossCount ? `（其中 ${lossCount} 行毛利为负，摆在各平台表的最后）` : ''}；没算成的 ${failedCount} 行单列计数。`,
  );

  const lines = [];
  // 收不定长的参数：push(a, b) 与 push(...行数组) 都要整段进去，之前只收一个参数把尾部空行吞了
  const push = (...ss) => lines.push(...(ss.length ? ss : ['']));
  push(ACCOUNTED_HEADING);
  push();
  push(`> **这节是模型估的账，不是平台实测**：${parts[0]}`);
  push();
  push(
    '数据来自各轮选品落盘的算账行（out/boards/<日期>/select-*/select.json），本地读、不发请求。' +
      '和上面「利润看板」的平台实测利润锚点是两份数据，不许混着读；账算成了也不代表值得做——过筛的品叫**线索**，先后不是推荐强度。',
  );
  push();

  if (runCount === 0) {
    push(
      `这段日子没有找到选品轮次的算账输出（${from} ~ ${to} 的 out/boards/<日期>/select-*/）。没算过不等于没有机会，也不补 0。`,
    );
    push();
  }

  for (const g of groups) {
    if (!g.rows.length && !g.failed.length) {
      push(`### ${g.label}（${g.runCount} 轮选品，没有品进算账）`);
      push();
      push('这轮跑到深挖之前的候选是 0：不是账没算成，是这轮没有品轮到算账。');
      push();
      continue;
    }
    const gLoss = g.rows.filter((r) => r.loss).length;
    push(`### ${g.label}（${g.rows.length} 行${gLoss ? `，其中 ${gLoss} 行亏` : ''}，来自 ${g.runCount} 轮选品）`);
    push();
    if (g.rows.length) {
      const {lines: tableLines, truncated, hiddenLoss} = rowsTable(g.rows, g.label, limit);
      push(...tableLines);
      if (truncated)
        push(
          `（共 ${g.rows.length} 行，每个币种只列毛利率最高的前 ${limit} 行${hiddenLoss ? `；另有 ${hiddenLoss} 行亏没列出来` : ''}）`,
          '',
        );
    } else {
      push(
        `${g.runCount > 1 ? `这 ${g.runCount} 轮` : '这轮'}的账一行都没算成（原因见下面"没算成"），不拿没算成的行充数。`,
      );
      push();
    }
  }

  if (failedCount) {
    push(`### 没算成 / 没算上的（${failedCount} 行，不混进上表）`);
    push();
    const rows = groups.flatMap((g) =>
      groupFailed(g.failed).map((f) => [g.label, f.count, f.reason, f.samples.join('；') || '—']),
    );
    push(mdTable(['平台', '行数', '原因', '例子'], rows));
    push();
  }

  if (noAccount.length) {
    push('### 本期没算过的平台');
    push();
    push(
      `${noAccount.map((p) => p.label).join('、')}：最近 ${days} 天（${from} ~ ${to}）没有算过账的选品轮次（没跑或没开深挖）。` +
        '没算过不等于没有机会，也不补 0。',
    );
    push();
  }

  if (selfcheckRuns)
    push(`另有 ${selfcheckRuns} 份自检产物（select-selfcheck）没算进本节：那是流程自检的落盘，不是真跑出来的账。`, '');
  if (readErrors.length) {
    push(`有 ${readErrors.length} 份选品输出读不了（不影响其余各节）：`);
    for (const e of readErrors.slice(0, 5)) push(`- ${e}`);
    push();
  }
  push(
    '毛利、毛利率按美元口径：非美元站的售价在选品算账时按当时的汇率折成美元（2026-12-11 起必须联网取实时汇率；更早的轮次用的是当时的固定假设，明细看各轮选品报告）。' +
      '各平台的账摆在一起不构成跨平台对比——样本窗口与口径不同，别横比绝对值。',
  );
  push();

  const conclusion = parts[0];
  const json = {
    days,
    from,
    to,
    conclusion,
    runCount,
    selfcheckRuns,
    readErrors,
    platforms: groups.map((g) => ({
      platform: g.platform,
      label: g.label,
      runCount: g.runCount,
      rowCount: g.rows.length,
      lossCount: g.rows.filter((r) => r.loss).length,
      currencies: [...new Set(g.rows.map((r) => r.currency))],
      rows: g.rows,
      failed: groupFailed(g.failed),
      failedRowCount: g.failed.length,
    })),
    rowCount,
    lossCount,
    failedRowCount: failedCount,
    noAccount,
  };
  return {heading: ACCOUNTED_HEADING, conclusion, markdown: lines.join('\n'), json};
}
