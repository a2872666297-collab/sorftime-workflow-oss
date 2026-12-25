// writeback.mjs — 蓝海跑完后的“写回补录”唯一可复现入口（2026-12-18 审计修 F-001）
//
// 以前 postRunWriteback 只在仓库外手工改 blueocean.json / candidates.jsonl，不重新渲染 md，
// 结果同目录 md 写“合格候选 0 个”、json / html 写“1 个”。现在统一走这里：
//   1) 备份原文件到 out/audit/writeback-backups/<run>-<时间戳>/；
//   2) 按 patch 改 blueocean.json（picks 的 set 字段 + postRunWriteback 元信息）；
//   3) 从同一份最终 JSON 重算派生计数（funnel.released / queue.counts.*）；
//   4) 重新生成 evidence-index.json、blueocean.md（markdown.mjs）、report.html（html-report.mjs）；
//   5) 跑一致性检查；有问题就抛错。
// patch 形状：
//   {
//     "meta": {"at": "...", "kind": "...", "reason": "...", "creditsThisAction": 0, "evidence": {...}},
//     "picks": [{"asin": "B0...", "set": {...要写到 pick 上的字段...}}]
//   }
// 不给 patch 就是“只按最终 JSON 重新渲染”（修复已写回但 md 没跟上的轮次）。
import {copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildEvidenceIndex} from './evidence-index.mjs';
import {writeHtmlReport} from '../html-report.mjs';
import {renderBlueoceanMarkdown, summaryOf} from './markdown.mjs';
import {blueoceanConsistencyIssues} from './consistency.mjs';
import {buildStageReviews} from './stage-review.mjs';
import {buildPatentDeepReview} from './auto-patent-deep.mjs';
import {renderPatentDeepReviewMarkdown, freshAutoPatentDeepSummary} from './auto-patent-deep-render.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const FILES = ['blueocean.json', 'blueocean.md', 'evidence-index.json', 'report.html', 'candidates.jsonl'];

/**
 * @param {{runDir: string, patch?: object|null, now?: Date, html?: boolean, backup?: boolean}} opts
 */
export function applyBlueoceanWriteback({
  runDir,
  patch = null,
  now = new Date(),
  html = true,
  backup = true,
  backupRoot = null,
} = {}) {
  const jsonFile = join(runDir, 'blueocean.json');
  if (!existsSync(jsonFile)) throw new Error(`找不到 blueocean.json：${runDir}`);
  const before = JSON.parse(readFileSync(jsonFile, 'utf8'));
  const result = JSON.parse(JSON.stringify(before));
  // 审查单文件路径纳入同一套备份/原子写/回滚；ASIN 严格白名单防路径穿越
  const patchAsins = (Array.isArray(patch?.picks) ? patch.picks : []).map((x) => String(x?.asin ?? ''));
  const beforeDeepAsins = [...(before.picks ?? []), ...(before.candidates ?? [])]
    .filter((c) => c?.patentDeepReview)
    .map((c) => String(c?.asin ?? ''));
  const deepIds = [...new Set([...beforeDeepAsins, ...patchAsins])].filter((id) => /^[A-Z0-9]{6,16}$/i.test(id));
  const deepRelFiles = [...new Set(deepIds.map((id) => `patent-deep-review/${id}.md`))];
  const allFiles = [...new Set([...FILES, ...deepRelFiles])];
  // 记录回写前已存在的文件：回滚时删除“本次新生成”的文件，不留半套产物（2026-12-18 复核修）
  const existedBefore = new Set(allFiles.filter((f) => existsSync(join(runDir, f))));

  // ① 备份（时间戳带毫秒；同名冲突再顺延序号，不覆盖旧备份）
  const backupDir = createWritebackBackup({runDir, backup, backupRoot, now, allFiles});

  // ② 按 patch 改 picks（没有的从 candidates 建一份，并同步 candidates 里的同一条）
  if (patch) applyWritebackPatch(result, patch);

  // 逐关记录与深审四选一是派生值：不管有没有 patch，都按当前证据重算，别让旧快照留在 JSON 里。
  // 注意不动 grade / qualification（避免触发运行时入口凭证 WeakSet 与资格缓存问题）。
  refreshWritebackDerivedReviews(result, before);

  // ③ 派生计数：从最终 picks 算，不手填
  const picks = Array.isArray(result.picks) ? result.picks : [];
  updateWritebackCounts(result, picks);
  const s = summaryOf(result);

  // ④ 重建 evidence-index（从最终 candidates）
  const evidenceIndex = rebuildWritebackEvidenceIndex(result, now);

  // ⑤ 写盘：先写临时文件再改名；任一步失败回滚到备份（2026-12-18 复核修：半更新风险）
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(basename(runDir));
  const md = renderBlueoceanMarkdown(result, {day: m ? m[1] : null});
  try {
    const written = writeWritebackArtifacts({runDir, result, jsonFile, evidenceIndex, deepRelFiles, picks, html, md});
    const {htmlPath, issues} = written;
    return {
      runDir,
      qualified: s.qualified,
      accounted: s.accounted,
      credits: s.credits,
      mdBytes: Buffer.byteLength(md, 'utf8'),
      html: htmlPath,
      backupDir,
      issues,
    };
  } catch (e) {
    rollbackWritebackFiles({runDir, allFiles, existedBefore, backupDir});
    throw e;
  }
}

function createWritebackBackup({runDir, backup, backupRoot, now, allFiles}) {
  let backupDir = null;
  if (backup) {
    const root = backupRoot ?? join(REPO, 'out', 'audit', 'writeback-backups');
    const stamp = now.toISOString().replace(/[-:.]/g, '');
    let dir = join(root, `${basename(runDir)}-${stamp}`);
    for (let k = 2; existsSync(dir); k += 1) dir = join(root, `${basename(runDir)}-${stamp}-${k}`);
    backupDir = dir;
    mkdirSync(backupDir, {recursive: true});
    for (const f of allFiles) {
      const src = join(runDir, f);
      if (existsSync(src)) {
        mkdirSync(dirname(join(backupDir, f)), {recursive: true});
        copyFileSync(src, join(backupDir, f));
      }
    }
  }
  return backupDir;
}

function promoteWritebackCandidate({result, picks, allCandidates, asin}) {
  const cand = allCandidates.find((c) => String(c.asin) === asin);
  if (!cand) throw new Error(`patch 要写回的 ${asin} 既不在 picks 也不在 candidates`);
  const pick = JSON.parse(JSON.stringify(cand));
  // 晋升后队列状态显式改为 passed（patch 的 set 里若另有 queueStatus 以 patch 为准）
  pick.queueStatus = 'passed';
  picks.push(pick);
  // 若该候选在 evidencePending（earlyPending）里：晋升后从待补清单移除并扣减 earlyPending，避免一致性误报
  let wasEarly = false;
  if (Array.isArray(result.evidencePending)) {
    const ei = result.evidencePending.findIndex((x) => String(x?.asin ?? x) === asin);
    if (ei >= 0) {
      result.evidencePending.splice(ei, 1);
      wasEarly = true;
      const ec = result.queue?.counts;
      if (ec && Number(ec.earlyPending) > 0) ec.earlyPending -= 1;
    }
  }
  // 晋升时把该候选原来的队列状态计数扣掉（manual / paused / rejected / unchecked）。
  // earlyPending 候选本来就不在 cnt.manual / cnt.decisions 里（见 blueocean.mjs 队列计数口径），只扣 earlyPending，别再扣一次
  const cnt = result.queue?.counts;
  const qs = String(cand.queueStatus ?? '');
  if (cnt && !wasEarly) {
    if (['paused', 'manual', 'rejected', 'unchecked'].includes(qs) && Number(cnt[qs]) > 0) cnt[qs] -= 1;
    if (cnt.decisions) {
      const dk = qs === 'rejected' ? 'rejected' : qs === 'unchecked' ? 'undecided' : 'pending';
      if (Number(cnt.decisions[dk]) > 0) cnt.decisions[dk] -= 1;
    }
  }
  return pick;
}

function applyWritebackPatch(result, patch) {
  const picks = Array.isArray(result.picks) ? result.picks : [];
  result.picks = picks;
  const allCandidates = Array.isArray(result.candidates) ? result.candidates : [];
  for (const item of Array.isArray(patch.picks) ? patch.picks : []) {
    const asin = String(item?.asin ?? '').trim();
    if (!asin) throw new Error('patch.picks 里有缺 asin 的条目');
    let pick = picks.find((p) => String(p.asin) === asin);
    if (!pick) pick = promoteWritebackCandidate({result, picks, allCandidates, asin});
    Object.assign(pick, item.set ?? {});
    pick.stageReviews = buildStageReviews(pick);
    const cand = allCandidates.find((c) => String(c.asin) === asin);
    if (cand) Object.assign(cand, pick);
  }
  if (patch.meta && typeof patch.meta === 'object') {
    result.postRunWriteback = {...(result.postRunWriteback ?? {}), ...patch.meta};
  }
}

function refreshWritebackDerivedReviews(result, before) {
  const autoDeepEnabled = result.autoPatentDeep?.enabled !== false;
  for (const c of [
    ...(Array.isArray(result.picks) ? result.picks : []),
    ...(Array.isArray(result.candidates) ? result.candidates : []),
  ]) {
    if (c.patentDeepReview) c.patentDeepReview = buildPatentDeepReview(c, {autoEnabled: autoDeepEnabled, run: null});
    c.stageReviews = buildStageReviews(c);
  }
  if (result.autoPatentDeep || before.autoPatentDeep) {
    result.autoPatentDeep = freshAutoPatentDeepSummary(
      result.autoPatentDeep ?? {enabled: autoDeepEnabled, dir: 'patent-deep-review'},
      result.picks ?? [],
      result.candidates ?? [],
    );
  }
}

function updateWritebackCounts(result, picks) {
  const n = picks.length;
  if (result.funnel) result.funnel = {...result.funnel, released: n};
  if (result.queue?.counts) {
    const cnt = result.queue.counts;
    cnt.qualified = n;
    if (picks.some((p) => p.patentStatus)) {
      cnt.cleared = picks.filter((p) => p.patentStatus === 'cleared').length;
      cnt.clearedWithNotes = picks.filter((p) => p.patentStatus === 'cleared_with_notes').length;
    }
    if (cnt.decisions) cnt.decisions.passed = picks.filter((p) => (p.decisionStatus ?? 'passed') === 'passed').length;
  }
}

function rebuildWritebackEvidenceIndex(result, now) {
  const evidenceIndex = buildEvidenceIndex({
    runId: result.evidenceIndex?.runId ?? null,
    generatedAt: result.generatedAt ?? now.toISOString(),
    candidates: Array.isArray(result.candidates) ? result.candidates : [],
  });
  result.evidenceIndex = {
    ...(result.evidenceIndex ?? {}),
    file: 'evidence-index.json',
    runId: evidenceIndex.runId ?? null,
    entries: evidenceIndex.entries.length,
  };
  return evidenceIndex;
}

function writeWritebackArtifacts({runDir, result, jsonFile, evidenceIndex, deepRelFiles, picks, html, md}) {
  const tmpOf = (f) => join(runDir, `.${f}.tmp-${process.pid}`);
  const writeAtomic = (file, content) => {
    const tmp = tmpOf(basename(file));
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(tmp, content);
    renameSync(tmp, file);
  };
  let htmlPath = null;
  writeAtomic(jsonFile, `${JSON.stringify(result, null, 1)}\n`);
  writeAtomic(
    join(runDir, 'candidates.jsonl'),
    `${(Array.isArray(result.candidates) ? result.candidates : []).map((x) => JSON.stringify(x)).join('\n')}\n`,
  );
  writeAtomic(join(runDir, 'evidence-index.json'), `${JSON.stringify(evidenceIndex, null, 1)}\n`);
  writeAtomic(join(runDir, 'blueocean.md'), md);
  const allCands = Array.isArray(result.candidates) ? result.candidates : [];
  for (const f of deepRelFiles) {
    const id = basename(f, '.md');
    const c = allCands.find((x) => String(x?.asin) === id) ?? picks.find((x) => String(x?.asin) === id);
    if (c?.patentDeepReview) writeAtomic(join(runDir, f), `${renderPatentDeepReviewMarkdown(c)}\n`);
  }
  if (html) {
    const tmpHtml = tmpOf('report.html');
    writeHtmlReport(runDir, {out: tmpHtml});
    renameSync(tmpHtml, join(runDir, 'report.html'));
    htmlPath = join(runDir, 'report.html');
  }
  // ⑥ 一致性断言
  const issues = blueoceanConsistencyIssues(runDir);
  if (issues.length) throw new Error(`写回后一致性检查没过：\n- ${issues.join('\n- ')}`);
  return {htmlPath, issues};
}

function rollbackWritebackFiles({runDir, allFiles, existedBefore, backupDir}) {
  const tmpOf = (f) => join(runDir, `.${f}.tmp-${process.pid}`);
  for (const f of allFiles) {
    try {
      rmSync(tmpOf(basename(f)), {force: true});
    } catch {
      /* 临时文件清不掉不影响回滚 */
    }
    const target = join(runDir, f);
    if (!existedBefore.has(f)) {
      // 原来不存在、本次新生成的文件要删掉，不能留在目录里冒充完整产物
      try {
        rmSync(target, {recursive: true, force: true});
      } catch {
        /* 单个文件回滚失败不掩盖原错误 */
      }
      continue;
    }
    const b = backupDir ? join(backupDir, f) : null;
    if (b && existsSync(b)) {
      try {
        copyFileSync(b, target);
      } catch {
        /* 单个文件回滚失败不掩盖原错误 */
      }
    }
  }
}
