# ADR-0002：架构依赖约束、数据契约属性测试与靶向变异测试

- **状态**：Accepted
- **日期**：2026-12-15
- **相关**：ADR-0001、`.dependency-cruiser.cjs`、`stryker.config.json`、`selection-engine/tests/property-contracts.test.mjs`、`selection-engine/tests/architecture-deps.test.mjs`

## 背景

ADR-0001 把类型、覆盖率、备份、护栏、告警和文档前七项补齐，但仍有三项明确的测试债：

1. 只有人工评审能发现跨层反向依赖；代码里已有三处 `import()` 懒加载闭环，但没有任何规则区分“有意的懒加载环”与“危险的静态初始化环”。
2. 2324 条左右的示例测试覆盖了已知输入，却不知道随机输入下关键数值契约是否仍成立；尤其 `rate()` 的 0 哨兵和计费重/体积重边界。
3. 没有测“测试是否真的有效”。覆盖率高不等于断言会在逻辑被改坏时失败。

## 决策

### 1. dependency-cruiser 17.4.3 + 项目专用规则

- 新增 devDependency `dependency-cruiser@^17.4.3`（18.x 的 engines 不支持当前 Node 25，17.x 支持 ^20/^22/>=24）。
- 新增 `.dependency-cruiser.cjs` 和 `npm run arch:check`；扫描 `selection-engine` 的生产 `.mjs`，排除 `tests`/`fixtures`。
- 规则：
  - runtime 是叶子（不 import 其他内部层）；
  - platforms/economics/knowledge/analyzers/compliance/runtime/local/collect 不能反向 import programs；
  - knowledge 不依赖 programs/platforms/audit/runtime/analyzers/compliance/local/backtest/evals；
  - platforms 对 audit 只允许 `audit/raw-log-store.mjs`（留痕存储是共享底层）；
  - 禁止静态循环依赖；整条环的每条依赖都包含 `dynamic-import` 的环才放行。
- 当前全库 321 个模块、1,177 条依赖通过；现存 cycles 是 route↔run（懒加载 alias）和 mcp/fallback/cli/budget 的懒加载闭环，均被注释记录为有意设计。`tests/architecture-deps.test.mjs` 用固定夹具证明静态环和 runtime 反向依赖真的会被抓到，避免规则变成空跑。
- 接入 `npm run gate` 的 architecture 步骤、CI lint job、`scripts/ci/run-all.mjs`；pre-push 通过 `gate:fast` 随之检查。
- **不做**：不强行拆现有懒加载闭环；那要先重构路由和 CLI fallback 的启动顺序，属于后续工作。规则只拦新增静态环。

### 2. fast-check 属性测试

- 新增 devDependency `fast-check@^4.11.0`。
- 新增 `selection-engine/tests/property-contracts.test.mjs`，固定 seed 和 numRuns，失败可复现：
  - `rate()`：对哨兵、整数、浮点、字符串的混合输入，`pct()===null || pct()===0` 时 `rate()` 必须 null，否则与 `pct()` 相同；
  - 千分位字符串/整数往返、`int()` 永远给非负整数；
  - `money()` 最多两位小数，整数分可以往返；
  - `chargeableWeight()` 的计费重等于实重与体积重的大者，`bulkyLight` 与大小关系一致，缺尺寸时只按实重。
- **不做**：属性测试不替代示例测试和现有回归；它只覆盖小纯函数的不变量，不证明选品结论或模型判断正确。

### 3. StrykerJS 靶向变异测试

- 新增 devDependency `@stryker-mutator/core@^10.1.1`，用内置 command test runner（不是 mocha/jest 插件）。
- `stryker.config.json` 只变异 `selection-engine/economics/chargeable-weight.mjs`；测试命令跑原有 `chargeable-weight.test.mjs` 与新的属性测试。并发 2，单 mutant 超时 15 秒。
- 阈值：high 95、low 90、break 90。第一次运行是 56.84%（54 killed / 41 survived），暴露缺实重、cbm、density、等重边界和依据文案未测。补测试后 96.19%（101 killed / 4 survived），剩余 4 个为等价/防御分支（`round3` 的类型守卫、缺 dims 时 `[null,null,null]` 与 `[]`、bulkyLight 的 `dim !== null` 防御）。
- **真实缺陷**：`chargeableWeight({dimsCm:[50,40,30]})` 原来会写出“实重 NaNkg 大于体积重 10kg，按实重计费”的依据。现在 basis 先看 `actualOk`，缺实重时明确写“缺实重，按体积重 10kg 计费（泡货会低报）”，并补了断言。
- **供应链**：StrykerJS 10.1.1 的传递依赖为了自己锁死旧版，装了有公告的 minimatch@10.2.6 与 qs@6.15.1（中危 DoS，仅开发依赖）。`package.json` 的 `overrides` 强制到 minimatch@11.0.13、qs@6.17.2；重装后 `npm run audit:deps` 中危归零，Stryker 复跑仍是 96.19%。以后升级 Stryker 若能原生带新版，应移除 override。
- **不做**：变异测试不进日常 gate/CI（运行约 10 秒，后续扩到更多文件会显著变慢）；先以单个高价值小模块立住基线和阈值，逐步扩大。`npm run mutation:chargeable` 供改计费重逻辑时手动跑。

## 后果

- 新的静态循环或反向分层依赖会在 `npm run gate`、pre-push 的 `gate:fast` 和 CI 里失败；有意加入动态懒加载环的人要写明理由。
- 属性测试用随机输入而非只靠手写样例，但固定 seed，因此失败可复现；seed 改变可能揭示新边界，要回归。
- 变异基线从 56.84% 提升到 96.19%，阈值 90%；它覆盖的是一个只用于头程计费的小模块，不能外推成“全仓库测试质量 96%”。
- 仍缺：其他核心模块（额度/状态/预算）的变异基线、随机输入下的 UI/流程不变量、正式 contract schema 与跨版本兼容 test。后续按风险排序再扩展。
