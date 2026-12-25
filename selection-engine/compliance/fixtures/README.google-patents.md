# google-patents 夹具说明（2026-11-30 免费专利源）

| 文件 | 来源 | 参数 | 说明 |
|---|---|---|---|
| `google-patents.shower-caddy.json` | 2026-11-30 18:44 真实 HTTP 探测（Node fetch，普通 Chrome UA） | `GET https://patents.google.com/xhr/query?url=<encodeURIComponent('q="shower caddy"&country=US&type=DESIGN&num=10')>&exp=` | 真实响应 **HTTP 200 / application/json**：`results.total_num_results=236`、`total_num_pages=24`、`cluster[0].result[]` 10 条。为控制仓库体积，夹具只保留 **3 条**：`USD859879S1`（2019-09-17）保留完整字段；`USD972860S1`（2022-12-20）与 `USD568658S1`（2008-05-13）保留公开号/标题/日期/缩略图，priority/filing 置 null。日期故意不按倒序排，用来测"items 按公开日期倒序"。 |
| `google-patents.error-503.html` | 2026-11-30 18:57 真实 HTTP 响应原文（1103 字节） | 同上（连续探测约 15 次后触发） | **HTTP 503 / text/html**，正文是 Google 的 "We're sorry... your computer or network may be sending automated queries"。用来测"被限流时返回 HTML → ok:false，不抛、不当 0 命中"。 |

## 为什么这两份夹具重要

1. **免费源真的能用**：200 + JSON，`results.total_num_results` 和 `cluster[].result[].patent.publication_number / title / grant_date` 都在；不是猜的接口。
2. **免费源会限流**：实测连续约 17 次请求（含一组 4 并发）后 503 + HTML，20 秒后仍 503（本会话 12 分钟后复测仍 503）。所以模块必须把 503/HTML 当"源不可用"（ok:false），调用方并发 ≤4、失败不重试轰炸。
3. **免费源不返回法律状态**：响应里没有 `legal_status`/`status` 字段，items 的 `status` 只能是 `'unknown'`（未核）——不能当"已失效"用。

## 复现方式

```powershell
node -e "fetch('https://patents.google.com/xhr/query?url='+encodeURIComponent('q=\"shower caddy\"&country=US&type=DESIGN&num=10')+'&exp=',{headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',Accept:'application/json'}}).then(async r=>console.log(r.status, r.headers.get('content-type'), (await r.text()).slice(0,200)))"
```

> 别连发：一次探测就够；连续请求会被 503。仓库测试**不发网络**，全部用 `fetchImpl` 桩读这两份夹具。
