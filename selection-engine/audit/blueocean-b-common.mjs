// audit/blueocean-b-common.mjs — B 级蓝海候选补查脚本共用：定位候选与查余额（不写回原快照）
import fs from 'node:fs';
import {join} from 'node:path';

const B_RUN_DIR_REL = 'out/blueocean/2026-12-17-US-2026-12-17-r1';

/** 读 B 级补查固定轮次的候选，校验存在且在待核状态 */
export function loadBlueoceanBCandidate(repoRoot, asin, usage) {
  if (!asin) {
    console.log(usage);
    process.exit(2);
  }
  const runDir = join(repoRoot, B_RUN_DIR_REL);
  const candidates = fs
    .readFileSync(join(runDir, 'candidates.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  const c = candidates.find((x) => x.asin === asin);
  if (!c) throw new Error(`找不到候选 ${asin}`);
  if (c.queueStatus !== 'manual') throw new Error(`${asin} 不是待核候选（${c.queueStatus}）`);
  return {runDir, c};
}

/** 查一次余额（查不到返回 null，不吞其它行为） */
export async function readCreditLeft(guardedCall) {
  try {
    const r = await guardedCall('common_usage_query', {});
    return Number(r?.data?.credit_left ?? r?.credit_left);
  } catch {
    return null;
  }
}
