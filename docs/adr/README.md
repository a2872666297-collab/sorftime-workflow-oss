# 架构决策记录（ADR）

这个目录用来记**重要的、以后会反复问“为什么当时这么定”的工程决策**。它不是变更日志：`CHANGELOG.md` 记发生了什么，ADR 记为什么选这条路径、放弃了什么、后果怎么承担。

## 什么时候写

- 引入或替换关键依赖、测试/发布门禁、存储格式、备份与恢复策略；
- 改变模块边界或主要数据流；
- 接受一个已知风险（例如版本豁免、白名单、单机备份的边界）；
- 决定不做什么，并且以后很可能有人重新提议。

## 格式

文件名：`NNNN-短标题.md`（编号递增）。正文建议包含：

1. **状态**：Proposed / Accepted / Superseded / Deprecated
2. **日期**：Asia/Shanghai
3. **背景**：问题、约束、相关证据（不要只写“我觉得”）
4. **决策**：选了什么，明确不选什么
5. **后果**：优点、代价、待还的债、验证方式

至少有一份提案和结论；如果一个决策以后被推翻，新建 ADR 并在旧 ADR 顶部标 Superseded，不删除旧记录。

## 目录

| 编号 | 标题 | 状态 |
| --- | --- | --- |
| [0001](0001-engineering-quality-baseline.md) | 工程基线：测试、门禁、备份、运行护栏和文档拆分 | Accepted（2026-12-15） |
| [0002](0002-architecture-property-mutation-testing.md) | 架构依赖约束、数据契约属性测试与靶向变异测试 | Accepted（2026-12-15） |
| [0003](0003-release-draft-automation.md) | tag 触发的发布草稿与可核对的工件 | Accepted（2026-12-15） |
| [0004](0004-local-model-golden-runner.md) | 三套模型金标的本地一键入口（不进托管 CI） | Accepted（2026-12-15） |
| [0005](0005-backup-hardlink-integrity.md) | 备份硬链接重新校验与损坏演练 | Accepted（2026-12-15） |
| [0006](0006-full-mutation-otel-fuzz-bounded-loop.md) | 高级质量与可观测性：全仓变异、fuzz、OTel、有界循环接线 | Accepted（2026-12-15） |
| [0007](0007-run-bundle-and-outcome-evals.md) | 运行记录（manifest/current）与业务成果 Eval | Accepted（2026-12-16） |
| [0008](0008-auto-patent-deep-in-pipeline.md) | 自动按需专利深审放在主流程定级前，不挂独立 legal-review 脚本 | Accepted（2026-12-24） |
| [0009](0009-workbuddy-harness-fallbacks.md) | WorkBuddy 环境自动兜底：凭证发现、PDF Python、信箱窗口、0 积分看图收口与代理边界 | Accepted（2026-12-24） |
