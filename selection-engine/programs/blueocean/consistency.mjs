// consistency.mjs — 一轮蓝海产出的关键计数一致性检查（2026-12-18 审计修 F-001）
//
// 检查：blueocean.json 内部派生计数（funnel.released / queue.counts.qualified）是否等于 picks 数；
//       blueocean.md 的“合格候选 N 个”等结论是否与 JSON 一致；
//       report.html 的“合格候选 N 个”是否与 JSON 一致；
//       evidence-index.json 是否包含每个 pick，且决策状态一致。
// 只读文件、0 积分；返回问题数组，空数组 = 一致。
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {patentImageEffective} from './report.mjs';
import {hasAccountEvidence} from './account-evidence.mjs';
import {buildStageReviews} from './stage-review.mjs';

const read = (file) => readFileSync(file, 'utf8');

export function blueoceanConsistencyIssues(runDir) {
  const issues = [];
  const jsonFile = join(runDir, 'blueocean.json');
  if (!existsSync(jsonFile)) return [`缺 blueocean.json：${runDir}`];
  let j;
  try {
    j = JSON.parse(read(jsonFile));
  } catch (e) {
    return [`blueocean.json 解析失败：${String(e?.message ?? e).slice(0, 120)}`];
  }
  const picks = Array.isArray(j.picks) ? j.picks : [];
  const n = picks.length;

  if (j.funnel != null && Number(j.funnel.released) !== n)
    issues.push(`json funnel.released=${j.funnel.released} 与 picks 数 ${n} 不一致`);
  if (j.queue?.counts != null && Number(j.queue.counts.qualified) !== n)
    issues.push(`json queue.counts.qualified=${j.queue.counts.qualified} 与 picks 数 ${n} 不一致`);

  const mdFile = join(runDir, 'blueocean.md');
  if (existsSync(mdFile)) {
    const md = read(mdFile);
    checkMdBasics(md, picks, n, j, issues);
    checkMdStageReviews(j, picks, issues);
    checkMdGradeAndAccount(md, picks, issues);
    checkMdQueue(md, j, picks, issues);
    checkMdPatentImage(md, picks, issues);
  } else {
    issues.push('缺 blueocean.md');
  }

  const htmlFile = join(runDir, 'report.html');
  if (existsSync(htmlFile)) {
    const html = read(htmlFile);
    checkHtmlCounts(html, n, issues);
  }

  const evFile = join(runDir, 'evidence-index.json');
  if (existsSync(evFile)) checkEvidenceIndex(evFile, picks, issues);

  const candJsonl = join(runDir, 'candidates.jsonl');
  if (existsSync(candJsonl)) checkCandidatesJsonl(candJsonl, j, issues);
  return issues;
}

function checkMdBasics(md, picks, n, j, issues) {
  // 新格式“合格候选 N 个”；2026-12-15/16 旧格式“候选品 N 个”。两种都认，认不出不硬判。
  const m = /合格候选 (\d+) 个/.exec(md) ?? /候选品 (\d+) 个/.exec(md);
  if (m && Number(m[1]) !== n) issues.push(`md 写“候选 ${m[1]} 个”，json picks=${n}`);
  if (n > 0 && /这一轮没有符合你画像的蓝海/.test(md))
    issues.push('json 有候选，但 md 仍写“这一轮没有符合你画像的蓝海”');
  if (n > 0 && /这一轮最终 0 个候选/.test(md)) issues.push('json 有候选，但 md 仍写“这一轮最终 0 个候选”');
  if (n === 0 && /这一轮最终 [1-9]\d* 个候选/.test(md)) issues.push('json 无候选，但 md 写有候选');
  const cr = /积分约 (\d+)/.exec(md);
  // 只核对新口径（“记账口径”）：旧轮次的 md 用的是内部估算，属于历史 F-003 问题，不当作本轮矛盾。
  if (cr && /记账口径/.test(md) && j.credits != null && Number(cr[1]) !== Number(j.credits))
    issues.push(`md 写“积分约 ${cr[1]}（记账口径）”，json credits=${j.credits}（口径未统一）`);
  if (n > 0) {
    for (const p of picks) {
      if (!md.includes(String(p.asin))) issues.push(`md 没提到候选 ${p.asin}`);
    }
  }
}

function checkMdStageReviews(j, picks, issues) {
  for (const [label, list] of [
    ['picks', picks],
    ['candidates', Array.isArray(j.candidates) ? j.candidates : []],
  ]) {
    for (const c of list) {
      if (!Array.isArray(c.stageReviews)) continue;
      if (JSON.stringify(c.stageReviews) !== JSON.stringify(buildStageReviews(c)))
        issues.push(`${label} 里 ${c.asin} 的 stageReviews 与当前证据重算结果不一致`);
    }
  }
}

function checkMdGradeAndAccount(md, picks, issues) {
  const acctM = /合格候选 (\d+) 个（算过账 (\d+) 个）/.exec(md);
  if (acctM) {
    const withAccount = picks.filter(hasAccountEvidence).length;
    if (Number(acctM[2]) !== withAccount)
      issues.push(`md 写“算过账 ${acctM[2]} 个”，json picks 里带算账证据的 ${withAccount} 个`);
  }
  const gradeDist = /最终候选等级分布 A \/ B \/ C \/ D \| (\d+) \/ (\d+) \/ (\d+) \/ (\d+)/.exec(md);
  if (gradeDist) {
    const actual = {A: 0, B: 0, C: 0, D: 0};
    for (const p of picks) if (p?.grade?.letter in actual) actual[p.grade.letter] += 1;
    if (gradeDist.slice(1).map(Number).join('/') !== [actual.A, actual.B, actual.C, actual.D].join('/'))
      issues.push(
        `md 候选池表的 A/B/C/D 分布 ${gradeDist.slice(1).join('/')} 与 picks 实际 ${actual.A}/${actual.B}/${actual.C}/${actual.D} 不一致`,
      );
  }
}

function checkMdQueue(md, j, picks, issues) {
  const qc = j.queue?.counts ?? null;
  const cands = Array.isArray(j.candidates) ? j.candidates : [];
  if (qc) {
    const rows = [
      ['待人工（manual）', 'manual'],
      ['专利暂停（paused）', 'paused'],
      ['经营被拒（rejected）', 'rejected'],
      ['没轮到（unchecked）', 'unchecked'],
    ];
    for (const [label, key] of rows) {
      const mm = new RegExp(`\\| ${label} \\| (\\d+) \\|`).exec(md);
      if (mm && Number(mm[1]) !== Number(qc[key] ?? 0))
        issues.push(`md 写“${label} ${mm[1]}”，json queue.counts.${key}=${qc[key] ?? 0}`);
    }
    if (j.funnel?.keywordBlocked != null) {
      const kwRejected = cands.filter((c) => c.queueStatus === 'rejected' && c.queueStage === 'keyword').length;
      if (Number(j.funnel.keywordBlocked) !== kwRejected)
        issues.push(
          `json funnel.keywordBlocked=${j.funnel.keywordBlocked}，candidates 里关键词阶段 rejected=${kwRejected}`,
        );
    }
    // 2026-12-18 复核修：计数要能对上 candidates 的真实队列状态（earlyPending 单列，不混进 manual/decisions）
    const early = Array.isArray(j.evidencePending)
      ? j.evidencePending.map((x) => String(x?.asin ?? x)).filter(Boolean)
      : [];
    const earlySet = new Set(early);
    if (qc.earlyPending != null && Number(qc.earlyPending) !== early.length)
      issues.push(`json queue.counts.earlyPending=${qc.earlyPending} 与 evidencePending ${early.length} 条不一致`);
    if (cands.length) {
      const active = cands.filter((c) => !earlySet.has(String(c.asin)));
      for (const c of active) {
        if (String(c.queueStatus ?? '') !== 'rejected') continue;
        const asin = String(c.asin ?? '');
        if (c.qualification?.qualified === true)
          issues.push(`candidates 里 ${asin} 已经 rejected，qualification.qualified 却还是 true`);
        if (c.grade?.letter)
          issues.push(`candidates 里 ${asin} 已经 rejected，却还留着旧 ${c.grade.letter} 级候选等级`);
      }
      for (const key of ['paused', 'manual', 'rejected', 'unchecked']) {
        if (qc[key] == null) continue;
        const actual = active.filter((c) => String(c.queueStatus ?? '') === key).length;
        if (Number(qc[key]) !== actual)
          issues.push(
            `json queue.counts.${key}=${qc[key]} 与 candidates（不含 evidencePending）里 queueStatus=${key} 的 ${actual} 条不一致`,
          );
      }
      if (qc.decisions) {
        const expect = {
          passed: active.filter((c) => String(c.queueStatus) === 'passed').length,
          pending: active.filter((c) => ['manual', 'paused'].includes(String(c.queueStatus))).length,
          rejected: active.filter((c) => String(c.queueStatus) === 'rejected').length,
          undecided: active.filter((c) => String(c.queueStatus) === 'unchecked').length,
        };
        for (const key of Object.keys(expect)) {
          if (qc.decisions[key] != null && Number(qc.decisions[key]) !== expect[key])
            issues.push(
              `json queue.counts.decisions.${key}=${qc.decisions[key]} 与 candidates 状态推导的 ${expect[key]} 条不一致`,
            );
        }
      }
      for (const p of picks) {
        const row = active.find((c) => String(c.asin) === String(p.asin));
        if (!row) issues.push(`picks 里的 ${p.asin} 不在 candidates（非 evidencePending）里`);
        else if (String(row.queueStatus ?? '') !== 'passed' && (p.decisionStatus ?? 'passed') === 'passed')
          issues.push(`picks 里的 ${p.asin} 在 candidates 里 queueStatus=${row.queueStatus ?? '空'}，应为 passed`);
      }
    }
    for (const p of picks) {
      if (p.queueStatus != null && String(p.queueStatus) !== 'passed')
        issues.push(`picks 里的 ${p.asin} 自身 queueStatus=${p.queueStatus}，应为 passed`);
    }
  }
}

function checkMdPatentImage(md, picks, issues) {
  // 外观结论：同轮视觉复核覆盖全部在权命中且已 cleared/passed 的候选，md 不能再写“拦下”（逐候选核对，混合候选也能抓）
  const mdLines = md.split(/\r?\n/);
  const tableHeader = mdLines
    .map((line) => line.split('|').map((s) => s.trim()))
    .find(
      (parts) =>
        parts.includes('ASIN') &&
        parts.includes('外观') &&
        (parts.includes('等级缺口') || parts.includes('已核实结论 / 证据缺口')),
    );
  const asinCol = tableHeader?.indexOf('ASIN') ?? 3;
  const minCols = tableHeader?.length ?? 21;
  const candidateRows = mdLines
    .map((line) => line.split('|').map((s) => s.trim()))
    .filter((parts) => parts.length >= minCols && parts[1] && /^\d+$/.test(parts[1]));
  for (const p of picks) {
    if (!p.patentImage) continue;
    const pv = patentImageEffective(p);
    if (!pv) continue;
    const cRow = candidateRows.find((parts) => parts[asinCol] === String(p.asin));
    if (cRow && pv.cell && !cRow.includes(pv.cell))
      issues.push(`md 候选表里 ${p.asin} 的外观列与 JSON 口径不一致（应为“${pv.cell}”）`);
    const x = p.patentImage;
    const iRow = mdLines.find((line) =>
      line.startsWith(`| ${p.asin} | ${x.hits ?? '缺'} | ${x.blocking ?? '缺'} | ${x.verified ?? 0} |`),
    );
    if (iRow && pv.tableResult && !iRow.includes(pv.tableResult))
      issues.push(`md 外观表里 ${p.asin} 的结果与 JSON 不一致（应为“${pv.tableResult}”）`);
  }
  if (picks.length && picks.every((p) => patentImageEffective(p)?.visionCleared)) {
    if (/拦下（有在权）/.test(md)) issues.push('外观已视觉复核 C 且 cleared，但 md 仍写“拦下（有在权）”');
    if (/外观专利：USD/i.test(md)) issues.push('外观已视觉复核 C 且 cleared，但 md 红灯仍把外观列成 USD 在权命中');
  }
}

function checkHtmlCounts(html, n, issues) {
  const m = /合格候选\s*(\d+)\s*个/.exec(html);
  if (m && Number(m[1]) !== n) issues.push(`report.html 写“合格候选 ${m[1]} 个”，json picks=${n}`);
}

function checkEvidenceIndex(evFile, picks, issues) {
  try {
    const ev = JSON.parse(read(evFile));
    const entries = Array.isArray(ev.entries) ? ev.entries : [];
    for (const p of picks) {
      const e = entries.find((x) => String(x.asin) === String(p.asin));
      if (!e) issues.push(`evidence-index.json 没有候选 ${p.asin}`);
      else if (e.decision?.status && p.decisionStatus && e.decision.status !== p.decisionStatus)
        issues.push(`evidence-index.json 里 ${p.asin} 状态 ${e.decision.status}，json 是 ${p.decisionStatus}`);
    }
  } catch (e) {
    issues.push(`evidence-index.json 解析失败：${String(e?.message ?? e).slice(0, 120)}`);
  }
}

function checkCandidatesJsonl(candJsonl, j, issues) {
  try {
    const rows = read(candJsonl)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const cands = Array.isArray(j.candidates) ? j.candidates : [];
    if (rows.length !== cands.length)
      issues.push(`candidates.jsonl 有 ${rows.length} 条，json candidates=${cands.length}`);
    for (let i = 0; i < Math.min(rows.length, cands.length); i += 1) {
      if (JSON.stringify(rows[i]) !== JSON.stringify(cands[i]))
        issues.push(
          `candidates.jsonl 第 ${i + 1} 条（${rows[i]?.asin ?? '缺'}）与 blueocean.json 的 candidates 不一致`,
        );
    }
  } catch (e) {
    issues.push(`candidates.jsonl 解析失败：${String(e?.message ?? e).slice(0, 120)}`);
  }
}
