// harness-bridge.mjs — 给 WorkBuddy 等 AI harness 里的 AI 用的伴跑辅助 CLI（0 积分、不联网、不调接口）
//
// 用法（仓库根目录）：
//   node selection-engine/programs/harness-bridge.mjs --pending [--run=<blueocean目录>] [--json]
//     列出当前还在等的云端文件桥任务（.req.json 未答）和待看图请求（.request.json 未给全有效结果）
//   node selection-engine/programs/harness-bridge.mjs --show=<stem> [--cloud-dir=<目录>] [--json]
//     打印某个云端任务的完整 messages / input（AI 照 messages 作答，写到同目录 <stem>.ans.json）
//   node selection-engine/programs/harness-bridge.mjs --apply-vision --run=<blueocean目录> [--out=<输出目录>]
//     AI 把看图结果写进 out/vision-bridge/<ASIN>.result.json 后，离线合并并重算等级、生成 report.html（0 积分，不改原目录）

import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultCloudRoot, listCloudPending, readCloudTaskForAnswer} from './harness-bridge-core.mjs';
import {listVisionPending, applyVisionBridgeToRun} from './harness-bridge-apply.mjs';

export const HARNESS_BRIDGE_USAGE = `AI harness 伴跑辅助（0 积分、不调用 Sorftime 接口）

  --pending                         列出未作答云端任务与未完成看图请求（默认动作）
  --show=<stem>                     打印指定云端任务的完整提示词与输入
  --apply-vision --run=<轮目录>     离线合并 out/vision-bridge/*.result.json，重算等级并生成 report.html
  可选：--out=<目录> --vision-dir=<目录> --cloud-dir=<目录> --json --help`;

const KNOWN_BOOL = new Set(['pending', 'apply-vision', 'json', 'help', 'h']);
const KNOWN_VALUE = new Set(['show', 'run', 'out', 'vision-dir', 'cloud-dir']);

/** 解析参数：不认识的参数一律拒绝（不静默忽略） */
export function parseHarnessBridgeArgs(argv = []) {
  const flags = {};
  const bad = [];
  for (let i = 0; i < argv.length; i += 1) {
    const s = String(argv[i]);
    if (!s.startsWith('--')) {
      bad.push(s);
      continue;
    }
    const body = s.slice(2);
    const eq = body.indexOf('=');
    const key = eq >= 0 ? body.slice(0, eq) : body;
    const val = eq >= 0 ? body.slice(eq + 1) : null;
    if (KNOWN_BOOL.has(key)) {
      if (val !== null) bad.push(s);
      else flags[key === 'h' ? 'help' : key] = true;
    } else if (KNOWN_VALUE.has(key)) {
      if (val !== null) flags[key] = val;
      else if (argv[i + 1] && !String(argv[i + 1]).startsWith('--')) flags[key] = String(argv[++i]);
      else bad.push(`${s}（缺值）`);
    } else bad.push(s);
  }
  if (flags['apply-vision'] && !flags.run) bad.push('--apply-vision 必须配 --run=<blueocean 输出目录>');
  return {flags, bad};
}

export async function main(argv = process.argv.slice(2)) {
  const {flags, bad} = parseHarnessBridgeArgs(argv);
  if (bad.length) {
    console.error(`不认识的参数或缺参数：${bad.join('、')}\n${HARNESS_BRIDGE_USAGE}\n什么都不跑。`);
    process.exitCode = 2;
    return null;
  }
  if (flags.help) {
    console.log(HARNESS_BRIDGE_USAGE);
    return null;
  }
  const cloudRoot = flags['cloud-dir'] || defaultCloudRoot();
  const visionDir = flags['vision-dir'] || 'out/vision-bridge';

  if (flags['apply-vision']) {
    try {
      const r = await applyVisionBridgeToRun({runDir: flags.run, visionDir, outDir: flags.out || null});
      if (flags.json) console.log(JSON.stringify(r, null, 1));
      else {
        console.log(
          `离线看图回填完成（0 积分）：合并 ${r.appliedCount} 个 ASIN，剩余未看完图 ${r.remainingVisionPending.length} 个`,
        );
        console.log(`报告：${r.mdPath}`);
        if (r.htmlPath) console.log(`网页报告：${r.htmlPath}`);
        if (r.htmlError) console.log(`⚠ report.html 失败：${r.htmlError}`);
      }
      return r;
    } catch (e) {
      console.error(`看图回填失败：${String(e?.message ?? e)}`);
      process.exitCode = 1;
      return null;
    }
  }

  if (flags.show !== undefined) {
    let task;
    try {
      task = readCloudTaskForAnswer({stem: flags.show, cloudRoot});
    } catch (e) {
      console.error(`读取待答任务失败：${String(e?.message ?? e).slice(0, 120)}`);
      process.exitCode = 2;
      return null;
    }
    if (!task) {
      console.error(`找不到待答任务：${flags.show}（可能已被作答收走或过期）`);
      process.exitCode = 1;
      return null;
    }
    if (flags.json) console.log(JSON.stringify(task, null, 1));
    else {
      console.log(`任务：${task.task}｜stem：${task.stem}`);
      console.log(`答案写到：${task.answerFile}`);
      console.log(`格式要求：${task.answerFormat}`);
      if (task.lastRejection)
        console.log(`上次被拒原因：${task.lastRejection.reason ?? JSON.stringify(task.lastRejection)}`);
      for (const m of task.messages) console.log(`\n--- ${m.role} ---\n${m.content}`);
    }
    return task;
  }

  const cloud = listCloudPending({cloudRoot});
  const vision = listVisionPending({visionDir, runDir: flags.run || null});
  const out = {pendingCloud: cloud.length, pendingVision: vision.length, cloud, vision};
  if (flags.json) console.log(JSON.stringify(out, null, 1));
  else {
    console.log(`待作答云端任务：${cloud.length} 个｜待看图候选：${vision.length} 个（0 积分本地文件扫描）`);
    for (const c of cloud.slice(0, 20))
      console.log(
        `  [cloud] ${c.stem}（${c.task}）→ 写到 ${c.answerFile}${c.lastRejection ? `｜上次被拒：${c.lastRejection}` : ''}`,
      );
    for (const v of vision.slice(0, 20))
      console.log(
        `  [vision] ${v.asin}：还差 ${v.pendingNos.length} 件（${v.pendingNos.join('、')}）→ 商品图 ${v.productImage ?? '—'} → 结果写 ${v.resultFile}`,
      );
  }
  return out;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase()
) {
  main().catch((err) => {
    console.error(`执行失败：${String(err?.message ?? err).slice(0, 200)}`);
    process.exitCode = 1;
  });
}
