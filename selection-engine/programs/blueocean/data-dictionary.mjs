// data-dictionary.mjs — 蓝海口径字典（阶段 0，2026-12-23 用户确认）
//
// 目的：报告/JSON 里每个数字都能查到"属于谁、从哪来、多长的窗口、什么单位、原始还是推算、缺了怎么标"。
// 纪律（用户 2026-12-23 定调）：
//   · 实体粒度写死：category / parent_asin / child_asin / keyword / variant —— 关键词级字段禁止当 ASIN 用；
//   · 原始值（raw）与推算值（derived）分开，推算值不得覆盖接口原值；
//   · 缺失语义：null=没取到；-1 / -9999=接口哨兵（不是 0）；0=真实零。三者不许写成同一个数；
//   · 结论四态：passed / dropped / pending / unavailable，四者互斥，不许把"没数据"当"通过/淘汰"。
// 本文件只定义口径与常量，不发请求、不花积分。

export const RESULT_STATES = Object.freeze({
  passed: 'passed',
  dropped: 'dropped',
  pending: 'pending',
  unavailable: 'unavailable',
});

export const RESULT_STATE_LABELS = Object.freeze({
  passed: '通过',
  dropped: '淘汰',
  pending: '待核实',
  unavailable: '接口失败/数据不可得',
});

/** 四态是否互斥合法（写报告/JSON 前调用；非法值直接抛错，防止静默写错） */
export function assertResultState(state) {
  if (!Object.prototype.hasOwnProperty.call(RESULT_STATES, state))
    throw new Error(`未知结论状态：${String(state)}（只允许 passed / dropped / pending / unavailable）`);
  return state;
}

/** 缺失值语义：区分 0（真实零）、null（没取到）、哨兵（-1 / -9999） */
export function missingKind(v) {
  if (v === null || v === undefined || v === '') return 'missing';
  const n = Number(v);
  if (Number.isFinite(n) && (n === -1 || n === -9999)) return 'sentinel';
  return 'value';
}

/**
 * @typedef {{key:string,label:string,entity:'category'|'parent_asin'|'child_asin'|'keyword'|'variant'|'listing',
 *   source:{tool:string,field:string,site?:string},window:string,unit:string,currency?:string,
 *   kind:'raw'|'derived'|'estimate',missing:string,usedIn:{gate:boolean,rank:boolean,report:boolean}}} MetricSpec
 */
/** @type {MetricSpec[]} */ import {CORE_DICTIONARY} from './data-dictionary-core.mjs';
import {EXTRA_DICTIONARY} from './data-dictionary-extra.mjs';

export const DATA_DICTIONARY = [...CORE_DICTIONARY, ...EXTRA_DICTIONARY];

const BY_KEY = new Map(DATA_DICTIONARY.map((m) => [m.key, m]));
export function metricSpec(key) {
  return BY_KEY.get(key) ?? null;
}

/** Markdown 字典（docs/蓝海数据字典.md 由本函数生成，别手改；生成命令见 docs/蓝海数据字典.md 头部） */
export function dictionaryMarkdown() {
  const L = [
    '# 蓝海数据字典（由代码生成，别手改）',
    '',
    "> 生成：`node --input-type=module -e \"import('node:fs').then(fs=>import('./selection-engine/programs/blueocean/data-dictionary.mjs').then(m=>fs.writeFileSync('docs/蓝海数据字典.md', m.dictionaryMarkdown())))\"`；源头：`selection-engine/programs/blueocean/data-dictionary.mjs`（2026-12-23 阶段 0）。",
    '> 规则：实体粒度写死（category / parent_asin / child_asin / keyword）；原始（raw）与推算（derived）分开；`null`=没取到、`-1`/`-9999`=哨兵（不是 0）、`0`=真实零；结论四态：通过 / 淘汰 / 待核实 / 接口失败或数据不可得。',
    '',
    '| 指标 key | 中文名 | 实体 | 来源接口 | 字段 | 窗口 | 单位 | 原始/推算 | 缺失语义 | 门槛 | 排序 | 报告 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...DATA_DICTIONARY.map(
      (m) =>
        `| ${m.key} | ${m.label} | ${m.entity} | ${m.source.tool} | ${m.source.field} | ${m.window} | ${m.unit} | ${m.kind} | ${m.missing} | ${m.usedIn.gate ? '✓' : '—'} | ${m.usedIn.rank ? '✓' : '—'} | ${m.usedIn.report ? '✓' : '—'} |`,
    ),
    '',
    '## 四态枚举',
    '',
    ...Object.entries(RESULT_STATE_LABELS).map(([k, v]) => `- \`${k}\`：${v}`),
    '',
  ];
  return L.join('\n');
}
