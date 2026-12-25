// run-output.mjs — 蓝海跑完后的输出/回执/台账/日志（2026-12-18 从 blueocean.mjs 拆出，行为不变）
//
// 1) emitHtmlReport：网页版报告（写不出来只记日志，不拖垮主流程）
// 2) recordCompletedAttempt：报告与 JSON 落盘后写“完成”回执（写失败让本轮失败，下一轮靠 started 拦）
// 3) appendSeenLedger：本轮出过的品追加进往轮台账（写失败不影响结果）
// 4) logRunSummary：产物路径与调用/积分摘要
import {appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {writeHtmlReport} from '../html-report.mjs';
import {appendAttemptLedger} from '../../runtime/progress-ledger.mjs';

/** 把这一轮结果做成单文件 HTML；写不出来只记日志，不拖垮主流程 */
export function emitHtmlReport({outDir, log = console.log}) {
  try {
    const html = writeHtmlReport(outDir);
    log(`网页版报告：${html.path}`);
  } catch (e) {
    log(`⚠️ 网页版报告没生成：${String(e?.message ?? e).slice(0, 120)}`);
  }
}

/** 报告和 JSON 都落盘后才写“完成”回执；写失败就让本轮失败 */
export function recordCompletedAttempt(
  ledgerPath,
  {experimentKey, generatedAt, runId, site, directions, qualified, newEvidence},
) {
  try {
    appendAttemptLedger(ledgerPath, {
      schema: 2,
      state: 'completed',
      keys: [experimentKey],
      at: generatedAt,
      runId: runId ?? null,
      site,
      directions,
      qualified,
      progressed: qualified > 0,
      newEvidence: newEvidence || null,
    });
  } catch (e) {
    console.error(`无进展试验台账写入失败：${String(e?.message ?? e).slice(0, 200)}`);
    throw e;
  }
}

/** 本轮出过的品追加进往轮台账（下轮标“往轮看过”；写失败不影响结果） */
export function appendSeenLedger({ledgerPath, picks, day, mode}) {
  try {
    const stamp = new Date().toISOString();
    // 档位也记一笔：以后记分牌要把不同档分开看，混在一起涨跌率会被档位结构带偏
    const ledgerLines = picks
      .map((p) =>
        JSON.stringify({
          asin: p.asin,
          day,
          ts: stamp,
          market: p.market,
          price: p.price,
          sales: p.sales,
          reviews: p.reviews,
          ...(mode ? {mode} : {}),
        }),
      )
      .join('\n');
    if (ledgerLines) appendFileSync(ledgerPath, `${ledgerLines}\n`);
  } catch {
    /* 记账失败不影响结果 */
  }
}

/** 产物路径与调用/积分摘要（与旧内联日志逐字一致） */
export function logRunSummary({outDir, calls, creditUsed, credits, log = console.log}) {
  log('');
  log(`产物：${join(outDir, 'blueocean.md')}`);
  log(`调用 ${calls} 次，实际积分约 ${credits}（内部估算 ${creditUsed}）`);
}
