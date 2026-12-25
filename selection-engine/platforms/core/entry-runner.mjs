// entry-runner.mjs — 脚本入口收尾的共用写法（是否直接运行仍由 isMainModule 判断）
import {isMainModule} from './is-main.mjs';

/** 直接运行时执行 main()：resolve 的退出码写到 process.exitCode，异常打印并 exitCode=1（原 .then 口径） */
export function runMainAsExitCode(
  moduleUrl,
  main,
  {formatError = (err) => String(err instanceof Error ? err.message : err)} = {},
) {
  if (!isMainModule(moduleUrl)) return false;
  let pending;
  try {
    pending = main();
  } catch (err) {
    console.error(formatError(err));
    process.exitCode = 1;
    return true;
  }
  Promise.resolve(pending).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(formatError(err));
      process.exitCode = 1;
    },
  );
  return true;
}

/** 直接运行时执行 main().catch：打印原始错误并 process.exit(1)；可先执行 before 钩子 */
export function runMainOrExit(
  moduleUrl,
  main,
  {
    before = null,
    onError = (err) => {
      console.error(err);
      process.exit(1);
    },
  } = {},
) {
  if (!isMainModule(moduleUrl)) return false;
  if (typeof before === 'function') before();
  Promise.resolve()
    .then(() => main())
    .catch((err) => onError(err));
  return true;
}

/** 直接运行时执行同步 main()：返回值写 process.exitCode，异常打印并 exitCode=1 */
export function runSyncMain(
  moduleUrl,
  main,
  {formatError = (err) => String(err instanceof Error ? err.message : err)} = {},
) {
  if (!isMainModule(moduleUrl)) return false;
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(formatError(err));
    process.exitCode = 1;
  }
  return true;
}

/** 统一的 --help / -h 处理：命中就打印帮助并返回 true */
export function printHelpIfRequested(argv, help) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(help);
    return true;
  }
  return false;
}
