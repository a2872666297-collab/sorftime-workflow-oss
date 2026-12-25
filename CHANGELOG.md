# 变更记录

本仓库的里程碑与发布记录。版本号以 package.json 的 version 为准，日期取提交日期（Asia/Shanghai）。

## [未发布]

- **文档：补充运行底座与边界说明**：README 增加「运行底座与边界」小节，链接 `docs/可靠运行框架-五大机制.md` 并说明本仓库面向跨境选品业务、不是通用 Agent Harness；文档地图加入该文入口。
- **文档：更新覆盖率实测数字**：README 与质量看板 SVG 的覆盖率更新为 2026-12-25 CI 实测（行 89.91% / 分支 78.59% / 函数 88.80%，阈值 88 / 75 / 85）。

## [1.2.0] — 2026-12-25

公开版本：保留可运行代码、测试、规范与使用文档；运行产出与接口原始数据不随仓库发布。

### 核心能力

- **14 个环节 · 57 个数据面 · 38 个选品预设 · 6 个程序**：统一入口 run.mjs；覆盖 Amazon / Walmart / TikTok Shop / Shopee / Temu 五个平台，外加 1688 货源、Reddit / Quora 需求与专利检索。
- **证据优先的报告**：数据来源、计算过程与缺口如实呈现；缺数据写「缺 / 待核」，不补 0。
- **可靠运行底座**：Harness / Bounded Loop / State / Graph / Eval 五大机制；轮次、时长、Token 与积分预算硬护栏。
- **全链路留痕**：run_id / trace_id 脱敏追踪、调用台账、快照与哈希校验。
- **离线优先**：--dry / --menu 零积分预览；支持路由计划、单环节剧本、单品深挖与市场体检。

### 实测案例

- **新增实测案例文档**：`docs/案例-蓝海选品实测.md` 汇总 2026-12-16 / 12-17 / 12-24 三次美国站蓝海选品的漏斗、成本拆解、专利初筛、调用积分与验收结果；README 增加「实测案例」入口。

### 工程质量

- 3,253 项离线测试（0 失败）；覆盖率阈值 行 88 / 分支 75 / 函数 85。
- ESLint / Prettier / TypeScript 检查 / dependency-cruiser / SAST / gitleaks / npm audit 与 13 步发布闸门 gate:fast。
- GitHub Actions 三个 job（lint / security / test）+ master 分支保护（3 项必需检查、strict）。
- MIT License；第三方归属见 skills/amazon-ip-review/references/upstream/README.md。
