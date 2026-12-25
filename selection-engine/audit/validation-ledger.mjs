// selection-engine/audit/validation-ledger.mjs — 验证账本 v0 的命令行入口（0 积分）
//
// 用法：
//   node selection-engine/audit/validation-ledger.mjs --seed --from=<candidates.jsonl,...>
//   node selection-engine/audit/validation-ledger.mjs --record-review --asin=<ASIN> --reviewer=<名字> --verdict=<agree|disagree|needs_more> --notes="..."
//   node selection-engine/audit/validation-ledger.mjs --record-outcome --asin=<ASIN> --horizon=90 --file=<outcome.json>
//   node selection-engine/audit/validation-ledger.mjs --report
//   node selection-engine/audit/validation-ledger.mjs --verify
//
// 只写 out/validation/（append-only ledger + 内容寻址快照 + report.md）；不调用接口、不改选品阈值。
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  appendEvent,
  contributionProfit,
  foldCandidates,
  readBacktestDiagnostics,
  readLedger,
  sha256Hex,
  verifyLedger,
  writeSnapshot,
  writeRuleVersionManifest,
} from '../validation/ledger.mjs';
import {parseCliArgs} from './cli-common.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const args = parseCliArgs();
const DIR = path.resolve(REPO, String(args.dir ?? 'out/validation'));
const LEDGER = path.join(DIR, 'ledger.jsonl');
const SNAPS = path.join(DIR, 'snapshots');
const REPORT = path.join(DIR, 'report.md');

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {cwd: REPO, encoding: 'utf8'}).trim();
  } catch {
    return null;
  }
}

function ruleVersion() {
  const files = [
    'selection-engine/programs/select/rules.mjs',
    'selection-engine/programs/blueocean.mjs',
    'selection-engine/programs/blueocean/account.mjs',
    'selection-engine/economics/supply-join.mjs',
    'selection-engine/audit/legal-review.mjs',
  ].filter((f) => fs.existsSync(path.join(REPO, f)));
  const parts = files.map((f) => `${f}:${sha256Hex(fs.readFileSync(path.join(REPO, f), 'utf8'))}`);
  return {rule_version: sha256Hex(parts.join('\n')).slice(0, 16), rule_files: parts};
}

function seedFiles() {
  const from = args.from ?? (args.run ? path.join(String(args.run), 'candidates.jsonl') : null);
  if (!from) throw new Error('--seed 需要 --from=<candidates.jsonl 路径,多个用逗号>');
  const files = String(from)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const existing = new Set(
    readLedger(LEDGER)
      .filter((e) => e.type === 'candidate_first_seen')
      .map((e) => String(e.asin)),
  );
  let only = args.asins
    ? new Set(
        String(args.asins)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
  // --run=<blueocean 轮次目录>：只入该轮 blueocean.json 的 picks（最终候选），不把全部 candidateData 混进来
  if (args.run) {
    const bo = JSON.parse(fs.readFileSync(path.resolve(REPO, String(args.run), 'blueocean.json'), 'utf8'));
    const picks = new Set((bo.picks ?? []).map((p) => String(p.asin)));
    only = only ? new Set([...only].filter((a) => picks.has(a))) : picks;
  }
  {
    const rv0 = ruleVersion();
    writeRuleVersionManifest(path.join(DIR, 'rule-versions'), {
      rule_version: rv0.rule_version,
      workflow_version: gitHead(),
      rule_files: rv0.rule_files,
      created_at: new Date().toISOString(),
      source: args.run ? String(args.run) : 'seed_from',
    });
  }
  let added = 0;
  let skipped = 0;
  for (const file of files) {
    const full = path.resolve(REPO, file);
    if (!fs.existsSync(full)) throw new Error(`找不到 candidates 文件：${full}`);
    for (const line of fs.readFileSync(full, 'utf8').trim().split('\n').filter(Boolean)) {
      let c;
      try {
        c = JSON.parse(line);
      } catch {
        continue;
      }
      const asin = String(c.asin ?? '').trim();
      if (!asin) continue;
      if (only && !only.has(asin)) continue;
      if (existing.has(asin)) {
        skipped += 1;
        continue;
      }
      const snap = writeSnapshot(SNAPS, c);
      const wf = gitHead();
      const rv = ruleVersion();
      appendEvent(LEDGER, {
        type: 'candidate_first_seen',
        asin,
        actor: 'system',
        workflow_version: wf,
        rule_version: rv.rule_version,
        data_class: 'fact',
        data: {
          source: args.run ? 'blueocean_run' : 'legacy_backfill',
          source_file: file.replaceAll('\\', '/'),
          source_run: path.basename(path.dirname(full)),
          note: args.run
            ? 'first_seen 时间 = 本轮 blueocean pick 入账时间'
            : 'first_seen 时间是回填时间；真实首次发现时间以 source_run 的 2026-12-11 目录为准，不能拿回填时间当发现时间',
          title: c.title ?? null,
          brand: c.brand ?? null,
          image: c.image ?? null,
        },
      });
      appendEvent(LEDGER, {
        type: 'decision_snapshot',
        asin,
        actor: 'system',
        workflow_version: wf,
        rule_version: rv.rule_version,
        snapshot_id: snap.snapshot_id,
        data_class: 'fact',
        data: {
          snapshot_id: snap.snapshot_id,
          snapshot_file: path.relative(REPO, snap.file).replaceAll('\\', '/'),
          snapshot_bytes: snap.bytes,
          source: args.run ? 'blueocean_run' : 'legacy_backfill',
          legacy_status: {
            workflowStatus: c.workflowStatus ?? null,
            queueStatus: c.queueStatus ?? null,
            queueStage: c.queueStage ?? null,
            economicsStatus: c.economicsStatus ?? null,
            patentStatus: c.patentStatus ?? null,
            accountLevel: c.account?.level ?? null,
          },
        },
      });
      appendEvent(LEDGER, {
        type: 'recommendation',
        asin,
        actor: 'system',
        workflow_version: wf,
        rule_version: rv.rule_version,
        data_class: 'inference',
        data: {
          source: 'legacy_workflow_seed',
          decision_state: 'unclassified_legacy',
          note: '这里只回填选品程序的原始状态；深度 IP/决策报告（docs/2026-12-15-IP卖家决策报告.md）的人工判断尚未标准化入账，不能把这行当最终推荐结论',
          legacy_account_level: c.account?.level ?? null,
          legacy_patent_status: c.patentStatus ?? null,
          legacy_workflow_status: c.workflowStatus ?? null,
        },
      });
      existing.add(asin);
      added += 1;
    }
  }
  console.log(`seed 完成：新增 ${added} 个候选，跳过已存在 ${skipped} 个 → ${path.relative(REPO, LEDGER)}`);
}

function recordReview() {
  const asin = String(args.asin ?? '').trim();
  if (!asin) throw new Error('--record-review 需要 --asin');
  if (!readLedger(LEDGER).some((e) => e.asin === asin)) throw new Error(`账本里没有 ${asin}，先 --seed`);
  const verdict = String(args.verdict ?? '').trim();
  if (!['agree', 'disagree', 'needs_more', 'unknown'].includes(verdict))
    throw new Error('--verdict 只能是 agree|disagree|needs_more|unknown');
  const ev = appendEvent(LEDGER, {
    type: 'human_review',
    asin,
    actor: 'human',
    workflow_version: gitHead(),
    rule_version: ruleVersion().rule_version,
    data_class: 'human_confirmed',
    data: {
      reviewer: String(args.reviewer ?? '').slice(0, 80) || null,
      verdict,
      notes: String(args.notes ?? '').slice(0, 1000),
      reviewed_at: new Date().toISOString(),
    },
  });
  console.log(`记录人工复核：${asin} ${verdict} (${ev.event_id})`);
}

function recordOutcome() {
  const asin = String(args.asin ?? '').trim();
  const horizon = Number(args.horizon);
  if (!asin) throw new Error('--record-outcome 需要 --asin');
  if (![90, 180].includes(horizon)) throw new Error('--horizon 只能是 90 或 180');
  if (!args.file) throw new Error('--record-outcome 需要 --file=<outcome.json>');
  if (!readLedger(LEDGER).some((e) => e.asin === asin)) throw new Error(`账本里没有 ${asin}，先 --seed`);
  const input = JSON.parse(fs.readFileSync(path.resolve(REPO, String(args.file)), 'utf8'));
  const profit = contributionProfit(input);
  const ev = appendEvent(LEDGER, {
    type: 'outcome',
    asin,
    actor: 'seller',
    workflow_version: gitHead(),
    rule_version: ruleVersion().rule_version,
    data_class: 'fact',
    data: {
      horizon,
      source: String(args.source ?? 'seller_reported').slice(0, 80),
      reported_at: new Date().toISOString(),
      contributionProfit: profit,
      raw: input,
    },
  });
  console.log(
    `记录 ${horizon} 天结果：${asin} 贡献利润 ${profit.ok ? `$${profit.valueUsd}` : 'UNKNOWN（缺 ' + profit.missing.join('、') + '）'} (${ev.event_id})`,
  );
}

function report() {
  const events = readLedger(LEDGER);
  const v = verifyLedger(events);
  const cands = foldCandidates(events);
  const lines = [];
  lines.push('# 验证账本报告（自动生成）', '', `生成时间：${new Date().toISOString()}`, '');
  lines.push(`- 账本事件：${events.length} 条；候选：${cands.length} 个；链校验：${v.ok ? '通过' : '失败'}`);
  lines.push(`- 最新 workflow_version：${events.at(-1)?.workflow_version ?? '无'}`);
  lines.push(`- 最新 rule_version：${events.at(-1)?.rule_version ?? '无'}`);
  lines.push('- 这不是“已验证”的声明：只有记录，没有达到预注册标准的结论。', '');
  lines.push('## 候选状态', '');
  lines.push('| ASIN | 首次入账(回填) | 快照 | 人工复核 | 90 天结果 | 180 天结果 | 事件数 |');
  lines.push('| --- | --- | --- | --- | --- | --- | ---: |');
  for (const c of cands) {
    const snap = c.snapshotId ? String(c.snapshotId).slice(0, 12) : '缺';
    const fmt = (o) => (o ? (o.contributionProfit?.ok ? `$${o.contributionProfit.valueUsd}` : 'UNKNOWN') : '未记录');
    lines.push(
      `| ${c.asin} | ${c.firstSeen ? c.firstSeen.slice(0, 10) : '?'} | ${snap} | ${c.reviews.length} 条 | ${fmt(c.outcomes[90])} | ${fmt(c.outcomes[180])} | ${c.events} |`,
    );
  }
  lines.push('');
  lines.push('## 覆盖与缺口', '');
  lines.push(
    `- 有决策快照：${cands.filter((c) => c.snapshotId).length}/${cands.length}；有 90 天结果：${cands.filter((c) => c.outcomes[90]).length}；有 180 天：${cands.filter((c) => c.outcomes[180]).length}`,
  );
  lines.push('- 账本里只有历史回填，尚无真实卖家结果；90/180 天均为“未记录”。');
  lines.push('- 人工复核是自愿记录，不代表已经独立复核了所有结论。');
  lines.push('');
  lines.push('## 规则诊断（只读 5 类目 v2 报告；不是新结论）', '');
  const diag = readBacktestDiagnostics(path.join(REPO, 'out/backtest'));
  if (diag?.length) {
    lines.push('| node | 有走势 | 上涨率 通过/未过/基准 | 跑赢率 通过/未过/基准 |');
    lines.push('| --- | ---: | --- | --- |');
    for (const d of diag)
      lines.push(
        `| ${d.node} | ${d.outcomeN} | ${d.up.pass}% / ${d.up.fail}% / ${d.up.baseline}% | ${d.beat.pass}% / ${d.beat.fail}% / ${d.beat.baseline}% |`,
      );
    lines.push('');
    lines.push('- 5 类目、同一窗口；**未证明门槛组优于简单销量基准**；不等于整个工作流无效；“不显著”不等于“相同”。');
  } else {
    lines.push('- 没找到 out/backtest/*blueocean-close-loop-v2*.json，未生成规则诊断。');
  }
  lines.push('');
  lines.push('## 数据等级', '');
  lines.push(
    '- `fact`：接口原始事实/卖家回传原始数；`estimate`：第三方估算或反推；`inference`：规则/模型判断；`hypothesis`：未验证假设；`human_confirmed`：人工复核。事件里用 `data_class` 标注。',
  );
  lines.push('');
  fs.mkdirSync(DIR, {recursive: true});
  fs.writeFileSync(REPORT, `${lines.join('\n')}\n`, 'utf8');
  console.log(lines.join('\n'));
  console.log(`写入 ${path.relative(REPO, REPORT)}`);
}

if (args.help || (!args.seed && !args['record-review'] && !args['record-outcome'] && !args.report && !args.verify)) {
  console.log(
    '用法：--seed --from=<candidates.jsonl,...> 或 --seed --run=<blueocean轮次目录> [--asins=A,B] | --record-review ... | --record-outcome ... | --report | --verify [--dir=out/validation]',
  );
  process.exit(0);
}
if (args.seed) seedFiles();
if (args['record-review']) recordReview();
if (args['record-outcome']) recordOutcome();
if (args.verify) {
  const ev = readLedger(LEDGER);
  const v = verifyLedger(ev);
  console.log(JSON.stringify({ok: v.ok, count: v.count, errors: v.errors.slice(0, 5)}));
  process.exit(v.ok ? 0 : 1);
}
if (args.report) report();
