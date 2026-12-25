# 蓝海整改 Code Review（2026-12-17）

- 评审日期：2026-12-17
- 作者：lead（主代理）
- 评审人：gate-review（独立上下文的只读子代理）
- 评审范围：selection-engine/programs/blueocean.mjs、selection-engine/programs/blueocean/rules.mjs、selection-engine/economics/cost-stack.mjs、selection-engine/local/tasks.mjs、selection-engine/audit/ad-bill.mjs、selection-engine/tests/blueocean-rules.test.mjs、selection-engine/tests/cost-stack.test.mjs、selection-engine/tests/duty-and-ad-cost.test.mjs、selection-engine/tests/fx-recalc.test.mjs、selection-engine/tests/ad-bill.test.mjs、selection-engine/tests/select-index-only.test.mjs
- 初评结论：打回修改
- 复评结论：通过
- 复核人：gate-review（独立上下文的只读子代理）
- 复核日期：2026-12-17
- 验证证据：见「复核后的验证」。
- 评审结论：通过

范围：硬门修复 + 两条观测修复（`blueocean.mjs` / `rules.mjs` / `cost-stack.mjs` / `tasks.mjs` / `ad-bill.mjs` 及测试）。独立复核由只读 reviewer 先做，作者逐条修完后再跑全量闸门。全程 0 新接口调用。

## 结论

首轮 **Request changes**，发现 3 个重要问题和 2 个次要问题。作者修复后由 gate-review 于 2026-12-17 复评，确认重要问题已关闭，复评结论“通过”；可以进入离线合并与离线验证，**没有授权真实重跑**。GB/DE 的 Buybox 字段契约仍未拿真实数据核过，这是保留边界，不假装已验证。

## 首轮发现与处理

| 严重度 | 发现 | 处理 |
| --- | --- | --- |
| Important | 恢复入口硬门后，通过全部硬门的候选在 `picks = pipeline.qualified` 后又被旧块重查一次 `product_search_from_name` 和 `product.trend`。每个终选候选多花 2 个付费调用，还会覆盖已通过的 `sameGoods`/`trend` 并塞回软警告。 | **已修。** 删除重复查询块，只保留纯本地的 `p.demand = analyzeDemand(p)` 刷新。新增接线测试：入口有查询，过关后不得再有这两笔调用。 |
| Important | `actualCreditSpend(94400, null)` 会因为 `Number(null) === 0` 返回 94400，把“取不到余额”报成“实扣整个余额”。余额查询抛错时还会导致整个广告账结果不落盘。 | **已修。** 空值先拒再转数字；前后余额都包在 try/catch 里，查不到就写 `creditActual:null`，报告显示“实扣没取到”。加 `after=null` 和空字符串用例。 |
| Important | `saleDataIssue` 把“Buybox 字段缺失”也当 `N/A` 拦截；GB/DE 的 `potential_product` 是否返回该字段没有真实数据核过，可能整站误杀。 | **按保守方式处理。** 有效售价继续无条件硬拦；仅当接口确实返回 `buybox_seller` 时才用空值/N/A 判无 Buybox。缺字段不擅自判成 N/A。**GB/DE 字段契约仍是待核项，不可声称已验证。** |
| Minor | 代码改了，但生成的 Markdown 仍写“硬门已改成软提醒”“未达线也会留下”。 | **已修。** 生成的报告改为硬门口径；参考排序只对已过硬门的候选，提醒不改变资格。 |
| Minor | 新硬门测试以源码正则为主，没新增完整模拟 MCP 的流程测试。 | **部分补强。** 补了 `saleDataIssue` 输入、缺价/缺税/缺失字段/余额为空等行为用例和“终选后不得重查”的接线断言；完整 fake-MCP 的端到端零调用测试仍未新建。 |

## 复核后的验证

- `npm run gate`：全部通过。
- 全量单测：**2,507 通过 / 0 失败 / 0 跳过**（日志 `out/audit/gate-2026-12-17-code-review-fixes.log`）。
- Agent Evals：关键 18/18、总体 19/19、轨迹 100%、副作用错 0。
- 没有新的真实调用/积分；事故那 3,702 积分的账和上轮复盘不变。

## 仍留给下一轮的两件事

1. 用一次真实 GB/DE `potential_product` 回包核 `buybox_seller` 是否在契约里；在此之前不对 GB/DE 宣称 Buybox 硬门已验证。
2. 给 `blueocean` 的入口硬门补一条真正的 fake-MCP 流程级测试，统计“被挡的候选在后续付费函数上 0 次调用”；当前只有函数级/源码接线测试。
