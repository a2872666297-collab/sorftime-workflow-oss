# Sorftime 全自动化工作流

把跨境电商卖家的一句话问题，变成一条命令跑完的报告：选品、Listing 诊断、广告、定价、备货、合规……
数据全部来自 Sorftime 的接口，程序负责取数、算账、判定、留痕，报告落到 `out/` 下。

覆盖 Amazon / Walmart / TikTok Shop / Shopee / Temu 五个平台，外加 1688 货源、Reddit / Quora 需求和专利检索。

> 这份 README 只讲「怎么跑起来」。判断口径、规则台账、接口细节在 `AGENTS.md` 和 `docs/` 里。

> **开源版说明**：本仓库是清洗后的工程版，只保留可运行代码、测试、规范与使用文档。原内部仓库里的业务运行产出（`out/`、`runs/`、`archive/`）、`series/` 下的接口原始数据与视频子项目、大部分内部评审记录和真实选品报告未随本仓库发布。本项目不是 Sorftime 官方产品，使用前需自备 Sorftime 账号与凭证，接口与数据以 Sorftime 官方为准；许可证见 [LICENSE](LICENSE)。

## 零、第一次用（5 分钟配好）

1. 装 Node.js（版本见 `.nvmrc`），在项目目录运行 `npm ci`。
2. 运行新手向导（不取数、0 积分）：`node selection-engine/programs/setup.mjs` —— 检查环境，用大白话告诉你还缺什么、Sorftime 秘钥去哪拿（[sorftime.com](https://sorftime.com) 登录 → Sorftime Enterprise Solutions 中心 → 激活 MCP 服务拿到秘钥）、本地模型/云端 AI 怎么选、积分怎么花。
3. 想先看能力不花钱：`node selection-engine/programs/run.mjs --menu`；看日常一轮预计花多少：`node selection-engine/programs/daily.mjs --dry`。
4. 跑完看结果：蓝海/选品跑完会自动在运行目录生成 `report.html`（单文件、双击用浏览器打开；也能用 `node selection-engine/programs/html-report.mjs <运行目录>` 补生成，0 积分）。

更完整的白话说明（功能、配 key、本地/云端模型、积分与 token、怎么跟 AI 说）见 [新用户先读](docs/新用户先读.md)。

## 一、这个项目能干什么

- **14 个环节**：从 1 号选品到 14 号 Temu 上架前体检，一个环节回答一类卖家问题。
- **57 个数据面**：只取数、不下结论的通道（类目大盘、走势、关键词、卖家、达人、社媒、合规、历史、全球消费者偏好证据）。
- **38 个选品预设**：选品环节的不同打法（低门槛、蓝海、季节性、白牌铺货……）。

这 14 + 57 + 38 条最终收敛成 **6 个程序**，统一入口是 `run.mjs`：

| 程序 | 干什么 |
| --- | --- |
| `select` | 通用选品：方向词 → 细分类目 → 拉榜 → 品级三档 → 深挖 → 记账 |
| `blueocean` | 隐赚指数蓝海选品（主线，只跑 Amazon US/GB/DE） |
| `stage` | 环节剧本：给一个商品跑某个环节的判据线 |
| `dive` | 单品深挖：成本 / 需求 / 同款 / 对手 / 专利 / 带货 / 备货 |
| `market` | 市场体检：各类数据面 |
| `brief` | 日报看板：每天采快照，出日报与跨平台对比 |

每条工作流指向哪个程序、带什么参数，以根目录的 `workflows.json` 为准。

## 二、跑之前要准备什么

1. **Node.js 25.8.1**（版本写在 `.nvmrc` 里）和 npm。装依赖：`npm ci`。
2. **Sorftime 账号凭证**。程序有两条取数通道，各用各的凭证：
   - MCP（主力，端点 `https://mcp.sorftime.com/`）：程序从 `~/.codex/config.toml` 的 `[mcp_servers.sorftime.http_headers]` 里读 `Authorization`；也可以用环境变量 `SORFTIME_MCP_ENDPOINT` / `SORFTIME_MCP_AUTH` 覆盖。
   - sorftime-cli（补 Amazon 的深度与批量）：全局装好 `sorftime` 命令，凭证在 `~/.sorftime/config.json`，默认 profile 是 `myaccount`（`SORFTIME_CLI_PROFILE` 改 profile，`SORFTIME_CLI_ENTRY` 改入口）。
3. **可选：本地模型**（本机 llama-server 加载 `qwen4`，默认 `http://127.0.0.1:8081`）。起着，量大但机械的中间加工（打标、分词组、供需匹配）就在本机跑；没起也能跑完，只是慢一些，或者交给云端 AI 补做，见 `docs/本地模型与云端补做.md`。
4. **可选：gitleaks**。只有跑密钥扫描（`npm run secrets:*`）和提交钩子时要用；没装时钩子会拦下提交，并打印怎么装。

## 三、怎么跑

所有命令都在**仓库根目录**执行。

### 先看目录（不花积分）

```bash
node selection-engine/programs/run.mjs --menu     # 14 个环节的菜单
node selection-engine/programs/run.mjs --list     # 全部工作流（14 + 57 + 38）
node selection-engine/programs/run.mjs --help     # 6 个程序分别是什么
```

### 用卖家的话进去（默认只出计划，不花积分）

```bash
node selection-engine/programs/route.mjs "帮我选品"
node selection-engine/programs/route.mjs "这个能不能做 https://www.amazon.com/dp/B0XXXXXXXX"
node selection-engine/programs/run.mjs ask "我的 listing 为什么没单" --id=B0XXXXXXXX
```

确认计划没问题再在命令末尾加 `--run`，那一步才真的发请求、才花积分。报告落在 `out/route/<日期>/`。

注意：直接写一句话是「关键词猜的」，程序会自己提示低置信度。要正式跑，用 `--ask=<ask.json>` 把卖家的话编译成结构化请求，字段见 `docs/ask-schema.md`。

### 成果先看哪里（不花积分）

当前有效版只认一个索引入口：`runs/current.json`。每次正式交付在 `runs/<run-id>/` 有 `manifest.json`（机器读）和 `README.md`（人读），把产出、证据、代码版本、成本、闸门和验收记录钉在一起。原报告仍在 `docs/`，原始证据仍在 `out/` / `demo_raw/`，不重复抄正文。

```bash
npm run run:current    # 当前有效版；只看这一个 current 入口
npm run run:verify     # 核对产出/证据的 sha256、成本来源、版本和 current 索引
```

新建或换版的写法见 [`runs/README.md`](runs/README.md)；它不自动证明业务结论正确。

### 日常选品一轮（花积分）

```bash
node selection-engine/programs/daily.mjs --dry               # 只看预估，不发请求
node selection-engine/programs/daily.mjs                     # Amazon 隐赚榜初筛：40 个线索；预估积分以 --dry 现算为准（粗估，实际以余额差为准）
node selection-engine/programs/daily.mjs --platform=walmart  # 其它平台：walmart / shopee / temu / tiktok
```

日常档只做初筛、不算账（加 `--deep` 会被直接拒绝）。算账单独跑：

```bash
node selection-engine/programs/run.mjs dive --id=<ASIN> --keyword="<主词>" --budget=500
```

### 每天的心跳

```bash
node selection-engine/programs/heartbeat.mjs            # 默认不花积分：知识库自检 + 快照新鲜度 + 记分牌提醒 + 出清单 + 出日报 + 自动提交当日 series 快照 + 本地数据快照 + 清旧 trace
node selection-engine/programs/heartbeat.mjs --dry      # 不发请求、不花积分：照常跑 0 积分步骤（自检/快照/记分牌/出日报并写汇总），花积分、备份、提交、清理步骤跳过
node selection-engine/programs/heartbeat.mjs --collect  # 另外给各平台采当天快照（花积分）
```

退出码非 0 表示今天有一步没成，给定时任务用。Windows 任务计划程序和 cron 的照抄命令在 `heartbeat.mjs --help` 里。心跳默认只自动提交当天 `series/*/data/{raw,snapshots}/<日期>/` 中未提交的快照（有无关暂存或被 `.gitignore` 挡住会报错，`--no-series-commit` 可关）。

心跳默认还会把本地数据做一份快照：原始留痕、审计台账、运行状态、观察名单、调用台账、日报/心跳汇总、专利证据和系列快照，落到 `out/backup/snapshots/<快照号>/`。没变的文件用硬链接复用（复用前会重算上一份文件 sha256；发现静默损坏就从源文件重抄并让心跳报错告警），默认保留最近 14 份；`--status` 会同时报逻辑合计和硬链接去重后的实际占盘（逻辑合计会虚高）。不包含凭证、`node_modules` 和可重算缓存。默认目录和原数据通常在同一块盘，只防误删/误改；防整盘损坏要用 `--dir=` 指到另一块盘或同步盘。

```bash
node selection-engine/audit/backup.mjs --status        # 看有哪些快照
node selection-engine/audit/backup.mjs --run           # 立刻做一份快照
node selection-engine/audit/backup.mjs --verify        # 逐个文件核对大小和 sha256
node selection-engine/audit/backup.mjs --restore-test  # 真恢复到临时目录并核对，随后删掉
node selection-engine/audit/backup.mjs --restore=<快照号> --to=<新目录>  # 恢复到新目录，不覆盖原数据
```

**备份损坏演练**：`npm run drill:backup` 在临时目录里改坏上一份快照，确认校验会报错、坏快照被拒绝恢复、下一次备份会重抄而不是继承坏硬链接、恢复后内容一致。不读取也不修改真实数据和真备份，报告写 `out/audit/chaos-drill/latest.json`。

**失败告警**：心跳有步骤失败时，告警会记进 `out/audit/alerts.jsonl`；配了 `SORFTIME_ALERT_WEBHOOK` 还会推送。`SORFTIME_ALERT_FORMAT` 支持 `generic` / `slack` / `feishu` / `dingtalk`。webhook 地址是密钥，只从环境变量读，不写进台账、日志或仓库；没配时台账如实写"未送达"。

**运营健康**：`node selection-engine/audit/ops-health.mjs` 看两条自定 SLO——最近 30 天心跳成功率 ≥95%、最新备份 ≤2 天；会按现有天数算错误预算。加 `--strict` 时任一 SLO 不达标退出 1。心跳失败、缺跑也会让成功率下降。

**trace 保留**：心跳默认顺带按 90 天清理 `out/audit/traces/*.jsonl`；`node selection-engine/audit/log-retention.mjs` 可单独看计划，加 `--run` 才手动真删。调用台账、原始留痕、告警台账长期保留（并进备份）。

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

### 测试与发布闸门（不花积分）

```bash
npm test            # 单元测试 + 覆盖率阈值（阈值与测试数量底线在 quality-baseline.json）
npm run test:fast   # 只跑单元测试，不查覆盖率
npm run gate:fast   # 发布闸门快速档
npm run gate        # 完整闸门
```

## 四、代码质量与安全检查

```bash
npm run lint             # ESLint 全库，0 错才过
npm run format:check     # Prettier 全库，0 差异才过（npm run format 是重排）
npm run typecheck        # 核心模块类型检查（JS 文件用 // @ts-check 逐步接入）
npm run arch:check       # dependency-cruiser：分层方向 + 静态循环依赖
npm run mutation:chargeable  # StrykerJS 靶向变异测试（计费重模块，基线 96.19%，下限 90%）
npm run mutation:all     # 全仓库变异测试（很慢；先 --list，按 out/ 结果续跑）
npm run fuzz             # fast-check 模糊测试（默认每目标 1000 次）
npm run otel:export -- --file=<trace.jsonl>  # 导成 OTLP/HTTP JSON
npm run lint:security    # 静态安全分析：高危阻断，中低危只报告，明细在 out/security/sast-report.json
npm run secrets:staged   # gitleaks 扫本次暂存的内容
npm run secrets:history  # gitleaks 扫整仓库 + 全部历史，发现即阻断
npm run audit:deps       # npm audit 扫根目录与 series 子项目两份锁文件，高危 / 严重级阻断
npm run ci:local         # 把上面这些连同测试、闸门按云端顺序跑一遍
```

数据契约的属性测试在 `selection-engine/tests/property-contracts.test.mjs`（fast-check）：`rate()` 的零哨兵、金额取整、计费重不低于实重/体积重等。**变异测试**有两档：快档 `npm run mutation:chargeable` 只包计费重（基线 96.19%）；全仓档 `npm run mutation:all` 覆盖 `selection-engine` 与 `scripts` 里有直接或子进程测试的生产 `.mjs`（只有传递覆盖的模块不单独作为变异目标；只剩 `gate.test.mjs` 的列入 no-tests）。测试列表剔除沙箱不兼容的 `gate.test.mjs`，源码断言用例（读生产源码文本并断言）按目标用 `--test-skip-pattern` 跳过；Stryker 报 0 变异体的纯转出口 barrel 标 `skipped-no-mutants`。`--list` 看计划、`--only=`/`--shard=1/4`/`--limit=` 分批、已有结果默认跳过可续跑；完整跑完可能数小时，结果在 `out/audit/mutation/all/`。都不进日常 `gate`。

**模糊测试**：`npm run fuzz` 用 fast-check 随机造输入打脱敏（令牌不残留）、W3C traceparent 解析和坏 trace 文件读取；`--runs=` / `--seed=` 可复现，报告写 `out/audit/fuzz/latest.json`。

**跨进程追踪（OTel Trace Context）**：run 的 trace 带 `otelTraceId`、`spanId`、`parentSpanId`；子进程通过环境变量 `TRACEPARENT`（W3C traceparent）接上同一个 trace，子运行的 `parentSpanId` 指向父 span，`blueocean` 的 batch / dive 启动点都已透传。`npm run otel:export -- --file=<trace.jsonl>`（或 `--dir=…`、`--url=http://…/v1/traces`）把事件转成 OTLP/HTTP JSON；不配 URL 只落 `out/audit/otlp/`。不自动推送，要自己接 collector。

**有界循环（Bounded Loop）接进生产**：本地模型任务 `askLocal` 的校验重试已从裸 `for` 改成 `runBoundedLoop`：轮次=retries+1、时长=timeoutMs×轮次+1s、token=剩余额度，动作白名单 `local_chat`，外部 evaluator 仍用原任务的 validate；返回的 attempts / stopReason 与原语义保持兼容。`startRun` 的整轮护栏仍在外面，不是所有流程都重写成有界循环。

**模型金标（可选，0 Sorftime 积分）**：本机开着 llama-server 时，`npm run eval:models` 依次跑三套模型金标自评：搜词对口、同种货判定、中国卖家常识闸。`--check` 只查环境，`--suite=same-goods` 可只跑一套；模型不在时退出 2、不假装通过。报告写到 `out/audit/model-goldens/`，最新一份是 `latest.json`。这些题需要本地模型服务，托管 CI 不跑；改了提示词、换了模型或发版前在本机跑。三套脚本的默认门槛分别是搜词对口召回 ≥80% 且误判 ≤10%、同种货召回 ≥80% 且误并 ≤10%、卖家常识召回 ≥95% 且误杀 ≤5%。

**Git 钩子**要先装一次：

```bash
git config core.hooksPath scripts/git-hooks
```

装好后，`pre-commit` 跑密钥扫描 → ESLint → Prettier；`pre-push` 跑类型检查 → `npm test`（含覆盖率阈值）→ `gate:fast`。任何一步不过都会拦下提交或推送。`--no-verify` 能绕过，所以它只是本地闸门；推上去以后仍以 CI 结果为准。

**云端检查**在 `.github/workflows/ci.yml` 里分三个 job：`lint`（ESLint / Prettier / 类型检查 / 架构依赖 / 静态安全）、`security`（gitleaks 全历史 / npm audit）、`test`（单元测试 / 闸门）。

两个环境上的坑：

- `npm run audit:deps` 用的 registry 必须实现 audit 接口。默认镜像 `registry.npmmirror.com` 没实现（返回 404），要么设环境变量 `NPM_AUDIT_REGISTRY=https://registry.npmjs.org`（PowerShell：`$env:NPM_AUDIT_REGISTRY='https://registry.npmjs.org'`），要么加 `--registry https://registry.npmjs.org`；`npm run ci:local` 也认这个环境变量。
- gitleaks 不在 PATH 上时，用 `GITLEAKS_BIN` 指向可执行文件；找不到就一律拦下，不放行。

## 五、花钱的事

真实取数按次扣 Sorftime 积分，程序自己记账并在超线时停下：

- `daily.mjs --dry` 只看预估、`--help` 只看用法，这两种不发请求（`heartbeat.mjs --dry` 见上：不发请求、不花积分，照常跑 0 积分步骤并写日报与汇总）。
- 日常选品预估超过 1500 积分直接拒绝；累计到 6000 积分硬线自动停，要继续得人明确授权（`SORFTIME_APPROVE_CREDITS=1`）。蓝海选品取消这条固定的 6000 线，但本轮另有可调的自定积分硬预算 `--credit-budget`（默认 15000），并受 `--max` 调用上限管。
- 最贵的几类调用：类目走势一次 25 积分；专利按词 60、图搜 450、状态核实 150 积分一次。

口径和每条线的来历见 `AGENTS.md`。

## 六、目录结构

| 路径 | 里面是什么 |
| --- | --- |
| `selection-engine/programs/` | 6 个程序 + 统一入口、路由、每日心跳 |
| `selection-engine/platforms/` | 各平台的取数通道（MCP / CLI / 本地模型） |
| `selection-engine/knowledge/` | 领域知识层：认证、退货、季节、资金门槛这些行业判断 |
| `selection-engine/audit/` | 清单合并、记分牌、接口对账、专利图搜等核查脚本 |
| `selection-engine/tests/` | 单元测试（`npm test` 跑的就是这里） |
| `scripts/` | 提交钩子、CI 编排、三个安全脚本 |
| `security/audit-allowlist.json` | 依赖漏洞白名单：升不了的漏洞在这里登记理由和日期 |
| `docs/` | 文档索引从 `docs/入口-索引.md` 和 `docs/工作流总表.md` 进 |
| `archive/` | 历史运行产物，原样保留，不参与 lint 和排版 |
| `out/` | 报告与生成物，不进版本库 |
| `out/backup/snapshots/` | 本地数据快照（心跳默认每天一份，没变的文件硬链接复用；不进版本库） |
| `demo_raw.jsonl`、`demo_raw/` | 接口原始留痕，只留本机当证据，不进版本库 |

## 七、常见问题

- **命令报「不认识的参数」**：入口只认登记在册的参数，会直接拒绝、什么都不跑，不会悄悄丢掉。
- **报告里写「缺 / 待核」**：接口没返回就照实写，不补 0。「接口没数据」不等于「没有」。
- **想先看会花多少**：`daily.mjs --dry`（只估不跑）、`heartbeat.mjs --dry`（不花积分，照常跑 0 积分步骤并写日报与汇总）。
- **git 历史里的大文件**：`demo_raw.jsonl` 超过 GitHub 单文件 100MB 上限，早已从版本库排除；换机或重装用 `node selection-engine/audit/backup.mjs --restore=<快照号> --to=<新目录>` 从快照恢复，`git checkout` 恢复不了。

## 八、想深入了解

| 想看什么 | 读哪份 |
| --- | --- |
| 每轮都要生效的铁律、判断口径、工作方式 | `AGENTS.md` |
| 卖家一句话怎么进、入口怎么跑 | `docs/入口-索引.md` |
| 路由：挑工作流编号 | `docs/工作流总表.md` |
| 把卖家的话编译成结构化请求 | `docs/ask-schema.md` |
| 调接口、写参数、排查问题 | `docs/接口速查.md` |
| 改程序代码、查某节报告为什么是空的 | `docs/四个程序.md` |
| 哪个环节能做 / 做不到 | `docs/全环节矩阵.md` |
| 本地模型没装时怎么办 | `docs/本地模型与云端补做.md` |
| 当前架构、模块边界与运行机制 | `ARCHITECTURE.md` |
| 怎么改代码、跑检查、提 PR | `CONTRIBUTING.md` |
| 凭证、安全扫描与漏洞报告 | `SECURITY.md` |
| 选品铁律全文（清单口径、自定线、告警/备份等细则） | `docs/选品铁律-详细.md`、`docs/程序约束-详细.md` |
| 重要工程决策为什么这么定 | `docs/adr/README.md` |
| 版本与里程碑 | `CHANGELOG.md` |

## 九、发版（草稿 Release）

发版是“人工决定、自动检查、只建草稿”，不会自动把任何 release 公开：

1. 把 `package.json` 的 `version` 升到 `X.Y.Z`，把 `CHANGELOG.md` 的 `[未发布]` 内容移到 `## [X.Y.Z] — 日期` 下面，并让 `[未发布]` 留空。
2. 提交后跑 `npm run release:verify`（默认校验当前 `package.json` 版本）或 `node scripts/release/release.mjs --tag=vX.Y.Z --strict-tag`；`--strict-tag` 要求该 tag 存在且正指向当前 HEAD。
3. `git tag vX.Y.Z && git push origin master && git push origin vX.Y.Z`。推 tag 会触发 [`.github/workflows/release.yml`](.github/workflows/release.yml)：再次校验 tag/package/CHANGELOG，跑 lint、类型、架构、测试与 `gate:fast`，交付 zip、SHA256SUMS、CycloneDX SBOM、release notes 和 manifest，然后用 `gh release create --draft` 建**草稿**。
4. 人在 GitHub 看草稿并决定是否公开。workflow 不发布；若同名 release 已存在会失败退出、不覆盖。

本地要检查工件可跑 `node scripts/release/release.mjs --tag=vX.Y.Z --strict-tag --build`；它只读当前 Git 状态和 `package.json`/`CHANGELOG.md`，工件在 `out/release/<tag>/`，不会创建 tag。`[未发布]` 必须清空后 `npm run release:verify` 才会通过，未清空时它会拒绝并提示先升版。
发布前如本机开着 llama-server，建议先跑 `npm run eval:models`；这三套模型金标不在托管 CI 里（runner 没有本地模型），结果也不作为 release workflow 的自动门禁。
