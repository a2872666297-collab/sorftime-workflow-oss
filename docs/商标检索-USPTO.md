# 商标检索：USPTO 公开库（2026-12-15）

## 为什么接这里

Sorftime MCP / CLI 没有商标接口。美国商标有公开检索库，所以走 Sorftime 之外的公开数据源补这一块。

## 接的是什么

- 数据源：`https://tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch`，USPTO 商标检索网页背后的接口。
- 官方没有公开 REST 文档，属于非官方接口；可能变更，也可能被 AWS WAF 拦（403/202）。
- 不要 key；被拦时可设 `TMSEARCH_WAF_TOKEN`（浏览器打开 tmsearch.uspto.gov 后复制 `aws-waf-token` cookie）。
- 只查**在册（live）商标**，按品牌名精确/包含匹配，并按商品标题给出参考 Nice 分类。

## 怎么跑

```bash
# 查一个或几个品牌
node selection-engine/audit/trademark-check.mjs --mark=KATISYIO,Liliaafar,UHAPEER --status=live

# 查一轮选品的候选品牌（自动从品牌/市场行里拿）
node selection-engine/audit/trademark-check.mjs --run=out/blueocean/<这一轮>
```

结果写到 `out/trademark-evidence/<ASIN 或品牌>.json`，包含命中编号、状态、分类、权利人、风险档。

## 选品里默认会跑

blueocean 在候选出来后：

- **列表品牌**（竞品的品牌）只在报告里写一句"这是竞品品牌，私标用你自己的品牌，不要复用品牌/logo"。它是在册还是没注册，**不是产品风险**；
- **真正要查的是卖家的自有品牌名**：`--seller-brand="你的品牌"`（可逗号分隔多个），报告里逐个列出同名/近似/未检出；
- 自己的品牌名有同名在册 → 换名或问律师；有近似 → 人工核；未检出 → 写"不是 clearance"；
- 查询失败（WAF/网络）→ 写"公开库没查成"，不编结论。

关掉：`--trademark-check=0`。

## 实测（三个候选）

| 候选 | 列表品牌 | USPTO 在册 |
| --- | --- | --- |
| B0H3DMHYVH 珠宝托盘 | KATISYIO | 同名 1 条，IC 020，REGISTERED |
| B0FQ5WJF5Q 珠宝展示架 | Liliaafar | 同名 2 条，IC 026、IC 014 |
| B0FHKM56HM 皮革工具套装 | UHAPEER | 未检出同名在册商标 |

含义：KATISYIO、Liliaafar 是竞品自己在用的注册商标——做私标本来就用自己的品牌，这不是产品风险；UHAPEER 没检出同名。真正该查的是你准备用的自有品牌名（上面只是竞品品牌信息）。

## 边界

- 只做初筛，不是商标 clearance，不是法律意见；
- 分类是按标题猜的参考类，不是律师定类；
- 只看 live，未涵盖普通法权利、图形近似、各州注册；
- 卖家自己的新品牌名要单独查，这一层只查候选的列表品牌。
- 离线测试覆盖：请求体、响应解析、风险评估、WAF/网络失败处理。
