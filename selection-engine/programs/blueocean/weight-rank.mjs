// weight-rank.mjs — 补完重量/变体/认证后、进账前，本地模型决定先算谁。
// 只看已核过的字段；不改硬门、不删候选。失败时保持程序顺序。
import {blueoceanWeightRankInput} from '../../local/tasks.mjs';
import {rankByLocalModel} from './local-rank.mjs';

/**
 * @param {Array<object>} picks
 * @param {{run?: Function, size?: number, sortFallback?: Function|null}} [opts]
 * @returns {Promise<{order:Array<object>, notes:Map<string,string>, stats:object}>}
 */
export async function rankBlueoceanWeighted(picks, {run, size = 20, sortFallback = null} = {}) {
  return rankByLocalModel(picks, {
    run,
    size,
    sortFallback,
    task: 'blueocean-weight-rank',
    buildInput: blueoceanWeightRankInput,
  });
}
