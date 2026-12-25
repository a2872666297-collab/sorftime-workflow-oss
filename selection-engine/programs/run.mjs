// run.mjs — 统一入口（2026-12-02 重构：主编号只给环节，预设与数据面不占编号）
//
// 用法（仓库根目录）：
//   node selection-engine/programs/run.mjs                         列出环节 + 数据面 + 38 个选品预设
//   node selection-engine/programs/run.mjs 2 --id=B0XXXXXXXX      跑 2 号环节（Listing 诊断）
//   node selection-engine/programs/run.mjs 1 --preset=selection-blue-ocean --markets=3   选品环节 + 指定打法
//   node selection-engine/programs/run.mjs keyword --keyword="storage box"   数据面（market keyword 视角）
//   node selection-engine/programs/run.mjs 80                      老编号仍可跑（指向选品预设，会提示新入口）
//   node selection-engine/programs/run.mjs select --preset 15      直接转发给程序
// 结构以仓库根 workflows.json 为准（stages / dataSurfaces / aliases），校验在 catalog.mjs。

import {loadCatalog, PROGRAMS, SURFACE_LEVEL, toArgv, validateCatalog} from './catalog.mjs';
import {renderMenu} from './menu.mjs';
import {parseArgs} from './shared.mjs';
// 知识库新鲜度自检（2026-11-27 加）：不依赖任何 AI 记得设定时任务，跑起来就查。
// 全新鲜时静默——每次启动都刷屏等于没有警告。口径见 AGENTS.md「知识库维护」。
import {checkKnowledgeFreshness, renderFreshnessWarning} from '../knowledge/freshness.mjs';
import {backupIfShrunk} from '../audit/rawlog-guard.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

export const LABEL = 'run';

/** 开跑前查一遍原始留痕：被外部清过就先把剩下的备份，再大声说出来（不阻塞跑批） */
function warnIfRawLogShrunk() {
  try {
    const r = backupIfShrunk();
    if (r.ok) return;
    console.log(`⚠️ demo_raw.jsonl 被外部清过：当前 ${r.lines} 行 < 高水位 ${r.highWater} 行（少 ${r.missing} 行）。`);
    console.log(
      r.backedUp
        ? `   已把现存内容备份到 ${r.backedUp}；历史行用 git 历史恢复。`
        : '   备份失败：out/backup 写不进去。',
    );
  } catch {
    // 自检不许成为故障点
  }
}

/** 启动时查一遍知识库；只警告，不阻塞（过期知识该让结论打折，不该让程序跑不起来） */
function warnIfKnowledgeStale() {
  try {
    for (const line of renderFreshnessWarning(checkKnowledgeFreshness())) console.log(line);
  } catch {
    // 自检本身不许成为故障点：查不了就静默跳过
  }
}

/** 列出目录：先环节（一整套），再数据面，最后选品预设 */
export function printCatalog(doc) {
  const stages = [...(doc?.stages ?? [])].sort((a, b) => a.num - b.num);
  console.log('环节（一整套：问题 → 判据线 → 三档 → 动作 → 退出 → 节奏）');
  for (const s of stages) {
    const presetInfo = s.program === 'select' ? `（--preset 选打法：${(s.presets ?? []).length} 个）` : '';
    console.log(
      `${String(s.num).padStart(2)}  ${s.key.padEnd(16)} ${s.program.padEnd(7)} ${s.status.padEnd(3)} ${s.name}${presetInfo}`,
    );
  }
  const surfaces = [...(doc?.dataSurfaces ?? [])].sort((a, b) => a.num - b.num);
  console.log(`\n数据面（取数通道，不占环节号，不给三档结论）共 ${surfaces.length} 条：`);
  for (const w of surfaces) {
    const tail = `${w.view ?? ''} ${Object.entries(w.args ?? {})
      .map(([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`))
      .join(' ')}`.trim();
    console.log(`      ${w.key.padEnd(38)} ${w.program.padEnd(7)} ${SURFACE_LEVEL[w.program] ?? ''} ${tail}`);
  }
  const sel = stages.find((s) => s.key === 'selection');
  const presets = [...(sel?.presets ?? [])].sort((a, b) => a.oldNum - b.oldNum);
  console.log(`\n选品环节的 ${presets.length} 个打法预设（用 --preset=<key> 选；老编号仍可当别名跑）：`);
  for (const pr of presets)
    console.log(`      ${pr.key.padEnd(32)} 老编号 ${String(pr.oldNum).padStart(2)}  ${pr.name}`);
  const chains = Array.isArray(doc?.chains) ? doc.chains : [];
  if (chains.length) {
    console.log(
      `\n环节链（${chains.length} 条，按图跑）：${chains.map((c) => c.key).join(' / ')}（run.mjs chain <key>；加 --plan 只看计划、不花积分）`,
    );
  }
  console.log(
    `\n程序：${Object.entries(PROGRAMS)
      .map(([k, p]) => `${k} = ${p.about}`)
      .join('；')}`,
  );
  console.log('卖家入口：run.mjs ask "<卖家原话>"（等同 route.mjs，默认只出计划不花积分）');
}

export async function main(argv = process.argv.slice(2)) {
  warnIfKnowledgeStale();
  warnIfRawLogShrunk();
  // 实时汇率（2026-12-11 用户定调"必须联网"）：跑环节前先取一次，进程内共用一份。
  // 这里失败不拦路——要算账的程序（选品/深挖/蓝海）自己会停下要求给网络，市场类报告照常跑。
  try {
    const {ensureFx} = await import('../economics/fx-live.mjs');
    await ensureFx();
  } catch {
    /* 汇率取不到不许拦住流程 */
  }
  const [first, ...rest] = argv;
  const doc = loadCatalog();
  const check = validateCatalog(doc);
  if (!check.ok) throw new Error(`workflows.json 目录不合格：\n${check.errors.join('\n')}`);
  if (first === undefined || first === '--list' || first === '--help') {
    printCatalog(doc);
    return null;
  }
  // 能力菜单（2026-12-02）：给大模型看的最短清单，从 workflows.json 现生成，不手写
  if (first === '--menu' || first === 'menu') {
    console.log(renderMenu(doc));
    return null;
  }
  // 卖家入口别名（2026-12-02）：run.mjs ask "<原话>" 等同于 route.mjs "<原话>"
  if (first === 'ask' || first === 'route') {
    const {main: routeMain} = await import('./route.mjs');
    return routeMain(rest);
  }
  // 环节链（2026-12-14）：run.mjs chain <key> 按 runtime/graph.mjs 的图跑 workflows.json 声明的一串环节；
  // 各程序自己的 CLI 入口一个字没改，链只是把它们按声明的顺序串起来。
  if (first === 'chain') {
    const {main: chainMain} = await import('./chain.mjs');
    return chainMain(rest);
  }
  // 直接转发给某个程序（select/dive/market/brief/stage 可以当第一个参数）
  if (PROGRAMS[first]) {
    const mod = await import(PROGRAMS[first].entry);
    return mod.main(rest);
  }
  const plan = toArgv(doc, first, parseArgs(rest));
  if (!plan) {
    throw new Error(
      `没有这个环节或数据面：${first}。用 --list 看目录；老编号可以跑，但新入口是「环节号/环节 key」或「数据面 key」。`,
    );
  }
  if (plan.note) console.log(`[${LABEL}] ${plan.note}`);
  if (plan.entry?.status === '计划') throw new Error(plan.note ?? `环节 ${first} 还没上线`);
  if (plan.missing.length) {
    const e = plan.entry ?? {};
    throw new Error(
      `${first}「${e.name ?? ''}」需要你给参数：${plan.missing.map((k) => `--${k}=…`).join(' ')}（占位符不能直接跑）`,
    );
  }
  const title =
    plan.kind === 'stage'
      ? `环节 ${plan.entry.num}「${plan.entry.name}」`
      : plan.kind === 'preset'
        ? `选品预设「${plan.entry?.presets?.find((p) => p.key === plan.argv[0]?.replace('--preset=', ''))?.name ?? ''}」`
        : `数据面「${plan.entry?.name ?? first}」`;
  console.log(`[${LABEL}] ${title} → ${plan.program} ${plan.argv.join(' ')}`);
  const mod = await import(PROGRAMS[plan.program].entry);
  return mod.main(plan.argv);
}

runMainOrExit(import.meta.url, main);
