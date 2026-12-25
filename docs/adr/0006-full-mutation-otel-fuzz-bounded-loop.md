# ADR-0006：高级质量与可观测性——全仓变异、fuzz、OTel 跨进程、有界循环接线

- **状态**：Accepted
- **日期**：2026-12-15
- **相关**：`scripts/evals/mutation-all.mjs`、`scripts/evals/fuzz.mjs`、`selection-engine/runtime/trace.mjs`、`scripts/ops/export-otel.mjs`、`selection-engine/platforms/core/local.mjs`、ADR-0002

## 背景

ADR-0002 之后，Mutation 仍只覆盖 `economics/chargeable-weight.mjs`，测试缺 fuzz，trace 只在本进程能串联，Bounded Loop 引擎只在测试里用。这四项是上一轮审计里明确留下的高级能力。

## 决策

### 1. 全仓库变异：按文件映射测试，分片、续跑

- `scripts/evals/mutation-all.mjs` 枚举 `selection-engine` 与 `scripts` 下的生产 `.mjs`（不含 tests、fixtures、node_modules 与 series 视频子工程）。每个文件用 Stryker 单独跑：
  - 优先直接 import 该模块的 `*.test.mjs`；
  - 没有直接测试就退回传递闭包能到达它的测试；
  - 两者都没有记 `no-tests`，明确列在汇总里，不算已覆盖。
- 每个目标按 `hash(相对路径)` 保存原始 JSON/日志，`--shard=i/n` 可按排序分片，默认跳过已有结果，`--force` 重跑。
- 全量基线是人工/后台的长任务，不塞进 gate：105k 行生产代码逐个跑 Stryker 可能数小时。首要用途是找高风险模块的低分和 `no-tests` 名单，而不是每天重复烧 CPU。

### 2. fuzz：三个高价值边界，固定 seed

- `scripts/evals/fuzz.mjs` 用 fast-check（已有 devDependency）跑三目标：`redact-sensitive`（嵌套随机对象里的 API key/Bearer/GitHub/Slack 令牌不残留）、`traceparent-parse`（任意字符串不崩，合法头字段正确拆分）、`trace-file-garbage`（随机 JSON/乱码行不崩，好行+bad 行计数守恒）。
- 默认每个目标 1000 次，支持 `--runs`/`--seed`/`--only`；报告写 `out/audit/fuzz/latest.json`。普通测试只跑 30 次小烟测，`npm run fuzz` 才跑大 runs。
- fuzz 不改业务规则；发现失败时 seed 可复现。

### 3. OTel 跨进程：用 W3C Trace Context，不自定义 header

- `trace.mjs` 的每个 session 有 `otelTraceId`（32 hex，来自 traceId 的 sha256 或父 traceparent）、`spanId`（16 hex，来自 runId 的 sha256）、`parentSpanId`（从 `TRACEPARENT` 解析）。这跟现有内部 `traceId`（`tr_…`）和 `runId` 不冲突。
- `traceChildEnv(session=active)` 返回 `TRACEPARENT` + `SORFTIME_TRACE_ID`。无活跃会话但有父环境时原样透传，保证中间纯转发进程不丢上下文。已接入 `blueocean-batch`、`blueocean-dive`、`blueocean` 中的三个 spawn 点。
- `startTrace` 读环境里的 `TRACEPARENT`/`SORFTIME_TRACE_ID`，`budget.startRun` 优先用继承的 `SORFTIME_TRACE_ID` 作 ledger traceId；`run_started` 写入 OTel ids，事件带 `spanId`。
- 新增 `runtime/otel-export.mjs`（纯转换）和 `scripts/ops/export-otel.mjs`（CLI）：把 trace JSONL 转成 OTLP/HTTP JSON（每 run 一个 span，带 parentSpanId、OTLP status、事件），可 `--url` POST 到 collector；不指定 URL 只写 `out/audit/otlp/`。没有自动常驻 exporter，也没接外部 collector。

### 4. 把 Bounded Loop 接进生产：`askLocal` 的重试

- `platforms/core/local.mjs` 的本地模型任务 `askLocal` 原来自写 `for (;;)`：校验失败就带错误清单重试，自己有 retries/maxTokens/maxRepeatedErrors 判断。现在改用 `runBoundedLoop`：
  - `maxIterations = retries + 1`，`maxDurationMs = timeoutMs×轮次+1s`，`maxTokens = 剩余本地 token`，白名单只有 `local_chat`，外部 evaluator 用原任务的 `validate`；
  - `reduceState` 追加原来的纠错用户消息；`stopReason` 的 `max_iterations` 映射回 `max_retries` 保持兼容；
  - `attempts`/tokens/缓存写入/台账字段保持；失败和成功都返回原形状。
- 测试锁定 `askLocal` 的 Trace 里出现 `tool_requested.action === 'local_chat'`，确保生产路径不是在测试里绕过引擎。
- `startRun` 的整轮护栏（4h/连败/200 万 token）仍在外层；其它批量循环没有声称全部迁移。

## 后果

- 好处：高级能力从“配置/引擎存在”变成可执行入口 + 实测证据；跨进程可以追到父 trace，外部 collector 能拿 OTLP JSON；本地重试真正受七道循环护栏（轮次/时长/token/白名单/外部评估/重复失败），不再只靠 `max_retries` 裸 for。
- 代价：全仓库 mutation 很慢且结果依赖测试选择（直接 import 优先），不是 CI gate；fuzz 不证明所有输入都安全；OTel 链接目前通过 env 手工传播，任何新 spawn 都要自己带 `traceChildEnv()`；`askLocal` 的失败原因里可能新增 `max_duration`（总时长护栏生效时）。
- 未来：OTel collector 可用后把 `otel:export` 接成定时推送；全仓库 mutation 补 `no-tests` 测试后重跑基线；把其它生产批量循环逐个迁到 bounded loop（需单独评审）。
