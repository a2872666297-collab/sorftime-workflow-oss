# ADR-0007：运行记录与业务成果 Eval

- **状态**：Accepted
- **日期**：2026-12-16（Asia/Shanghai）

## 背景

仓库里已经有离线单测、预算守卫、缓存、备份和 eval runner，但一次真实工作结束后，结论仍散在 `docs/`、`out/`、根目录 `DELIVER-*` 和对话里。读者要自己猜哪份是当前版、用了哪版代码、哪几次调用花了多少积分。单测全绿也不能回答“最终产物有没有把父体月销误算成单 SKU 利润”。

## 决策

1. 新增顶层 `runs/`，只放运行记录，不复制大体积正文。`runs/specs/<runId>.json` 是输入；`runs/<runId>/manifest.json` 是程序生成的凭证；`runs/<runId>/README.md` 由 manifest 生成；`runs/current.json` 是按主题唯一的当前版索引。
2. 每条产出/证据写仓库内相对路径、sha256、字节数。目录证据按“文件名+文件哈希+大小”再算一个目录哈希。成本必须列逐轮来源，总数要和来源之和一致。版本记录 git commit、分支、脏状态（只算受控文件）。
   对会不断追加的活台账（如 `out/audit/call-ledger.jsonl`）不直接锁哈希，否则下一次合法调用就会把上一份 manifest 验红；交付时在 `out/audit/run-evidence/<runId>/` 冻一份只读副本，manifest 锁副本。
3. 状态分 `draft` / `current` / `superseded`。同主题两个 current 直接拒绝；换版要显式把旧记录标 `superseded`。证据原件仍留在原目录：报告在 `docs/`，原始留痕在 `demo_raw/` 或 `out/`。不再保留与当前版并行的 `DELIVER` 正文副本。
4. 业务成果 eval 放进 `selection-engine/evals/cases/workflow-outcomes.mjs`，用提交入仓库的离线夹具跑真实 `runDeepDive` 流程，独立 grader 评最终产物和轨迹；结果写 `out/audit/evals/latest.json` 与 `latest.md`。它不是单元测试的别名。
5. 为让 eval 能注入全部取数，Amazon 适配器新增 `getProductVariations` / `getProductReviews` 两个原始回包入口；深挖流程优先用 adapter 的这两个方法，没有时退回原来的 MCP 函数。生产路径与缓存口径不变，离线测试和 eval 不走全局 fetch。

## 后果

- 好：一次工作有单一阅读入口；文件被改、current 指向错、成本合计对不上都能在本地程序化抓住；报告不再靠多份导出副本保持一致。
- 代价：manifest 记的 `out/` / `demo_raw/` 证据不跟 git。新机器或 CI clone 只保证代码与文档可读，`run:verify` 要等本地备份恢复后才完整；这比把几百 MB 原始回包塞进 git 更合适。
- 边界：v1 是收口工具，由交付前 `build --spec` 显式生成本次运行记录；没有假装让六个主程序的每一次临时 stdout 都自动变成正式 run。原始 `out/` 运行目录照旧保留，升级到正式交付时再建 manifest。
