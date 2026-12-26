# Sorftime 全自动化工作流

本仓库演示 Sorftime 跨境电商全自动化工作流：用户提出一个卖家问题，从 `docs/工作流总表.md` 的环节目录里选出对应环节（**14 个环节 + 57 个数据面 + 38 个选品预设**，以 `workflows.json` 为准），用程序跑出报告，再做交叉分析与结论。对话过程会截图用于公众号配图，因此工作流的编排逻辑与调用过程要清晰、专业、可展示。

**新用户上手与对外说话口径（2026-12-18 用户定调）**：新用户拿到项目先跑 `node selection-engine/programs/setup.mjs`（0 积分）：检查环境并用大白话说明要配什么、Sorftime 秘钥去哪拿（sorftime.com 登录 → Sorftime Enterprise Solutions 中心 → 激活 MCP 服务）、本地模型/云端 AI/harness 补做怎么选、积分和 token 怎么算；详细说明书见 `docs/新用户先读.md`。对用户说话要：先结论、短句、多用表格，少术语、不堆技术细节；不承诺盈利、不写“保证选出品”，也不说“什么都做不了”——如实说这轮数据下没看到符合条件的、原因和缺什么；花积分前先说清预计用多少、花在哪、可能一个都选不出来（积分照扣），用户同意再跑；跑完说清实际调用/积分、token 口径和报告位置（蓝海/选品跑完自动生成 `report.html`）。

**蓝海选品定义（2026-12-17 用户定调）**：普通中国中小卖家可盈利选品：通过市场数据、竞争分析、供应链可行性、成本核算和风险筛查，发现并筛选出普通中国中小亚马逊卖家能够实际进入、具备竞争机会并有望持续盈利的产品。

**对外表述边界（2026-12-17 用户定调）**：系统定位、产品价值、给普通卖家看的介绍，只讲定义、目标和流程能做什么，不写内部验证说明；内部验证只在内部汇报、审计文档和用户追问时如实给出。对外介绍不得把尚未验证的能力写成已证明，或承诺盈利；实际选品报告里的数据缺口、待核和证据状态照常如实写。

**环节 / 数据面 / 预设收敛为 6 个程序**（隐赚指数选品 `blueocean`（主线，只跑 US/GB/DE）/ 通用选品 `select`（其余站点与平台）/ 环节剧本 `stage` / 单品深挖 `dive` / 市场体检 `market` / 日报看板 `brief`），统一入口 `node selection-engine/programs/run.mjs <环节号或key>`。每条指向哪个程序、带什么参数，以仓库根 `workflows.json` 为准，`selection-engine/programs/catalog.mjs` 逐条校验，测试会拦住"指向不存在参数"的空壳。

**日常跑一轮**：`node selection-engine/programs/daily.mjs --platform=amazon|walmart|shopee|temu|tiktok`
（亚马逊默认 = 40 个线索的初筛：方向词反查类目、`--seeds=30`、`--markets=12`、`--max=240`，预估积分以 `--dry` 现算为准（粗估，实际以余额差为准，不写死数字）；2026-12-09 用户定调，这就是默认初筛标准。侦察默认开 2 个、预估超 1500 积分拒绝。**初筛档不算账**：加 `--deep` 一律拒绝，`--yes` 也不行；算账单独跑 `leads-pipeline --dive=N` 或 `dive`。`--dry` 只看预估，`--help` 只看用法——不认识的参数直接拒绝、什么都不跑，选品登记在册的参数原样带给选品）。日常档只做初筛；算账走专项命令（`dive` 一条一个品，亚马逊以外平台也算得出来：退货率按行业基准估、广告数据没有只提醒、重量 / 履约费可人工给，见 `docs/四个程序.md`）。Temu 另算（2026-12-09）：全托管走**供货价账**——收入是卖家报的供货价、不是零售价，平台扣点 = (零售价 − 平台运费) × 后台扣点率，再扣拿货价、国内段运费；四个数全由卖家给（`--temu-supply-price` / `--temu-commission-pct` / `--temu-shipping-fee` / `--temu-domestic-freight`，另加 `--assume-weight-kg`），**一个都不写死**（平台没有公开的统一费率表，准数只在后台），缺哪个就照实写"算不出、缺什么"，算得出时给毛利和保本拿货价；`--temu-mode=semi` 走半托管（跨境模板 + 卖家按后台填的类目佣金）。行业报道美国站 2026 年新卖家只开半托管，报告里标明是行业报道口径、以后台为准。同一天重跑默认**不盖**上一轮（自动顺延到编号目录，每一轮的结果都留着）；显式 `--out=` 点名的目录才会盖；被盖那一轮出的线索重并时会照上一份清单留着，不许悄悄从清单里消失（见第 8 条 ⑩）。

**每天该做的事一条命令（心跳）**：`node selection-engine/programs/heartbeat.mjs [--collect]`
（默认不花积分：知识库自检 + 看各平台快照新不新 + 记分牌提醒 + 出清单 + 出日报 + 本地数据快照（`out/backup/snapshots/`，`audit/backup.mjs` 校验/恢复，不覆盖原数据）；出清单（2026-12-09）：今天有选品的输出就并清单 → 登记记分牌 → 图落盘，看图盖章和深挖留给人，`--no-leads` 关，今天没有选品的输出就跳过；`--collect` 给需求侧各平台采当天快照，`--backfill` / `--select=<平台,…>` 另开，`--recheck` 顺手复查记分牌；花积分的步骤先报预估上限，合计超请示线又没明确授权就整段不跑；退出码非 0 = 今天有一步没成。给系统定时任务照抄的命令在 `--help` 里，程序不替人建定时任务。记分牌提醒：观察名单登记过、有满 7 天没复查的品，就提醒"该复查了"并给照抄的复查命令和预估；不到时候写哪天能查；没登记过只提一句、不算失败。复查间隔两周是自定线（`pick-scoreboard.mjs` 的 `RECHECK_INTERVAL_DAYS`），不是平台规则。）

**全球消费者偏好（2026-12-15 起有可执行入口）**：卖家问“某产品适合哪些国家/平台”“当地买家在意什么”“日本雨伞做长柄还是折叠”“德国儿童玩具要什么安全合规”等，先看 `docs/全球消费者偏好分析.md`，跑 `node selection-engine/programs/run.mjs global-preference --term=<产品词> --definition=<产品/场景定义> [--sites=...]`；程序会取官方跨站指令 + 逐站类目/头部商品/买家原声证据，再由你按官方指令续写结论。不要只跑 `market category --global-preference` 就把指令模板当分析结果。

## 文档索引

本文件只放每轮都要生效的内容：铁律、判断口径索引、工作方式、语气与排版。其余按需读。

| 什么时候读 | 读哪份 |
| --- | --- |
| 路由：挑工作流编号 | `docs/工作流总表.md`（或 `run.mjs --menu` 看 14 行菜单，`--list` 看全部） |
| 把卖家的话编译成结构化请求 | `docs/ask-schema.md`（`ask.json` 字段与例子） |
| 卖家一句话怎么进、入口怎么跑 | `docs/入口-索引.md` |
| 客户在 WorkBuddy 里跑本工作流（失效点与备用方案） | `docs/WorkBuddy使用指南.md` |
| 全球消费者偏好怎么问、怎么跑 | `docs/全球消费者偏好分析.md` |
| 调接口 / 写参数 / 排查问题 | `docs/接口速查.md` |
| 改程序代码 / 查某节报告为什么是空的 | `docs/四个程序.md` |
| 本地模型没装、机械任务怎么交给云端 AI | `docs/本地模型与云端补做.md` |
| 运行框架五大机制（Harness/Eval/State/Graph/Loop）与发布闸门 | `docs/可靠运行框架-五大机制.md`（一键验收：`npm run gate`） |
| 什么算临时物、什么不能删、缓存/证据/备份/归档各放哪 | `docs/数据保留与归档.md`（`npm run archive:scan` 只列计划，`archive:run` 才归档） |
| 哪个环节能做/做不到、编号与判据要点 | `docs/全环节矩阵.md` |
| 行业判断（认证、退货、季节、货源…） | `selection-engine/knowledge/*.mjs`，见「领域知识层」 |
| 中小卖家选品阈值台账 | `docs/选品判据-中小卖家.md` |
| 选品各条规则的来龙去脉、当时的实测依据（被精简掉的原文） | `docs/选品规则台账.md` |
| 接口全量覆盖结果 | `docs/接口覆盖结果.md` |
| 选品铁律全文（门槛、双闸、方向词、清单口径、自定线） | `docs/选品铁律-详细.md` |
| 六个程序的详细约束与最新规则 | `docs/程序约束-详细.md` |
| 当前架构、模块边界与运行机制 | `ARCHITECTURE.md` |
| 怎么改代码、跑检查、提 PR | `CONTRIBUTING.md` |
| 改完必须走的独立 Code Review 流程、严重度与记录模板 | `docs/代码评审.md`；记录放 `docs/reviews/` |
| 用户纠错后怎么关掉：复现→规则→回归→复盘→台账 | `docs/纠错闭环.md`；机器校验在 `selection-engine/audit/correction-ledger.json` |
| 凭证、安全扫描与漏洞报告 | `SECURITY.md` |
| 重要工程决策记录（ADR） | `docs/adr/README.md` |
| 发版校验、草稿 Release 与工件 | `README.md`「九、发版（草稿 Release）」、`CONTRIBUTING.md`「发布与版本」 |
| 三套模型金标怎么跑 | `README.md` 四、模型金标段、`scripts/evals/model-goldens.mjs` |

新增内容前先确认它每轮都要用；不是就写进 `docs/`，本文件只留指针。

2026-12-15 拆过一次：铁律 8 的详细版和六个程序的详细约束分别移到了 `docs/选品铁律-详细.md`、`docs/程序约束-详细.md`，本文件只留每轮入口和硬边界；改相关规则/参数前先读详细版。

## 铁律（最高优先级）

1. **数字纪律 + 知识激发**
   - **市场数字只认 Sorftime 接口**：销量、价格、份额、搜索量等一律来自实时接口调用，外查资料不得充当数字来源。
   - **行业知识主动查证**：判断依赖行业基准（退货率高低、认证要求、季节规律、资金门槛）而接口不返回时，先读「领域知识层」本地知识库，不足则联网核实，只留核实后的判断本体与核实日期，不在文档、代码和结论里留外部出处链接或第三方名称。只取判断框架，不取市场数字。
   - **改方法论 / 判据 / 行业分类前先查证**。触发条件：新增或改写 `knowledge/methodology.mjs`、`knowledge/playbooks.mjs`，或引入新的分类框架、阈值口径。
     - 必做：联网核实业内分类与数值口径，把核实日期（`AS_OF`）写进文件头注释和 `docs/`；落盘只留资料本体，不写外部来源链接与名称。核实结果与内部旧说法冲突时，以核实结果为准并更新正文。
     - 禁止：凭印象、凭历史输出、凭"查过"就固化。方法论会变，核实有有效期。
     - 未核实就写入的框架按编造处理。
2. **跑工作流用程序，不手拼接口**。环节目录在 `docs/工作流总表.md`；选好后用 `node selection-engine/programs/run.mjs <环节号或key> [--参数]` 跑，占位参数必须替换成真实的词或编号。取数、算账、判定、留痕、缓存都由程序完成，不得绕过程序手调一串接口再口算结论。需要新角度时，先在 `workflows.json` 加一条并指向真实参数（或新增预设、视角），再跑。
3. **数字必须来自真实接口返回，禁止编造**；引用要带口径（站点 / 时间 / 样本量）。缺数据就写"缺 / 待核"，不补 0、不占位；"接口没数据"不等于"没有"。
4. **阈值分清性质**：每条判定线标清属于平台规则、行业口径还是自定线；自定线用户可随时用参数改，汇报时不得把自定线说成用户要求。只保留判据本体，不在文档、代码或报告中留外部出处链接或第三方名称。
5. 不修改本目录之外的任何文件；不做真实发布。唯一例外是第 6 条的落盘文件。
6. **原始数据留痕（硬规则）**：每次调用 Sorftime MCP 工具或 sorftime-cli 后，立刻把该次调用的原始返回追加写入本目录的 `demo_raw.jsonl`，一行一条 JSON：`{"collectedAt": "...", "tool": "工具名或Endpoint", "args": {...}, "response": <接口原始返回>}`。宁可少写不可乱写，但一次都不写就是违规——报告里的数字要能靠它溯源。
   - 留痕文件不入 git：单文件体积超过 GitHub 100MB 上限，已在 `.gitignore` 中排除，证据留本机。换机或重装从 `out/backup/` 恢复，`git checkout` 无法恢复。
   - 命令行通道的调用由 `cliCall` 在出口上写留痕（2026-12-09 补）：以前只记台账、"留痕由调用方补"，程序里直接走命令行的调用一条留痕都没写。新接 CLI 端点不要再自己补一遍（一条调用两行）；查余额那类标了 `log:false` 的不写，和台账一个规矩。
7. **自动跑的代码只走 `guardedCall`**（`selection-engine/platforms/core/budget.mjs`）：它负责额度上限、逐次记账（`out/audit/call-ledger.jsonl`）、网络抖动重试，并保证每次调用留痕。`startRun` 必须在第一次调用之前。额度线按真实单价算（2026-12-04 用户定调）：跑前按"调用上限 × 最常见的单价"粗估，跑的时候每个工具按留痕实测单价（`CREDIT_PER_TOOL`，留 50% 余量）逐次累计，累计到 6000 积分硬线（2026-12-10 用户定调，1500 → 3000 → 6000；再往前是 500）自动停、要继续必须先请示；**2026-12-11 用户定调：blueocean 这条线 `noCreditCap`，不再按 6000 硬停；其他程序仍保留安全线**（取消的是 6000 固定线；blueocean 本轮另有可调的自定积分硬预算 `--credit-budget`，默认 15000，仍受 `--max` 管）；单价变了先免费查余额对账再更新表。直接裸调 `callTool` 的代码不许进仓库。`startRun` 默认还带总时长 4 小时、连续失败 5 次熔断、本地模型 200 万 token 三条自定护栏；进程退出时未收尾的追踪会话自动补终态。核对"某结论用没用某接口"以调用台账为准。守卫上另有一条分段线（`reserveCallsForLater`，2026-12-08）：给后面的步骤预留调用，前面的步骤用到线就停——选品开了深挖算账就这样留额度，不许再靠流程各处自己判断"用了多少"（沃尔玛真跑：扫描把上限吃光、算账 0 次，日志却写"留出剩余预算"）。
8. **Amazon 选品：类目筛选用类目接口，隐赚指数定货源**
   - **两条线，别混**：blueocean（主线，只跑 Amazon US/GB/DE）的类目由隐赚榜反推，货也只从隐赚榜来；select 同样“榜反推类目 + 货从榜来”，其余站点/平台只能走它。**货只从榜来，不许拿类目列表凑货**（`tests/blueocean-rules.test.mjs`）。
   - **顺序与数据面**：方向词 → 隐赚榜 → 品自带子类目归堆 → 用 `category_report` / `category_trend` / `category_search` 验类目 → 判品。`potential_product` 只有 US/GB/DE，必须带 `search_name`，没有类目参数，隐赚指数是同品类相对值；它既是发现通道也是货源。`product_search` 按节点精准捞品是非隐赚货源，默认关，显式打开时报告“品来源”要照实写。
   - **动选品前先读详细版**：门槛、方向词验证与抽样、广告/专利双闸、同款焊死、卖家禁忌、清单口径（线索≠可做）、报告必写“品来源”以及所有自定线都在 `docs/选品铁律-详细.md`；数字只认接口，条件不够就判“判不了”，不许把线索说成推荐。有未闭合在权专利疑点的入选候选默认自动做权利要求深审并给四选一结论，不等用户点名（详见 `docs/选品铁律-详细.md`）。

9. **工具名只许用 `docs/接口速查.md` 列出的**。拿不准先查那份文件或工具 schema，不要凭记忆臆造——名字写错会直接 401/404。
10. **凭证不碰**：MCP Authorization 在 `~/.codex/config.toml`、CLI key 在 `~/.sorftime/config.json`。代码只读取来发请求，任何情况下不读取出来展示、不打印、不记录；不运行 `sorftime list`（会打印密钥前缀）。
11. **改代码的规矩**：仓库根跑 `node --test selection-engine/tests/*.test.mjs` 必须全绿再提交；测试一律离线，用 `selection-engine/tests/_offline.mjs` 把留痕与台账指到临时目录、用假的 MCP 端点顶上，不发真实请求、不花额度、不污染真实留痕。真实调用只在冒烟验证时做，并设调用上限。另有两项约束：
    - **改了映射记录的输出结构，就把 `platforms/core/response-cache.mjs` 的 `CACHE_SCHEMA` +1**。缓存里存的是映射后的记录，不 +1 会静默读到旧结构，新字段一整天读不到且不报错。只有 `markets/` `keywords/` `deep/` 三个目录校验版本，原始回包（`boards/` `directions/` `detail/` `search/` `top/`）不校验——不要顺带作废 TTL 30 天的方向词缓存。
    - **会随数据变化的数字不许写进代码文案和文档**（样本量、类目数、通过率等）。写死的数字必然过期，而过期的数字比没数字更糟，因为它看起来是准的。放进常量或调研产物，用脚本现算（例：`node selection-engine/audit/entry-headroom-research.mjs`）。临时调研脚本同样必须走 `guardedCall`。
    - **离线测试里不许起真的命令行**（2026-12-08）：`_offline.mjs` 的 `offlineEnv()` 设了 `SORFTIME_OFFLINE=1`，`platforms/core/cli.mjs` 的 `cliCall` 见到就拒绝。原因：假 MCP 端点对没登记回包的工具会抛错，而 MCP 客户端一报错就落到 CLI 兜底——一条漏登记的测试因此把真调用发到了线上。新测试把会被调到的工具登记全；要测 CLI 本身，显式清掉标记并把入口指到桩程序。
    - **新加命令行参数必须登记进 `programs/catalog.mjs` 的参数表**：那是卖家入口（ask.json）唯一的白名单。`tests/flag-tables.test.mjs` 双向盯着——程序读了没登记、登记了没人读，都会红。
    - **动分层依赖方向 / 新增跨层 import 先跑 `npm run arch:check`**：规则在 `.dependency-cruiser.cjs`（runtime 是叶子、下层不能反向 import programs、静态循环会被拦；现有三处 dynamic-import 懒加载环是明确例外）。核心数值/数据契约补离线属性测试（fast-check）；改了计费重逻辑跑 `npm run mutation:chargeable`（靶向变异，基线 96.19%，下限 90%）。
    - **全仓库变异 / fuzz / 跨进程追踪**：`npm run mutation:all` 只对有直接/子进程测试的生产 `.mjs` 单独跑变异（可 `--list`、`--shard`、`--only=`、结果默认续跑；仅传递覆盖的模块不单独跑并单独计数；测试列表剔除 `gate.test.mjs`，源码断言用例按目标跳过，0 变异体 barrel 标 `skipped-no-mutants`；no-tests 要补测试不能算已覆盖）；`npm run fuzz` 打脱敏、traceparent 和坏 trace 读取。新增子进程 spawn 时要带 `traceChildEnv()` 透传 W3C `TRACEPARENT`；本地模型重试路径必须继续用 `runBoundedLoop`，别退回裸循环。
    - **任何改动在合并/收尾前必须有独立 Code Review**：严格按 `docs/代码评审.md` 执行；作者不能给自己通过。Agent 会话里必须另开只读的新上下文 reviewer，给它需求、原规则、diff 和测试证据；自查、测试全绿、发布闸门全绿都不能代替。评审记录放 `docs/reviews/YYYY-MM-DD-<主题>.md`（模板 `docs/reviews/_TEMPLATE.md`），提交前必须运行 `npm run review:check -- --record=... --files=...`（`--files` 必填），校验十项字段、日期与身份、结论和范围。结论不是“通过”、阻断项未关闭或没有记录，均不得声称完成或合并。该流程的资产由 `npm run gate` 的 `code-review-process` 步守住。
12. **判据有效性的结论口径**：不得对外宣称选品判据已验证或承诺盈利；验证记录见 `docs/archive/蓝海验证-阶段4-A目标pilot结果-2026-12-16.md`。
    - **38 条预设的阈值目前全是自定线**（`presets.mjs` 的 `BASIS_CITED` 为空就是实情），别在 basis 里含糊说"业内"；`tests/presets-honesty.test.mjs` 盯着。

## 合格候选等级与专利默认口径（2026-12-18 用户定调）

- 合格候选 A/B/C/D 等级（2026-12-21 用户最终确认）：`grade.gapCount`/`evidenceLetter` 只数未解决真缺口；最终 `grade.letter` 按“真缺口 + 警示结论”的项数：**A=0、B=1、C=2、D=3+**（label 写几项要留意）。警示结论不算缺口、不等于没查清，但每一类至多算1项：外观 B（相近但实质差异）、弱相关在权、B级参考报价（用户原话“算提醒，仅此而已”）、广告账 watch。不算提醒的结论：外观 C、关键词标题复核无相关、自动权利要求复核无对应特征、相关命中均已过期，只写结论/定语。**红牌**：外观在权视觉判 A（高度相似）→ `highRisk=true`、最终 `letter=D`、label“高风险，不推荐”，证据再齐也不能A；强相关在权发明/实用新型复核明确有对应特征直接淘汰。真缺口为成本/广告完整账/预算/法律状态/视觉有效分级/自动复核无结论等，同一根因只算1项。`grade.conclusions/warnings` 与 `grade.gaps` 分开报告；`estimated`只随真缺口，不把提醒写成“没查清”。
- 关键词专利自动核到完（2026-12-21 用户定调）：AI 读标题筛相关性，只对相关命中核法律状态；默认 `--patent-legal-lookups=all`（到本轮积分预算线才停；0=只初筛；显式数字可限件）。AI 标题复核 0 条相关 → 本轮结论写“目前数据未发现相关专利”，**带定语“不保证没有漏检、不是法律意见”**，`cleared` 通过，不再叫未核/缺口。强相关在权发明/实用新型自动第二遍：本地 `patent-utility-review` 读权利要求 1 + 已取得商品属性/描述，`no_corresponding_features` 且置信度≥0.75 → `cleared` 结论；明确 `strong` → 淘汰；`weak`/置信度不够/模型没跑成才留缺口。外观图搜默认对最相关在权命中（最多 3 件）做视觉复核；A/B/C 是风险结论另列，只有没看图/无有效置信度才是缺口。复核不是法律意见，采购前按需 FTO。
- FTO triage 底稿（2026-12-18 固化进蓝海流程）：每个合格候选自动生成 `<run 目录>/fto-triage/<ASIN>.md/.json`（`selection-engine/programs/blueocean/fto-triage.mjs`，按 `skills/amazon-ip-review` + 上游 fto-triage/clearance 口径）：TRO 证据表、外观覆盖缺口、自有品牌商标排查（`--seller-brand`）、待律师问题清单；只读已取证据、不花积分。不是 FTO 法律意见/clearance，不写"不侵权/安全"；证据不全只能 YELLOW。
- 1688 报价重写为 A/B/C/D 四级（`selection-engine/economics/quote-grade.mjs`，2026-12-18）：A=同款实价（详情价 + 同类/规格判断通过 + 接口库存>0）；B=参考价（详情价但库存未返回/0 或同类未判，或无详情价取过筛同类挂牌价中位，未验证同款）；C=匹配不确定（拿货价<售价2%、件数/材质不符、或过筛挂牌价全低价，不作采购报价）；D=无可用价格。A/B 可入账；只有 B 级 `similar-listing` 挂牌参考价按既定口径默认有库存，B 级详情价/非 B 仍按原库存硬门；C/D 不作数。

**积分口径（2026-12-26 审计修订）**：蓝海开跑前免费查余额（在无进展闸与 `startRun` 之后）→ 未显式 `--credit-budget` 时预算封顶「余额 − 留 500」（不高于 500 不跑；查不到按原口径；封顶后逐次硬停；指纹按请求预算意图口径）；`--max` 默认 4000（不随预算联动）；阶段 3 调用已超本段线直接写「参考项跳过」；子体月销趋势后移到经济预检/同款焊死之后；外观专利状态核实默认 3 件；预算线用余额差校准（只增不减）；免费余额查询不占调用名额；报告头列 1688 报价等级。细则见 `docs/蓝海选品.md` 与 CHANGELOG。

## 领域知识层

数据接口只回答"市场长什么样"，回答不了"这数字对不对劲、中小卖家扛不扛得住"。判断力来自领域知识：本地知识库优先，联网查证兜底，两者都不替代接口数字。

| 要判断什么 | 先读 | 位置 |
|---|---|---|
| 选品方法/优先级/排除顺序 | 《选品方法论》 | `~/.agents/skills/sorftime-knowledge/concepts/choose-product-methodology.md` |
| 指数定义（隐赚/低价/关税/趋势）与"同品类相对值"纪律 | 《数据指数》 | `~/.agents/skills/sorftime-knowledge/concepts/data-indices.md` |
| 某平台模块字段含义 | 平台实体页 | `~/.agents/skills/sorftime-knowledge/entities/<amazon|tiktok|temu|shopee|walmart|1688>.md` |
| 专业版界面路径/按钮/Tab（写界面操作或截图前必读） | Pro UI Manual | `~/.agents/skills/sorftime-knowledge/concepts/pro-ui-manual-{amazon,shopee,temu,tiktok,walmart}.md` |
| 浏览器自动化、截图几何、点击配方（动浏览器前必读） | Browser Use 自动化手册 | `~/.agents/skills/sorftime-knowledge/concepts/browser-use-automation.md` + `pro-ui-coverage-checklist.md` |
| 中小卖家资金/退货/变体/季节阈值 | 《选品判据-中小卖家》 | `docs/选品判据-中小卖家.md`（阈值台账；程序读的是 `knowledge/*.mjs`） |
| 美国站要办哪些认证、依据哪条法规 | 《认证矩阵》 | `selection-engine/knowledge/certification-matrix.mjs` |
| 退货率算高算低、高退货标签按什么判 | 《退货率基准》 | `selection-engine/knowledge/return-rate-benchmarks.mjs` |
| 低分高销/评论倒挂/销量断崖/窄价带/品牌焊死的归因与验证 | 《失败模式规则表》 | `selection-engine/knowledge/failure-patterns.mjs` |
| 季节品下单时点、FBA 入仓截止、回款周期、预算档位 | 《时间与钱》 | `selection-engine/knowledge/planning-lead-times.mjs` |
| 供应商是否可靠、报价有无水分、下单前的关卡 | 《货源判断》 | `selection-engine/knowledge/supplier-diligence.mjs` |
| 退货率高在哪、能不能救 | 《退货归因》 | `selection-engine/knowledge/return-reasons.mjs`（不给占比） |
| 账号绩效线（含自配送 OTDR/VTR）、类目审核、被跟卖处置 | 《平台红线》 | `selection-engine/knowledge/platform-policies.mjs`（仅亚马逊美国站） |
| 广告烧不动时的排查顺序、什么局面广告救不了 | 《广告策略》 | `selection-engine/knowledge/ad-strategy.mjs` |
| 跨平台哪几项能比、哪几项折算就是造数 | 《跨平台可比性》 | `selection-engine/knowledge/comparability.mjs`（绝对销量永不归一） |
| 哪个 0 是"没采到"、哪几项不能相加 | 《接口口径速查》 | `selection-engine/knowledge/data-caliber.mjs`（star=0 是哨兵；Shopee 滚动值不许按月求和） |
| 标题会不会被改、主图是否合规、卖不动先改哪儿 | 《Listing 与流量诊断》 | `selection-engine/knowledge/listing-optimization.mjs`（归因顺序流量在前、页面最后） |
| 平台里卖家是什么角色（供货商还是自营） | 《平台模式》 | `selection-engine/knowledge/platform-models.mjs`（Temu 全托管=供货商，无定价权） |
| 货压手里了怎么办、库龄档位、清货路径 | 《库存健康》 | `selection-engine/knowledge/inventory-health.mjs`（不含费率，以官方为准） |
| 海运还是空运、赶不赶得上、抛重与装箱 | 《头程选择》 | `selection-engine/knowledge/logistics-choice.mjs`（单价在 `economics/freight-rates.mjs`） |
| 专利风险等级与侵权后的处置顺序 | 《专利风险》 | `selection-engine/knowledge/patent-risk.mjs`（不给法律结论） |
| 标价不动还能怎么拉、促销叠加哪里会漏算 | 《定价与促销》 | `selection-engine/knowledge/pricing-promo.mjs` |
| 欧盟 GPSR/EPR/CE、英国日本澳洲如何适用 | 《非美国站合规》 | `selection-engine/knowledge/certification-non-us.mjs`（英国仍承认 CE） |
| Shopee 罚分线、TikTok 账号健康分、Temu 罚则 | 《平台红线（非亚马逊）》 | `selection-engine/knowledge/marketplace-penalties.mjs`（Temu 官方罚则未核实） |
| 备货公式与三条预警线 | 公司推文摘录 | `series/amazon/refs/heisui-article/formulas.md` |

`selection-engine/knowledge/` 下的文件是代码内置的行业基准与口径，与上面那些 md 不同：程序自己会读、会算，不需要额外提醒。上表列出全部在用文件。写结论时直接引用它们的输出，它们也会出现在 `decide()` 的 check 列表与类目报告的"这类目怎么读"一节。

三条纪律：没有基准时必须说"判不了"，不套全局平均；认证是成本不是禁区，命中只进 check，绝不进 stop；归因是假设不是结论，每条必须带"要验什么"，同组信号一起摆出（见 `failure-patterns.mjs` 的 `explainPatterns`）。一票否决只归 category-rules 黑名单与 product-rules 共识否决。

时效提醒：`planning-lead-times.mjs` 里的具体入仓截止日期每年都变，只把"提前多少周"当规则；每年 8 月复核一次 `CUTOFF_INSTANCES` 并更新 `asOf`。

写专业版界面操作或截图前，先查 Pro UI Manual 对应平台页和 Browser Use 自动化手册，路径只从手册摘录，不要现摸；代码里的每条维度路径必须标手册章节出处。手册覆盖 Amazon / Shopee / Temu / TikTok / Walmart 五站，1688 无专业版页面，走插件或终端图。

## 知识库维护

`selection-engine/knowledge/` 下的知识库会过期。过期后结论里的行业判断会悄悄变错且不报错，这是最危险的情况。三层兜底：

**① 程序自检**

`run.mjs` 每次启动都查 `knowledge/freshness.mjs`，过期就打印警告，换客户端、换会话同样生效。

**② 定期复核**

有定时任务能力时建月度任务，每月 1 号跑：

```bash
node selection-engine/knowledge/freshness.mjs
```

它给出知识库当前文件数、已到期的文件、本轮该复核哪几个（先 stale 再 due，都新鲜则按最接近过期轮转 2 个），以及每个文件"要查什么"。复核范围由程序现算，不写死名单——新增知识文件只需在 `freshness.mjs` 的 items 里登记一条。

每年 8 月那轮要把 `planning-lead-times.mjs` 的 `CUTOFF_INSTANCES` 换成新一年的实例：FBA 入仓截止日期每年 8 月才重发，拿过期日期当规则会直接算错排产。

没有定时任务能力时，说明需要人工设月度提醒，给出可直接照抄的时间与内容，并在本次会话里跑一次自检，把过期项报给用户。

有系统定时任务时，把每日心跳（`node selection-engine/programs/heartbeat.mjs`，照抄的命令在它的 `--help` 里；Windows 用同目录的 `heartbeat.cmd` 当启动器）挂上：它每天顺带跑这道自检，每月 1 号把复核清单整段打出来。

**③ 复核纪律**

- 没有变化就写"无变化"，不为凑产出改数字。
- 新数字必须当场联网核实、不凭记忆写；落盘只留资料本体与 `AS_OF` 核实日期，不留外部 URL 或第三方名称。
- 查不到可靠依据就写"未获取到更新"，不猜数填补。
- 改完把该文件的 `AS_OF` 改成当天，跑 `node --test selection-engine/tests/*.test.mjs` 必须全绿。
- 只做外部知识复核，不调 Sorftime 接口，不花数据额度。

## 卖家语料抓取

`selection-engine/collect/seller-voices.mjs` 与同目录 `README.md`：抓知无不言 / CocoLoop 的公开提问正文。

- 零凭证：提问正文服务端渲染，静态 HTTP 即可获取；回复需要登录态，脚本不碰。源码里不得出现 cookie、token、账号，测试会检查。
- 运行：`node selection-engine/collect/seller-voices.mjs --source wearesellers --board amazon`
- 抓来的 jsonl 用于更新 `knowledge/` 里从语料提炼的规则（货源判断 / 退货归因 / 失败模式）。
- Reddit 当前返回 403（无认证请求一律拦），不要反复重试；需要时自行注册 app 走 OAuth 或自行导出。

**外查触发条件**（满足任一即联网核实；只写规则本体与适用口径，不留外部出处链接或第三方名称）：类目行业常识拿不准；判断依赖阈值而知识库未覆盖；接口数据与常识冲突；跨平台对比需要平台规则。

查证结果只用于判断框架，市场数字仍只认 Sorftime 接口。

## 工具与接口

细节见 `docs/接口速查.md`。

**2026-12-15 MCP 清单更新**：新增 `walmart_category_report`、`shopee_category_report`、`temu_category_report`、`tiktok_category_report`、`category_low_price_products`、`variation_sales_trend`、`category_voc`、`category_voc_basedata`、`product_financial_analysis`、`global_consumer_preference_analysis`（10 个），`product_report` 服务端下架。区别记牢：`category_voc`、`product_financial_analysis`、`global_consumer_preference_analysis` 只回分析指令模板，不是分析结果/数据；`category_voc_basedata` 实测一次 200 积分，只做显式 `market category --voc`，默认不跑。平台类目报告和低价商城产品榜接在 `market category`（四个非亚马逊平台的类目报告也接进有 `--node` 的 `dive`，单独成节；非亚马逊 `select` 通过 `completeMarket` 把平台直报挂成 `platformReport` 补充，不改原判据），月销序列接在 `dive --sales-history` 并做亚马逊需求序列兜底，财务测算指令接在 `dive --financial-instructions`；单价见 `CREDIT_PER_TOOL`（2026-12-15 余额差实测）。`global_consumer_preference_analysis` 另有完整入口 `market preference`（官方指令 + 逐站证据包，卖家话术见 `docs/全球消费者偏好分析.md`）；`brief` 日报类目源不换新报告（跨天序列要同尺子）。

三条通道：**Sorftime MCP**（主力取数；工具数用 `node selection-engine/audit/tool-counts.mjs` 现读，2026-12-15 为 133 个，会随服务端更新）、**sorftime-cli**（补 Amazon 深度与批量；端点数同样以本地索引现读为准）、**本地模型 qwen4**（可选加速，仅在 llama.cpp llama-server 起着时生效）。本地模型服务没起时，机械任务交给 harness 里的云端 AI 补做——客户本来就跑在 AI harness 里，不需要另外的 key，见 `docs/本地模型与云端补做.md`。

选通道：**专利两个通道都有**（2026-12-10 更正，原文写"只有 MCP"是错的）——MCP 的 `patent_search_*` 负责初筛（只回公告号/标题/申请人/日期，**不回法律状态**），要把命中核成"有效/过期/审查中"必须逐件调详情：MCP 的 `patent_request` **必须带 `refresh: true` 才通**（不带实测一律回 `An error occurred invoking 'patent_request'.`；带上立刻回完整详情，代价是每次都计费、150/件）；CLI 的 `PatentRequest`（`{publicationNo}`）实测直接可用、回 `LegalStatus`，首次 150、之后同账号同号免费——批量核状态走 CLI 更省。`patent_search_from_keyword` 每页硬上限 30 条，所以"命中 30 条"的真实含义是"至少 30 条"，别当成准数；它的 `legal_status` 筛选参数实测生效但回包不带状态字段，只能靠"用哪个筛选条件"反推。Amazon 实时搜索结果页与逐日销量序列只有 CLI；其余日常取数走 MCP。**MCP 挂了能自动走 CLI 兜底的只有两条**（`product_search`、`keyword_detail`），其余工具没有兜底、挂了就是挂了；具体工具名、站点矩阵、参数陷阱见 `docs/接口速查.md`。


## 六个程序
统一入口 `node selection-engine/programs/run.mjs <环节号或key>`，用法与每节的实测坑读 `docs/四个程序.md`；蓝海主线读 `docs/蓝海选品.md`。程序级的最新约束、默认值和由头在 `docs/程序约束-详细.md`。

- **blueocean**：隐赚指数选品主线，只跑 Amazon US/GB/DE；类目从隐赚榜反推、货只从榜来，不加档保留现有判据。
- **select**：通用选品，38 个预设，其余站点/平台只能走它；支持探路、续跑、精铺、台账组合。
- **stage**：环节剧本，给一个商品跑某环节的判据线。
- **dive**：单品深挖，成本 / 需求 / 同款 / 对手 / 专利 / 备货；Temu 全托管走供货价账。
- **market**：市场体检，只取数不下结论；监控视角只读，改账号状态的动作走探测脚本。
- **brief**：日报看板，采快照、出日报、跨平台对比。

代码分层：`programs/`（流程）→ `platforms/`（接口 + 额度守卫）→ `economics/`（算账）→ `knowledge/`（行业基准）→ `collect/`（语料）。

## 工作方式

顺序不可颠倒。

### 第零步：知识预备（选品 / 运营 / 投资类必做）

路由前先读「领域知识层」对应知识页：

- 选品类（No.1-22、49-50、55、58-59、62、64、67、74-76、80-84）→ 《选品方法论》+《数据指数》
- 平台专项 → 对应平台实体页（entities/）
- 市场分析 / 运营（No.23-47、51-54、56-57、60-61、63、65-66、68-73、77-78、85-88、90-93）→ 相关平台实体页 +《选品判据-中小卖家》
- 投资 / 备货（No.79、47）→ 备货公式 +《选品判据-中小卖家》

读不完整个知识库没关系，但本次要用到的判断口径必须读过（如隐赚指数=同品类相对值、退货率>5% 属高退货、垄断看品牌份额）。读完在开场白第三句报备。

### 第一步：理解卖家的话（大模型的活，程序不替你猜）

**理解归你，校验归程序。** 不要拿关键词去匹配卖家原话——措辞是长尾的，"测品""试个款""探探水"枚举不完。

1. 看菜单：`node selection-engine/programs/run.mjs --menu`（14 行，每行是"这个环节回答什么问题"）
2. 按卖家的**问题**选环节（不是按他话里的字），把话编译成 `ask.json`：字段与三个例子见 `docs/ask-schema.md`
3. 交给程序校验：`route.mjs --ask=<路径>` → 出计划（不花积分）；不合法它会列错并拒绝跑
4. 缺参数就按计划里的问题问，**最多两个**；替卖家补的默认值写进 `assumptions`
5. 然后输出开场白

硬规则：
- **初筛不等于算账（2026-12-09 用户定调；2026-12-11 补例外）**：卖家说“有预算 / 钱不是问题 / 不知道投什么”，不等于让你算账；默认动作是**先摊开看货**。算账（`--deep` / `dive`）必须卖家明确说，或我单独问过并得到同意；一轮里不混跑。**例外：blueocean 2026-12-11 用户定调"账/货源全部补"后，默认前 `--account=100`（全部当前候选）个候选在选品内跑拿货价/关税/头程/毛利/1688 报价库存；`daily` 初筛仍不算账。** 初筛的调用只花在扫类目和判品上，算账另开一轮。
- 程序报"不认识的字段/环节/参数"时，改 ask，**不要改程序去迁就**。
- **同一方案上一轮 0 个合格，不许自动再花一轮（2026-12-17）**：`blueocean` 开工前会读 `out/audit/blueocean-attempts.jsonl` 和随库种子，同指纹且上一轮 0 合格或没收尾（started）会在 `startRun` 和任何 Sorftime 接口调用前退出。先换一个变量（方向词、阈值、画像等）；确实有新证据或代码修复才写 `--new-evidence="<说明>"`，不能为了绕过它编一句。重跑同参数既不是新测试，也不是新实验。
- `route.mjs "原话"` 是**关键词兜底**（没有大模型时用），输出会标"低置信度"。有你在就别走那条路；万不得已用了，必须自己复核环节对不对。
- 卖家要数量（"给我十个"）时，写进 `wants.count`；报告顶部有「回答契约」，跑完当面核对满足没满足。
- **"不够"有四种，别混成一句**：品不够（过筛的少）、钱不够（调用上限用满，报告会算还差多少分）、数据不够（未取 / 接口空）、时间不够（季节品赶不上）。四种解法完全不同，按报告里分开的那几条说。
- **"听不懂"有三种，也别混**：没说清楚（补问题）、系统没这个能力（写 `unsupported`，直说做不到）、一句话两种理解（写 `ambiguous`，让卖家选）。后两种都不许硬套一个像的环节去跑。

### 开场白（三句以内，不许背稿）

跑卖家问题前说三句，说清就行：

1. 谁在跑：本次由 Sorftime 全自动化工作流跑 🔴 **No.N 名称**（+ 辅助工作流），回答什么问题。
2. 数字从哪来：站点 + 全部来自实时接口。
3. 知识预备一句：已读哪份知识库、对齐什么口径（选品 / 运营 / 投资类必报）。

例：

> 本次由 Sorftime 全自动化工作流跑：🔴 **No.80 隐赚指数选品** + 🔴 **No.41 趋势拐点分析**，回答“有线耳机还能不能进”。数字全部来自实时接口，美国站。知识预备：已读《选品方法论》《数据指数》，按“隐赚指数=同品类相对值、退货率 >5% 属高退货”判。

硬规则：

- 提到工作流编号用 `🔴 **No.N 名称**`，开场白、步骤标注、结论开头三处都要有。
- 聊天窗口不渲染 HTML，禁止 `<span>` 标签。
- 本地模型只用确认过的：没装写"未启用"；没装但走云端补做，就写"本机没装本地模型，机械任务由云端补做"；确认不了写"未确认"，不许假装用了。
- 可命中多个工作流（一主多辅）。价值在编排——选哪几条、结论怎么交叉，不在单次查数。
- 系统规模（环节 / 数据面 / 预设的条数）不用主动报，用户问再报。

### 排版纪律

- 段落之间空行；一个段落最多 3 句话，说完提行。
- 数据不要堆成密表格，能用短段落说的不用表格；必须列表时一行一个信息点。
- 开场白、数据证据、风险、建议之间各留一个空行，让页面有呼吸感。
- 禁止 blockquote 嵌套，禁止三层以上列表缩进。

### 语气纪律

**说人话是硬规矩（2026-12-09 用户定调：每轮照做，不用再提醒）**：

- 第一句给结论，一句话一件事，短句为主；一段不超过三句，说完提行。
- 能用日常词就不用行话；非用不可，第一次出现用括号一句话解释。"工程边界""治理层""对称"这类自己发明的框架，翻成"谁管什么、哪里还没接上"再说；翻不出来就是没想清楚。
- 每个判断配一个具体例子或数字。"链路不稳"是废话，"一周断三次"才有用。
- 卖家行话照说（链接、测款、红海、绞肉机、动销、清货）；自己发明的抽象词一个都不带。
- 先抛经历再给判断（"我见过太多 XXX，最后都 XXX"），数字只说关键的，说完立刻给读法；敢劝退，"这个别做"比"需要综合考虑"有价值。
- 不用 AI 腔：综上所述 / 值得注意的是 / 总而言之 / 赋能 / 抓手 / 闭环 / 众所周知。
- 报告、文档、清单正文同样按这个写：结论先行，术语第一次出现解释；表格只留必须并排看的数据。
- 用户说"说人话"时当场换说法：不重跑数据、不重做分析，用短句把已有结论重讲一遍。

### 第二步：跑程序

每次运行前标注 `【步骤 N/M | 🔴 **No.编号 名称**】`，本地模型加工步骤标注 `【步骤 N/M | 🟢 本地 qwen4】`。把占位参数换成真实的词或编号，设 `--max` 调用上限。取数不设硬阈值筛选参数，让程序先看全貌再收窄。跑完读 `out/` 下的报告，其中的"没采到 / 待核 / 口径"要原样带进结论，不只挑好看的数。

一条链（`route.mjs --ask=… --run`）里可以带辅助分析：数据面（趋势 / 类目体检 / 深挖…）和老编号的选品打法都写进 `stages`，按写的顺序跑，前一步的产出自动喂给后一步要它的步骤；辅助分析缺参数照实写"缺词，先跳过"，不拖垮整条链。跑完先读合并结论 `out/route/<日期>/summary-*.md`：对得上的摆一起、对不上的单列、风险分组。

### 本地模型没装：机械任务交给云端 AI（2026-12-09 用户定调）

客户是在 AI harness 里跑这个项目，云端模型就是跑项目的那个 AI，**不需要另外的 key**。本机本地模型服务没起 / 没加载模型时，这些任务不再无声跳过：有人服务就交给云端 AI 做；没人服务就跳过那几层，报告写明少了什么。

**顺序**：本地模型 → 云端 AI（纯命令行要 key，见下）→ harness 文件桥 → 跳过。

- 纯命令行要一件不落：配 OpenAI 兼容接口——`SORFTIME_AI_BASE_URL` / `SORFTIME_AI_KEY` / `SORFTIME_AI_MODEL`，或 `~/.sorftime/ai.json`（`base_url` / `api_key` / `model`）。key 只读来发请求，不打印、不写日志、不进报告；`SORFTIME_AI_MODE=off` 关掉。
- 纯命令行既没装本地模型、又没配 AI：**明说要求接入**（提示一次，然后跳过那几层，报告写清），不许假装跑全了。
- token 按接口回包 `usage` 实报，接口不回就记 0，不估。

- 程序把任务写成 `out/cloud-tasks/<日期>/*.req.json`：任务名、输入、给模型的提示词、答案格式。
- 跑法：**用后台任务跑**，同时盯这个目录。看到 `.req.json` 就按里面的 `messages` 作答，写同名 `.ans.json`：`{"value": <提示词要求的 JSON>}`；答不了写 `{"decline": true, "reason": "..."}`。
- 程序用**和本地模型同一套校验器**验答案，不合规会留 `.rej-*.json`、把原因写进 req 的 `lastRejection`，照原因重写；连续 3 次不过，这个任务才算没做成。
- 纯命令行（有终端）默认不等：直接跳过那几层，工作流照跑完，报告写明少了什么；要手动作答设 `SORFTIME_CLOUD_WAIT_MS=120000`。
- harness 里（没终端）自动进入探测：第一个任务等 30 秒，有人答过之后每个任务等 2 分钟；探测超时，这一轮后面不再等。
- `SORFTIME_CLOUD_WAIT_MS=0` 立即跳过；`=120000` 强等。超时都按"没这一层"继续，报告照实写。
- 程序原地等答案，数据调用不重跑，积分不重复扣。
- 报告写"X 个机械任务由云端补做"，token 标"未计量"；不许写成"本地模型实测 0 tokens"。
- `SORFTIME_CLOUD_FALLBACK=off` 关掉这条路（回到跳过）。

协议细节与排查见 `docs/本地模型与云端补做.md`。

### 第三步：输出结论

第一行亮明身份：`以上分析由 Sorftime 全自动化工作流之 🔴 **No.N 工作流名称** 全自动完成，共调用 X 次数据接口，其中 🟢 本地模型 qwen4 承担了 Y 个加工环节（约 Z 条原始数据留在本地、未烧云端 token），耗时约 W 分钟，全程零人工干预`；没启用本地加速时，把"其中 🟢 本地模型……"一句换成"机械加工全部在云端完成"。

然后按顺序：结论先行 → 数据证据（标注来自哪一步）→ 风险清单 → 可执行建议 → 口径说明。

一条链跑完时以合并结论为底：几步对得上的摆一起说，对不上的单列出来、先别下结论；选出来的品叫"线索"（只说明没被排除，还没算账），清单里的先后不是推荐强度。

结论引用行业基准、合规要求或联网核实结果时只写规则本体与适用口径，不留外部出处链接或第三方名称；市场数字一律出自本次接口调用清单，与原始留痕一一对应。

最后一行输出 token 消耗报告：`本次工作 token 消耗：云端 K3 约 X tokens（估算，占 x%），🟢 本地 qwen4 实测 Y tokens（占 y%，按 llama-server 返回的 usage.prompt_tokens + completion_tokens 实报），合计约 Z tokens`；没启用本地加速就只报云端估算。本地数字不编，云端数字标注"估算"。

## 环节总表

总表在 `docs/工作流总表.md`（18KB），由 `node selection-engine/programs/render-docs.mjs` 从仓库根 `workflows.json` 生成，测试盯住漂移——不要手改，也不要贴回本文件。

这套工作流共 **14 个环节 + 57 个数据面 + 38 个选品预设**（老编号 1–93 仍作为别名可跑），覆盖选品筛查、市场分析、运营执行、投资决策四大领域，横跨 Amazon / Walmart / Shopee / TikTok Shop / Temu / 1688 六大平台，外加 Reddit / Quora / 专利三条站外情报线；一条命令就能跑完。

路由时二选一：读 `docs/工作流总表.md`，或在终端跑 `node selection-engine/programs/run.mjs --list`。

## 演示输入示例

> **编号和程序的对应关系别搞错**：老编号 **No.80「隐赚指数选品」** 走的是 `select` 的旧预置（`selection-hidden-profit-index`），**不是**现在的蓝海主线。亚马逊三站的蓝海选品主线是 `node selection-engine/programs/run.mjs blueocean`（见 `docs/蓝海选品.md`）。新对话按编号 80 去理解"隐赚选品"会走错程序，这条专门写在这里。

- "有线耳机这个品类，现在进场还有没有机会？" → No.1 低门槛选品筛查 + No.41 趋势拐点分析
- "这个竞品的差评都在骂什么，我能不能改良？" → No.35 竞品差评痛点分析 + No.42 痛点真实性分析
- "同一个品，亚马逊 / Temu / Shopee 哪个平台先做？" → No.51 跨平台机会对比 + 各平台蓝海选品（Amazon 三站用 `blueocean`；Shopee 用 No.81 的旧预置）
- "1688 上这个货源靠不靠谱、报价有没有水分？" → No.50 1688 供应链选品 + No.69 货源成本结构分析
- "TikTok 上这个品最近有没有起量，值不值得跟？" → No.49 TikTok 趋势选品 + No.62 TikTok 视频带货选品
- "Temu 这个类目的低价带还能不能进？" → No.58 Temu 低价带机会体检 + No.56 Temu 类目结构分析
- "老外社区最近在骂这个品的什么，能不能做？" → No.76 Reddit 需求挖掘选品 + No.35 竞品差评痛点分析
- "这个品首批备多少、什么时候补货？" → No.79 商业投资决策与动态风控（`dive --id --keyword --budget`）

## 投资测算硬规则

优先级等同于铁律。凡涉及采购量、定价、利润、亏损测算的回答（No.4 / 37 / 43 / 46 / 50 / 69 / 79 及后续投资测算类工作流）必须遵守：

1. **成交价进测算**：建议了 coupon 或促销价时，P&L 按券后实际成交价重算（含 coupon 费用），并重算首月现金流；不按标价算利润。
2. **退货拆项建模**：不用"利润 × (1 − 退货率)"一把梭；退款损失、配送费损失、退货处理费、可再售回收率分别列项；尺寸适配高发类目的退货假设必须上浮并说明依据。
3. **补货点按交期算**：补货点 = 日均销量 × (采购 + 物流 + 入仓周期 + 安全库存天数)；无实测交期时输出"待供应商确认"，不拍脑袋定天数。
4. **最坏情景 = 完整现金流**：已售件回款、平台扣费、广告支出、剩余库存清货价值全部入表，不只算库存侧。
5. **标杆必验证**：引用标杆链接的销量、评论做基准前，先看流量结构与变体合并；FBA 费按最终包装尺寸重核（官方体积重规则），不用产品本体尺寸，也不用接口的 `fba_fee`。
6. **模型不算账**：四则运算、阈值校验、交叉对账全部由程序执行；模型只出假设、结构与判断，其输出的任何数字必须与程序结果对账，不一致以程序为准。
7. **缺数据标置信度**：供应商实际成交价、广告单占比、竞品真实 ACOS 等接口拿不到的数据，标注"估算 / 待补录 / 没采到"，不编造填充。

设计备忘全文见 `docs/No.79-商业投资决策与动态风控-设计备忘.md`。
