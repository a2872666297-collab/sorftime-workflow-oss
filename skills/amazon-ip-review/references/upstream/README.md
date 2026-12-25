# 上游法律 skill：Anthropic `claude-for-legal`（IP Counsel Plugin）

- 仓库：`https://github.com/anthropics/claude-for-legal`
- 取用 commit：`4a6c651889c97cc9140580363c73e0eb17379c2b`
- 取用日：2026-12-16
- 许可证：Apache License 2.0（原文保留于 `claude-for-legal/LICENSE-Apache-2.0.txt`）
- 取用路径：上游仓库的 `ip-legal/`

这里只搬了对亚马逊卖家 IP 初筛最有用的三个原始 skill，原文未改：

- `claude-for-legal/skills/fto-triage/SKILL.md`：FTO triage。要求逐条独立权利要求 element-by-element chart，先字面、再单独看等同；区分外观设计、发明/实用新型、分案/再审、无效程序；强调每个特征都要有证据，且不能下“clear to launch”结论。
- `claude-for-legal/skills/clearance/SKILL.md`：商标 first-pass clearance。包括 knock-out 检索、相同/近似、商品服务关联、销售渠道、商标显著性、实际混淆证据等混淆因素。
- `claude-for-legal/skills/infringement-triage/SKILL.md`：发现侵权时的分类和处置框架，主要供“要不要发律师函/投诉”等决策参考，不是卖家上架结论。
- `claude-for-legal/CLAUDE.md`：上游的 practice profile 模板。它要求先有用户画像（司法辖区、风险姿态、是否律师）；本仓库要用时，以 `skills/amazon-ip-review/SKILL.md` 的“小型美国站卖家、保守、非律师”设定替代，不能照抄其中带占位符的配置。

## 怎么和本地 skill 合起来用

1. **先读本地红线**：`skills/amazon-ip-review/SKILL.md` + `references/method.md`。本地规则说不能写“不侵权／安全”，上游也说这是 triage 不是 opinion。
2. **实用专利**：按 `fto-triage` 的 requirement 走。至少对最相关的在权独立权利要求逐特征填 有／没有／可能是／需解释；不确定的写不确定；等同原则另起一栏并标“律师判断”。不能把 `legal-review.mjs` 的词面重合百分比当结论。
3. **外观设计**：上游 FTO 明确把 D 专利转出，不放进 utility claim chart。按本地 `references/method.md` 的全图+整体观察者比对；有在权命中且不是明显错配时转律师。
4. **商标**：按 `clearance` 的 knockout + 多因素框架，查的是**卖家的拟用品牌**；上游判“first pass，不是 clearance opinion”。
5. **法条出处**：用 `../statutes/README.md` 的 35 U.S.C. / 15 U.S.C. 离线正本核对；本地 statute text 是法律原文，upstream skills 是方法，不是法条。
6. **不需要照搬上游的插头**：它依赖 Solve Intelligence、CourtListener、Descrybe、Google Drive 等连接器；本仓库用 Sorftime 的 `patent_search_from_keyword` / `patent_request` / `patent_search_from_image`，不能假装连过上游连接器。没有做的检索在报告里写“没做”。

只读参考，不要直接运行上游里的 C&D/takedown 等外发动作；这不是本仓库卖家初筛的工作。
