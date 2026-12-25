# 运营循环契约（2026-11-30）

选品从"跑一次出一份报告"改成"按周循环的运营清单"。这份文件定死各段之间的字段与职责，改之前先改这里。

## 为什么要改

真实卖家的日常不是"选一个品"，是维持一个组合：每周上新几个、给跑出来的品加注、把不行的砍掉、盯着现金压在哪儿。原报告只有候选表，回答不了这三个问题。

## 分工

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 台账 | `programs/select/selected-ledger.mjs` | 追加写每次结论，按 id 取最新状态；老记录没有 stage 的按候选读 |
| 循环规则 | `programs/select/lifecycle.mjs` | 纯函数：算信号、判分层、推动作、算有效期。阈值一律从 `knowledge/lifecycle-rules.mjs` 注入，模块内不写死数字 |
| 规则数据 | `knowledge/lifecycle-rules.mjs` | 带出处的分层/清退/加注/保质期规则；每条必须有 source 与 confidence |
| 资金 | `economics/capital-cycle.mjs` | 首单资金占用、回本周期、现金周期 |
| 流程 | `programs/select/flow.mjs` | 把上面四样接到候选与报告上；`--portfolio` 只读台账与当前数据，不重新选品 |
| 报告 | `programs/select/report.mjs` | 只渲染，不算数；缺字段写"待核" |

## 数据契约

### 候选行（report.picklist 的元素）新增字段

```js
{
  stage: 'candidate' | 'trial' | 'scale' | 'watch' | 'exit',
  layer: 'test' | 'secondary' | 'core',
  action: {kind: 'new' | 'scale' | 'hold' | 'cut' | 'watch', reason: string},
  exitRules: [{id, label, threshold, windowDays, source}],
  capital: {cashRequiredUsd, paybackMonths, cashCycleDays, basis, warnings, ok},
  validUntil: 'YYYY-MM-DD',
  seenBefore: {firstDay, times}   // 已有
}
```

### report.summary.ops

```js
{newCount, scaleCount, cutCount, watchCount, validUntil}
```

### report.portfolio（`--portfolio` 时才有）

```js
[{
  id, title, stage, layer,
  action: {kind, reason},
  exitRules,
  nextReview: 'YYYY-MM-DD',
  validUntil: 'YYYY-MM-DD',
  cashRequiredUsd
}]
```

## 信号口径

`lifecycle.mjs` 只认这七个信号，别的指标要映射到最接近的一个，并在规则 note 里写清楚：

| 信号 | 含义 | 来源 |
| --- | --- | --- |
| `daysWithoutSale` | 多久没出单 | 台账首日 + 当前销量 |
| `returnRatePct` | 退货率（%） | 类目基准或商品详情 |
| `adSharePct` | 广告费占售价（%） | 算账结果 |
| `inventoryTurnDays` | 库存周转天数 | 备货计划 |
| `star` | 评分 | 商品行 |
| `salesDropPct` | 销量跌幅（%） | 日销快照走势 |
| `complianceFlag` | 侵权/类目审核不通过 | 复检结果 |

数据缺失时：**不清退**，降级为观察，并在报告写"缺数据，未判"。宁可漏砍，不可误砍。

## 三条纪律

1. 台账追加写，不覆盖；状态变化靠新行表达，读的时候按 id 取最新。
2. 报告不算数：所有数字来自 lifecycle / capital-cycle / 算账结果，报告只排版。
3. 结论有保质期：报告头写 `validUntil`，过期必须重跑；不同品的有效期取各自最早的。
