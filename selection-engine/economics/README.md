# economics/ — 单件经济模型（利润侧）与备货

回答五个问题：**这个品卖一件到底赚多少 / 打广告的盈亏平衡 ACOS 是多少 / 头程和关税占多少 / 首批备多少、什么时候补、什么时候停 / 这一批要压多少钱、几个月回本。**

平台无关：本目录只吃 `platforms/core/schema.mjs` 归一化后的记录，不解析原始 MCP 响应（唯一例外是 `supply-join.mjs`，它负责把 1688 报价接进来）。

谁在用：选品程序的深挖段（`programs/select/flow.mjs`）和单品深挖（`programs/dive/flow.mjs`）。仓库根跑 `node --test selection-engine/tests/*.test.mjs` 覆盖本目录。

| 文件 | 职责 |
|---|---|
| `unit-economics.mjs` | 纯函数 `computeUnitEconomics(input)`：毛利 / 净利 / 盈亏平衡 ACOS / 盈亏平衡 CPC / 单件广告预算 / 目标利润日销量 / 回本周期；缺数据 → `null` + `missing`，不抛错。支持扁平输入，也支持 `{market, keyword, product, ...}` 简写（内部走 `inputs.buildOfferInputs`） |
| `inputs.mjs` | 归一化记录 → 带 `source` 的模型输入（退货率 / 售价 / CPC / 购买转化率 / 头程 / 平台费 / 关税 / 采购）；只吃 `marketRecord` / `productRecord` |
| `formulas.mjs` | 共用公式：购买转化率 `sales/clicks`、`ACOS = CPC/(CVR×售价)` |
| `platform-fees.mjs` | 平台费率适配（amazon / walmart / shopee / temu / tiktok）：把官方费率表或 config 假设翻成模型输入；没接的返回 `null` + `missing`。亚马逊有包装尺寸时走官方规则 `amazon-fulfillment-2026.mjs`，没尺寸就退回 `official-rule-partial`（按大号标准档估，标明是近似） |
| `platform-fee-schedules.mjs` | 已核实的平台费率表：Walmart 佣金类目表 + WFS 重量档、TikTok US 佣金 6%/5%/Pre-owned 3% 阶梯 + FBT 官方费率卡（2026-11-10，$4.28 起）、Shopee SG 佣金 14.17%/10.90% + 交易费 3.27%、Shopee 中国跨境 MY/TH/VN/PH/BR/TW（公开镜像；TW 2026-12-11 起切 15.8%）。**每条带 `source`（official / mirror / config）与核实日期**；Shopee ID、Temu 全托管 / 半托管佣金明确返回 `unknown`，不许拿别的站点硬套 |
| `amazon-fee-schedule.mjs` | 亚马逊美国站佣金（referral）类目表 |
| `amazon-fulfillment-2026.mjs` | 美国站 FBA 官方规则：尺寸分段 → 实重与体积重取大（÷139，最矮 2 英寸）→ 2026 价目表（非旺季 / 旺季 2026-10-15–2027-01-14）→ 2026-04-17 起 3.5% 附加费。缺尺寸或价目未录 → `null` + `missing`。**FBA 费只有这一处算法**（2026-11-26 之前有三处互相打架的表，已删） |
| `chargeable-weight.mjs` | 头程计费重：实重与体积重（÷6000）取大，标 `bulkyLight`。只管"多重"，不管"多少钱" |
| `freight-rates.mjs` | **头程唯一价目表**：海运快船（15–23 天，无价格）/ 海运普船（25–45 天，¥7.5–20/kg，纺织品 +2，最低 ¥350/票）/ 空派专线（7–15 天，¥28/kg）/ 商业快递（3–7 天，¥55/kg）。单价全部未核实（`verified:false`），区间照实给；货代报价可用 `quoteCnyPerKg` 覆盖 |
| `duty-us.mjs` | 美国进口关税分层：HTS 基础税率 + 301 清单 + 对华 12.5% 相加；`6307.90.98`（布艺收纳篮）= 7% + 7.5% + 12.5% = 27%、`4202.92` = 55.1%；缺税号返回 `null`，不当 0（未计 ≠ 免税）；`suggestHtsFor` 只给候选，归类以报关行为准 |
| `pack-unit.mjs` | 一组几件：`Number of Pieces/Items/Unit Count/Package Quantity` 都认，其次标题猜（要警告）；报价分单件价 / 整包价 |
| `supply-join.mjs` | 把一个商品接进 1688：主图 → 以图搜货 → 逐个取阶梯报价 → `estimateLandedCost`（到岸成本）→ 单件经济。亚马逊的主图与重量从 `product_content` / `product_detail` 取；别的平台由选品适配器给主图，重量拿不到就缺着（到岸成本算不出）。非美元站点不出毛利（到岸成本只算到美元） |
| `sales-caliber.mjs` | 月销口径：本月至今 vs 完整月 vs 近 3 个完整月均值；走势对比前 3 个完整月、点火月份、波动率 |
| `restock-plan.mjs` | 备货与资金计划（公式来自公司推文《今年旺季，你的货备对了吗？》）：数量下限 = 日均 × 备货周期 + 安全库存；数量上限 = 预算 ÷ 单件到岸成本；三条预警线（可售 <14 天断货预警、<7 天紧急、消化低于预测 20% 滞销）；三情景 ×0.5 / 1 / 1.5（乘数是我们设的，不是预测）。每个默认值带来源 |
| `capital-cycle.mjs` | 现金侧：`capitalCycle(input)` → 首单资金占用（到岸成本 × 首批件数 + 广告测试预算）、回本周期（占用 ÷ 月净利）、现金周期（生产 + 头程 + 仓内 + 回款）。缺项分两层：`missing`（让主结果算不出）与 `unaccounted`（按"未计"处理，不按 0 补）。另导出 `settlementDaysFromPolicy` / `transitDaysFromChannel` 两个适配器，口径复用知识库与 `restock-plan` 的物流天数，不另立一套 |
| `cost-stack.mjs` | 单品档案：成本行逐条带 `source` → 判定（成本行齐全且毛利 >0、履约占售价 ≤30%、关税已按税号计、月销口径可当完整月、同款已盘、专利无未过期命中）→ `renderDossierMarkdown`。**成本行不全时不把"售价 − 已知成本"说成毛利** |
| `config.mjs` | 仅剩 5 条假设（汇率、退货处理、可再售率、目标 ACOS、采购国），版本号 `CONFIG_VERSION`；费率与头程单价已各自归位到上面对应的表 |

## 计算口径（写死在代码与输出里，避免各说各话）

```text
净收入 netRevenue      = 售价 × (1 − 退货率/100)
佣金 referralFee       = 净收入 × 佣金率/100
额外变动费 extraFee    = 净收入 × extraVariablePct/100        （达人佣金 / 交易手续费等）
履约费 fulfillmentFee  = 单件履约费（FBA 官方规则 / WFS 分段表 / FBT 费率卡）
关税 dutyCost          = 进口关税/件（按税号分层相加；未传税号则输出 null 并警告）
退货成本 returnCost    = 退货率 × [售价×处理比例 + (1−可再售率)×(采购成本+头程)]
毛利额 grossProfit     = 净收入 − 采购 − 头程 − 关税 − 佣金 − 额外费 − 履约费 − 退货成本
广告费 adCostPerUnit   = 售价 × 目标ACOS/100
净利额 netProfit       = 毛利额 − 广告费
毛利率 / 净利率         = 毛利额/净收入 × 100 / 净利额/净收入 × 100（收入口径）
盈亏平衡ACOS           = 毛利额 / 售价 × 100     ← 代入它作目标 ACOS，净利 = 0（自洽性测试）
盈亏平衡CPC            = 毛利额 × 购买转化率/100 ← 单件可承受广告费 × 点击→成交率
隐含ACOS               = CPC / (购买转化率/100 × 售价) × 100
```

- **ACOS 分母是售价**（与平台 ACOS 报告、`platforms/amazon/keyword.mjs` 的 `deriveAcos` 同口径）；
  **利润率分母是退货后净收入**（会计收入口径）。输出里 `acosBasis/marginBasis` 明确写了这一点，两者不可直接混比。
- 毛利是**广告前**；净利是**广告后**。返回值里 `source`：输入 `mcp`/`official`/`config`/`derived`，输出恒为 `derived`。
- 广告可投性（`analyzers/supply-batch.mjs`）：**毛利率与隐含 ACOS 必须同分母**——用"毛利 ÷ 售价"（盈亏平衡 ACOS）去比隐含 ACOS，不拿"毛利 ÷ 净收入"硬比。差值 ≥0 有空间；0 到 −5 个点勉强；≤ −5 个点打不正。

## 实测坑（都在测试里钉住了）

1. `conversion_rate: 0.0` 是"没采到"（月销 50 万的类目也返回 0），`schema.rate()` 已转 `null`；本模型不用它。
2. `click_conversion_rate_90d = 0.38` **不是购买转化率**。`storage organizer` 的真实购买转化率是
   `sales_volume_90d / click_90d = 591 / 16607 = 3.559%`。误用 0.38% 算 ACOS 会得到 **243%**（结论变成"广告永远打不起"），正确值 **25.98%**。
   `inputs.mjs` 只认 `keywords.purchaseCvr`（适配器推导）或 `search_conversion_rate_90d`。
3. `Number(null) === 0`：关税基础税率没取到时曾被当成 0%（"免税"）。所有"缺就是缺"的数先判空再转数。
4. Sorftime 的 `fba_fee` 不一定按体积重算（洗衣篮实测 5.61，按官方规则应为 6.13–6.51）：算账用官方规则自己算，接口值只作参考。
5. 泡货头程按计费重（÷6000），只按实重算会低报。

## 用法

一般不用直接调——跑程序就行：

```bash
node selection-engine/programs/dive.mjs --id=<ASIN> --node=<细分类目> --keyword=<主词> --hts=<税号> --budget=<库存资金预算>
```

要在代码里算：

```js
import {buildOfferInputs} from './inputs.mjs';
import {computeUnitEconomics} from './unit-economics.mjs';

const built = buildOfferInputs({market, keyword, product, weightKg: 1.8, duty: {hts: '6307.90.98', origin: 'CN'}});
const econ = computeUnitEconomics(built.offer);
```

`computeUnitEconomics` 返回 `{ok, inputs, outputs, values, missing, coreMissing, warnings, assumptions, measured, provenance, configVersion}`：
`values` 是扁平数字表，`outputs` 每个数字带 `source/formula/unit/missing`，`assumptions` 列出所有 config 输入，`measured` 列出所有 mcp 输入。

> 币种：核心函数**不猜汇率**——采购币种与售价币种不同时必须显式传 `fxRate`（1 采购币种 = fxRate 售价币种），否则净利保持 `null` 并进 `missing`。`buildOfferInputs` 对 CNY↔USD 会用 `config.fx` 自动补并标成 `config`（待核）。

## 边界

- 缺任何必需输入 → 对应输出 `null` + `missing`，**绝不填 0**；模型对 `{}`、`null`、脏字符串都不抛错。
- 关税只有传 `duty: {hts, origin}` 或 `duty: {value}` 才扣；不传时 `dutyCost` 为 `null`、毛利是**税前**并带警告。不含仓储费、优惠券 / 秒杀、测评拍摄等，所以净利是**广告后经营利润**，不是到手现金。
- 头程单价、汇率、退货处理比例仍是 `config`（未核实）；非亚马逊平台的履约费多数拿不到。**在拿到官方费率 / 货代报价前，只用于排序与量级判断，不用于对外报价。**
- 备货的数量下限 / 上限、三条预警线是公司推文口径；安全天数（10 天）、三情景乘数、90 天窗口是我们设的参数，都能用命令行覆盖。
