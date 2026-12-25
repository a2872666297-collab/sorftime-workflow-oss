// _offline-now.mjs — 当**第一个** import 用：先把离线环境变量设好（不是测试文件，node --test 不会跑它）
//
// 为什么需要它：`platforms/core/mcp.mjs` 在模块加载时就把 `SORFTIME_RAW_LOG` 读进常量
// （见 mcp.mjs 的 `const RAW_LOG = process.env.SORFTIME_RAW_LOG ?? …`）。
// 所以"先 import 平台模块、后调 offlineEnv()"的测试文件，写留痕时会落到仓库根目录——
// 2026-12-11 清空留痕之后实测到：pick-scoreboard.test.mjs 往 demo_raw.jsonl 写了 5 条假记录。
//
// 用法：文件第一行 `import './_offline-now.mjs';`，后面照常写静态 import。
// ESM 的 import 按书写顺序求值，所以环境变量会在平台模块加载之前就位。
import {offlineEnv} from './_offline.mjs';

export const TEST_TMP = offlineEnv();
