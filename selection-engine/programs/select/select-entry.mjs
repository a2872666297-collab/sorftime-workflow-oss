// programs/select/select-entry.mjs — 选品直接运行时的错误守卫与退出码
import {guardBackgroundErrors} from '../shared.mjs';

/** 仅当 select.mjs 被直接执行时运行 CLI；与统一入口 run.mjs 引入时保持静默 */
export function runIfMain(isMain, label, main) {
  if (!isMain) return;
  guardBackgroundErrors(label);
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
