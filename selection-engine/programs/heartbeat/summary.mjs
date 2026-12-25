// programs/heartbeat/summary.mjs — 心跳汇总落盘（从 heartbeat.mjs 拆出，输出不变）
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {repoRoot} from '../../platforms/core/mcp.mjs';

/** 汇总落盘：out/heartbeat/<日期>.json + .md（给人和定时任务的日志看） */
export function writeSummary(s, {dir = resolvePath(repoRoot, 'out/heartbeat')} = {}) {
  mkdirSync(dir, {recursive: true});
  writeFileSync(resolvePath(dir, `${s.day}.json`), JSON.stringify(s, null, 1) + '\n');
  const L = [`# 心跳 ${s.day}${s.dry ? '（--dry，没发请求）' : ''}`, ''];
  L.push(
    `- 知识库：${s.knowledge?.message ?? '没跑'}${s.knowledge?.mustReview?.length ? `；到点该复核：${s.knowledge.mustReview.join('、')}` : ''}`,
  );
  L.push('- 快照新鲜度：');
  for (const f of s.freshness) {
    L.push(
      `  - ${f.label}：${f.last ? `最新 ${f.last}（${f.daysAgo === 0 ? '今天' : `${f.daysAgo} 天前`}）` : '还没采过'}${f.stale ? ' ⚠️ 没在更新' : ''}`,
    );
  }
  // 记分牌提醒（2026-12-08）：控制台打过的一行一条原样进摘要；这步没跑成时步骤清单里已经打了 ❌
  for (const l of s.scoreboard?.lines ?? []) L.push(`- ${l}`);
  // 出清单（2026-12-09）：出了就写几条、登记了没、图有没有人看过、接下来照抄哪条命令；没出写原因
  const ls = s.leads ?? null;
  if (ls) {
    const c = ls.counts ?? {};
    L.push(
      `- 清单：${c.leads ?? 0} 条线索、${c.crowded ?? 0} 条类目难进、${c.backups ?? 0} 条同类目备胎；登记进观察名单 ${ls.scoreboard?.added ?? '—'} 条` +
        (ls.imageReview?.reviewedAt
          ? '；图已看过'
          : `；图还没人看过——看完盖章：${ls.commands?.review ?? 'node selection-engine/audit/leads-pipeline.mjs --reviewed'}`) +
        (ls.dive?.command ? `；要算账：${ls.dive.command}` : ''),
    );
  } else {
    const st = s.steps.find((x) => x.name === '出清单');
    if (st?.status === 'skip') L.push(`- 清单：今天还没出（${st.note}）`);
    else if (st?.status === 'failed') L.push('- 清单：没出成（看上面的 ❌）');
    else L.push('- 清单：没出（--dry 不落盘，或加了 --no-leads）');
  }
  if (s.board?.mdPath) L.push(`- 日报：${s.board.mdPath}`);
  if (s.seriesCommit) {
    if (s.seriesCommit.status === 'committed')
      L.push(`- 当日 series 自动提交：${s.seriesCommit.commit}（${s.seriesCommit.files.length} 个文件）`);
    else L.push(`- 当日 series 自动提交：无需提交（${s.seriesCommit.reason ?? '没有改动'}）`);
  }
  if (s.backup)
    L.push(`- 本地数据备份：${s.backup.snapshotId}（${s.backup.files} 个文件，保留最近 ${s.backup.keep} 份）`);
  if (s.traceRetention)
    L.push(
      `- trace 保留：共 ${s.traceRetention.total} 个，本次删 ${s.traceRetention.removed.length} 个（保留 ${s.traceRetention.days} 天）`,
    );
  if (s.alert)
    L.push(
      s.alert.delivered
        ? `- 失败告警：已发送（${s.alert.format}）`
        : `- 失败告警：未送达（${s.alert.reason}）；已记本地台账${s.alert.ledgerFile ? `（${s.alert.ledgerFile}）` : ''}${s.alert.manualAction ? `；${s.alert.manualAction}` : '；请人工巡检心跳汇总与 out/audit/alerts.jsonl'}`,
    );
  if (s.errorLog) L.push(`- 完整错误日志：${s.errorLog}`);
  L.push('- 今天做了什么：');
  for (const x of s.steps)
    L.push(
      `  - ${{ok: '✅', failed: '❌', dry: '⏭（--dry 没跑）', skip: '➖'}[x.status]} ${x.name}${x.error ? `：${x.error}` : ''}`,
    );
  if (!s.steps.some((x) => x.name.startsWith('采集')))
    L.push('  - ＝ 采集 / 回填 / 选品 / 复查：没开（加 --collect / --backfill / --select / --recheck 才跑）');
  for (const r of s.refused) L.push(`- ⛔ ${r}`);
  writeFileSync(resolvePath(dir, `${s.day}.md`), L.join('\n') + '\n');
  return {json: resolvePath(dir, `${s.day}.json`), markdown: resolvePath(dir, `${s.day}.md`)};
}
