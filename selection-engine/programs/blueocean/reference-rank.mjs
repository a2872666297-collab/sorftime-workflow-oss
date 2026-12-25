// reference-rank.mjs — 蓝海硬门都过完后的参考物，交给本地模型排先后。
//
// 这里只改顺序和给一句理由，不增加/删除候选，也不让模型写数字。本地模型没跑成（unavailable 等）
// 未传 sortFallback 时保持程序原顺序；传了则按统一程序参考分兜底并如实返回 ok:false，不冒充"模型排过了"。
import {blueoceanReferenceRankInput} from '../../local/tasks.mjs';
import {rankByLocalModel} from './local-rank.mjs';

/**
 * @param {Array<object>} picks
 * @param {{run?: Function, size?: number, sortFallback?: Function|null}} [opts]
 * @returns {Promise<{order:Array<object>, notes:Map<string,string>, stats:object}>}
 */
export async function rankBlueoceanReferences(picks, {run, size = 20, sortFallback = null} = {}) {
  return rankByLocalModel(picks, {
    run,
    size,
    sortFallback,
    task: 'blueocean-reference-rank',
    buildInput: blueoceanReferenceRankInput,
  });
}
