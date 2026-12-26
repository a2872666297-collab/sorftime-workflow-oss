// run-cli.mjs — 蓝海主程序的命令行参数读取与用法文案（从 blueocean.mjs 拆出，行为不变）

import {DEFAULT_DIRECTION_EXPLORE_COUNT} from './direction-diversity.mjs';
import {arg, numArg} from './run-args.mjs';

export const HELP_TEXT = `蓝海选品（隐赚指数主线）：方向词 → 隐赚榜 → 类目闸 → 只从榜里挑货 → 品闸 → 排序

用法：node selection-engine/programs/run.mjs blueocean [--参数]
      node selection-engine/programs/blueocean.mjs [--参数]

站点：--site=US|GB|DE（默认 US；隐赚榜只有这三站）
打法：--mode=铺货|精铺|精品|品牌化（不加 = 今天的蓝海线，一个数都不变；单条参数仍可压过档位）
数量：--seeds=60 抽几个方向词（不传：按预算的 15% ÷ 每词约 index-max-pages × 隐赚榜单价 2 积分估算；默认 3 页 = 6 积分，--mode 时默认 10 页 = 20 积分；夹在 20–120，--credit-budget=0 不设限时取 120）｜--markets=100 验几个类目（不传：默认 100，实际按预算 40% 截断）｜--want=20 最终要几个合格候选｜--max=4000 调用上限
池子：--candidate-pool=20 候选池（专利检查前的线索数）｜--patent-batch=5 每批验几个｜--per-market-deep=8 每类目深检查上限
探索：--explore-ratio=0.15 从低排名抽样框抽查的比例（0=关）｜--explore-max=2 最多抽几个，完整核查同一标准
积分：--credit-budget=15000 本轮自定积分硬预算（显式传时由守卫逐次硬停、绝不超支；不传时按“前段已花 + 新候选核完专款”自动配足后段预算，默认下限 15000）。开跑前（无进展闸与 startRun 之后）免费查一次账户余额，未显式给 --credit-budget 时预算封顶到「余额 − 留 500」，封顶后从第一笔调用起受硬预算管；未显式 --seeds 时方向词数按封顶后的预算现算（--max 不随预算联动，默认值 4000 不变，显式 --max 为准）；余额不高于 500 直接不跑｜--legacy-single-shot 近似兼容老跑法（非逐位回滚；紧急回滚用 git）
闭环规矩（2026-12-24 用户定调）：候选池全部核完才报“已完成”，因预算未核完如实写 incomplete 并给 --resume-run 照抄命令；上轮预算中断未核完时下次默认自动 --resume-run 断点接续（跳过前段扫描与入口深查、已核完 passed 候选直接复用、未核完候选按既有安全规矩重走其候选核查链；--fresh-run 强制全新开扫）；上轮已通过好苗子过现行硬门后默认跨轮继承（--no-inherit-picks 关）；画像建议方向走形态去重与防抛货混流（--direction-explore-count 均匀探索名额，默认 ${DEFAULT_DIRECTION_EXPLORE_COUNT}，手写 --directions 原样不动）
抽样：--seed=<串> 同种子可复现｜--directions="词1,词2" 直接给词
翻榜：--index-max-pages=3 每个词最多翻几页（某页新货 < 3 条就停）｜隐赚榜服务端筛选默认跟随本轮生效的品级线（price_min/max、month_sales_volume_min/max）；--index-price-min/--index-price-max 可单独覆盖（0=这一项不传）
类目闸：--trend-min=0 同比下限%｜--top3-max=50 前三份额上限%｜--headroom-min=10 进入余量下限%｜--no-season-gate｜--contrarian-quota=5 逆势类目小配额（只放仅类目同比一项没过的类目，按便宜达标行数排；0=关）｜--struct-prefilter-min=1 类目结构预筛（榜上能过「变体不超限且上架不超龄」的行数少于这个数的类目不送付费验证，省类目验证积分；0=关）
        死水硬门：--dead-water-reviews=2500 平均评论线 + --dead-water-new-share=0 近 3 个月新品占比线（严格 0%，两项同时成立才淘汰类目；缺数据不判；只美国站淘汰，GB/DE 只提示）
品闸：--review-max=1000｜--sales-min=100（默认画像下限）--sales-max（默认画像不设上限，>3000 只打标并自动做竞争结构参考；显式给 --sales-max 或用 --mode 档位时按档位上限）｜--price-min=25 --price-max=60（当地货币）｜--age-max-months=24（默认硬门：上架超过 24 个月直接淘汰、不改软；显式给数字或 --mode 才改线）
阶段3/4参考（2026-12-23 接入，都是参考信号不进硬门、不删候选）：--no-competition-structure 关阶段3类目竞争结构（默认开，按类目去重最多取 --competition-max-cats=8 个 Top100，10 积分/类目，>3000 所在类目优先并自动回应；本地模型排序与兜底程序参考分都参考）｜--no-voice-pack 关入围口碑补充（默认对最终前 --voice-top=3 名查差评页 25 积分+客户之声 1 积分）｜--voice-features 加查卖点分布（5 积分/词，默认不自动查）｜--voice-qa 加查买家问答（默认不自动建任务；开了也会复用已有任务不重复建）｜--voice-qa-polls=10
      --no-new-face-gate 关掉新面孔硬门（默认开，只美国站）：类目近 3 个月新品占比低于 --new-product-min 时，候选自己必须上架 ≤ --new-face-months=12 个月，否则淘汰；缺上架月数转待核
出钱前的闸：--patent-legal-lookups=all 自动核全部相关命中的专利法律状态，不再默认只核 3 件（到预算线才停；0=只初筛；显式数字可限件）。强相关在权发明自动第二遍读权利要求：无对应特征是通过结论、明确有对应特征才淘汰；只有复核无结论才写缺口；AI 判无关的不花钱抽查并给带“可能漏检”定语的结论｜--no-same-goods-gate 关掉同款焊死闸
成本：--fee-share-max=35 履约费占售价上限%｜--ad-share-max=35 入口主词广告占比上限%（只美国站算；入口超线只打标签，交给经济预检/完整广告账硬判）
专利：--patent-dense-max=50 命中多少条沉底（不砍）｜--no-patent 不查｜--patent-image-gate=100 外观图搜开关（>0 就查；每批几个由 --patent-batch 控制）
          --patent-image-lookups=3 每个外观候选核几件法律状态（默认 3：每件约 150 积分、3 件约 450，比默认 5 时省约 300/候选；未核的命中按缺口如实写；0 = 只搜不核状态）
          --ip-depth=standard IP 调查深度（quick 2 件/standard 2 件=与接线前一样/deep 10 件+标题短语+申请人扩展+翻页+全部独立权利要求+最多 6 张外观附图+状态矛盾复核/max 全部+全套附图）。扩展检索 60 积分/次，仍受 --credit-budget 管
          --auto-patent-deep=auto 自动按需专利深审（默认开，不用卖家挑）：对过了初筛但还有未闭合在权专利疑点的品自动读全部独立权利要求做本地模型对照并给四选一结论（放弃/改款后再审/暂缓待补证/可推进）；off 关闭。PDF 解析与本地对照 0 积分，缺 PDF 需补专利详情时约 150 积分/件且先过预算检查
          --auto-patent-deep-max=8 每轮最多自动新做权利要求深审的候选数（自定线，0 = 不自动新查）
广告账：--ad-audit=100 给候选查全广告账（默认 100；0 = 关闭完整广告账，缺口写进 A/B/C/D 等级继续、不转人工；每个约 15–20 次调用，只有美国站有转化率）
          --ad-audit-cli 顺手拉一条 CLI 实时搜索页（只有 CLI 有；慢，默认关）
类目信号：--return-rate-max=10 退货率上限%｜--amazon-owned-max=35 自营占比上限%｜--top3-brand-max=65 前三品牌上限%
          --new-product-min=5 近 3 个月新品占比下限%（这是新面孔硬门的触发线：低于它才要求候选自己上新；其余几条只贴标签、沉底）
单品信号：--product-trend-min=0 单品走势下限%（低于它沉底）｜--patent-country=US,EP 专利受理局（默认跟站点）
卖家约束：--capital-cap=3000 商业预算（美元，和 --budget-cny 二选一）｜--margin-pct=30 目标毛利%（没单独给 --min-margin 时就是本轮毛利率硬门）
贵检查：--buyer-voice=N 前 N 个查买家原声（每个 1 次调用）｜--same-goods-image=N 前 N 个按图找同款（每个约 5 分钟）
算账闭环：--account=100 给当前候选跑拿货价/关税/头程/毛利/货源（0 = 不算）｜--min-margin=20 毛利率下限%（自定线）
画像：--budget-cny=5000 商业预算（人民币，和 --capital-cap 二选一）｜--ad-budget-cny=2000 测试广告预算（已包含在商业预算内）｜--supply-chain=1 有供应链｜--design=1 能改款｜--content=1 能拍图｜--certification=1 能认证
      --experience=none|some|pro｜--risk=conservative|normal|aggressive｜--max-weight-kg=1｜--moq-max=200
      --max-variations=6 最多变体数（默认 6；多子体候选先列子体、逐个查子体月销趋势（单候选最多 8 个，10 积分/次），取子体最高月销判资格和算账；说“最多 N 个变体”或 off 才改）
      --test-units=100 首批件数｜--test-days=21 测试天数
      --profile-text="个人卖家，10万元资金，没有供应链…" 卖家自述（自动解析成画像）｜--profile-json=profile.json 直接给画像文件
      默认不做：带电/电池、成人用品、药品、农药、大件；自述明确说“可以做XX”才逐项解锁
视觉复核：--vision-review=auto|local|api|harness|off（auto=本地 qwen4 可用先用，其次 VISION_*，再否则 harness 的 AI 桥接；local/qwen4=本地 qwen4；api=VISION_*；harness/bridge=读 out/vision-bridge）；见 docs/视觉复核接入.md
其他：--no-seller-sense 跳过常识闸｜--dive=N 跑完给前 N 个算账
      --resume-run=<上一轮输出目录> 接续上一轮落盘候选（跳过发现/类目/入口，旧证据能复用就复用，缺的关补查）
      --new-evidence=<说明> 同一方案上一轮 0 个合格时，写明新证据/新改动才允许同方案重跑

判定线的唯一出处：selection-engine/knowledge/thresholds.mjs（报告头会写规则版本）`;

// 可选数字：没给就是 null（不拿 0 顶，0 在预算/毛利里是另一个意思）
const optNum = (name) => {
  const v = arg(name, null);
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
// 某个开关有没有被显式给过（arg() 分不出"没给"和"给了默认值"，档位要靠这个判先后）
const hasArg = (name) => process.argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const boolArg = (name, dflt = false) => {
  const v = arg(name, null);
  if (v === null) return dflt;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(v).toLowerCase());
};

export {arg, numArg, optNum, hasArg, boolArg};
