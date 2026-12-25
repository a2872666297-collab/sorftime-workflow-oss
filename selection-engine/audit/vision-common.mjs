// audit/vision-common.mjs — 看图桥接与视觉复核脚本共用的候选/主图读取
import fs from 'node:fs';

/** 从 blueocean.json 的过闸类目行建立 ASIN → 主图 Map */
export function imageByAsinOf(bo) {
  const imageByAsin = new Map();
  for (const m of bo?.passedMarkets ?? [])
    for (const r of m.rows ?? []) if (r?.asin && r?.main_image) imageByAsin.set(String(r.asin), r.main_image);
  return imageByAsin;
}

/** 读取 candidates.jsonl（每行一条 JSON） */
export function readCandidateRecords(candFile) {
  return fs
    .readFileSync(candFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}
