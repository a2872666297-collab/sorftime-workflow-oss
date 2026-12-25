// rawlog-guard.mjs — 原始留痕的高水位线：被外部清空后能立刻发现。
//
// 背景：2026-11-25 一天内 demo_raw.jsonl 被外部动作清过两次，2026-11-26 早上又被清了一次——
// 现存文件从 11-26 09:00 开始，之前的 1233 行只在 git 里。原有的"只增不减"测试拿 HEAD 当下界，
// 截断后的文件一旦被提交，测试照样绿。所以把下界单独记在一个受版本管理的高水位文件里：
// 只有显式 `--bump` 才会抬高，测试断言"当前行数 ≥ 高水位"。
//
// 2026-12-14：留痕改成按日 / 按 run 切分（见 raw-log-store.mjs）。行数口径随之改成
// "全部来源合计"（遗留文件的未迁移尾部 + 切分文件），数值与切分前完全一致——切分不增不减。
//
// 用法：
//   node selection-engine/audit/rawlog-guard.mjs          查看当前行数与高水位
//   node selection-engine/audit/rawlog-guard.mjs --bump   把高水位抬到当前行数（只会抬高，不会降低）
import {copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {basename, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_RAW_LOG, countLinesInFile, rawLogSources} from './raw-log-store.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

const engineRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
export const RAW_LOG = DEFAULT_RAW_LOG;

export const HIGH_WATER = resolve(engineRoot, 'audit', 'rawlog-highwater.json');

/** 单个文件的非空行数（分块读，不再把整份文件读进内存） */
export function countLines(file = RAW_LOG) {
  return countLinesInFile(file);
}

/** 全部留痕来源的合计行数；rawPath 不是默认落点时（测试注入）就只数那一个文件 */
function sourcesFor(rawPath = RAW_LOG, sources) {
  if (Array.isArray(sources)) return sources;
  return rawPath === RAW_LOG ? rawLogSources({rawPath}) : [{kind: 'legacy', file: rawPath, start: 0}];
}

function totalLines(rawPath = RAW_LOG, sources) {
  return sourcesFor(rawPath, sources).reduce((n, s) => n + countLinesInFile(s.file, s.start), 0);
}

export function readHighWater() {
  if (!existsSync(HIGH_WATER)) return {count: 0, updatedAt: null, note: null};
  return JSON.parse(readFileSync(HIGH_WATER, 'utf8'));
}

/** 抬高水位：当前行数比记录的大才写；返回是否更新 */
export function bump({note} = {}) {
  const now = totalLines();
  const prev = readHighWater();
  if (now <= (prev.count ?? 0)) return {updated: false, count: prev.count, lines: now};
  writeFileSync(
    HIGH_WATER,
    JSON.stringify({count: now, updatedAt: new Date().toISOString(), note: note ?? prev.note ?? null}, null, 1) + '\n',
  );
  return {updated: true, count: now, lines: now};
}

/** 检查：返回 {ok, lines, highWater, missing} */
export function check() {
  const lines = totalLines();
  const hw = readHighWater();
  return {ok: lines >= (hw.count ?? 0), lines, highWater: hw.count ?? 0, missing: Math.max(0, (hw.count ?? 0) - lines)};
}

/**
 * 开跑前自检（2026-12-01 加）：留痕被外部清掉时，先把剩下的那点拷进 out/backup 再告警。
 * 不阻断跑批（外部清理不该让业务停摆），但绝不让它无声无息地少掉几万行。
 * 参数可注入，测试用临时文件。切分之后会把每个还在的来源都备份一份。
 */
export function backupIfShrunk({
  rawPath = RAW_LOG,
  highWaterPath = HIGH_WATER,
  backupDir = resolve(engineRoot, '..', 'out', 'backup'),
  stamp = new Date().toISOString().replace(/[:.]/g, '-'),
  sources,
} = {}) {
  const list = sourcesFor(rawPath, sources);
  const lines = list.reduce((n, s) => n + countLinesInFile(s.file, s.start), 0);
  const hw = existsSync(highWaterPath) ? JSON.parse(readFileSync(highWaterPath, 'utf8')) : {count: 0};
  const highWater = hw.count ?? 0;
  if (lines >= highWater) return {ok: true, lines, highWater, missing: 0, backedUp: null, backedUpFiles: []};
  let backedUp;
  const backedUpFiles = [];
  try {
    mkdirSync(backupDir, {recursive: true});
    for (const s of list) {
      const name =
        s.kind === 'legacy'
          ? `demo_raw.short-${stamp}.jsonl`
          : `demo_raw.split-${stamp}-${s.day ?? 'unknown'}-${basename(s.file)}`;
      const dest = resolve(backupDir, name);
      copyFileSync(s.file, dest);
      backedUpFiles.push(dest);
    }
    backedUp = backedUpFiles[0] ?? null;
  } catch {
    backedUp = null;
  }
  return {ok: false, lines, highWater, missing: Math.max(0, highWater - lines), backedUp, backedUpFiles};
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  if (process.argv.includes('--bump')) {
    const r = bump();
    console.log(r.updated ? `高水位抬到 ${r.count} 条` : `不更新：高水位 ${r.count} ≥ 当前行数 ${r.lines}`);
  } else {
    const r = check();
    console.log(
      r.ok
        ? `留痕 ${r.lines} 条 ≥ 高水位 ${r.highWater} 条`
        : `留痕被截断：当前 ${r.lines} 条 < 高水位 ${r.highWater} 条（少 ${r.missing} 条）——用 git 历史或 out/cache 恢复`,
    );
    process.exitCode = r.ok ? 0 : 1;
  }
}
