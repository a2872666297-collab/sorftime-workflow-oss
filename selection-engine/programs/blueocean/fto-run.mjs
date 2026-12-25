// fto-run.mjs — 蓝海合格候选的 FTO triage 底稿：生成/写盘 + 报告汇总行（2026-12-18 从 blueocean.mjs 拆出）
// 只读已取证据、不额外调用接口/不花积分；不是法律意见，只写缺口与待律师问题，不写“安全/不侵权”。
import {writeFtoTriage} from './fto-triage.mjs';

/**
 * 给每个合格候选生成 fto-triage/<ASIN>.md/.json，并把摘要回填到 picks / candidateData。
 * @param {{picks: Array, candidateData: Array, outDir: string, log?: Function, now?: Function}} input
 * @returns {Array} ftoTriages（与旧内联循环完全同构）
 */
export function generateRunFtoTriages({
  picks,
  candidateData,
  outDir,
  log = console.log,
  now = () => new Date().toISOString(),
}) {
  const ftoTriages = [];
  for (const p of picks) {
    try {
      const r = writeFtoTriage({outDir, candidate: p, generatedAt: now()});
      p.ftoTriage = r.summary;
      const cd = candidateData.find((x) => x.asin === p.asin);
      if (cd) cd.ftoTriage = r.summary;
      ftoTriages.push({asin: p.asin, ...r.summary});
      log(`   FTO triage ${p.asin}：${r.summary.result}｜缺口 ${r.summary.gapCount} 项｜fto-triage/${p.asin}.md`);
    } catch (e) {
      const err = {result: null, error: String(e?.message ?? e).slice(0, 160)};
      p.ftoTriage = err;
      const cd = candidateData.find((x) => x.asin === p.asin);
      if (cd) cd.ftoTriage = err;
      ftoTriages.push({asin: p.asin, ...err});
      log(`   FTO triage ${p.asin}：没生成（${err.error}）`);
    }
  }
  return ftoTriages;
}

/** 报告里的 FTO triage 底稿一节（逐字保留原 blueocean.mjs 内的行） */
/** @param {Array} ftoTriages @returns {string[]} */
export function ftoTriageLines(ftoTriages, {curlyQuotes = false} = {}) {
  const L = [];
  L.push('## FTO triage 底稿（自动生成，不是法律意见）', '');
  if (!ftoTriages.length) L.push('- 这一轮没有合格候选，未生成 FTO triage。');
  for (const t of ftoTriages) {
    if (t.error) L.push(`- ${t.asin}：没生成（${t.error}）`);
    else {
      L.push(`- **${t.asin}**：${t.result} — ${t.reason}`);
      L.push(`  - 文件：${t.file}（JSON：${t.jsonFile}）；缺口 ${t.gapCount} 项：${(t.gaps || []).join('；') || '无'}`);
    }
  }
  const quoteOpen = curlyQuotes ? '“' : '"';
  const quoteClose = curlyQuotes ? '”' : '"';
  L.push(
    '',
    '> FTO triage 是按 amazon-ip-review skill 口径生成的初筛底稿（TRO 证据表、外观覆盖缺口、自有品牌商标排查、待律师问题清单），**不是 FTO 法律意见**，不写' +
      quoteOpen +
      '不侵权/安全' +
      quoteClose +
      '；自有品牌排查要传 `--seller-brand=<品牌>`。',
    '',
  );
  return L;
}
