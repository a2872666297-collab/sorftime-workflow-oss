# ali1688 夹具说明（全部为真实响应，不是手写样例）

所有文件都是 Sorftime MCP 原始响应原文（`{doc, data}` 结构，未裁剪字段），测试直接断言里面的真实数值。

| 文件 | 来源 | 参数 | 说明 |
|---|---|---|---|
| `ali1688.product_search_from_image.shelving.json` | 真实调用 2026-11-24（`callTool`，已写入 `demo_raw.jsonl`） | `ali1688_product_search_from_image {image_url: "https://m.media-amazon.com/images/I/71yjzCYR8KL._AC_SL1500_.jpg", page:1}` | Amazon 主图（ASIN B01LYZ7U4I，3 层金属置物架）反向找 1688 货源。20 条。**该工具不返回 `wholesale_price_range`**，只有单一 `price` + `min_order_quantity` |
| `ali1688.similar_product.kitchen-rack.json` | 真实调用 2026-11-24 | `ali1688_similar_product {search_name:"厨房置物架 多层收纳架 金属", page:1}` | 相似品检索。20 条里 **17 条 `price=0` 且 `store_name=null`**（没采到，不是免费）；仅 3 条有价，且都是单层 `≥1` |
| `ali1688.product_request.586139926809.json` | 真实调用 2026-11-24 | `ali1688_product_request {product_id:"586139926809"}` | 单个 offer 详情 = **同款报价**来源。77 元、MOQ 1、30 天 90 件、45 个 SKU、库存 15518 |
| `ali1688.product_search.historical-tiers.json` | 历史真实响应，取自仓库 `demo_raw.jsonl`（`collectedAt 2026-11-16T07:48:58Z`），参数 `{keyword:"磁吸吸顶灯 浴室 感应", page:1}` | — | 本仓库里唯一带**多层阶梯价**的真实样本：`649388960096` 有 3 层（1000~4999@0.03 / 5000~9999@0.02 / ≥10000@0.01）；`547675882392` 两层（5000~499999@0.03 / ≥500000@0.02） |
| `ali1688.category_tree.historical.json` | 历史真实响应，取自 `demo_raw.jsonl` | `ali1688_category_tree {}` | 51 个一级类目 + 子节点；只有名称/node_id，**没有市场统计** |

## 抓取到的真实坑（写进代码注释与测试断言）

1. **图搜必须用 `image_url`**（该工具有效），而 `similar_product` 只认 `search_name` —— 旧实现传 `product_id` 直接报错（`demo_raw.jsonl` 里有失败留痕）。
2. **`wholesale_price_range` 不是所有工具都给**：图搜响应里根本没有这个字段；`similar_product` 的 `doc` 里有声明但 20 条实际数据只有 3 条带 tiers。所以 `quantityBasis` 必须允许 `'none'`。
3. **`price=0` 是"没采到"**：`similar_product` 20 条里 17 条 `price=0`，必须归一化 `null`。
4. **`min_order_quantity` = 第一层起订量**，不是"任意数量都能拿到的价"。
5. **详情接口可能整体降级**：历史留痕里 `ali1688_product_request` 有两次返回全零对象（`price:0`、`store_name:null`、`wholesale_price_range:[]`），所以不能假设 detail 一定有价。

## 复现方式

```powershell
# 夹具已存在时默认跳过，不会重复花额度
node selection-engine/platforms/ali1688/capture.mjs <夹具名> <tool> '@args.json'
```
