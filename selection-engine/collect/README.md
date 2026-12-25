# 卖家经验抓取器

给**任何用这套工作流的人**用的。不需要我的账号，不需要任何配置——只要装了 Node 就能跑。

```bash
# 知无不言：按板块抓提问正文
node selection-engine/collect/seller-voices.mjs --source wearesellers --board amazon --pages 2 --limit 20

# CocoLoop：按标签抓（它有 Shopee / Lazada / TikTok / Temu / Walmart 标签）
node selection-engine/collect/seller-voices.mjs --source cocoloop --tag shopee --pages 2 --limit 15

# 输出到自定义路径
node selection-engine/collect/seller-voices.mjs --source wearesellers --board tiktok --out my-cases.jsonl
```

抓完落在 `out/seller-voices/<源>-<日期>.jsonl`，一行一条，字段和 `data/cases/cases.jsonl` 一致。

---

## 为什么不需要账号

**提问正文是服务端渲染的**，静态 HTTP 就能拿。

**回复是 JS 动态渲染的，需要登录态**——这部分本脚本**不碰**。要抓回复，你自己登录后用浏览器看，或者用你惯用的工具导出。

设计上这是硬约束：源码里不许出现 cookie、token、账号、密码。测试会盯这一条。

---

## 三个源的真实情况（2026-11-27 实测）

| 源 | 状态 | 说明 |
|---|---|---|
| 知无不言 | ✅ 可用 | 板块编号：amazon=1、tiktok=81、temu=79、ebay=71、aliexpress=88、shein=93 |
| CocoLoop | ✅ 可用 | 标签名直接传，如 `shopee` / `lazada` / `tiktok` / `temu` / `walmart` |
| Reddit | ❌ 403 | Reddit 现在拦死无认证请求。试过官方推荐 UA 格式、old.reddit、加 Accept 头，三种都 403 |

Reddit 要抓只有两条路：自己注册 Reddit app 走 OAuth，或者自己导出数据再用 `parseReddit()` 解析。**别对着 403 反复重试。**

---

## 抓来的数据怎么用

两条路：

**一、人工提炼成规则。** 这是 `selection-engine/knowledge/` 下那几份文件的来源方式。比如货源判断那 9 条规则，就是从 177 条货源帖里提炼的。抓一批读一遍，把反复出现的共识写进 `knowledge/` 对应文件，标上"来源：卖家语料 N 条"。

**二、替换本机语料。** 把 `data/cases/cases.jsonl` 换成你抓的版本，然后按新语料重新核对规则。注意别直接覆盖——先备份。

---

## 合规与礼貌

- **只抓公开页面**，不绕登录、不绕付费墙
- 默认每次请求间隔 **1.5 秒**（`--delay` 可调，调小请自重）
- 不抓个人主页、不抓私信、不做高频轮询
- 抓下来的内容**版权归原作者**，只做判断提炼，**不要原文转载**
- 站点结构会变，抓不到先看是不是改版了，别怪脚本

---

## 参数

```
--source    wearesellers | cocoloop | reddit（必填）
--board     知无不言板块（默认 amazon）
--tag       CocoLoop 标签（默认 shopee）
--q         Reddit 搜索词（reddit 必填）
--filter    只保留标题命中这些词的帖，逗号分隔（站点定向用，如 --filter="日本,JP,日亚"）
--pages     翻几页列表（默认 1）
--limit     最多取几篇正文（默认 20 / cocoloop 15）
--delay     请求间隔毫秒（默认 1500）
--out       输出路径（默认 out/seller-voices/<source>-<日期>.jsonl）
```

---

## 站点定向（日本站 / 欧洲站）

知无不言**没有日本站、欧洲站的独立板块**，这类帖子混在 amazon 板块里。

用 `--filter` 按标题筛：

```bash
# 日本站
node selection-engine/collect/seller-voices.mjs --source wearesellers --board amazon --filter "日本,JP,日亚" --pages 3

# 欧洲站
node selection-engine/collect/seller-voices.mjs --source wearesellers --board amazon --filter "欧洲,德国,英国,DE,UK" --pages 3
```

**现实预期：筛出来的会很少。** 实测抓 2 页 amazon 板块（约 40 帖），日本站只命中 1 篇。

这不是工具不行，是这类内容本来就少——多数卖家做美国站。要做日/欧站的知识，得同时看官方文档和当地卖家社区，光靠中文论坛补不齐。

---

## 已知限制

- **只抓提问，不抓回复。** 回复往往比提问值钱，但需要登录态。
- **字段不一定齐。** 知无不言和 CocoLoop 的列表页不给点赞数，所以 `upvotes` 多为 0。
- **正文有截断。** 单篇最多 4000 字，超了会切。
- **站点改版就会挂。** 解析规则是对着 2026-11-27 的页面写的；抓不到时先打开页面看一眼结构变没变。
