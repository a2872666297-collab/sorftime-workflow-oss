// blueocean-cmd.mjs — 给 run.mjs 的入口包装。
//
// blueocean.mjs 现在是带 isMain 守卫的入口：直接运行才执行流程，被 import 时只导出 main/isMain。
// 这里把 run.mjs 传来的参数塞回 process.argv，再显式调用导出的 main()。
export async function main(argv = []) {
  process.argv = [process.argv[0], process.argv[1], ...argv];
  const {main: runBlueocean} = await import('./blueocean.mjs');
  await runBlueocean();
}
