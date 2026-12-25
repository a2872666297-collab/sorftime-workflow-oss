// @ts-check
// scripts/ops/export-otel.mjs — 把一个或多个 Sorftime trace JSONL 转成 OTLP/HTTP JSON。
// 不带 --url 只写 out/audit/otlp/*.json；带 --url 则 POST 到 collector（如 http://localhost:4318/v1/traces）。
import {existsSync, mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

import {readTraceFile} from '../../selection-engine/runtime/trace.mjs';
import {toOtlpPayload} from '../../selection-engine/runtime/otel-export.mjs';
import {runMainAsExitCode} from '../../selection-engine/platforms/core/entry-runner.mjs';

const HELP = `把 Sorftime trace 转成 OTLP/HTTP JSON（默认只写文件，不发网络请求）
  npm run otel:export -- --file=out/audit/traces/<runId>.jsonl
  npm run otel:export -- --dir=out/audit/traces --out-dir=out/audit/otlp
  npm run otel:export -- --file=<trace.jsonl> --url=http://localhost:4318/v1/traces

每个 runId 一个根 span，阶段 span 按 parentSpanId 挂成子 span；跨进程子运行在同一 otelTraceId 下带 parentSpanId。
--url 可用 OTEL_EXPORTER_OTLP_TRACES_ENDPOINT / OTEL_EXPORTER_OTLP_ENDPOINT 代替；默认输出 out/audit/otlp/<runId>.json。
只导出有事件的 trace；没有 run_started 的旧 trace 也按第一条事件兜底；旧 trace 没有阶段 span 时仍导出一个根 span。`;

/** @param {string[]} argv @param {string} name */
function flag(argv, name) {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

/** @param {string[]} argv */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h') || !argv.length) {
    console.log(HELP);
    return 0;
  }
  const root = process.cwd();
  const outDir = resolve(flag(argv, 'out-dir') ?? join(root, 'out', 'audit', 'otlp'));
  const url =
    flag(argv, 'url') ??
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??
    null;
  const fileFlag = flag(argv, 'file');
  const dirFlag = flag(argv, 'dir');
  /** @type {string[]} */
  let files;
  if (fileFlag) files = [resolve(fileFlag)];
  else if (dirFlag) {
    const absDir = resolve(dirFlag);
    files = existsSync(absDir)
      ? readdirSync(absDir)
          .filter((n) => n.endsWith('.jsonl'))
          .map((n) => join(absDir, n))
      : [];
  } else {
    throw new Error('给 --file=<trace.jsonl> 或 --dir=<traces目录>');
  }
  mkdirSync(outDir, {recursive: true});
  let exported = 0;
  let failed = 0;
  for (const file of files) {
    if (!existsSync(file)) {
      console.error(`跳过不存在的文件：${file}`);
      failed += 1;
      continue;
    }
    const {events, bad} = readTraceFile(file);
    if (bad) console.error(`${basename(file)}：跳过 ${bad} 行坏 JSON`);
    const payload = toOtlpPayload(events);
    if (!payload) {
      console.error(`${basename(file)}：没有事件，跳过`);
      continue;
    }
    const outFile = join(outDir, `${basename(file).replace(/\.jsonl$/i, '')}.otlp.json`);
    writeFileSync(outFile, `${JSON.stringify(payload)}\n`);
    exported += 1;
    if (url) {
      const res = await fetch(url, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        console.error(`${basename(file)}：OTLP POST 失败 HTTP ${res.status}`);
        failed += 1;
      }
    }
  }
  console.log(
    `OTLP 导出：${exported} 条 trace → ${outDir}${url ? `；POST 到 ${url}` : '（未指定 collector，只落盘）'}`,
  );
  return failed ? 1 : 0;
}

runMainAsExitCode(import.meta.url, main);
