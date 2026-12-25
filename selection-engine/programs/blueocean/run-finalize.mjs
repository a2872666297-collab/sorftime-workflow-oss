// run-finalize.mjs — 蓝海：--dive=N 跑完接着算账（从 blueocean.mjs 拆出，行为不变）
import {join} from 'node:path';

export async function runDiveStage(ctx, outDir) {
  const {DIVE_N, picks, REPO} = ctx;
  // --dive=N：一条命令跑完选品 + 算账（N 个品，每个一个独立进程）
  if (DIVE_N > 0 && picks.length) {
    const {spawnSync} = await import('node:child_process');
    const {traceChildEnv} = await import('../../runtime/trace.mjs');
    const picksJson = join(outDir, 'blueocean.json');
    console.log(`\n接着算账：前 ${Math.min(DIVE_N, picks.length)} 个品…`);
    // 用当前 node 可执行文件，不依赖 PATH 上有 node（2026-12-17 变体收尾）
    const r = spawnSync(
      process.execPath,
      ['selection-engine/programs/blueocean-dive.mjs', `--picks=${picksJson}`, `--limit=${DIVE_N}`],
      {
        cwd: REPO,
        encoding: 'utf8',
        timeout: 60 * 60 * 1000,
        stdio: 'inherit',
        env: {...process.env, ...traceChildEnv()},
      },
    );
    if (r?.status && r.status !== 0) console.log(`（算账子进程退出码 ${r.status}，看上面输出）`);
  }
}
