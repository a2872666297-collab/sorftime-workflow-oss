<p align="center">
  <img src="docs/assets/banner.png" alt="Sorftime 全自动化工作流" width="100%">
</p>

<p align="center">
  <a href="https://github.com/a2872666297-collab/sorftime-workflow-oss/actions/workflows/ci.yml"><img src="https://github.com/a2872666297-collab/sorftime-workflow-oss/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0F4D92?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-25.8.1-2E8C99?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 25.8.1">
  <img src="https://img.shields.io/badge/tests-3%2C272%20passing-2E7D4F?style=flat-square" alt="Tests: 3,276 passing">
  <img src="https://img.shields.io/badge/coverage-89.9%25%20lines-0F4D92?style=flat-square" alt="Coverage: 89.9% lines">
  <img src="https://img.shields.io/badge/gate%3Afast-13%2F13%20pass-2E7D4F?style=flat-square" alt="gate:fast: 13/13 pass">
</p>

<h3 align="center">把跨境卖家的一句话问题，变成一条命令跑完的证据化报告。</h3>

<p align="center">选品 · Listing 诊断 · 广告 · 定价 · 备货 · 合规<br/>
覆盖 Amazon / Walmart / TikTok Shop / Shopee / Temu 五个平台，外加 1688 货源、Reddit / Quora 需求与专利检索。<br/>
数据全部来自 Sorftime 接口；程序负责取数、算账、判定、留痕，报告落到 <code>out/</code> 下。</p>

<p align="center">
  <a href="#亮点速览"><b>亮点速览</b></a> &nbsp;·&nbsp;
  <a href="#系统全景"><b>系统全景</b></a> &nbsp;·&nbsp;
  <a href="#工程质量"><b>工程质量</b></a> &nbsp;·&nbsp;
  <a href="#实测案例"><b>实测案例</b></a> &nbsp;·&nbsp;
  <a href="#六大程序"><b>六大程序</b></a> &nbsp;·&nbsp;
  <a href="#五分钟上手"><b>五分钟上手</b></a> &nbsp;·&nbsp;
  <a href="#文档地图"><b>文档地图</b></a>
</p>

## 亮点速览

<table>
<tr>
<td width="33%" valign="top">
<h4>🎯 证据优先的报告</h4>
每个结论都带数据来源、计算过程与缺口说明；接口没返回就写「缺 / 待核」，不补 0，不猜结论。
</td>
<td width="33%" valign="top">
<h4>🧩 一套目录，六种程序</h4>
<b>14 个环节</b>、<b>57 个数据面</b>、<b>38 个选品预设</b>，收敛为 6 个程序与统一入口 <code>run.mjs</code>；每条工作流都有登记与校验。
</td>
<td width="33%" valign="top">
<h4>🛡️ 可靠运行底座</h4>
有界循环、显式状态、图路由与独立审核：轮次 / 时长 / Token / 成本都有硬上限，超线即停。
</td>
</tr>
<tr>
<td valign="top">
<h4>🧾 全链路留痕</h4>
<code>run_id</code> / <code>trace_id</code> 脱敏追踪、调用台账、快照与哈希校验；任何结论都能回溯到证据。
</td>
<td valign="top">
<h4>🏗️ 认真的工程质量</h4>
3,276 项离线测试、覆盖率门槛、变异测试、模糊测试、SAST、gitleaks 与 13 步发布闸门；CI 三个 job 全是必需检查。
</td>
<td valign="top">
<h4>🔌 离线优先，按需取数</h4>
<code>--menu</code> / <code>--dry</code> 零积分预览；真实取数按积分记账并在硬预算处停下；蓝海开跑前先免费查一次余额，预算封顶在「余额 − 500」；单元测试全程离线、不碰真实接口。
</td>
</tr>
</table>

## 系统全景

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Sorftime 工作流全景：从一句话到证据化报告" width="100%">
</p>

<p align="center"><sub>图 1 · 从卖家一句话到证据化报告的端到端链路，以及可靠运行底座与质量门禁。数据取自本仓库 <code>workflows.json</code>、<code>gate.mjs</code> 与 2026-12-25 本地离线测试。</sub></p>

## 工程质量

<p align="center">
  <img src="docs/assets/quality-dashboard.svg" alt="工程质量快照：覆盖率、代码体量与门禁资产" width="100%">
</p>

<p align="center"><sub>图 2 · 工程质量快照（2026-12-25 本地离线全量测试；覆盖率阈值来自 <code>quality-baseline.json</code>）。</sub></p>

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 全量离线测试 + 覆盖率门槛 | `npm test` | 3,276 项 · 0 失败 · 0 跳过；行 89.90% / 分支 78.58% / 函数 88.84%（阈值 88 / 75 / 85；2026-12-26 本地离线实测） |
| 发布闸门快速档 | `npm run gate:fast` | 13 / 13 步通过 |
| 静态检查 | `npm run lint` · `format:check` · `typecheck` · `arch:check` · `lint:security` | 全部通过（SAST 仅中低危 warn） |
| 云端 CI | GitHub Actions `ci.yml` | 3 个 job；`master` 分支保护已设为必需检查 |

## 实测案例

真实 Sorftime 数据上的四次美国站蓝海选品运行（2026-12）：

| 日期 | 自动漏斗 | 合格候选 | 调用 / 积分 | 结果 |
| --- | --- | --- | --- | --- |
| 2026-12-16 | 5 轮自动筛选 | 0 个 | — | 不硬凑结论；人工复核从待核线索里选出 2 个可打样候选（B0FJW9RFT4、B0F5P59ZDH），并指出标题/属性冲突 |
| 2026-12-17 | 20 方向词 → 验 30 → 排序 8 | 1 个：B0GFYFTX88 | 206 次 / 1,096 积分 | 毛利 $13.37（38.2%）；账目逐项复算一致；外观在权命中 5 件待律师核 |
| 2026-12-24 | 20 方向词 → 类目 123 → 验 100 → 排序 50 | 2 个：B0HKHLKV23、B0FYNSS8V7 | 944 次 / 5,920 积分 | 毛利 39.4% / 26.5%；15 份产出；gate 14/14 PASS |
| 2026-12-26 | 30 方向词 → 类目候选 247 → 验 100 → 排序 52 | 3 个：B0H3V17BXF（C 级）、B0GVZ1MGDB（C 级）、B0H6K8ZY1K（D 级高风险不推荐） | 1,055 次 / 6,859 积分 | 预算 8,000 封顶（余额 8,683）；1688 全为 B 级参考价、广告账 watch/缺失，均待核；purchaseReady=false |

完整漏斗、成本拆解、专利初筛、验收结果与待核边界：[`docs/案例-蓝海选品实测.md`](docs/案例-蓝海选品实测.md)。

## 六大程序

**14 + 57 + 38 条工作流能力**最终收敛成 **6 个程序**，统一入口是 `run.mjs`；每条工作流指向哪个程序、带什么参数，以根目录的 `workflows.json` 为准。

| 程序 | 干什么 |
| --- | --- |
| `select` | 通用选品：方向词 → 细分类目 → 拉榜 → 品级三档 → 深挖 → 记账 |
| `blueocean` | 隐赚指数蓝海选品（主线，只跑 Amazon US/GB/DE） |
| `stage` | 环节剧本：给一个商品跑某个环节的判据线 |
| `dive` | 单品深挖：成本 / 需求 / 同款 / 对手 / 专利 / 带货 / 备货 |
| `market` | 市场体检：各类数据面 |
| `brief` | 日报看板：每天采快照，出日报与跨平台对比 |

## 五分钟上手

**准备**：Node.js **25.8.1**（见 `.nvmrc`）+ npm；一个 **Sorftime 账号凭证**（MCP 或 sorftime-cli 任选其一，见下文「准备」）；本地模型与 gitleaks 都是可选。

```bash
# 1) 安装依赖
npm ci

# 2) 新手向导：检查环境、说明秘钥去哪拿与积分怎么花（0 积分）
node selection-engine/programs/setup.mjs

# 3) 先看能力，不花积分
node selection-engine/programs/run.mjs --menu     # 14 个环节的菜单
node selection-engine/programs/daily.mjs --dry    # 看日常一轮预计花多少

# 4) 用卖家的话进入：默认只出计划，确认后加 --run 才真的发请求
node selection-engine/programs/route.mjs "帮我选品"
```

跑完看结果：蓝海 / 选品跑完会自动在运行目录生成 `report.html`（单文件，双击用浏览器打开；也能用 `node selection-engine/programs/html-report.mjs <运行目录>` 补生成，0 积分）。更完整的白话说明见 [新用户先读](docs/新用户先读.md)。

<details>
<summary><b>完整命令手册（准备 · 日常选品 · 心跳 · 测试与闸门 · 常见问题 · 发版）</b></summary>

### 跑之前要准备什么

1. **Node.js 25.8.1**（版本写在 `.nvmrc` 里）和 npm。装依赖：`npm ci`。
2. **Sorftime 账号凭证**。程序有两条取数通道，各用各的凭证：
   - MCP（主力，端点 `https://mcp.sorftime.com/`）：程序从 `~/.codex/config.toml` 的 `[mcp_servers.sorftime.http_headers]` 里读 `Authorization`；也可以用环境变量 `SORFTIME_MCP_ENDPOINT` / `SORFTIME_MCP_AUTH` 覆盖。
   - sorftime-cli（补 Amazon 的深度与批量）：全局装好 `sorftime` 命令，凭证在 `~/.sorftime/config.json`，默认 profile 是 `myaccount`（`SORFTIME_CLI_PROFILE` 改 profile，`SORFTIME_CLI_ENTRY` 改入口）。
3. **可选：本地模型**（本机 llama-server 加载 `qwen4`，默认 `http://127.0.0.1:8081`）。起着，量大但机械的中间加工（打标、分词组、供需匹配）就在本机跑；没起也能跑完，只是慢一些，或者交给云端 AI 补做，见 [本地模型与云端补做](docs/本地模型与云端补做.md)。
4. **可选：gitleaks**。只有跑密钥扫描（`npm run secrets:*`）和提交钩子时要用；没装时钩子会拦下提交，并打印怎么装。

### 用卖家的话进去（默认只出计划，不花积分）

```bash
node selection-engine/programs/route.mjs "帮我选品"
node selection-engine/programs/route.mjs "这个能不能做 https://www.amazon.com/dp/B0XXXXXXXX"
node selection-engine/programs/run.mjs ask "我的 listing 为什么没单" --id=B0XXXXXXXX
```

确认计划没问题再在命令末尾加 `--run`，那一步才真的发请求、才花积分。报告落在 `out/route/<日期>/`。

注意：直接写一句话是「关键词猜的」，程序会自己提示低置信度。要正式跑，用 `--ask=<ask.json>` 把卖家的话编译成结构化请求，字段见 [ask-schema](docs/ask-schema.md)。

### 日常选品一轮（花积分）

```bash
node selection-engine/programs/daily.mjs --dry               # 只看预估，不发请求
node selection-engine/programs/daily.mjs                     # Amazon 隐赚榜初筛：40 个线索；预估积分以 --dry 现算为准
node selection-engine/programs/daily.mjs --platform=walmart  # 其它平台：walmart / shopee / temu / tiktok
```

日常档只做初筛、不算账（加 `--deep` 会被直接拒绝）。算账单独跑：

```bash
node selection-engine/programs/run.mjs dive --id=<ASIN> --keyword="<主词>" --budget=500
```

### 每天的心跳

```bash
node selection-engine/programs/heartbeat.mjs            # 默认不花积分：知识库自检 + 快照新鲜度 + 记分牌提醒 + 出清单 + 出日报 + 本地数据快照 + 清旧 trace
node selection-engine/programs/heartbeat.mjs --dry      # 不发请求、不花积分：照常跑 0 积分步骤
node selection-engine/programs/heartbeat.mjs --collect  # 另外给各平台采当天快照（花积分）
```

退出码非 0 表示今天有一步没成，给定时任务用。Windows 任务计划程序和 cron 的照抄命令在 `heartbeat.mjs --help` 里。

心跳默认还会把本地数据做一份快照：原始留痕、审计台账、运行状态、观察名单、调用台账、日报/心跳汇总、专利证据等，落到 `out/backup/snapshots/<快照号>/`。没变的文件用硬链接复用（复用前会重算上一份文件 sha256；发现静默损坏就从源文件重抄并让心跳报错告警），默认保留最近 14 份。不包含凭证、`node_modules` 和可重算缓存。

```bash
node selection-engine/audit/backup.mjs --status        # 看有哪些快照
node selection-engine/audit/backup.mjs --run           # 立刻做一份快照
node selection-engine/audit/backup.mjs --verify        # 逐个文件核对大小和 sha256
node selection-engine/audit/backup.mjs --restore-test  # 真恢复到临时目录并核对，随后删掉
```

**失败告警**：心跳有步骤失败时，告警会记进 `out/audit/alerts.jsonl`；配了 `SORFTIME_ALERT_WEBHOOK` 还会推送。`SORFTIME_ALERT_FORMAT` 支持 `generic` / `slack` / `feishu` / `dingtalk`。webhook 地址是密钥，只从环境变量读，不写进台账、日志或仓库。

**运营健康**：`node selection-engine/audit/ops-health.mjs` 看两条自定 SLO——最近 30 天心跳成功率 ≥95%、最新备份 ≤2 天。加 `--strict` 时任一 SLO 不达标退出 1。

### 跑单个环节或数据面（花积分）

```bash
node selection-engine/programs/run.mjs 2 --id=B0XXXXXXXX                       # 2 号环节：Listing 全项诊断
node selection-engine/programs/run.mjs 1 --preset=selection-blue-ocean --markets=3
node selection-engine/programs/run.mjs keyword --keyword="storage box"          # 数据面
```

占位参数必须换成真实的词或编号，没给就报错，不会悄悄跑。

### 选品跑完之后

```bash
node selection-engine/audit/consolidate-picks.mjs <各轮输出目录>...   # 多轮并成一份清单
node selection-engine/audit/leads-pipeline.mjs --day=<日期>          # 并清单 → 登记记分牌 → 主图落盘
node selection-engine/audit/track-picks.mjs --baseline               # 登记观察名单，隔两三周 --check 复查
```

清单里过了初筛的只叫**线索**：它只说明没被排除，拿货价、头程、关税、专利都还没核。

### 测试、质量与安全（不花积分）

```bash
npm test                     # 单元测试 + 覆盖率阈值（阈值与测试数量底线在 quality-baseline.json）
npm run test:fast            # 只跑单元测试，不查覆盖率
npm run gate:fast            # 发布闸门快速档（13 步）
npm run gate                 # 完整闸门（含全量单测）

npm run lint                 # ESLint 全库，0 错才过
npm run format:check         # Prettier 全库，0 差异才过
npm run typecheck            # 核心模块类型检查
npm run arch:check           # dependency-cruiser：分层方向 + 静态循环依赖
npm run mutation:chargeable  # StrykerJS 靶向变异测试（计费重模块，基线 96.19%，下限 90%）
npm run mutation:all         # 全仓库变异测试（很慢；先 --list，按 out/ 结果续跑）
npm run fuzz                 # fast-check 模糊测试（默认每目标 1000 次）
npm run lint:security        # 静态安全分析：高危阻断，中低危只报告
npm run secrets:staged       # gitleaks 扫本次暂存的内容
npm run secrets:history      # gitleaks 扫整仓库 + 全部历史，发现即阻断
npm run audit:deps           # npm audit 扫根目录锁文件，高危 / 严重级阻断
npm run ci:local             # 按云端顺序把上面检查跑一遍
```

**Git 钩子**要先装一次：`git config core.hooksPath scripts/git-hooks`。装好后 `pre-commit` 跑密钥扫描 → ESLint → Prettier；`pre-push` 跑类型检查 → `npm test` → `gate:fast`。

**云端检查**在 `.github/workflows/ci.yml` 里分三个 job：`lint`（ESLint / Prettier / 类型检查 / 架构依赖 / 静态安全）、`security`（gitleaks 全历史 / npm audit）、`test`（单元测试 / 闸门）。

两个环境上的坑：

- `npm run audit:deps` 用的 registry 必须实现 audit 接口。默认镜像 `registry.npmmirror.com` 没实现（返回 404），设环境变量 `NPM_AUDIT_REGISTRY=https://registry.npmjs.org` 或加 `--registry https://registry.npmjs.org`。
- gitleaks 不在 PATH 上时，用 `GITLEAKS_BIN` 指向可执行文件；找不到就一律拦下，不放行。

### 花钱的事

真实取数按次扣 Sorftime 积分，程序自己记账并在超线时停下：

- `daily.mjs --dry`、`--help`、`heartbeat.mjs --dry` 不发请求、不花积分。
- 日常选品预估超过 1500 积分直接拒绝；累计到 6000 积分硬线自动停，要继续得人明确授权（`SORFTIME_APPROVE_CREDITS=1`）。蓝海选品有可调的自定积分硬预算 `--credit-budget`（默认 15000），并受 `--max` 调用上限管。
- 最贵的几类调用：类目走势一次 25 积分；专利按词 60、图搜 450、状态核实 150 积分一次。

口径和每条线的来历见 `AGENTS.md`。

### 目录结构

| 路径 | 里面是什么 |
| --- | --- |
| `selection-engine/programs/` | 6 个程序 + 统一入口、路由、每日心跳 |
| `selection-engine/platforms/` | 各平台的取数通道（MCP / CLI / 本地模型） |
| `selection-engine/knowledge/` | 领域知识层：认证、退货、季节、资金门槛这些行业判断 |
| `selection-engine/economics/`、`compliance/`、`analyzers/` | 算账、合规与文本分析 |
| `selection-engine/audit/` | 清单合并、记分牌、接口对账、专利图搜等核查脚本 |
| `selection-engine/tests/` | 单元测试（`npm test` 跑的就是这里） |
| `scripts/` | 提交钩子、CI 编排、三个安全脚本 |
| `security/audit-allowlist.json` | 依赖漏洞白名单：升不了的漏洞登记理由和日期 |
| `docs/` | 文档索引从 `docs/入口-索引.md` 和 `docs/工作流总表.md` 进 |
| `docs/assets/` | 展示页视觉素材（SVG） |
| `out/` | 报告与生成物，不进版本库 |
| `demo_raw.jsonl`、`demo_raw/` | 接口原始留痕，只留本机当证据，不进版本库 |

### 常见问题

- **命令报「不认识的参数」**：入口只认登记在册的参数，会直接拒绝、什么都不跑，不会悄悄丢掉。
- **报告里写「缺 / 待核」**：接口没返回就照实写，不补 0。「接口没数据」不等于「没有」。
- **想先看会花多少**：`daily.mjs --dry`（只估不跑）、`heartbeat.mjs --dry`（不花积分）。
- **原始留痕丢了**：`demo_raw.jsonl` / `demo_raw/` 不进版本库，换机用 `node selection-engine/audit/backup.mjs --restore=<快照号> --to=<新目录>` 从备份恢复。

### 发版（草稿 Release）

发版是“人工决定、自动检查、只建草稿”，不会自动把任何 release 公开：

1. 把 `package.json` 的 `version` 升到 `X.Y.Z`，把 `CHANGELOG.md` 的 `[未发布]` 内容移到 `## [X.Y.Z] — 日期` 下，并让 `[未发布]` 留空。
2. 提交后跑 `npm run release:verify`（或 `node scripts/release/release.mjs --tag=vX.Y.Z --strict-tag`）。
3. `git tag vX.Y.Z && git push origin master && git push origin vX.Y.Z`。推 tag 会触发 [`.github/workflows/release.yml`](.github/workflows/release.yml)：校验 tag/package/CHANGELOG，跑检查，交付 zip、SHA256SUMS、CycloneDX SBOM、release notes 和 manifest，并用 `gh release create --draft` 建**草稿**。
4. 人在 GitHub 看草稿并决定是否公开。

</details>

## 运行底座与边界

本仓库是**面向跨境选品业务的工作流**，不是通用 Agent 框架或 Agent 运行时。内置的 Harness / Bounded Loop / State / Graph / Eval 五大机制（[`docs/可靠运行框架-五大机制.md`](docs/可靠运行框架-五大机制.md)）是业务管线自己的约束与观测：

- **Harness**：`run_id` / `trace_id` 脱敏追踪、确定性审核员、分层发布闸门；
- **Bounded Loop**：轮次 / 时长 / 成本 / Token 上限、动作白名单与连续失败熔断；
- **State**：检查点落盘与恢复、事实溯源合并、画像来源与 TTL；
- **Graph**：定义期校验的节点/边引擎、`maxSteps` 防死循环、等待批准与 `--resume` 续跑；
- **Eval**：同时评结果与轨迹，区分阻断发布的回归集与不阻断的能力边界集。

这些机制用于约束本仓库自己的业务流水线，不承诺运行或托管其它 Agent；完整说明与接线现状见 [`docs/可靠运行框架-五大机制.md`](docs/可靠运行框架-五大机制.md)。

## 文档地图

| 想看什么 | 读哪份 |
| --- | --- |
| 每轮都要生效的铁律、判断口径、工作方式 | [`AGENTS.md`](AGENTS.md) |
| 卖家一句话怎么进、入口怎么跑 | [`docs/入口-索引.md`](docs/入口-索引.md) |
| 真实运行案例与数据（实测漏斗、成本、积分、验收） | [`docs/案例-蓝海选品实测.md`](docs/案例-蓝海选品实测.md) |
| 运行底座：Harness / Bounded Loop / State / Graph / Eval 五大机制与边界 | [`docs/可靠运行框架-五大机制.md`](docs/可靠运行框架-五大机制.md) |
| 路由：挑工作流编号 | [`docs/工作流总表.md`](docs/工作流总表.md) |
| 把卖家的话编译成结构化请求 | [`docs/ask-schema.md`](docs/ask-schema.md) |
| 调接口、写参数、排查问题 | [`docs/接口速查.md`](docs/接口速查.md) |
| 改程序代码、查某节报告为什么是空的 | [`docs/四个程序.md`](docs/四个程序.md) |
| 哪个环节能做 / 做不到 | [`docs/全环节矩阵.md`](docs/全环节矩阵.md) |
| 本地模型没装时怎么办 | [`docs/本地模型与云端补做.md`](docs/本地模型与云端补做.md) |
| 当前架构、模块边界与运行机制 | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| 怎么改代码、跑检查、提 PR | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| 凭证、安全扫描与漏洞报告 | [`SECURITY.md`](SECURITY.md) |
| 选品铁律全文 / 程序约束 | [`docs/选品铁律-详细.md`](docs/选品铁律-详细.md)、[`docs/程序约束-详细.md`](docs/程序约束-详细.md) |
| 重要工程决策为什么这么定 | [`docs/adr/README.md`](docs/adr/README.md) |
| 版本与里程碑 | [`CHANGELOG.md`](CHANGELOG.md) |

## 贡献 · 安全 · 许可

- 欢迎贡献：先读 [CONTRIBUTING.md](CONTRIBUTING.md)，改动前请看 [docs/代码评审.md](docs/代码评审.md)；`master` 已开启分支保护，CI 三个 job 全部通过才能合并。
- 发现漏洞或凭证泄露：按 [SECURITY.md](SECURITY.md) 走私密漏洞报告入口，不要公开 issue 贴利用细节。
- 许可证：[MIT](LICENSE)。`skills/amazon-ip-review/references/upstream/` 内含上游 Apache-2.0 内容，归属与许可见该目录 `README.md` 与 `LICENSE-Apache-2.0.txt`。

> **说明**：本项目不是 Sorftime 官方产品；使用前需自备 Sorftime 账号与凭证，接口与数据以 Sorftime 官方为准。运行产物（`out/` 等）与本地证据目录不纳入版本库。
