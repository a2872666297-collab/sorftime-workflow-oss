// olddata-weight-backfill-lib.mjs — olddata-weight-backfill.mjs 的离线帮助文本与结果账本读取（2026-12-18 F-008 拆出）。
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

/** --help 文案：原样保留抽样/并发/apply 选项说明 */
export function olddataWeightBackfillHelp() {
  return [
    '旧五轮 ASIN 池 → 新入口重筛 → 小批补 product_detail 重量',
    '  --limit=N    抽样补详情的个数（默认 0；只重筛不发请求）',
    '  --concurrency=N 详情并发数（默认 4，最大 8）',
    '  --apply      真的调用 product_detail；不加就只看本地重筛和样本',
    '  --seed=串    确定性抽样的种子（默认 olddata-2026-12-17）',
    '  --out=目录   产物目录（默认 out/audit/olddata-recheck-<今天>）',
    '',
    '本轮只给 100 个样本授权：先跑 --limit=100 --apply，不自动扩量。',
  ].join('\n');
}

/** 读取补查结果账本（detail-results.jsonl），按 ASIN 去重，坏行跳过 */
export function readLedger(outDir) {
  const f = join(outDir, 'detail-results.jsonl');
  const byAsin = new Map();
  if (!existsSync(f)) return {f, byAsin};
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r?.asin) byAsin.set(String(r.asin).toUpperCase(), r);
    } catch {
      /* 坏一行不影响重跑 */
    }
  }
  return {f, byAsin};
}
