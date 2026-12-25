// evals/cases/regression.mjs — 回归评估集（Regression Tasks）
//
// 原则：把每一次真实业务验收标准与历史踩过的坑固化成可重复离线评估用例，
// 同时评「结果（Outcome）」与「轨迹（Trajectory）」两层，且关键用例要求 100% 通过。
import {REGRESSION_SELECT_CASES} from './regression-select.mjs';
import {REGRESSION_SELECT_GUARD_CASES} from './regression-select-guards.mjs';
import {REGRESSION_DIVE_GRAPH_CASES} from './regression-dive-graph.mjs';
import {REGRESSION_RUNTIME_GUARD_CASES} from './regression-runtime-guards.mjs';
import {REGRESSION_DATA_GUARD_CASES} from './regression-data-guards.mjs';

/** @type {Array<{id:string, name:string, category:string, critical:boolean, run:()=>Promise<{outcomeOk:boolean, trajectoryOk:boolean, sideEffectErrors?:number, toolCalls?:number, details?:string[]}>}>} */
export const REGRESSION_CASES = Object.freeze([
  ...REGRESSION_SELECT_CASES,
  ...REGRESSION_SELECT_GUARD_CASES,
  ...REGRESSION_DIVE_GRAPH_CASES,
  ...REGRESSION_RUNTIME_GUARD_CASES,
  ...REGRESSION_DATA_GUARD_CASES,
]);
