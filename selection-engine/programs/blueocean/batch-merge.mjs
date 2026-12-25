// batch-merge.mjs — 多轮候选合并 + 出候选率（2026-12-12）
//
// 批量跑多组方向词后，不同轮次会重复命中同一个 ASIN，也可能各自出不同的品。
// 这里只做纯计算：按 ASIN 合并、保留最好状态、统计每轮/每积分出了几个。
// 不调接口、不读文件，方便离线测试。

const STATUS_RANK = {passed: 5, qualified: 4, manual: 3, paused: 2, rejected: 1};

import {materialFit} from '../../economics/quote-fit.mjs';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

/** 一个候选在一轮里值多少分：状态优先，其次毛利，最后净利 */
function score(c) {
  const st = STATUS_RANK[String(c.queueStatus ?? '')] ?? 0;
  const margin = num(c.account?.grossMarginPct ?? c.grossMarginPct) ?? -999;
  const net = num(c.account?.netAfterAd ?? c.netAfterAd) ?? -999;
  return st * 100000 + margin * 100 + net;
}

/**
 * @param {Array<{label:string, runDir:string, credits:number, candidates:Array}>} rounds
 * @returns {{merged:Array, stats:object}}
 */
export function mergeCandidates(rounds = []) {
  const byAsin = new Map();
  let totalCredits = 0;
  let totalCandidates = 0;
  let totalPassed = 0;
  const perRound = [];

  for (const r of rounds) {
    const credits = num(r.credits) ?? 0;
    totalCredits += credits;
    const cands = Array.isArray(r.candidates) ? r.candidates : [];
    totalCandidates += cands.length;
    const passed = cands.filter((c) => c.queueStatus === 'passed').length;
    totalPassed += passed;
    perRound.push({label: r.label, runDir: r.runDir ?? null, credits, candidates: cands.length, passed});

    for (const c of cands) {
      const asin = String(c.asin ?? '').trim();
      if (!asin) continue;
      const prev = byAsin.get(asin);
      const entry = {
        asin,
        title: c.title ?? prev?.title ?? null,
        market: c.market ?? prev?.market ?? null,
        price: num(c.price) ?? prev?.price ?? null,
        queueStatus: c.queueStatus ?? prev?.queueStatus ?? null,
        workflowStatus: c.workflowStatus ?? prev?.workflowStatus ?? null,
        marginPct: num(c.account?.grossMarginPct ?? c.grossMarginPct) ?? prev?.marginPct ?? null,
        netAfterAd: num(c.account?.netAfterAd ?? c.netAfterAd) ?? prev?.netAfterAd ?? null,
        quoteTitle: c.account?.quote?.title ?? prev?.quoteTitle ?? null,
        rounds: [...(prev?.rounds ?? []), r.label],
        runs: [...(prev?.runs ?? []), r.runDir ?? null].filter(Boolean),
        best: prev?.best ?? c,
      };
      if (!prev || score(c) > score(prev.best)) entry.best = c;
      const mf = materialFit(entry.quoteTitle, entry.title);
      entry.materialMismatch = mf.fit === 'mismatch';
      byAsin.set(asin, entry);
    }
  }

  const merged = [...byAsin.values()].sort((a, b) => {
    const sa = STATUS_RANK[String(a.best.queueStatus ?? '')] ?? 0;
    const sb = STATUS_RANK[String(b.best.queueStatus ?? '')] ?? 0;
    if (sb !== sa) return sb - sa;
    return (b.marginPct ?? -999) - (a.marginPct ?? -999);
  });
  const distinctPassed = merged.filter((m) => m.best.queueStatus === 'passed').length;
  const distinctClean = merged.filter(
    (m) => m.best.queueStatus === 'passed' && !m.materialMismatch && (m.marginPct === null || m.marginPct >= 0),
  ).length;
  const distinctReady = merged.filter((m) => m.best.workflowStatus === 'ready').length;
  const categories = [...new Set(merged.map((m) => m.market).filter(Boolean))];

  return {
    merged,
    stats: {
      rounds: rounds.length,
      totalCredits,
      totalCandidates,
      totalPassed,
      distinctCandidates: merged.length,
      distinctPassed,
      distinctClean,
      distinctReady,
      categories,
      perRound,
      creditsPerCandidate: merged.length ? Math.round(totalCredits / merged.length) : null,
      creditsPerPassed: distinctPassed ? Math.round(totalCredits / distinctPassed) : null,
      roundsPerPassed: distinctPassed ? Math.round((rounds.length / distinctPassed) * 10) / 10 : null,
      creditsPerClean: distinctClean ? Math.round(totalCredits / distinctClean) : null,
      roundsPerClean: distinctClean ? Math.round((rounds.length / distinctClean) * 10) / 10 : null,
    },
  };
}

/** 合并结果的 markdown（给报告用） */
export function mergeMarkdown(merged = [], stats = {}) {
  const L = ['# 批量轮次合并结果', ''];
  L.push(
    `- 轮次：${stats.rounds ?? 0}｜总积分：${stats.totalCredits ?? 0}｜去重候选：${stats.distinctCandidates ?? 0}`,
  );
  L.push(
    `- 去重合格（passed）：${stats.distinctPassed ?? 0}｜干净可做：${stats.distinctClean ?? 0}｜workflow ready：${stats.distinctReady ?? 0}｜涉及类目：${stats.categories?.length ?? 0}`,
  );
  L.push(
    `- 出候选率：每 ${stats.creditsPerClean ?? '?'} 积分 1 个干净候选；每 ${stats.roundsPerClean ?? '?'} 轮 1 个（合格口径：每 ${stats.creditsPerPassed ?? '?'} 积分 / 每 ${stats.roundsPerPassed ?? '?'} 轮）`,
  );
  L.push('', '| ASIN | 类目 | 状态 | 毛利 | 扣广告 | 口径 | 出现轮次 |');
  L.push('| --- | --- | --- | ---: | ---: | --- | --- |');
  for (const m of merged) {
    const caveat = m.materialMismatch ? '报价材质不符' : m.marginPct !== null && m.marginPct < 0 ? '毛利为负' : '正常';
    L.push(
      `| ${m.asin} | ${m.market ?? '-'} | ${m.best?.queueStatus ?? '-'} | ${m.marginPct ?? '-'}% | ${m.netAfterAd ?? '-'} | ${caveat} | ${m.rounds.join('、')} |`,
    );
  }
  for (const m of merged) {
    L.push(
      `| ${m.asin} | ${m.market ?? '-'} | ${m.best?.queueStatus ?? '-'} | ${m.marginPct ?? '-'}% | ${m.netAfterAd ?? '-'} | ${m.rounds.join('、')} |`,
    );
  }
  if (stats.perRound?.length) {
    L.push('', '## 每轮明细', '', '| 轮次 | 候选 | 合格 | 积分 | 产物目录 |', '| --- | ---: | ---: | ---: | --- |');
    for (const r of stats.perRound)
      L.push(`| ${r.label} | ${r.candidates} | ${r.passed} | ${r.credits} | ${r.runDir ?? '-'} |`);
  }
  L.push('');
  return L;
}
