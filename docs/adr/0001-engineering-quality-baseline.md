# ADR-0001：工程基线——测试、门禁、备份、运行护栏和文档拆分

- **状态**：Accepted
- **日期**：2026-12-15
- **相关**：`AGENTS.md`、`ARCHITECTURE.md`、`CONTRIBUTING.md`、`SECURITY.md`、`quality-baseline.json`

## 背景

2026-12-15 的工程审查按“12 项基础能力 + 高级能力”逐项检查，确认仓库已有较厚的离线测试、ESLint/Prettier、CI、依赖锁定、gitleaks、SAST 和发布闸门，但暴露了几类具体缺口：

1. 没有类型检查；有 3,000+ 行的知识/流程文件，没有复杂度或依赖方向约束。
2. CI 检查存在，但当时免费计划的私有仓库无法开启分支保护；本地提交钩子又不跑测试。
3. 覆盖率没有被门禁化，测试数量底线 1400 远低于实际。
4. 只有“留痕变少时被动备份”，`out/backup` 当时不存在；运行状态、台账、观察名单没有例行备份。
5. `startRun` 虽支持时长/连败/token 护栏，生产入口都没有传；蓝海、市场、心跳等入口的 trace 大量停在中间事件。
6. 失败只在终端/任务日志里，没有人会看的告警；trace 没有保留策略；心跳成功率与备份新鲜度没有 SLO。
7. `AGENTS.md` 有 74.8 KB，超过当前会话 65,536 字节的指令预算，加载时会被截断；README 把数据面写成 56（实际 57）。

## 决策

### 1. 增量类型检查，而不是一次性全库 strict

- 新增 `tsconfig.json`、`@types/node` 和 `npm run typecheck`。
- `checkJs: false`，核心文件用 `// @ts-check` 显式接入；第一批覆盖运行时、额度守卫、安全脚本、CI 编排、eval runner、备份/告警/健康/保留模块。
- `tests/typecheck-scope.test.mjs` 锁住已接入文件，防止删掉指令后静默 0 错。
- **不做**：一次把 10 万行 JS 全切 strict TypeScript。那会把基础设施改动变成高风险大迁移；先建立可持续扩大的边界。

### 2. 覆盖率与测试数量同样进门禁

- `quality-baseline.json` 统一存测试数量底线和覆盖率下限；`scripts/ci/run-tests.mjs` 跑 Node 内置覆盖率。
- 当前运行阈值是行 ≥ 88%、分支 ≥ 75%、函数 ≥ 85%，并通过 `npm test` 与完整 `npm run gate` 生效；`test:fast` 保留不查覆盖率的快速档。
- 只升不降；下调用途必须写 ADR 或明确说明，不能悄悄改低。

### 3. 把检查前移到推送前，同时承认服务器端门禁做不到

- 新增 pre-push 钩子，跑类型检查、`npm test`（含覆盖率）和 `gate:fast`；CI 继续跑 lint/typecheck/security/test。
- 当时 GitHub 免费计划的私有仓库分支保护不可用，这个限制写进 `ARCHITECTURE.md`、`SECURITY.md` 和 CI 注释。当前依靠“CI 不绿不合并”的人工承诺与本地钩子，不假装已经强制。
- 完整 `gate` 仍要求本机原始留痕存在（缺留痕的干净克隆会因 skip 失败），因此 pre-push 用 `npm test` + `gate:fast` 的 CI 等价核心，完整 gate 在发布前或本地有留痕环境执行。

### 4. 快照式本地备份，不做云备份平台

- 新增 `selection-engine/audit/backup.mjs`：在 `out/backup/snapshots/<快照号>` 下放 manifest 和 files；没变的文件硬链接复用上一份，默认留 14 份；校验用 sha256；恢复只允许写到不存在的新目录，并再做一次哈希核对。
- 备份范围包含原始留痕、审计台账/告警、状态检查点、观察名单、调用台账、日报/心跳汇总、专利证据和系列的 raw/snapshots；不包含凭证、`node_modules` 和可重算缓存。
- 心跳默认追加一份备份，失败会让心跳失败；手动 `--restore-test` 真恢复临时目录后清理。默认同盘，防误删/误改不防盘坏，文档明确要求防硬件损坏时用 `--dir=` 指到外部位置。

### 5. 生产默认护栏生效，退出时补终态

- `startRun` 默认总时长 4 小时、连续失败 5 次熔断、本地模型 200 万 token（自定线，可显式覆盖/传 `null` 关闭）。
- 预算 stops 通过 `setTraceStopReason` 写入追踪；trace 模块注册进程退出钩子，把仍未收尾的会话补成 `run_completed` 或 `run_failed`。
- **不做**：把 `runBoundedLoop` 硬塞进日常确定性流程；它仍是评估/实验用库，文档明确说明未接入生产。

### 6. 运维最小闭环：告警、健康、保留

- 心跳失败写 `out/audit/alerts.jsonl`，可选 `SORFTIME_ALERT_WEBHOOK`（generic/slack/feishu/dingtalk）；webhook 地址只从环境变量读，不写台账/日志。
- `audit/ops-health.mjs` 定义自定 SLO：最近 30 天心跳成功率 ≥95%，最近备份 ≤2 天；错误预算 = floor(评估天数×5%)，失败和缺跑都消耗。`--strict` 可用于检查。
- 心跳默认清 90 天前的 trace；调用台账、原始留痕、告警台账长期保留并进备份。

### 7. 把 AGENTS.md 拆成入口，细节有可查的去处

- 铁律 8 全文移入 `docs/选品铁律-详细.md`；六个程序的详细约束移入 `docs/程序约束-详细.md`；`AGENTS.md` 保留短版硬边界和指针。
- 新增 `ARCHITECTURE.md`、`CONTRIBUTING.md`、`SECURITY.md`、`docs/adr/`；README 的 `14 + 56 + 38` 修正为 `14 + 57 + 38`。
- `tests/agent-docs.test.mjs` 检查 `AGENTS.md` 不超过 65,536 字节、关键文档存在且被引用，并核对 README 数据面数与 `workflows.json` 一致。

## 后果

- **得到的证据**：类型/格式/lint、覆盖率、静态守卫、测试数量、备份、一次真实校验与恢复演练都有命令输出；CI 与 pre-push 对同类问题重复检查，失败更早暴露。
- **代价**：
  - 核心文件类型检查仍是部分覆盖，需逐批扩展；全库 strict 尚未做。
  - 覆盖率阈值是自定线，可能压住正常重构；按照规则只能在评估后调整。
  - pre-push 不能强过 GitHub 服务器端规则；CI 红仍可能被手工绕过。分支保护需要升级 GitHub 计划或公开仓库，或在发布流程中再设一道硬门。
  - 备份在同一块盘时不是灾难恢复；外部位置需要用户配置。
  - 告警只有配置 webhook 才可能真正通知到人；本地台账不等于已通知。
  - 模型金标集仍未进 CI，发布自动化、SBOM/签名、属性/变异测试、混沌演练等仍未完成（随后由 ADR-0002 补上属性/变异测试，ADR-0003 补上发版草稿、SBOM 与校验和）。
- **验证**：本地 `npm run gate` 通过；类型巡检、覆盖率门、备份恢复、测试和 eval 均由 `npm test` / `npm run gate` 覆盖；备份真实校验与恢复演练、ops-health 报告均有命令行证据。
