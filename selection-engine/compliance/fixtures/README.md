# compliance 夹具说明（专利检索真实响应）

| 文件 | 来源 | 参数 | 说明 |
|---|---|---|---|
| `patent.search_from_image.shelving.json` | 真实调用 2026-11-24（`callTool`，已写入 `demo_raw.jsonl`） | `patent_search_from_image {image:"https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg", query_mode:1, country:["US"]}` | 100 条美国外观设计专利命中，最高相似度 82.68（`USD1050655S` "Electric drying rack"，published 2024-11-05）。响应字段只有 photo/title/publication_no/applicant/application_date/publication_date/similarity —— **没有法律状态** |
| `patent.search_from_keyword.historical.json` | 历史真实响应，取自 `demo_raw.jsonl` | `patent_search_from_keyword {keyword:"lifting straps weightlifting wrist support"}` | 30 条命中，同样**没有法律状态字段**。证明关键词模式也拿不到状态 |
| `patent.request.error-unavailable.json` | 真实调用 2026-11-24（两次） | `patent_request {publication_no:"USD1050655S"}` 与 `{publication_no:"USD1050655S1"}` | 两次都返回字符串 `"An error occurred invoking 'patent_request'."` —— 本环境下**逐件核实法律状态不可用** |

## 为什么这组夹具很重要

1. **参数名是活的**：旧实现 `collectors/auto-ip-check.mjs` 用 `image_url` 调 `patent_search_from_image`，`demo_raw.jsonl` 里 85 次调用**全部是错误字符串**。改成工具清单要求的 `image` + `query_mode` 后一次返回 100 条。这条差异决定了整道 IP 闸是否真的在工作。
2. **检索不带法律状态**：想判"有效 vs 过期"只能逐件查详情（150 额度/件）；详情工具当前不可用 → 结论只能停在 `medium`（有命中、状态未核实），绝不能落 `low`。
3. **"无命中"与"没数据"必须分开**：错误字符串/`"暂无相关数据"` → `dataAvailable:false` → `riskLevel:'unknown'`，不是"查过了没问题"。

## 复现方式

```powershell
node selection-engine/compliance/capture.mjs <夹具名> <tool> '@args.json'
```

> 注意：`patent_search_from_image` 每次 450 额度、`patent_request` 每次 150 额度，夹具存在时会自动跳过，不要随便 `--force`。
