# WorkBuddy 使用指南：哪些环节在 WorkBuddy 用不了，备用方案是什么

这份文档写给**在 WorkBuddy 里跑本项目**的卖家，以及被卖家叫来干活的 **WorkBuddy AI**。

一句话结论：**Sorftime 官方数据接口（MCP）、算账、选品主程序、离线报告在 WorkBuddy 里都能跑。** 有 6 个环节会因为 WorkBuddy 的沙箱规则或“AI 一次只能等一个命令跑完”的工作方式而**失败、干等超时或悄悄跳过**——其中大部分已经改成自动兜底；剩下少数外网免费网页源在直连不通的网络里仍需要设一个代理环境变量，程序不会假装查过。

> 边界声明（2026-12-24）：本项目不绕过 WorkBuddy 的安全沙箱（不绕过 `reg.exe` 黑名单、不从 Bash 偷调 PowerShell），也不读取 WorkBuddy 宿主内部凭证去私下调用平台模型（如 `WORKBUDDY_VLM_*` 一律不碰）。需要 AI 做判断时，走公开透明的文件信箱协议，所有结果都如实写明证据缺口，不承诺盈利、不承诺“绝对不侵权”。

---

## 一、WorkBuddy 各环节可用性与备用方案总表

| 环节 | 以前在 WorkBuddy 里会发生什么 | 现在的自动兜底 / 备用方案 | 还花钱吗 | 仍需注意 |
| --- | --- | --- | --- | --- |
| **1. Sorftime MCP 凭证读取** | 程序只认 `~/.codex/config.toml`、`~/.sorftime/mcp.json`、环境变量 `SORFTIME_MCP_AUTH`；客户明明在 WorkBuddy 里配了 MCP，却报“没找到 Sorftime MCP 凭证” | **自动多认两处**（排在原有来源之后，绝不覆盖已有配置）：① 会话环境变量 `CODEBUDDY_MCP_CONFIG` 里的 `mcpServers`；② `~/.workbuddy/mcp.json`（或 `WORKBUDDY_CONFIG_DIR/mcp.json`）。仅按条目的 `url` 判断凭证归属：直连 `sorftime.com` 或其子域名（或手写无 `url` 的 `sorftime` 条目）才读取 `headers.Authorization`（只读不回显；只要 `url` 指向本地或代理转发地址如 `127.0.0.1`，即使带 `_upstreamUrl` 也跳过，防止误拿代理 token） | 0 积分（自检本身免费） | 如果客户是通过 WorkBuddy 连接器商店接入、内部走 `connector-proxy` 多路转发，子进程读不到它的上游密钥 → **备用方案：写一个 `~/.sorftime/mcp.json`**（格式 `{"authorization":"秘钥"}`）即可，秘钥不要直接贴在聊天里 |
| **2. 权利要求 PDF 抽取**（关键词强相关发明、自动专利深审） | WorkBuddy 里默认 `python` 指向 WorkBuddy 自带的精简 Python（没装 `pypdf`/`pymupdf`），报 `no PDF reader`；错误消息还被 120 字长路径截断，只剩 `Command failed: ...pdf_extract.py` | **自动查找装了 PDF 库的 Python**：`SORFTIME_PYTHON` → `SORFTIME_PDF_PYTHON` → `python` → `py`（Windows）→ `python3` → 自动扫描 `%LOCALAPPDATA%/Programs/Python/Python3xx/python.exe`（高版本优先）。找到第一个能用的后进程内缓存复用；报错改为一行清晰根因 | PDF 下载与解析 0 积分 | 如果客户电脑上任何 Python 都没装 `pypdf`/`pymupdf`：设 `SORFTIME_PYTHON=<python.exe 完整路径>` 前先在对应 Python 里装库；实在抽不出时会退回 Google Patents 网页兜底，再不行按权利要求未闭合缺口写进等级，**绝不冒充已排除** |
| **3. 本地模型缺失时的机械判断**（类目粗筛、打标、候选排序、相关性、专利弱相关对照、自动权利要求对照等） | WorkBuddy Bash 非交互 → 文件信箱只等 **30 秒**；AI 被同步命令卡住根本没回合写答案 → 首任务超时后本轮标记 `cloudDown`，**后面所有这类判断整轮跳过**，质量悄悄缩水。带 PTY 的终端又会被误判“纯命令行”0 秒跳过 | 程序识别到在 WorkBuddy 里运行后，**默认给 15 分钟伴跑窗口**（自定线，可用 `SORFTIME_CLOUD_WAIT_MS` 改）等 AI 作答；新增伴跑助手 `selection-engine/programs/harness-bridge.mjs`（列出待答任务、打印完整提示词）。**备用方案两条路任选**：① 本地模型或云端 API key 自动跑（0 Sorftime 积分，云端 API 花自己的 key）；② 让 WorkBuddy AI 后台跑主程序 + 循环作答信箱文件（0 Sorftime 积分） | 本地/文件桥 0 积分；云端 API 用自己的 key | 文件桥答案经过与本地模型同一套校验器（编造的 id 会被丢）；答案缓存复用，下次跑同输入不重答。harness 补做的 token 程序侧测不到，如实记“未计量”（消耗的是 AI 会话用量） |
| **4. 外观专利看图复核**（无本地视觉模型、无 `VISION_*` API key 时走 harness 看图桥接） | 主流程只写 `out/vision-bridge/<ASIN>.request.json` **不等结果**继续往下跑 → 当轮报告留一堆“在权外观未看图复核”（C/D 级）；旧文档让“再跑一遍 blueocean --vision-review=harness”，会**重新花取数积分** | 两种用法一起配合：① **伴跑时提前看图**：AI 在后台主程序运行期间就把 `.result.json` 写好，后面轮到的候选当场读到；② **跑完 0 积分收口**：`node selection-engine/programs/harness-bridge.mjs --apply-vision --run=<这一轮目录>`，自动把 `.result.json` 合进本轮 review 快照重算等级、四选一结论，在新子目录 `bridge-finalized/` 生成 `blueocean.json`、`blueocean.md`、`report.html` 和对比说明 `bridge-finalized.md` | **0 积分**（离线重算） | **不改原始轮目录、不改全局 `out/patent-review.json` 账本**。`picks` 入选名单沿用原轮（不擅自把非入选品塞进名单），其它候选的新等级在 `bridge-finalized.md` 表里同样列出。`unknown` 和置信度 <0.6 的 C **不算排除**（继续留在待看清单）；明确判 B 的尊重结论不反复催。图片复核不是法律意见 |
| **5. 免费外网网页源兜底**（`select` 默认开启的 Google Patents 外观关键词初筛、Google Patents HTML 权利要求兜底、USPTO 自有品牌商标查询） | ① 程序读 Windows 系统代理靠执行 `reg query`，而 **WorkBuddy 沙箱把 `reg.exe` 列入程序黑名单**（实测拒绝执行且不可审批绕过）；② Google Patents 在中国大陆直连也不通 → 免费初筛报“源不可用”、HTML 兜底 `fetch failed` | **自动兜底改法**：在 WorkBuddy 下不再白跑 `reg` 撞黑名单；新增专用环境变量 **`SORFTIME_PROXY_URL`**（优先级最高），也认 `HTTPS_PROXY`；直连失败且未配代理时，错误说明直接写明 WorkBuddy 沙箱限制和设置方法 | 网页请求本身 0 Sorftime 积分 | **这是仍需环境配合的一项**：客户电脑若访问 Google/USPTO 必须走代理，请先设 `SORFTIME_PROXY_URL=http://127.0.0.1:端口`（或 `HTTPS_PROXY`）再跑。没代理时：`select` 免费初筛失败照实写“源不可用”，不会阻塞主流程（也可用 `--no-patent-screen` 主动关掉这层免费初筛）；Sorftime 官方关键词专利与图搜接口照常可用。USPTO 商标网页偶有 WAF 202/403 拦截（非 WorkBuddy 特有），会如实写商标待人工核 |
| **6. 自检向导与长任务执行方式** | 不知道自己的 Python 能不能抽 PDF；WorkBuddy 前台同步 Bash 默认 120 秒才转后台，AI 前 2 分钟干瞪眼 | `setup.mjs` 新增“权利要求 PDF 解析 Python”检查项；在 WorkBuddy 中运行时自动多输出一段**【WorkBuddy 专属说明】**（凭证来源、Python 路径、伴跑/0 积分收口命令、代理提示），全程 0 积分不打印秘钥。长任务统一建议**后台启动 + AI 伴跑** | 0 积分 | 第一次真实取数时，WorkBuddy 可能弹网络或命令授权弹窗，客户点“允许”即可 |

### 哪些环节在 WorkBuddy 里直接就能跑（不受上面影响）

- **Sorftime 官方 MCP 接口取数**（类目、产品、关键词、隐赚榜、图搜、专利状态、财务等）：程序走 `https://mcp.sorftime.com/` 标准 HTTP 请求，不依赖 `reg`、不依赖 Python。前几次弹沙箱授权允许即可。
- **`sorftime-cli`（可选深度/批量数据）**：程序用当前 Node 进程直接执行 CLI 入口 JS 文件（`process.execPath`），不经过 `.cmd` 包装脚本，Windows / WorkBuddy 下没有 `.cmd` 路径坑；只要 `~/.sorftime/config.json` 配好账户 profile 即可。
- **算账、阈值硬门、A/B/C/D 分级、一致性闸门、FTO triage 底稿、`report.html` 生成**：纯本地 JS 计算，0 额外积分，完全可用。
- **`daily` 初筛、`brief` 日报、`heartbeat` 心跳（不加 `--collect` 时）**：正常可用；`heartbeat --collect` 只走 Sorftime 接口也正常。
- **单品深挖 `dive`**：主数据走 Sorftime 接口可用；有 1688 供货/重量 PDF 或关税 PDF 时走第 2 条的 Python 自动发现；涉及本地打标/排序时走第 3 条的本地模型或 WorkBuddy 伴跑。
- **人工商标/版权签收闸（`out/ip-cleared/<ASIN>.json`）**：所有环境都必须过，这不是 WorkBuddy 的限制，也不会为了兼容 WorkBuddy 取消这道闸。

---

## 二、给 WorkBuddy 客户的三步上手

1. **跑自检（0 积分）**：
   ```bash
   node selection-engine/programs/setup.mjs
   ```
   看输出里的三行：`Sorftime MCP 凭证`、`权利要求 PDF 解析 Python`、`本地 AI 模型`（以及最后的 `【WorkBuddy 专属说明】`）。
2. **缺凭证补凭证**：
   - 推荐写文件：`C:\Users\<你>\.sorftime\mcp.json`（内容 `{"authorization":"你的秘钥"}`）；
   - 如果已经在 WorkBuddy 里以“直连 HTTP MCP”方式配置了 `sorftime`，向导会自动识别并显示来源，不用再配。
3. **把下面那段话直接发给 WorkBuddy 里的 AI**（不用自己记命令）。

---

## 三、直接复制给 WorkBuddy AI 的指令模板

### 模板 A：无本地模型、让 WorkBuddy AI 全程伴跑（推荐，功能最完整，Sorftime 积分只花在选品取数本身）

> 请先读项目里的 `docs/WorkBuddy使用指南.md`，按 WorkBuddy 兼容规程帮我跑一轮蓝海选品：
> 1. 先跑 `node selection-engine/programs/setup.mjs`（0 积分），告诉我环境缺什么；有缺项先补好再继续。
> 2. 正式跑之前，先用大白话告诉我预估要多少 Sorftime 积分、花在哪、可能一个都选不出来，等我明确同意后再跑。
> 3. 我同意后，把选品命令用**后台任务**启动（不要在前台同步干等），并在当前 shell 里保证未设 `SORFTIME_CLOUD_FALLBACK=off`（本地模型不存在时，程序会自动给文件信箱 15 分钟等待窗口）。
> 4. 主任务运行期间，每隔一会儿执行一次（0 积分）：
>    `node selection-engine/programs/harness-bridge.mjs --pending --run=<轮目录>`
>    - 对 `[cloud]` 任务：运行 `node selection-engine/programs/harness-bridge.mjs --show=<stem>` 读取完整提示词与输入，严格按提示词要求生成 JSON，写进它提示的 `.ans.json` 文件（格式 `{"value": ...}`；真答不了写 `{"decline": true, "reason": "..."}`，不要编造数据）。答案要过校验器，失败时读 `--pending` 里的 `lastRejection` 修正重答。
>    - 对 `[vision]` 项：用你的看图能力查看商品主图与每件专利图（本地路径直接看，网络图片先下载到临时目录再看），按 A=高度相似 / B=相近但实质差异 / C=不是同一外观 / 拿不准=unknown 判断，把结果合并写到该项的 `resultFile`（`out/vision-bridge/<ASIN>.result.json`），格式 `{"asin":"...","results":[{"no":"...","verdict":"C","confidence":0.9,"notes":"简短理由"}]}`。A/B/C 都要给 0–1 的数字置信度（建议 0.8–1.0，真没把握才给 <0.6 或 unknown）。已经写过的件保留，别只写新增的。
> 5. 主任务结束后，检查是否还有未完成的看图项，然后执行 0 积分收口：
>    `node selection-engine/programs/harness-bridge.mjs --apply-vision --run=<轮目录>`
>    把生成的 `bridge-finalized.md` 和 `bridge-finalized/report.html` 打开/呈现给我看，并汇报实际消耗积分、token 口径和剩余人工核查项（商标/版权人工签收）。

### 模板 B：不想陪跑（让 AI 自己后台跑，机械小步骤跳过，事后再补看图）

> 我没有本地模型，也不想陪跑作答。请给命令设 `SORFTIME_CLOUD_WAIT_MS=0` 后后台跑选品（这会让缺本地模型的机械判断直接跳过并在报告如实写明，不会假装做过），跑完后列出外观桥接请求并帮我补看图、跑 `harness-bridge.mjs --apply-vision` 收口。花钱前先报预估，我同意再跑。

### 给客户自用终端命令的小抄（不用 AI 伴跑时）

- **有代理需求的外网源**：`SORFTIME_PROXY_URL=http://127.0.0.1:端口`（Git Bash：`export SORFTIME_PROXY_URL=...`；PowerShell：`$env:SORFTIME_PROXY_URL="..."`）。
- **指定能抽 PDF 的 Python**：`SORFTIME_PYTHON=C:\Users\<你>\AppData\Local\Programs\Python\Python314\python.exe`（一般不用设，程序会自动找）。
- **本地模型地址**：默认 `http://127.0.0.1:8081`、模型名 `qwen4`；不一样就设 `SORFTIME_LOCAL_URL` / `SORFTIME_LOCAL_MODEL`。
- **文件桥等待窗口**：默认 WorkBuddy 下 15 分钟；改成其它毫秒数用 `SORFTIME_CLOUD_WAIT_MS=<毫秒>`，设 `0` 立即跳过。若只设了跳过，报告里对应机械判断层会写明“跳过”，属于已知取舍。

---

## 四、遇到问题先看这三处

1. 自检输出 `setup.mjs` 的 `【WorkBuddy 专属说明】` 段——它直接告诉你哪一项没就绪。
2. 报告或日志里若出现“源不可用 / Google Patents 没连上 / waf_blocked”——属于外网免费网页源网络问题，按第一节第 5 条设 `SORFTIME_PROXY_URL`；这些层失败不会把 Sorftime 官方数据判成“没有问题”。
3. 权利要求没读成时四选一结论只会是「暂缓待补证」（或本来就有矛盾的「放弃/改款」），绝不会因为 WorkBuddy 环境抽不出 PDF 就给「可推进」。
