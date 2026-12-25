# ADR-0008：自动按需专利深审放在主流程定级前，不挂独立 `legal-review` 脚本

- **状态**：Accepted
- **日期**：2026-12-24（Asia/Shanghai）

## 背景

`skills/amazon-ip-review` 的 FTO triage 初筛底稿已固化进 blueocean 主流程，但完整深审（独立权利要求技术特征对照 + 四选一操作结论）只存在于独立 CLI `selection-engine/audit/legal-review.mjs`，且说明书要求先问卖家选深度档位。普通卖家不知道这个功能存在，实际上等于不跑。

同时核查代码发现两处断点：

1. 主流程 `keywordPatentScreen` 只对"强相关在权发明"调用 `handleStrongUtilityBlocking` 读权利要求做 `patent-utility-review`；被判为"弱相关"的在权发明（如 3 号猫砂垫查到的 2 条活性炭除臭剂在权专利）没有读权利要求正文就返回 `pass`，只在等级里贴 `PATENT_WEAK`，而 FTO 底稿却提示"必须取权利要求全文逐特征填表"。
2. `legal-review.mjs` 是顶层即执行脚本：自己调 `budget.startRun`、用 `approveCredits: true`、失败时 `process.exit`，且 `buildCharts` 只做标题词面 `featureOverlap`（skill 0.5 自己声明词面重合不算完整 claim chart）。直接在主流程里 import 或子进程调用它会重置守卫会话、绕过预算线或杀掉进程。

## 决策

1. **在 `verifyCandidate` 内、关键词专利关之后与定级之前自动按需深审**（`blueocean/auto-patent-deep.mjs` 判定与四选一、`auto-patent-deep-run.mjs` 执行），**不**在出报告后回改已评级对象，也**不**直接调用 `legal-review.mjs` 顶层脚本。
2. **触发条件由程序判**：取 `patentRisk.lookedUp` 中法律状态为 `blocking` 的非外观专利，扣除已有有效权利要求对照结论的号，剩余 >0 即触发。无疑点的候选 0 额外调用、0 额外 token。
3. **复用主流程能力**：走主流程已 `startRun` 的 `guardedCall`（补详情前用 `canAffordExact` 按真实增量检查本轮积分预算与调用余量）、`recordEvidence` 证据账本、`claimsFromPdf`（免费 PDF 解析）与 `runUtilityReview`（本地模型，0 Sorftime 积分），抽**全部独立权利要求**合并送审（12000 字截断显式记录）。
4. **模型只给三档比对线索，程序映射四选一**（独立评审后细化：只有 `no_corresponding_features` 才算“排除性闭合”；`weak` 一律算疑点未排除，按是否列出对应特征分入改款或暂缓；只看过 `claim_1` 的旧行不算全闭合、必须重抽全独立项；补详情预算检查用 `canSpend('patent')` 同源扣外观 1200/6 预留；`resolvedVerdict` 合并 `UTILITY_REVIEW` 人工覆盖后固化到行上保证离线重算同源）：复用 `effectiveUtilityVerdict`（`source='auto'` 时要求置信度 ≥0.75 且列出必要特征）：
   - `strong` 且未截断 → 四选一「放弃（避开）」，走原生 `PATENT_CONFIRMED_BLOCKING` 淘汰（不跑外观、不留 grade）；
   - `weak` 且列出对应特征，或外观 A → 「改款后再审」；
   - 仍有未排除在权弱相关、权利要求未核完/截断/低置信、法律状态未核完、外观在权未全部确认 C → 「暂缓待补证」；
   - 其余 → 「可推进（未发现阻断信号）」，且只要 `grade.gaps` 还有 `PATENT_*` 未闭合缺口就绝不给这档。
5. **等级联动守两条既有定调**（2026-12-21 缺证据不淘汰；同一根因只扣一次）：
   - 弱相关被确认 `no_corresponding_features` 才从 `patentWeakHits` 中减去，归零且无其它未闭合时 `cleared_with_notes → cleared`，由 `gradeCandidate` 已有的 `PATENT_UTILITY_AUTO_CLEARED` 承接为不扣级结论；
   - 弱相关未闭合仍只由 `PATENT_WEAK` 承担 1 项警示，不再叠 `PATENT_UTILITY_REVIEW_REQUIRED`；非弱相关且未被其它 pending 缺口覆盖的未闭合才记该软缺口。
6. **自定线名额与可关闭**：单候选最多自动新查 5 件、每轮最多自动新查 8 个候选（`--auto-patent-deep-max`），`--auto-patent-deep=off` 关闭；非法参数在 `main()` 最前面（联网查汇率与 `startRun` 之前）exit 2。
7. **发布前自检与纠错闭环**：`contradictions` 增加四选一与当前证据重算一致性检查（无 `patentDeepReview` 的旧轮不查，保持兼容），本次规则变更登记进 `correction-ledger.json`。
8. **独立 CLI `legal-review.mjs` 保留手动选档**：卖家明确点名要某 ASIN 的跨检索深挖时，仍按 quick/standard/deep/max 询问选择；两条路径的适用场景写进 `SKILL.md`。

## 后果

- **优点**：普通卖家零学习成本即可获得在权专利的权利要求级排查和明确动作建议；复用主流程守卫与原生资格/淘汰管线，`entryGrants` WeakSet、`qualificationOf`、`contradictions` 等不变量自然成立；绝大多数深审 0 Sorftime 积分。
- **代价与已知限制**：本地模型对照是技术特征比对线索，不等于逐句人工 claim chart（审查单如实写明），也没有接入商品拆解实物照片；超单候选 5 件 / 每轮 8 个名额的未查品仍带缺口进 `hold`；外观全套附图深挖仍受 `--ip-depth` 与视觉配置控制，本次未改外观视觉主流程；深审排在模型对照环节会增加本地推理耗时（每件约数十秒），不影响 Sorftime 调用额度。
- **验证方式**：离线回归 `blueocean-auto-patent-deep.test.mjs`（覆盖无疑点零调用、弱相关排除撤警示、全覆盖提前淘汰不烧外观钱、低置信保留警示不重复扣、预算不够不发详情请求、名额上限、关闭开关、内部异常兜底、CLI 离线秒拒、资格与一致性闸门）+ 全量离线测试 + 独立只读子代理 Code Review + `npm run gate`。
