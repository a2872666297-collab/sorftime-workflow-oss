// programs/stage/flow.mjs — 环节剧本执行器（2026-12-02）
//
// 做的事只有四步：取数据 → 逐条判线 → 出三档结论 → 给"该改什么 / 什么时候撤"。
// 判线规则跟选品卡一致（这里不另立一套）：
//   否决线不过 → 重做；参考线过不去且差一半以上 → 需改（不是判死）；其余过线 → 合格。
// 纪律：缺数据一律 unknown（进"去核"清单），不补 0、不当通过。

import {readValue} from '../select/card.mjs';
import {redditSearch, quoraSearch} from '../../platforms/social/index.mjs';
import {num, shortfallOf} from './metrics.mjs';
import {stageValue} from './values.mjs';
import {collectStageDataWith} from './collect.mjs';

export {
  pairCount,
  bulletCountOf,
  trafficRows,
  attrValueOf,
  walmartAttrOf,
  hasKeyword,
  bulletTexts,
  ageMonthsOf,
  growthPctOf,
  shortfallOf,
} from './metrics.mjs';
export {stageValue};

/** 环节上下文取数（社交检索依赖由入口保留，避免新模块直连平台模块） */
export async function collectStageData(args) {
  return collectStageDataWith(args, {redditSearch, quoraSearch});
}

/**
 * 判一个环节：逐条线 → 三档。
 * @returns {{verdict:'pass'|'near'|'fail', label:string, lines:Array, fixes:Array, verify:Array, counts:object}}
 */
export function evaluateStage(stage, ctx) {
  const lines = [];
  // 平台差异线（2026-12-02）：Walmart 用 LQS 口径（图≥4、属性填满、描述 150 词），Shopee 用图片+券+评分口径；
  // 没配平台线的环节退回通用线，不硬套亚马逊的线。
  const platform = String(ctx?.options?.platform ?? 'amazon').toLowerCase();
  const activeLines = stage.platformLines?.[platform] ?? stage.lines;
  for (const line of activeLines) {
    const value =
      line.read?.from === 'stage'
        ? stageValue(ctx, line.read.path)
        : readValue(line.read, {candidate: ctx?.product ?? {}, market: null, meta: {}}).value;
    // 阈值可以是静态的，也可以从本次参数算（例如"每单广告费 ≤ 毛利率"：毛利率靠 --margin-pct 给，
    // 没给就退回兜底线并在报告里写明）。不许悄悄用一个和用户情况无关的数。
    const threshold =
      line.thresholdFrom === 'options.marginPct' ? (num(ctx?.options?.marginPct) ?? num(line.value)) : num(line.value);
    const thresholdFromArg = line.thresholdFrom === 'options.marginPct' && num(ctx?.options?.marginPct) !== null;
    const status =
      value === null || value === undefined
        ? 'unknown'
        : line.op === 'bool'
          ? value
            ? 'pass'
            : 'fail'
          : num(value) === null || threshold === null
            ? 'unknown'
            : line.op === 'max'
              ? num(value) <= threshold
                ? 'pass'
                : 'fail'
              : line.op === 'min'
                ? num(value) >= threshold
                  ? 'pass'
                  : 'fail'
                : 'unknown';
    const ratio = status === 'fail' ? shortfallOf({...line, value: threshold}, value) : null;
    lines.push({
      key: line.key,
      label: line.label,
      kind: line.kind,
      op: line.op,
      unit: line.unit,
      value: value === undefined ? null : value,
      threshold: threshold ?? line.value ?? null,
      thresholdFromArg,
      status,
      ratio,
      source: line.source,
      fix: line.fix ?? null,
      how: line.how ?? null,
      ifUnverified: line.ifUnverified ?? null,
    });
  }
  const vetoFail = lines.filter((x) => x.status === 'fail' && x.kind === '否决');
  const refFail = lines.filter((x) => x.status === 'fail' && x.kind === '参考');
  const farFail = refFail.filter((x) => x.ratio !== null && x.ratio >= 0.5);
  const verdict = vetoFail.length ? 'fail' : refFail.length ? 'near' : 'pass';
  const labels = stage.verdicts ?? {pass: '合格', near: '擦线', fail: '不合格'};
  const counts0 = {
    pass: lines.filter((x) => x.status === 'pass').length,
    fail: lines.filter((x) => x.status === 'fail').length,
    unknown: lines.filter((x) => x.status === 'unknown').length,
    vetoFail: vetoFail.length,
    farFail: farFail.length,
  };
  // 没采到的线多于判出来的线：不能报"合格"（那等于拿 1 条线冒充 5 条结论）。
  // 单独给一个"判不了"标签，理由写"数据没采到"，不是"东西好"。
  const mostlyUnknown = counts0.unknown >= 2 && counts0.unknown > counts0.pass + counts0.fail;
  const finalVerdict = mostlyUnknown ? 'unknown' : verdict;
  const finalLabel = mostlyUnknown ? (stage.verdicts?.insufficient ?? '判不了（数据不够）') : labels[verdict];
  // 该改什么：否决项最优先，其次差得最多的参考项
  const fixes = [...vetoFail, ...refFail.sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))].map((x) => ({
    label: x.label,
    value: x.value,
    threshold: x.threshold,
    unit: x.unit,
    ratio: x.ratio,
    kind: x.kind,
    fix: x.fix,
  }));
  const verify = lines
    .filter((x) => x.status === 'unknown')
    .map((x) => ({label: x.label, how: x.how, ifUnverified: x.ifUnverified}));
  return {
    verdict: finalVerdict,
    label: finalLabel,
    lines,
    fixes,
    verify,
    counts: counts0,
  };
}

const fmt = (v, unit) =>
  v === null || v === undefined ? '缺' : `${typeof v === 'number' ? Math.round(v * 10) / 10 : v}${unit ?? ''}`;

/** 渲染成 markdown（跟选品报告同样结构：结论 → 判据 → 动作 → 退出 → 口径） */
export function renderStage(stage, result, {id = '', platform = '', day = '', errors = []} = {}) {
  const L = [];
  L.push(`# ${stage.name} · ${id}（${platform}）`, '');
  L.push(`跑批日期：${day}。问题：${stage.question}`, '');
  L.push(`## 结论：**${result.label}**`, '');
  const why = result.counts.vetoFail
    ? `有 ${result.counts.vetoFail} 条硬要求没过（${result.fixes
        .filter((f) => f.kind === '否决')
        .map((f) => f.label)
        .join('、')}）——这不是优化问题，是还没构成一条完整 listing`
    : result.counts.fail
      ? `${result.counts.fail} 条没过线，其中 ${result.counts.farFail} 条差一半以上；补齐这些再谈推广`
      : '现有判据线都过了；能不能卖得动还要看价格、流量和竞争（不在本环节判断范围）';
  L.push(`- ${why}`);
  L.push(`- 过线 ${result.counts.pass} 条 / 不过 ${result.counts.fail} 条 / 没采到 ${result.counts.unknown} 条`, '');
  L.push('## 逐条判据', '');
  L.push('| 判据 | 实测 | 线 | 结果 | 差多少 | 出处 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  for (const x of result.lines) {
    const mark =
      x.status === 'pass' ? '过' : x.status === 'fail' ? (x.kind === '否决' ? '**否决**' : '不过') : '没采到';
    const gap = x.ratio === null ? '—' : `${Math.round(x.ratio * 100)}%`;
    L.push(
      `| ${x.label} | ${fmt(x.value, x.unit)} | ${x.op === 'bool' ? '要有' : `${x.op === 'max' ? '≤' : '≥'}${fmt(x.threshold, x.unit)}`} | ${mark} | ${gap} | ${x.source ?? ''} |`,
    );
  }
  L.push('');
  L.push('## 该改什么（按影响排序，一次只改 1–2 项）', '');
  if (!result.fixes.length) L.push('- 没有要改的：现有判据都过了。接下来看价格/流量/竞争，不在本环节。', '');
  for (const f of result.fixes)
    L.push(
      `- **${f.label}**（${fmt(f.value, f.unit)} → 目标 ${f.op === 'max' ? '≤' : '≥'}${fmt(f.threshold, f.unit)}）：${f.fix ?? '按出处口径调整'}`,
    );
  L.push('');
  L.push('## 节奏', '');
  L.push(`- ${stage.cadence.when}`);
  L.push(`- 看什么：${stage.cadence.check}`);
  L.push(`- ${stage.cadence.note}`, '');
  L.push('## 什么时候撤', '');
  for (const e of stage.exits) L.push(`- ${e.condition} → **${e.action}**`);
  L.push('');
  const verifyRows = [
    ...result.verify,
    ...(stage.unreachable ?? []).map((u) => ({label: '本环节拿不到', how: u, ifUnverified: '接口不给，只能人工看'})),
  ];
  if (verifyRows.length) {
    L.push('## 去核这几条', '');
    L.push('| 核什么 | 怎么核 | 核不到会怎样 |');
    L.push('| --- | --- | --- |');
    for (const v of verifyRows) L.push(`| ${v.label} | ${v.how ?? ''} | ${v.ifUnverified ?? ''} |`);
    L.push('');
  }
  if (errors.length) {
    L.push('## 数据自检', '');
    for (const e of errors) L.push(`- ${e.step}：${e.error}`);
    L.push('');
  }
  L.push('## 口径说明', '');
  for (const s of stage.sources ?? []) L.push(`- ${s.what}`);
  L.push('');
  return L.join('\n');
}
