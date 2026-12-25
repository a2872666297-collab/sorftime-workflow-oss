# 贡献与改动规范

> 项目的主规则在 [`AGENTS.md`](AGENTS.md)。本文件说明如何在本仓库安全地改代码、跑检查和提交；两者冲突时，以 `AGENTS.md` 的硬纪律为准。

## 准备环境

- Node.js 版本取 `.nvmrc`；在仓库根执行 `npm ci`，不要只依赖本机已有 `node_modules`。
- 密钥扫描/提交钩子需要 gitleaks。没有时安装到 PATH，或用 `GITLEAKS_BIN` 指向可执行文件。
- 安装钩子（只需一次）：

```bash
git config core.hooksPath scripts/git-hooks
```

## 改动顺序

1. 读 `AGENTS.md` 和改动相关的专项文档。改选品规则前读 `docs/选品铁律-详细.md`；改程序前读 `docs/四个程序.md` 和 `docs/程序约束-详细.md`。
2. 并行任务、多个 AI 同时改时，用 git worktree（`.worktrees/` 已忽略）或独立分支，避免在同一个工作树里互相覆盖。
3. 先改测试再改实现，或者至少同时补上能复现问题的离线测试。测试必须用 `selection-engine/tests/_offline.mjs`，不能发真实 Sorftime 请求、不能起真实 `sorftime` 命令。
4. 更新相关文档和 `CHANGELOG.md` 的 `[未发布]` 段；涉及架构取舍的，开一份 `docs/adr/` 记录。
5. **合并前必须按 [`docs/代码评审.md`](docs/代码评审.md) 做独立 Code Review**：评审人不能是作者；在 `docs/reviews/YYYY-MM-DD-<主题>.md` 留记录。提交前必须运行 `npm run review:check -- --record=docs/reviews/<记录>.md --files=<改动文件逗号分隔>`（`--files` 必填）。没有记录、结论不是“通过”或阻断项没关，不算完成。
6. 提交前跑本地检查。推送前 pre-push 会再跑一次当前 CI 的核心检查。

## 常用命令

```bash
npm test             # 全量离线测试 + 覆盖率阈值
npm run test:fast    # 只跑测试，不检查覆盖率
npm run typecheck    # 核心模块的 // @ts-check
npm run arch:check   # 分层依赖方向、静态循环依赖（dependency-cruiser）
npm run mutation:chargeable  # 靶向变异测试（计费重模块；约 10 秒，不进日常 gate）
npm run mutation:all  # 全仓库变异（很慢，先 --list；--shard / --only / 已有结果跳过）
npm run fuzz  # 模糊测试（默认每目标 1000 次；--runs / --seed）
npm run eval:models  # 三套本机模型金标（要 llama-server + qwen4；--check 只查模型，0 Sorftime 积分）
npm run drill:backup  # 临时目录备份损坏演练（不碰真实数据）
npm run lint         # ESLint
npm run format:check # Prettier
npm run run:current  # 当前有效交付；唯一入口 runs/current.json
npm run run:verify   # 核对交付 manifest 哈希、成本来源与当前版索引
npm run archive:scan # 只列一次性临时物；默认不改文件
npm run archive:verify # 校验 out/archive/scratch 归档哈希
npm run gate:fast    # 静态守卫 + Agent Eval
npm run gate         # 完整发布闸门（含全量测试、覆盖率和测试数量底线）
npm run review:check -- --record=docs/reviews/<记录>.md --files=<文件1,文件2>  # 校验十项字段、身份、结论与范围（--files 必填）
npm run ci:local     # 按云端顺序跑本地检查（需要 gitleaks，可能需要配置 npm 审计源）
```

## 改代码的硬规则

- 所有自动取数走 `guardedCall` / `cliCall`，先 `startRun`；禁止生产代码裸调 `callTool` 或直接起 `sorftime` 进程。
- 新增命令行参数要登记进 `programs/catalog.mjs`；测试会双向校验。
- 修改映射记录字段时，同步递增 `platforms/core/response-cache.mjs` 的 `CACHE_SCHEMA` 并加迁移/兼容说明。
- 会随数据变化的数字（样本量、通过率等）不要写死在代码或文档里；用程序现算，或放进可复算的调研产物。
- 核心基础设施文件需要加 `// @ts-check` 并让 `npm run typecheck` 通过；不要用 `@ts-nocheck` 绕过。已在 `tests/typecheck-scope.test.mjs` 锁定的文件不能悄悄退出检查。
- 新增跨层 `import` 前跑 `npm run arch:check`；规则在 `.dependency-cruiser.cjs`：runtime 必须是叶子，平台/知识/经济等层不能反向依赖 programs，静态循环依赖会失败。现有三处动态 import 懒加载环是明确例外，不要新增静态环。
- 正式交付要让 `runs/specs/<runId>.json` → `run-bundle.mjs build` → `runs/<runId>/` 的 manifest/README 与 `runs/current.json` 一处能查；同主题换版先把旧的显式标 `superseded`，不能靠文件名时间猜当前版。运行记录只收当前版，不再另建 `DELIVER` 正文副本。说明见 [`runs/README.md`](runs/README.md) 与 ADR-0007。
- 数值和单位契约优先用 fast-check 属性测试（`tests/property-contracts.test.mjs` 有范例：固定 seed、输入空间与不变量）。改计费重相关逻辑后跑 `npm run mutation:chargeable`；当前 StrykerJS 只针对 `economics/chargeable-weight.mjs`，基线 96.19%，阈值 break=90%，别在不测的情况下降低阈值。
- 全仓库变异：`npm run mutation:all -- --list` 看目标与测试映射；默认按文件落盘、可续跑，可用 `--shard=1/4`、`--only=`、`--limit=` 分批。只有直接/子进程测试的模块才作为变异目标（仅传递覆盖的不单独跑、汇总里单独计数）；测试列表剔除 `gate.test.mjs`，源码断言用例按目标用 `--test-skip-pattern` 跳过，0 变异体的纯转出口标 `skipped-no-mutants`；只剩被剔除测试的列入 no-tests（要补可用测试，不能算已覆盖）。改过本地模型重试路径必须继续走 `runtime/bounded-loop.mjs` 的 `runBoundedLoop`，不要退回裸循环。
- 改本地模型提示词、换模型或动 seller-sense / 同种货 / 搜词对口相关逻辑后，在本机开着 llama-server 跑 `npm run eval:models`。它只走本机模型（0 Sorftime 积分），三套全过才退出 0；模型不可用退出 2。托管 CI 没有模型，因此这项不进 CI。
- 不要把凭证写进仓库、测试、日志、文档或 `out/audit/alerts.jsonl`；gitleaks 的放行只允许精确值，不能按文件或目录整片放行。
- 不修改本仓库之外的业务文件，不做真实发布；真实接口只用于经过批准、设了调用上限的冒烟验证。

## 审查与合并

- **Code Review 是固定流程，不是可选项**：任何改动的合并依据是有独立评审人签字的 `docs/reviews/` 记录，且最终结论为“通过”。作者自查、测试全绿、`npm run gate` 全绿都不能替代评审；紧急修复也要照做。流程、严重度定义、必查项和模板见 [`docs/代码评审.md`](docs/代码评审.md) 与 [`docs/reviews/_TEMPLATE.md`](docs/reviews/_TEMPLATE.md)。
- 合并策略是一份**人工承诺**：CI 任一 job 未绿不合并、不在 `--no-verify` 绕过 pre-push 后直接推送；维护者应在仓库设置中开启分支保护与必需检查。
- pre-commit 检查密钥、ESLint、Prettier；pre-push 检查类型、测试覆盖率和 `gate:fast`。真正的完整闸门（`npm run gate`）在合并/发版前手动或由发布流程再跑。
- 改动涉及资金、外部写入（监控订阅、收藏夹、发布）或凭证读取时，必须在 PR 描述里写风险、验证方法和回滚方式。
- 提交信息用 Conventional Commits 风格，例如 `feat(backup): …`、`fix(select): …`、`docs(adr): …`。一次提交只做一件事；顺手重构请单独提交。
- PR 使用 `.github/pull_request_template.md` 的检查清单。维护者之外的人不要直接推 `master`。

## 发布与版本

- 版本号以 `package.json` 为准，里程碑见 `CHANGELOG.md`，已有 SemVer tag。发版前把 `[未发布]` 的内容移到新版本段落并清空 `[未发布]`，否则 `release:verify` 拒绝。
- `npm run release:verify` 校验 `package.version`、对应 `CHANGELOG` 段落和未发布段；`node scripts/release/release.mjs --tag=vX.Y.Z --strict-tag --build` 校验 tag 并只在 `out/release/<tag>/` 生成源码 zip、`SHA256SUMS`、CycloneDX SBOM、release notes 与 manifest，所有路径只读 Git/仓库文件（工件写到 `out/`），不会创建 tag。
- 推 `v*` tag 或手动触发 `Release draft` workflow 时，CI 会重跑检查并创建 GitHub **draft** release。它不自动公开；人看过工件和说明后再决定。同名 release 已存在时 workflow 会安全失败、不覆盖。
- 发版前如本机开着 llama-server，建议先跑 `npm run eval:models`；模型金标结果不进 GitHub release workflow（托管 runner 没有本地模型）。
- 目前没有产物签名、GitHub artifact attestation 或自动发布；CI 绿和校验和都不等于“已发布”。
- 数据结构兼容性：读旧数据要有迁移或兼容回退；删除旧字段前要给出理由和回滚方式。示例见 `selection-engine/audit/raw-log-migrate.mjs`（切分但不改不删原始文件）以及缓存 schema 版本。
- 已知的高级工程欠账（产物签名/来源证明、模型金标集进 CI、混沌演练等）记录在 `docs/adr/` 和相关议题里，按优先级逐项补，不要在一次改动里堆多件无关的事。
