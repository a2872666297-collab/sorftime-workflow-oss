# 项目架构（当前版）

> 2026-12-15 编写。历史的分层迁移稿见 [`docs/架构-三层与编号.md`](docs/架构-三层与编号.md)；当前事实以本文件、`workflows.json` 和代码为准。程序规则详见 [`docs/四个程序.md`](docs/四个程序.md)、[`docs/程序约束-详细.md`](docs/程序约束-详细.md)，选品约束详见 [`docs/选品铁律-详细.md`](docs/选品铁律-详细.md)。

## 1. 定位与边界

这是一个**本地运行的 Node.js 工作流仓库**：把卖家的具体问题收敛成 14 个环节和 6 个程序，由程序取数、算账、判定、留痕，再把结果写成报告。

它不是一个多租户 Web 服务，也不负责对外发布内容。所有运行时状态都在本机仓库的 `out/`、`demo_raw/`、`series/*/data/` 下；凭证只从用户环境或用户目录读取，不写入仓库。

## 2. 主分层

主调用方向是：入口 → 数据/判断 → 运行时护栏 → 报告。跨层依赖由 `.dependency-cruiser.cjs` 的 forbidden 规则检查（`npm run arch:check`，完整闸门和 CI 都跑）；文档里的箭头只表达主方向，允许的交叉例外写在规则里。

| 层 | 主要目录 | 责任 |
| --- | --- | --- |
| 入口与编排 | `selection-engine/programs/` | `run`、`route`、`daily`、`heartbeat`、`gate` 和六个程序；参数校验、流程编排、汇总 |
| 数据接入 | `selection-engine/platforms/` | 各平台适配器；`core/` 放 MCP、CLI、额度守卫、缓存、本地模型和留痕 |
| 判断与计算 | `selection-engine/economics/`、`knowledge/`、`analyzers/`、`compliance/` | 费率、成本、阈值、领域知识、竞品/合规分析；输出可解释的判定 |
| 运行底座 | `selection-engine/runtime/` | 追踪、状态检查点、图引擎、独立审核员、有界循环库 |
| 证据与维护 | `selection-engine/audit/` | 目标对账、清单合并、备份、运营健康、告警、trace 保留等 |
| 校验与发布 | `selection-engine/evals/`、`selection-engine/tests/`、`scripts/ci/`、`scripts/security/` | 离线回归、Agent Eval、CI、依赖与密钥扫描、钩子 |

## 3. 一次数据调用的路径

1. 卖家的话先经过 `ask.json` 或 `route.mjs` 变成结构化计划；缺参数的环节在计划里问，不拿猜测代替参数。
2. 程序先 `startRun`。所有自动取数只能走 `guardedCall`（MCP）或 `cliCall`（命令行）；额度/调用上限、重试、原始留痕和调用台账都在出口统一做。
3. 原始返回写入 `demo_raw/`（特殊大响应可落 `series/*/data/raw/` 并由 `rawRef` + `sha256` 指向）；调用消耗写入 `out/audit/call-ledger.jsonl`。
4. 运行事件写入 `out/audit/traces/<runId>.jsonl`。进程正常结束或异常退出时，未收尾的会话补 `run_completed` / `run_failed`。
5. 报告写到 `out/<程序>/<日期>/…`；需要人工批准的活动由图的 `waiting_approval` 状态落盘，批准后再续跑。

## 4. 质量与运维路径

- **本地门禁**：改代码后跑 `npm run typecheck`、`npm test`、`npm run gate`。`npm test` 通过 `scripts/ci/run-tests.mjs` 跑全量离线测试并检查覆盖率；`npm run gate` 还检查裸调、CLI 出口、密钥、测试跳过、架构依赖、知识库新鲜度和 Agent Eval。
- **推送与云端**：`git config core.hooksPath scripts/git-hooks` 后，pre-commit 做密钥/风格检查，pre-push 跑 `typecheck`、`npm test`、`gate:fast`。CI 在 push / PR 上重跑同类检查，并跑 gitleaks 全历史与 `npm audit`。
- **当前治理限制**：公开仓库应把 CI 设为必需检查并开启分支保护；在维护者开启前，CI 红灯只是提示不是服务器端硬门禁，合并前必须自觉保持绿。
- **备份**：心跳默认做 `out/backup/snapshots/<快照号>` 快照，范围是原始留痕、审计台账、状态、观察名单、日报/心跳、专利证据和系列 raw/snapshots；没变的文件硬链接复用，默认保留 14 份。默认目录与源数据同盘，不防整盘损坏；要防盘坏用 `--dir=` 指到另一块盘或同步盘。
- **告警、SLO 与保留**：心跳失败写 `out/audit/alerts.jsonl`，配置 `SORFTIME_ALERT_WEBHOOK` 才推送；`audit/ops-health.mjs` 报告心跳成功率和备份新鲜度两个自定 SLO；心跳默认清 90 天前的 trace，调用台账与原始留痕长期保留。
- **评估**：`evals/runner.mjs` 的确定性回归与 Frontier 集在闸门内；依赖 llama-server（本地模型 qwen4）的三套模型金标集有本地一键入口 `npm run eval:models`（可 `--check`，报告写到 `out/audit/model-goldens/`，模型不在时退出 2），仍需人工在本地运行，不在托管 CI 里。
- **属性与变异测试**：`tests/property-contracts.test.mjs` 用 fast-check 固定 seed 守住数值契约（`rate()` 的 0 哨兵、千分位/整数、money 两位小数、计费重不低于实重与体积重）；`npm run mutation:chargeable` 用 StrykerJS 只对 `economics/chargeable-weight.mjs` 做靶向变异（基线 96.19%，break 90），不进日常闸门。2026-12-15 的第一次变异运行逼出并修掉一个真实文案错误：只有体积重时曾写出“实重 NaNkg 大于体积重…”。
- **全仓库变异与 fuzz**：`npm run mutation:all` 按文件把有直接/子进程测试的生产 `.mjs` 与测试做静态映射（只有传递覆盖的模块不单独变异、在汇总里单独计数；无可用测试的列 no-tests），测试列表剔除 `gate.test.mjs`，源码断言用例（`scripts/evals/mutation-source-asserts.mjs` 用 acorn 识别）按目标用 `--test-skip-pattern` 跳过，0 变异体的纯转出口 barrel 标 `skipped-no-mutants`；逐文件跑 Stryker、可 `--list`/`--shard`/`--only`/`--limit` 并默认续跑。`npm run fuzz` 用 fast-check 对脱敏、traceparent 解析和坏 trace 读取做固定 seed 随机测试；两者都不进日常 gate。
- **跨进程追踪**：`startTrace` 读 W3C `TRACEPARENT`/`SORFTIME_TRACE_ID`，会话带 `otelTraceId`/`spanId`/`parentSpanId`；`budget.startRun` 继承遗留 traceId，`blueocean` 的 batch/dive/main 三个子进程启动点用 `traceChildEnv()` 透传。`scripts/ops/export-otel.mjs` 把 trace 转 OTLP/HTTP JSON（可 `--url` POST 到 collector，默认只落 `out/audit/otlp/`）。
- **有界循环接线**：生产 `platforms/core/local.mjs` 的 `askLocal` 重试已改用 `runBoundedLoop`（轮次、总时长、token、动作白名单、原任务 validate 作 evaluator）；`startRun` 的外层额度守卫仍在。不是全部批量循环都重写过。
- **发布草稿**：推 `v*` tag 触发 `release.yml`，校验 `tag === package.json version` 且 `[未发布]` 已清空，跑检查后由 `scripts/release/release.mjs` 生成源码 zip、SHA256SUMS、CycloneDX SBOM、release notes 和 manifest，最后用 `gh release create --draft` 只建草稿，不自动公开。本地 `npm run release:verify` 可只做版本/说明校验。

## 5. 不可破坏的约束

- 自动取数必须从 `guardedCall` 或 `cliCall` 走；绕过额度、留痕、记账的代码是屏障缺陷。扫描规则在 `programs/gate.mjs`。
- 数字纪律：市场数字只认 Sorftime 接口；缺数写“缺 / 待核”，不补 0；阈值要区分平台规则、行业口径和自定线。
- 测试一律离线：用 `tests/_offline.mjs` 把留痕、台账和缓存指到临时目录，用假 MCP 端点；不要在测试里起真实的 `sorftime` 命令。
- 新增命令行参数必须先登记进 `programs/catalog.mjs`；改映射记录结构必须把 `platforms/core/response-cache.mjs` 的 `CACHE_SCHEMA` +1。
- 凭证和 webhook 地址不打印、不写日志、不进仓库；备份也不收凭证。
- 状态格式变更要有迁移或兼容处理；已有例子是 `audit/raw-log-migrate.mjs` 的原始留痕切分。
- `blueocean` 的候选资格只有一个最终出口（`programs/blueocean/qualification.mjs`）：入口当时能判的硬门全过后先发本进程准入凭证，没凭证不得进入单品付费核查；从榜上行新建 pick 时显式移交凭证，普通字段拷贝不会继承。`verifyCandidate` 自称 `passed` 要由 `qualificationOf` 按落地证据复核，证据不完整转待人工、不占 `want`；最终名单逐个断言。本地排序只能重排同一批对象，重量后的排序是“先查谁”的调查优先级，不是最终资格排序。边界见 [可靠运行框架第八节](docs/可靠运行框架-五大机制.md)。
- `blueocean` 开工前先过无进展重复试验闸（`runtime/progress-ledger.mjs`）：同方案上一轮 completed 0 个合格或 started 未收尾，本轮在 `startRun`/余额/任何 Sorftime 调用前退出；要重试必须换方案或 `--new-evidence="<新证据说明>"`。方案 key 用用户原始意图（按实际截取的方向词/种子、数量、阈值、开关、画像、原币预算、调用上限/积分预算），不随默认随机 seed 或汇率折算漂移；账本 `out/audit/blueocean-attempts.jsonl` 记 started→completed，旧事故记录按 v2 key 随 `progress-ledger-seeds.json` 入库。它不是安全边界也没有证明选品质量的能力。见 [可靠运行框架第九节](docs/可靠运行框架-五大机制.md)。

## 6. 已知架构债（2026-12-15）

- `runtime/bounded-loop.mjs` 的七道循环护栏已接进生产 `askLocal` 的模型校验重试；其它多数批量循环仍走 `startRun` 的单次运行护栏，不要把它当成所有入口都用了。
- 架构依赖检查已覆盖分层方向和静态循环依赖；现有三处 dynamic-import 懒加载环（route↔run、mcp/fallback/cli/budget）是登记在 `.dependency-cruiser.cjs` 注释里的例外，尚未拆掉。生产所有状态格式的迁移仍没有统一框架。
- 属性/变异测试目前只覆盖少数数值契约和计费重一个小模块；尚未扩到选品流程、金额主链和整个 runtime。
- 2026-12-25 已把 152 个按行数机械拆分的 `.part-NN.mjs` 并回 64 个内聚模块，并把 `select/card.mjs`、`route.mjs`、`market/report.mjs`、`market/flow.mjs` 四个多职责大模块按职责拆分（公开出口用 barrel 保持；`tasks.mjs` 约 485 行是任务登记表，不为行数硬拆）。原「生产文件 ≤400 行」硬线已换成 `module-health` 门禁：禁止 `.part-NN` 文件、函数分支复杂度 ≤30（原 84 个存量超线函数已全部降到阈值内并清空基线，只拦新越线）、模块 1800 行防失控上限。当前 >800 行模块 0 个、>400 行 63 个（7 个 >800 模块已按职责拆分到子模块并由主文件再导出，最大 788 行）、重复片段 0 组（同一指标口径；字段表/binder 声明按对象化或分组解构处理，不等于全部逻辑共用）、生产模块 720 个、>300 行函数 0 个；成本核算/报告渲染/蓝海报告/FTO/分级/蓝海流水线/配置/select 规则与扫描/蓝海专利与算账/select 入口与参数/路由计划/线索管线/阶段取值/停止提示/一致性检查/ask 校验/画像入口策略共 31 个原超长或高分支函数（含 `buildDossier`/`renderDemandSections`/`renderExtraSections`/`renderDossierMarkdown`/`buildRunReportLines`/`analyzeFtoFacts`/`buildFtoSections`/`gradeCandidate`/`runDiscovery`/`evaluateEntryCandidate`/`loadConfigCore`/`setupRun`/`viabilityOf`/`runMarketScan`/`buildFlowReport`/`advanceScanBatch`/`createKeywordPatentScreen`/`keywordPatentScreen`/`createAccountStages`/`accountScreen`/`createPatentImageScreen`/`buildSelectSettings`/`select.mjs::main`/`route-plan.mjs::plan`/`leads-pipeline.mjs::main`/`stageValueMore`/`stageValue`/`renderStopGuidance`/`blueoceanConsistencyIssues`/`validateAsk`/`resolveEntryPolicy`）以及 2026-12-25 并行清理的剩余 62 个高分支函数（A–I 九组覆盖 `finalizeDossier`/`renderLegalReviewMarkdown`/`buildOfferInputs`/`parseSellerProfile`/`applyBlueoceanWriteback`/`referenceScoreOf`/`dive.mjs::main`/`renderBlueoceanMarkdown`/`renderPick`/`readValue`/`factsOf`/`buildNonAmazonWordBank`/`prepareResumeRun`/`renderCards`/`runPostAdmissionChecks`/`planFromAsk`/`decide`/`renderOnePageIntro`/`buildSelectModel`/`buildBlueoceanModel`/`platformFeeProfile`/`candidateVoiceReport`/`renderCategory`/`buildFlowLimitations`/`capitalCycle`/`run-backtest.mjs::main`/`renderMarkdown`/`auditLifecycle`/`runDeepStage`/`fetchMarketRows`/`collectStageDataWith`/`foundOf`/`marketLines`/`synthesize`/`renderSynthesis`/`analyzeCategoryCompetition`/`validateReviewRecord`/`screenIpRisk`/`runAutoPatentUtilityDeep`/`validateCatalog`/`renderReportFinal`/`verifyToolWith`/`diveMarketPicks`/`planRestock`/`renderFtoTriageMarkdown`/`patentLegalVerdict`/`verifyCandidate`/`discoverVerticalMarkets`/`index-profile-crosscheck::main`/`runHeartbeat`/`renderSetup`/`attachFinalistVoicePack`/`applyVisionBridgeToRun`/`runGraph`/`buildCoverageMatrix`/`computeUnitEconomics`/`candidateSectionLines`/`screenCandidatesPatents`/`renderOnePageProducts`/`classifyField`/`collectPlatform`/`finalizeSelectRun`）已按职责拆分为 helper 或子模块（主函数 ≤272 行、helper 最高分支复杂度 ≤30），原 84 条高分支基线已全部降到阈值内并清空 `module-health-baseline.json`（当前 0 条）；测试目录 377 个 `.mjs`（353 个 `.test.mjs` + 24 个辅助模块；18 个 >800 行大测试文件已按行为域拆分并保留原文件名，>800 行测试文件 0、最大 752 行；`mutation-all` 依赖图已纳入测试 helper 以保持直接覆盖映射）；重复片段、>800 行模块、>300 行函数、高分支存量与大测试文件均已清零；`mutation:all` 已改为默认只跑直接/子进程测试目标、剔除 `gate.test.mjs` 与源码断言用例并把 0 变异体 barrel 标 `skipped-no-mutants`；全量重跑与审计档案同步仍是后续治理项。
- 三套模型金标已有本地一键入口和结果报告，托管 CI 里不跑（runner 没有本地模型服务，也未配置自托管 runner）；发布的草稿流程、SBOM 与 SHA256SUMS 已有，但产物签名、GitHub artifact attestation/来源证明尚未落地；公开仓库可后续开启 GitHub artifact attestations 或接入外部签名。记录见 [`docs/adr/`](docs/adr/)。
