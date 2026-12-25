// resume.mjs — 从一轮已落盘候选 + 复核文件离线续接（2026-12-11 PR-A/PR-B 收尾）
//
// 不调任何接口：读 candidates.jsonl、patent-review.json、patent-review-confirmed.json，
// 用 resumeCandidate() 重算三维状态，写 resume.json / resume.md。
// 用途：人工/agent 复核完新专利后，不重跑付费轮就能知道哪些候选变成 ready。
import fs from 'node:fs';
import {join} from 'node:path';
import {resumeCandidate} from './recompute.mjs';

export function loadJson(path, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * @param {{runDir:string, reviewPath?:string, confirmedPath?:string}} input
 * @returns {{runDir:string, rows:Array, ready:Array, counts:object}}
 */
export function resumeRun({
  runDir,
  reviewPath = 'out/patent-review.json',
  confirmedPath = 'out/patent-review-confirmed.json',
} = {}) {
  if (!runDir) throw new Error('resumeRun 需要 runDir');
  const file = join(runDir, 'candidates.jsonl');
  if (!fs.existsSync(file)) throw new Error(`没有候选落盘：${file}`);
  const candidates = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const review = loadJson(reviewPath, null);
  const confirmedArr = loadJson(confirmedPath, []);
  const confirmed = new Set(Array.isArray(confirmedArr) ? confirmedArr : Object.keys(confirmedArr ?? {}));
  const rows = candidates.map((c) => {
    const r = resumeCandidate({candidate: c, review, confirmed});
    return {
      ...r,
      title: String(c.title ?? '').slice(0, 80),
      price: c.price,
      market: c.market,
      account: c.account?.level ?? null,
      grossMarginPct: c.account?.grossMarginPct ?? null,
      queueStatus: c.queueStatus,
    };
  });
  const counts = rows.reduce((a, r) => {
    a[r.workflowStatus] = (a[r.workflowStatus] ?? 0) + 1;
    return a;
  }, {});
  return {runDir, rows, ready: rows.filter((r) => r.workflowStatus === 'ready'), counts};
}

export function writeResumeReport({runDir, result}) {
  const jsonPath = join(runDir, 'resume.json');
  fs.writeFileSync(jsonPath, `${JSON.stringify(result, null, 1)}\n`, 'utf8');
  const L = ['# 离线续接结果', ''];
  L.push(`原料：${result.rows.length} 个候选；ready ${result.ready.length} 个；耗时 0 调用。`, '');
  L.push('| ASIN | 原状态 | 续接后 | workflow | 商业 | 毛利 | 品 |', '| --- | --- | --- | --- | --- | ---: | --- |');
  for (const r of result.rows)
    L.push(
      `| ${r.asin} | ${r.patentStatus} | ${r.workflowStatus} | ${r.workflowStatus} | ${r.account ?? '—'} | ${r.grossMarginPct ?? '—'}% | ${r.title} |`,
    );
  L.push('', '> 续接只用落盘证据 + 复核文件重算，不调用任何接口；ready 只代表"选品调查结论"，不是法律不侵权证明。');
  const mdPath = join(runDir, 'resume.md');
  fs.writeFileSync(mdPath, `${L.join('\n')}\n`, 'utf8');
  return {jsonPath, mdPath};
}
