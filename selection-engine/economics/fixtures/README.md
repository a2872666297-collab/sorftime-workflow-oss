# economics/fixtures — 实测快照（只读）

本目录的三份 JSON 是平台实测响应的**逐字节快照**，用于离线开发与回归测试，
防止上游 `platforms/amazon/fixtures/` 变动或删除导致 economics 测试漂移。

| 文件 | 来源工具 | 参数 | 采集 | 快照来源路径（2026-11-24） |
|---|---|---|---|---|
| `amazon.category_report.3744031.json` | `category_report` | `{node_id:"3744031", amz_site:"US"}` | 2026-11-24（lead 采集，已留痕于 `demo_raw.jsonl`） | `selection-engine/platforms/amazon/fixtures/` |
| `amazon.keyword_detail.storage-organizer.json` | `keyword_detail` | `{keyword:"storage organizer", amz_site:"US"}` | 2026-11-24（lead 采集） | 同上 |
| `amazon.product_search.storage-organizer.json` | `product_search` | `{keyword:"storage organizer", amz_site:"US"}` | 2026-11-24（lead 采集） | 同上 |

## 关键实测值（测试钉住，改动即报警）

- `category_report.3744031`：`return_rate = 5.9`、`conversion_rate = 0`（= 没采到，`schema.rate()` 转 null）、
  `category_products_price = [17.78, 4.39, 110.49, 8.45, 70.73, 0.54]`（均价/最低价/最高价/平均利润/最高利润/最低利润）
- `keyword_detail.storage-organizer`：`cpc = 0.45`、`click_90d = 16607`、`sales_volume_90d = 591`
  → 购买转化率 = 591/16607 = **3.559%**（≡ `search_conversion_rate_90d = 3.56`）；
  `click_conversion_rate_90d = 0.38` **不是购买转化率**；`theoretical_acos_90d = -1`、`cpo = -1`（无数据）
- `product_search`：`B0BC8VSWC7`（Vtopmart 6 件套收纳盒）`price = 26.34`、所属子类目 `node 3744031`

## 刷新方式（手动，消耗真实额度）

`node selection-engine/economics/fixtures/capture.mjs`

**一次运行 = 3 次真实 MCP 调用**（走 `platforms/core/mcp.mjs` 的 `callTool()`，自动写 `demo_raw.jsonl` 留痕）。
测试永远不会运行这个脚本；本模块开发期间实际调用 0 次（快照来自 lead 的采集）。
