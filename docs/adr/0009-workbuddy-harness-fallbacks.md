# ADR-0009：WorkBuddy 环境自动兜底与备用方案

- 状态：Accepted
- 日期：2026-12-24
- 关联：`docs/WorkBuddy使用指南.md`、`docs/视觉复核接入.md`、`docs/本地模型与云端补做.md`、`docs/新用户先读.md`

## 背景与问题

卖家的部分客户使用 WorkBuddy 运行本工作流（AI 在对话中通过 Bash / PowerShell 工具调用 Node 程序）。实测与代码核查发现 WorkBuddy 相比普通终端有六处结构差异导致环节失效或降级：

1. **MCP 凭证发现缺口**：`readMcpAuth` 只查环境变量、`~/.codex/config.toml`、`~/.sorftime/mcp.json`，不查 WorkBuddy 的 `mcp.json` 或会话注入的 `CODEBUDDY_MCP_CONFIG`（JSON 字符串）。客户已在 WorkBuddy 配好 Sorftime MCP 也会报“没找到凭证”。
2. **Python 解析库缺失**：WorkBuddy Bash 的 `python` 优先命中 WorkBuddy 自带精简解释器（无 `pypdf`/`pymupdf`）。`claims-pdf.mjs` 只试单个 `PDF_PYTHON` 且把 `e.message` 截断 120 字符（丢掉 `stderr` 的 `no PDF reader`，只剩长命令路径），导致权利要求 PDF 抽取失败并退到 Google Patents（而 Google Patents 直连失败）→ 全部落“未闭合”。
3. **文件信箱等待窗口与同步工具模型冲突**：`cloudWaitPlan` 以 `process.stdout.isTTY` 判断“纯命令行 vs harness 并发作答”。WorkBuddy Bash 非 TTY → 首任务只探 30 秒；而 AI 在同步 Bash 工具返回前拿不到回合写 `.ans.json`，30 秒后 `cloudDown` 触发，**整轮后续本地机械任务全部跳过**。带 PTY 的终端则被误判为纯命令行 0 秒跳过。
4. **看图桥接非阻塞且无 0 积分回填闭环**：harness 看图模式只写 `.request.json` 不等 `.result.json`；AI 事后写好结果，旧文档建议重跑 `run.mjs blueocean --vision-review=harness`（重花取数积分），或跑 `blueocean-resume.mjs`（只读全局 `out/patent-review.json`，不读 `out/vision-bridge/*.result.json`）。
5. **沙箱拦截 `reg.exe` 与 PowerShell**：实测 WorkBuddy 安全策略把 `reg.exe` 拉入程序黑名单（不可绕过），从 Bash 调 `powershell.exe` 也被安全钩子拒绝。`proxy.mjs` 与 `patent-screen` 依赖 `reg query` 读 WinINET 系统代理，在 WorkBuddy 下静默失效；Google Patents / USPTO 商标网页在直连受限网络随之失败。
6. **setup 向导缺 WorkBuddy 针对性提示**：不检测 PDF Python，不提示沙箱代理限制与伴跑规程。

## 决策

1. **WorkBuddy 识别集中放在纯函数 `platforms/core/workbuddy-env.mjs`**：凭 `WORKBUDDY_APP_NAME` / `WORKBUDDY_CONFIG_DIR` / `CODEBUDDY_SESSION_ID` 判断；导出 `WORKBUDDY_DEFAULT_CLOUD_WAIT_MS`（自定线 15 分钟）、`proxyEnvValue`（`SORFTIME_PROXY_URL` 最优先）、`proxyFailureHint`。不读取、不调用任何宿主内部 VLM/服务凭证（如 `WORKBUDDY_VLM_*`、`connector-proxy` 密钥）。
2. **凭证只读追加来源**：`readMcpAuth` 保持原优先级（env → codex toml → `~/.sorftime/mcp.json`），其后依次追加 `CODEBUDDY_MCP_CONFIG` 与 WorkBuddy `mcp.json`，只按 `cfg.url` 判断凭证归属：当 `cfg.url` 非空时要求主机名为 `sorftime.com` 或其子域名（忽略大小写、去尾部 `.`），若是本地/代理地址（含 `127.0.0.1`）即使带 `_upstreamUrl` 也跳过（因为 `headers.Authorization` 属于 `cfg.url`）；无 `url` 时只认键名为 `sorftime` 的手写条目，不猜 `_upstreamUrl` 的 headers 归属。若客户走 `connector-proxy` 内部转发读不到上游密钥，备用方案仍是写 `~/.sorftime/mcp.json`。绝不打印秘钥。
3. **PDF Python 自动发现与干净报错**（新模块 `platforms/core/python-pdf.mjs`）：候选含 `SORFTIME_PYTHON`、`SORFTIME_PDF_PYTHON`、`python`、`py`、`python3` 及扫描 `LOCALAPPDATA/Programs/Python/Python*` 的本地解释器；用 `importlib.util.find_spec` 轻量探测是否装了 `pymupdf` 或 `pypdf`，进程内缓存首个可用解释器。显式传入 `python` 参数时保持原单解释器语义（兼容测试桩与调用方覆盖）。报错由 `shortExecError` 提取 `stderr` 末行根因，去掉 `Command failed:` 长路径；`duty-live` 关税 PDF 兜底共用候选列表。`setup.mjs` 增加 PDF Python 检查项与 WorkBuddy 专属说明段。
4. **云信箱窗口适配 WorkBuddy**：`cloudWaitPlan` 新增 `isWorkBuddy` 参数（默认按环境识别），WorkBuddy 下未显式设置 `SORFTIME_CLOUD_WAIT_MS` 时返回 15 分钟窗口 `workbuddy-harness`；显式设 `0` 可立即跳过（无人伴跑模式）。
5. **伴跑助手与 0 积分看图收口**（`harness-bridge.mjs` + `harness-bridge-core.mjs` + `harness-bridge-vision-pending.mjs` + `harness-bridge-apply.mjs`）：
   - `--pending [--run]` 列出待答云端任务与未完成看图项（按 runDir 时以候选 blocking + 快照 review/confirmed + 已有 `.result.json` 综合计算；unknown 与置信度 <0.6 的 C 不算排除，明确 B 不反复催）；
   - `--show=<stem>` 输出完整提示词与输入，`stem` 白名单防路径穿越；
   - `--apply-vision --run=<dir>` 复用官方 `applyBridgeVision`/`applyVisionRows`/`resumeCandidate`/`gradeCandidate`/`buildStageReviews`，并同步刷新 `qualification.grade`、`queue.batches` passed 理由、四选一 `patentDeepReview`；输出到 `<runDir>/bridge-finalized/`（`blueocean.json`、`blueocean.md`、`report.html`、`bridge-finalized.md`、合并后 review/confirmed 副本），**不改原轮文件、不改全局 `patent-review` 账本**，跑 `findBlueoceanContradictions` 与 `blueoceanConsistencyIssues` 自检并如实写入摘要。`picks` 名单沿用原轮避免破坏漏斗计数，其它候选的新等级在对比表中完整列出。
6. **代理边界诚实处理**：支持 `SORFTIME_PROXY_URL`；WorkBuddy 下 `resolveProxyUrl` 不再尝试 `reg`（避免撞沙箱黑名单与产生拦截噪音），无环境代理时返回 `null` 并由 `proxyFailureHint` 给出设 `SORFTIME_PROXY_URL` / `HTTPS_PROXY` 的明确提示。不尝试绕过沙箱或偷调 PowerShell。

## 后果与取舍

- 正面：WorkBuddy 客户直连 MCP 可零配置取凭证；PDF 权利要求抽取不再因 WorkBuddy 内置 Python 无库而失效；harness 伴跑不再 30 秒假死整轮跳过；看图补全不再被迫重跑付费轮（0 积分出全套报告）；错误提示人话可执行。
- 负面/成本：首次探测 Python 会起少量本地子进程（毫秒级，进程内缓存后不再起）；文件桥答案消耗的是 AI 会话 token，程序侧无法实测，报告继续如实标“未计量”。
- 不做的事：不为兼容 WorkBuddy 取消商标/版权人工签收闸、不把 `unknown`/低置信 C 标成排除、不在无证据时给「可推进」、不绕过宿主安全沙箱。`select` 免费 Google Patents 初筛与 USPTO 网页商标查询在完全无代理且直连不通的网络下仍需设代理环境变量，程序照实标不可用而不伪造结果。

## 验证

- 新增离线测试 `selection-engine/tests/workbuddy-compat.test.mjs`（覆盖环境识别、凭证优先级与 connector-proxy 隔离、秘钥不外泄、云等待窗口覆盖优先级、代理环境变量与 WorkBuddy 跳过注册表、Python 候选扫描与回退、干净错误文本、信箱清单与防穿越、非法参数 exitCode=2、看图回填 A/B 升级与 unknown/低置信 C 保留、原文件不改与一致性自检 0 问题）。
- 真实 12-23 轮离线冒烟（写入临时目录）：回填 4 份已有 `.result.json` 后等级 A/B/C/D 与独立人工复核一致，`findBlueoceanContradictions = 0`、`blueoceanConsistencyIssues = 0`、`report.html` 正常生成。
