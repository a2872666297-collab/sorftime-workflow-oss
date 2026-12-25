# ask.json：卖家原话 → 结构化请求

**分工**：理解归大模型，校验归程序。

大模型读卖家的话，写出这份 JSON；程序只做两件事——**确认字段是真的**（环节存在吗？参数存在吗？），**算预算和缺口**。程序不猜意图。

为什么不用关键词表：措辞是长尾的（"测品""试个款""探探水"），枚举不完；但"有哪些环节、各要什么参数"是有限集，所以目录能用、词表不能用。

## 用法

```bash
# 1. 让大模型写出 ask.json（字段见下）
# 2. 交给程序校验并出计划（不花积分）
node selection-engine/programs/route.mjs --ask=path/to/ask.json

# 3. 确认无疑再加 --run 执行
node selection-engine/programs/route.mjs --ask=path/to/ask.json --run
```

程序会校验；不合法就列错并**拒绝执行**（不会"猜一个差不多的"跑掉）。

## 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `version` | 否 | 只认 `1` |
| `utterance` | 建议 | 卖家原话，原样抄，别改写——审计时要用 |
| `platform` | 否 | `amazon`（默认）/ `walmart` / `shopee` / `temu` / `tiktok`；写了 `platforms` 时必须是其中之一 |
| `platforms` | 否 | **多平台联合选品**：选品环节按这几个平台在同一条链里各跑一遍，跑完合一张对照。至少两个；只跑一个平台用 `platform` |
| `site` | 否 | 站点代码，如 `US`；不填按平台默认 |
| `intent` | 否 | 自取的名字，方便报告标题用，不影响执行 |
| `stages` | **是** | 一条链：按顺序写要跑什么。可以混着写**环节**（`[1, 12]` 或 key `["selection"]`）、**老编号的选品打法**（如 `80`）、**数据面**（趋势 `41`、单品深挖 `79`、日报 `48`…）。编号见 `run.mjs --menu` / `--list` |
| `preset` | 否 | 选品环节的打法，如 `selection-white-label`；见 `run.mjs --list`。`stages` 里已经用编号带了打法（如 `80`）就不要再另写，留一个 |
| `params` | 否 | 传给环节的参数，键必须在参数表里（见下）；链里有几个环节，就认这几个环节参数的并集 |
| `wants.count` | 否 | **要几个**。程序跑完对着这个数报缺口，不够就说不够（多平台联合时每个平台各算） |
| `wants.budget` | 否 | 首批资金上限（美元），会影响画像与判定档 |
| `targets` | 否 | 目标物：`[{"kind":"asin","id":"B0…"}]`，kind 只认 `asin/product/shop/category` |
| `assumptions` | 否 | 你替卖家补的默认值，写清楚，报告会照抄 |
| `confidence` | 否 | 0–1。**低于 0.5 时程序会要求先确认**，别硬跑 |
| `unsupported` | 否 | 系统没这个能力时填：`{what, why}`。与 `stages` 互斥 |
| `ambiguous` | 否 | 一句话两种理解时填：`{options:[{label, stages}]}`，至少两项。与 `stages` 互斥 |

顶层多一个不认识的字段 = 报错。宁可拒，不许悄悄忽略。

**一条链怎么串**（2026-12-08 起）：

- 主工作流在前、辅助分析在后，按你写的顺序跑。例：`[1, 41]` = 先选品，再对选品出的类目看走势。
- 前面一步的产出会自动喂给后面要它的步骤：选品只出一个类目时，后面的趋势 / 类目体检自动拿它当词；深挖要的商品编号从 `targets` 或 `params.id` 来。
- 商品编号只交给"拿一个品来查"的步骤（诊断 / 深挖 / 剧本），不交给后面的选品；而且选品交下去的只认**线索**（可做 / 擦线）——待核的品是"没过初筛"，不拿它的编号去查（2026-12-08 链上真跑：亚马逊的编号被挂到了沃尔玛选品的命令上）。
- 开了 `deep` 时流程会给算账预留调用额度：扫描那一段用到（上限 − 预留）就停，预算紧时系统挑的方向词也少翻几个。上限小到装不下"扫描 + 算账"的不预留（先保证把品扫出来，账没算成会在报告里照实写）。日常入口 `daily.mjs --platform=… --deep=N` 会自动把上限按每个品加 8 次。
- 辅助分析缺参数不报"执行失败"，照实写"缺词，先跳过"，链照常往下跑。
- 跑完由程序出一份**合并结论**（`out/route/<日期>/summary-*.md`）：对得上的摆一起、对不上的单列、风险分组；选出来的品只叫"线索"，先后不是推荐强度。

## 三种"听不懂"，三种处理

| 情况 | 怎么处理 | 落成什么 |
|---|---|---|
| **你没说清楚**（"在吗""帮我看看"） | 按默认套餐轻扫一轮，同时问 1–2 句 | 正常 `stages` + `confidence` 偏低 |
| **系统没这个能力**（"帮我把供应商谈下来"） | **直说做不到**，不许硬套一个像的环节 | `unsupported: {what, why}` → 程序停住，零步骤 |
| **一句话两种理解**（"这个我做不了"） | 把两种理解摆出来让卖家选 | `ambiguous: {options}` → 程序停住，列出选项 |

后两种如果硬填 `stages`，校验会直接拒——因为那等于"猜一个差不多的去跑"，正是 2026-12-02 翻车的性质。

## 参数表

只认程序真实支持的参数，写错参数名会报错并列出该环节允许的键。参数表和各程序的真实读取是双向核对过的（有测试盯着：程序读了没登记、登记了没人读，都会红）。常用的：

- 选品：`term`（产品词。**给了它、没给方向词，选品就只按这个词找**——2026-12-08 起，以前只有个别打法认，其余打法拿着它照样盲扫；预设自带方向词或指定了词来源的除外）、`mode`（打法：`铺货` / `精铺` / `精品` / `品牌化`。**亚马逊三站写了它，环节 1 会改走蓝海主线的对应变体**；不写或点名的平台不是亚马逊，仍按画像推 select 预设）、`capital-cap`（首单上限）、`markets`（扫几个细分类目）、`deep`（深挖几个：开了才给前几个品算账）、`want`（要几个）、`max`（调用上限）；筛选用 `price-floor` / `price-ceiling`（价格带）、`review-max`（评论上限）、`sales-floor` / `sales-ceiling`（月销带）；流程用 `max-per-category`（同一类目留几个）、`from-history`（回锅几个老类目）、`fresh-first`（优先新品）、`basket` + `basket-budget`（多品小批量组合）。**蓝海专有参数在选品环节也放行**（2026-12-11 修）：`ad-audit` / `return-rate-max` / `amazon-owned-max` / `top3-brand-max` / `new-product-min` / `product-trend-min` / `patent-country` / `buyer-voice` / `same-goods-image` / `margin-pct`；只有点名打法、平台又是亚马逊三站时才真正走蓝海，其余情况由 route 按预设过滤。
- 算账用到的人工假设（都只贴提醒、写进每条品的说明里，自定线）：`return-rate`（退货率，卖家按自己类目经验给，优先级最高）；平台不回退货率时默认按类目的行业基准共识带上沿估，`no-return-benchmark` 关掉（关了毛利就算不出）；`assume-weight-kg`（平台不回重量时，每条链接的发货重量）；`assume-fulfillment-usd`（平台没有核实过的履约费率时，每单履约费）；`assume-ad-share`（平台不给点击价 / 转化率时，每单广告费占售价的比例——不给就是"广告余量判不了"，只提醒不拦路）
- Temu 供货价账（2026-12-09，只对 Temu 的选品有效，带在别的平台上会被拒）：`temu-mode`（full 全托管，默认 / semi 半托管）、`temu-supply-price`（供货价，元/件）、`temu-commission-pct`（后台扣点率 / 半托管类目佣金，%）、`temu-shipping-fee`（扣点基数里扣的平台运费，美元/件）、`temu-domestic-freight`（国内段到集运仓的运费单价，元/kg，重量用 `assume-weight-kg`）。平台没有公开的统一费率表，一个数都不写死；缺哪个报告里写"算不出、缺什么"。
- 诊断类环节：`id`（ASIN）、`keyword`（主词）
- 单品深挖（数据面）：`on-hand` / `in-transit`（库存）、`budget`、`sales-history`（亚马逊官方销量序列）、`discount-pct`（打算让利几个点，按券后价重算）、`launch-in`（离上架几天，倒推运输方式）、`stock-age-days` / `sell-through`（库龄 / 售罄率，给了才出清货归因）、`image-similar`（亚马逊：按本品主图图搜相似品，约 5 分钟、提交一步约 5 积分）、`buyer-questions`（亚马逊：买家在平台助手上问这个品什么）、`brand-profile`（亚马逊：本品品牌名下铺了多少品、谁在卖、卖多少）、`ai-report`（亚马逊：平台给这个品写的 AI 解读，提交一步计费、要等十几分钟；全文另存）、`refresh`（亚马逊：本品详情太久没更新就让平台现在重采，要等）
- 日报（数据面）：`platform`、`categories`、`keywords`、`fields`、`site`
- 全部参数：`run.mjs --list`

参数值不能是 `<占位符>` 形式的模板。

## 三个例子

### 0. 做不到 / 两种理解

```json
{"version": 1, "utterance": "帮我把那个供应商的价格谈下来",
 "unsupported": {"what": "去跟 1688 供应商谈价、压价、谈账期",
                 "why": "目录里只有货源判断，没有代替卖家去谈的环节"}}
```

```json
{"version": 1, "utterance": "这个我做不了",
 "ambiguous": {"options": [
   {"label": "判这个品能不能做", "stages": [2, 12]},
   {"label": "你已经放弃了，只是说说", "stages": []}]}}
```

### 1. 新手要十个测品

```json
{
  "version": 1,
  "utterance": "我是亚马逊新手卖家，还没开始卖货，帮我选十个测品",
  "platform": "amazon",
  "site": "US",
  "intent": "select",
  "stages": [1],
  "preset": "selection-white-label",
  "params": {"capital-cap": 500},
  "wants": {"count": 10},
  "assumptions": ["新手白牌铺货，首批 ≤$500"],
  "confidence": 0.9
}
```

### 2. 给链接问能不能做

```json
{
  "version": 1,
  "utterance": "这个能不能做 https://www.amazon.com/dp/B0GMFM5TYL",
  "platform": "amazon",
  "intent": "can-i-sell",
  "stages": [2, 12],
  "targets": [{"kind": "asin", "id": "B0GMFM5TYL"}],
  "params": {"keyword": "utensil holder"},
  "confidence": 0.85
}
```

### 3. 复合问题

```json
{
  "version": 1,
  "utterance": "我的 listing 为什么没单，广告 ACOS 也高",
  "platform": "amazon",
  "stages": [2, 3, 5, 6, 4],
  "targets": [{"kind": "asin", "id": "B0GMFM5TYL"}],
  "assumptions": ["先修基础再看投放，所以广告排在最后"],
  "confidence": 0.8
}
```

### 4. 主工作流 + 辅助分析（一条链）

```json
{
  "version": 1,
  "utterance": "亚马逊美国站，收纳这一类现在进场还有没有机会？顺便看看类目走势",
  "platform": "amazon",
  "site": "US",
  "stages": [80, 41],
  "wants": {"count": 8},
  "assumptions": ["类目走势用的词：选品只出一个类目时自动拿它，出了多个就先跳过并说明"],
  "confidence": 0.85
}
```

`80` 是隐赚指数蓝海选品（老编号带进来的打法），`41` 是趋势拐点分析。跑完除了各自的报告，还会多一份合并结论。

### 5. 多平台联合选品

```json
{
  "version": 1,
  "utterance": "同一个品，亚马逊和 TikTok 哪个平台先做？各给我几个看看",
  "platforms": ["amazon", "tiktok"],
  "platform": "amazon",
  "stages": [1],
  "wants": {"count": 5},
  "assumptions": ["两个平台各跑一遍、各出各的清单；两边的数只并排摆，不横比"],
  "confidence": 0.8
}
```

亚马逊用 `preset` 或编号带的打法，其余平台用各自的默认打法；两边各出各的清单，合并结论里只并排摆一张对照。

## 为什么要有这一步

2026-12-02 的翻车：卖家说"帮我选十个测品"，关键词路由器把"卖家"当成品牌意图，跑成了品牌布局；因为计划看起来完整，没人发现听错了。

把理解交给大模型、把校验交给程序之后：
- 措辞怎么变都能懂（不再依赖词表）
- 大模型编错环节/参数会被程序当场拒掉（不会跑偏）
- 每次跑都有 `ask.json` 落盘，事后能查"当时到底理解成了什么"

## 关键词兜底还在，但降级了

没有大模型时（纯命令行），可以这样用：

```bash
node selection-engine/programs/route.mjs "帮我选品"
```

输出顶部会固定标注「低置信度：关键词猜的」，并且不执行。**有模型时不要走这条路。**

说"亚马逊和 TikTok 一起 / 对比 / 各跑一遍"这类话时，关键词兜底也会把选品排成同一条链里的多平台联合；其余情况照旧。
