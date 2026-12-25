// seller-voices.mjs — 卖家经验抓取器（2026-11-27 建）
//
// 用途：
//   knowledge/ 下的货源判断、退货归因、失败模式，规则都是从真实卖家帖子里提炼的。
//   但那些语料是本机主人用自己账号抓的——**别人拿不到，也不该拿**。
//   所以这里给一个"谁都能跑"的抓取器：只抓公开内容，不读任何账号、不碰任何凭证。
//
// ⚠️ 零凭证是硬设计，不是偷懒：
//   知无不言和 CocoLoop 的**提问正文服务端渲染**，静态 HTTP 就能拿；
//   只有"回复"是 JS 动态渲染，那部分需要登录态——本脚本不碰，留给用户自己用浏览器看。
//   **不要**往这里加 cookie/token 参数。要抓登录内容，就自己导出来喂给 --input。
//
// 用法（仓库根目录）：
//   node selection-engine/collect/seller-voices.mjs --source wearesellers --board amazon --pages 2
//   node selection-engine/collect/seller-voices.mjs --source cocoloop --tag shopee --pages 2
//   node selection-engine/collect/seller-voices.mjs --source reddit --q "amazon return rate" --limit 30
//   node selection-engine/collect/seller-voices.mjs --source wearesellers --board tiktok --out my-cases.jsonl
//
// 输出：标准 cases.jsonl（一行一条），字段与 knowledge/supplier-diligence.mjs 引用的语料一致，
//       可以直接拿去做人工提炼，或替换本机的 data/cases/cases.jsonl。
//
// 合规与礼貌：
//   - 只抓公开页面，不绕任何登录/付费墙
//   - 每次请求间隔 1.5 秒（可调），别把人网站打挂
//   - 遵守 robots 精神：不抓个人主页、不抓私信、不做高频轮询
//   - 抓下来的内容版权归原作者，**只做提炼，不要原文转载**

import {isMainModule} from '../platforms/core/is-main.mjs';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, resolve as resolvePath} from 'node:path';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
/** 只允许这三个域名：防止脚本被当成任意地址的抓取器（SSRF）。 */
export const ALLOWED_HOSTS = Object.freeze([
  'www.wearesellers.com',
  'wearesellers.com',
  'ask.cocoloop.cn',
  'www.reddit.com',
  'reddit.com',
]);
/** 知无不言板块 → category 编号（2026-11-02 实测）。 */
export const WEARESELLERS_BOARDS = Object.freeze({
  amazon: 1,
  tiktok: 81,
  temu: 79,
  ebay: 71,
  aliexpress: 88,
  shein: 93,
});
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** URL 白名单校验。任何不在 ALLOWED_HOSTS 里的地址直接拒——不做"通用网页抓取器"。 */
export function assertAllowed(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`不是合法 URL：${String(url).slice(0, 80)}`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`只允许 http(s)：${u.protocol}`);
  if (!ALLOWED_HOSTS.includes(u.hostname)) {
    throw new Error(`域名不在白名单：${u.hostname}（只允许 ${ALLOWED_HOSTS.join('/')}）`);
  }
  return u;
}
/** 极简 HTML → 文本。够用就好，不引依赖。 */
export function stripHtml(html) {
  return String(html ?? '')
    .replace(/<(script|style)[^>]*>.*?<\/\1>/gis, ' ')
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/[ \t]+/g, ' ')
    .trim();
}
/**
 * 解析知无不言板块列表页 → [{qid, title}]。
 * 真实结构：`<a href="https://www.wearesellers.com/question/122361" ...>标题</a>`
 */
export function parseWearesellersList(html) {
  const out = [];
  const seen = new Set();
  const re = /href="[^"]*\/question\/(\d{4,8})"[^>]*>([^<]{4,120})</gi;
  for (const m of String(html ?? '').matchAll(re)) {
    const qid = m[1];
    if (seen.has(qid)) continue;
    const title = stripHtml(m[2]).slice(0, 160);
    if (!title) continue;
    seen.add(qid);
    out.push({qid, title});
  }
  return out;
}
/**
 * 解析知无不言帖子页 → {title, body}。
 * 正文优先 og:description（最稳），退回 question-detail / markitup-box。
 */
export function parseWearesellersPost(html) {
  const s = String(html ?? '');
  let title = '';
  const tm = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (tm)
    title = stripHtml(tm[1])
      .replace(/\s*-\s*知无不言.*$/i, '')
      .trim()
      .slice(0, 160);

  let body = '';
  const og = s.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i);
  if (og && og[1] && og[1].length > 30) body = stripHtml(og[1]);

  if (!body) {
    const det = s.match(/<div[^>]+class="[^"]*question-detail[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div/i);
    if (det) body = stripHtml(det[1]);
  }
  if (!body) {
    const box = s.match(/<div[^>]+class="[^"]*markitup-box[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (box) body = stripHtml(box[1]);
  }
  return {title, body: body.slice(0, 4000)};
}
/**
 * 解析 CocoLoop 列表页 → [{id, title}]。
 * 真实结构（2026-11-27 核）：`<a href="/questions/10231">标题</a>`
 * ⚠️ 是 **questions 复数**；之前写成 /question/ 直接 404。
 */
export function parseCocoloopList(html) {
  const out = [];
  const seen = new Set();
  // href 可能是 /questions/10231，也可能是完整 URL——两种都要认
  const re = /href=["'](?:https?:\/\/ask\.cocoloop\.cn)?\/questions\/(\d{3,20})["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of String(html ?? '').matchAll(re)) {
    const id = m[1];
    if (seen.has(id)) continue;
    const title = stripHtml(m[2]).slice(0, 160);
    if (title.length < 6) continue; // 太短的多半是"回复""查看"这类按钮文字
    seen.add(id);
    out.push({id, title});
  }
  return out;
}
/**
 * 解析 CocoLoop 详情页 → {title, body}。
 * 正文优先 `<meta name="description">`（注意是 name，不是 og:property），退回最长的内容容器；
 * `<article>` 里是回答，一起并进 body——回答往往比提问值钱。
 */
export function parseCocoloopPost(html) {
  const s = String(html ?? '');
  let title = '';
  const tm = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (tm) {
    title = stripHtml(tm[1])
      .replace(/\s*[-|｜]\s*CocoLoop.*$/i, '')
      .trim()
      .slice(0, 160);
  }

  let body = '';
  const meta = s.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);
  if (meta && meta[1]) body = stripHtml(meta[1]);

  // 回答（article）通常比提问长，也更有信息量
  const answers = [...s.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi)]
    .map((m) => stripHtml(m[1]))
    .filter((a) => a.length > 20)
    .slice(0, 5);

  if (!body) {
    const blocks = [...s.matchAll(/<div[^>]+class="[^"]*(?:content|post)[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)].map((m) =>
      stripHtml(m[1]),
    );
    body = blocks.sort((a, b) => b.length - a.length)[0] ?? '';
  }
  if (answers.length) body = [body, ...answers].filter(Boolean).join('\n---\n');
  return {title, body: body.slice(0, 4000)};
}
/** 解析 Reddit 公开 JSON（search.json / new.json）。零 key，走公开 API。 */
export function parseReddit(json) {
  const children = json?.data?.children ?? [];
  return children
    .map((c) => c?.data)
    .filter(Boolean)
    .map((d) => ({
      id: d.id,
      title: String(d.title ?? '').slice(0, 200),
      body: String(d.selftext ?? '').slice(0, 4000),
      author: d.author ?? null,
      upvotes: Number(d.ups ?? d.score ?? 0),
      subreddit: d.subreddit ?? null,
      url: d.permalink ? `https://www.reddit.com${d.permalink}` : null,
      created: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
    }))
    .filter((x) => x.title);
}
/** 统一成 cases.jsonl 的一行。字段对齐现有语料，方便混用。 */
export function toCaseRow({source, platformHint, lang, platform, url, title, body, author = null, upvotes = 0}) {
  return {
    id: `${source}-${String(url ?? title ?? '')
      .slice(-24)
      .replace(/[^\w]/g, '')}`,
    source,
    platform_hint: platformHint ?? null,
    lang: lang ?? (source === 'reddit' ? 'en' : 'zh'),
    platform: platform ?? null,
    url: url ?? null,
    thread_title: String(title ?? '').slice(0, 200),
    author: author ?? null,
    upvotes: Number(upvotes) || 0,
    text: String(body ?? '').slice(0, 4000),
    numbers: [],
  };
}
export async function httpGet(url, {timeoutMs = 25000} = {}) {
  assertAllowed(url);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {'User-Agent': USER_AGENT, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'},
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}：${url.slice(0, 90)}`);
    const buf = Buffer.from(await res.arrayBuffer());
    // 中文站常见 gb2312，try utf-8 再退 gbk
    const utf8 = buf.toString('utf8');
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return utf8;
    }
  } finally {
    clearTimeout(t);
  }
}
/**
 * 抓知无不言：板块列表 → 逐帖取正文。
 * @param {object} [opts]
 * @param {string[]} [opts.filter] 只保留标题命中这些关键词的帖子（站点定向用，如 ['日本','JP']）
 * @returns {Promise<object[]>} cases 行
 */
export async function scrapeWearesellers({
  board = 'amazon',
  pages = 1,
  limit = 20,
  delayMs = 1500,
  filter = [],
  log = () => {},
} = {}) {
  const cid = WEARESELLERS_BOARDS[board];
  if (!cid) throw new Error(`未知板块 ${board}，可选 ${Object.keys(WEARESELLERS_BOARDS).join('/')}`);
  const kw = (Array.isArray(filter) ? filter : String(filter ?? '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const pairs = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page += 1) {
    const url = `https://www.wearesellers.com/category-${cid}${page > 1 ? `?page=${page}` : ''}`;
    log(`列表 ${url}`);
    try {
      const html = await httpGet(url);
      for (const p of parseWearesellersList(html)) {
        if (seen.has(p.qid)) continue;
        // 关键词筛选（2026-11-27 加）：日本站/欧洲站的帖子混在 amazon 板块里，没有专门板块，
        // 只能抓全量再按标题筛——筛不到就是没有，别硬凑。
        if (kw.length && !kw.some((k) => p.title.includes(k))) continue;
        seen.add(p.qid);
        pairs.push(p);
      }
    } catch (err) {
      log(`列表失败（跳过）：${String(err.message).slice(0, 100)}`);
    }
    await sleep(delayMs);
  }
  if (kw.length) log(`关键词筛选 [${kw.join(',')}] → 命中 ${pairs.length} 篇`);

  const rows = [];
  for (const p of pairs.slice(0, limit)) {
    const url = `https://www.wearesellers.com/question/${p.qid}`;
    try {
      const html = await httpGet(url);
      const post = parseWearesellersPost(html);
      rows.push(
        toCaseRow({
          source: 'wearesellers',
          platformHint: '跨境卖家经历',
          lang: 'zh',
          platform: board,
          url,
          title: post.title || p.title,
          body: post.body,
        }),
      );
      log(`✓ ${p.qid} ${String(post.title || p.title).slice(0, 40)}`);
    } catch (err) {
      log(`✗ ${p.qid}：${String(err.message).slice(0, 80)}`);
    }
    await sleep(delayMs);
  }
  return rows;
}
/** 抓 CocoLoop：标签页 → 逐帖取正文。URL 结构 2026-11-27 实测校准（/tags/ 与 /questions/，都是复数）。 */
export async function scrapeCocoloop({tag = 'shopee', pages = 1, limit = 15, delayMs = 1500, log = () => {}} = {}) {
  const list = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page += 1) {
    const url = `https://ask.cocoloop.cn/tags/${encodeURIComponent(tag)}${page > 1 ? `?page=${page}` : ''}`;
    log(`列表 ${url}`);
    try {
      const html = await httpGet(url);
      for (const p of parseCocoloopList(html)) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        list.push(p);
      }
    } catch (err) {
      log(`列表失败（跳过）：${String(err.message).slice(0, 100)}`);
    }
    await sleep(delayMs);
  }

  const rows = [];
  for (const p of list.slice(0, limit)) {
    const url = `https://ask.cocoloop.cn/questions/${p.id}`;
    try {
      const html = await httpGet(url);
      const post = parseCocoloopPost(html);
      rows.push(
        toCaseRow({
          source: 'cocoloop',
          platformHint: '中文跨境电商论坛·CocoLoop',
          lang: 'zh',
          platform: tag,
          url,
          title: post.title || p.title,
          body: post.body,
        }),
      );
      log(`✓ ${p.id} ${String(post.title || p.title).slice(0, 40)}`);
    } catch (err) {
      log(`✗ ${p.id}：${String(err.message).slice(0, 80)}`);
    }
    await sleep(delayMs);
  }
  return rows;
}
/**
 * 抓 Reddit：走公开 JSON API，零 key。
 *
 * ⚠️ 2026-11-27 实测：Reddit 对**无认证**请求一律 403（试过官方推荐 UA 格式、old.reddit、加 Accept 头，
 *    三种都 403）。所以这条目前大概率不通——**不绕、不假装能用**。
 *    要抓 Reddit 有两条正路：① 自己注册 Reddit app 走 OAuth；② 自己导出数据后用本脚本的解析函数处理。
 *    这里保留实现与解析，是因为数据格式稳定：哪天 Reddit 放开、或你加了 OAuth，这一段还能直接用。
 */
export async function scrapeReddit({q = '', limit = 25, delayMs = 1500, log = () => {}} = {}) {
  if (!q) throw new Error('Reddit 抓取需要 --q（关键词）');
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(q)}&sort=relevance&t=year&limit=${Math.min(limit, 100)}`;
  log(`搜索 ${url}`);
  let raw;
  try {
    raw = await httpGet(url);
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (/HTTP 403/.test(msg)) {
      throw new Error(
        'Reddit 对无认证请求返回 403（2026-11-27 实测，换 UA / old.reddit / 加 Accept 都过不了）。\n' +
          '  可行的替代：① 自己注册 Reddit app 走 OAuth 再来抓；② 自己导出 Reddit 数据，用本脚本的 parseReddit() 解析。\n' +
          '  在解决之前请用 --source wearesellers 或 cocoloop —— 别在这里反复重试，只会继续 403。',
        {cause: err},
      );
    }
    throw err;
  }
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('Reddit 返回的不是 JSON（可能被限流或要求登录）——换关键词或稍后再试');
  }
  await sleep(delayMs);
  return parseReddit(json)
    .slice(0, limit)
    .map((p) =>
      toCaseRow({
        source: 'reddit',
        platformHint: '海外卖家经历',
        lang: 'en',
        platform: p.subreddit ?? null,
        url: p.url,
        title: p.title,
        body: p.body,
        author: p.author,
        upvotes: p.upvotes,
      }),
    );
}

/**
 * 落盘成 jsonl。**默认只写一个文件，不覆盖任何现有语料**——覆盖是用户自己的决定。
 * 目录不存在会自动建（2026-11-27 真跑踩的：不建目录直接 ENOENT）。
 */
export function writeCases(rows, outPath) {
  const lines = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  mkdirSync(dirname(outPath), {recursive: true});
  writeFileSync(outPath, lines, 'utf8');
  return {count: rows.length, path: outPath};
}
export const HELP = `卖家经验抓取器（零凭证：只抓公开页面，不登录、不读任何账号信息）

  node selection-engine/collect/seller-voices.mjs --source wearesellers --board <板块> [--pages 2] [--limit 20]
  node selection-engine/collect/seller-voices.mjs --source cocoloop --tag <标签> [--pages 2] [--limit 15]
  node selection-engine/collect/seller-voices.mjs --source reddit --q "<关键词>" [--limit 25]

参数：
  --source    wearesellers | cocoloop | reddit（必填）
  --board     知无不言板块：${Object.keys(WEARESELLERS_BOARDS).join(' / ')}（默认 amazon）
  --tag       CocoLoop 标签：shopee / lazada / tiktok / temu / walmart 等（默认 shopee）
  --q         Reddit 搜索词（reddit 必填）
  --filter    只保留标题命中这些词的帖（逗号分隔，站点定向用，如 --filter="日本,JP"）
  --pages     翻几页列表（默认 1）
  --limit     最多取几篇正文（默认 20）
  --delay     每次请求间隔毫秒（默认 1500；调小请自重）
  --out       输出路径（默认 out/seller-voices/<source>-<日期>.jsonl）

说明：
  · 只抓**提问正文**。回复是 JS 动态渲染，要登录态——本脚本不碰，留给你自己用浏览器看。
  · 抓下来的内容版权归原作者；用于提炼判断，不要原文转载。
  · 抓完的 jsonl 可以直接给 knowledge/ 那几份规则做人工更新，替换本机语料也可以。
`;
/** CLI 入口。返回 null 表示已处理（help/错误），便于测试直接调各 scrape 函数。 */
export async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
    args[k] = v;
  }
  if (args.help) {
    console.log(HELP);
    return null;
  }
  const source = args.source;
  if (!source) {
    console.log(HELP);
    throw new Error('缺 --source');
  }

  const log = (m) => console.log(`[voices] ${m}`);
  const delayMs = Number(args.delay ?? 1500);
  const opt = {
    pages: Number(args.pages ?? 1),
    limit: Number(args.limit ?? (source === 'cocoloop' ? 15 : 20)),
    delayMs,
    log,
  };

  let rows;
  if (source === 'wearesellers')
    rows = await scrapeWearesellers({...opt, board: args.board ?? 'amazon', filter: args.filter ?? []});
  else if (source === 'cocoloop') rows = await scrapeCocoloop({...opt, tag: args.tag ?? 'shopee'});
  else if (source === 'reddit') rows = await scrapeReddit({...opt, q: args.q});
  else throw new Error(`未知 --source：${source}（wearesellers / cocoloop / reddit）`);

  const day = new Date().toISOString().slice(0, 10);
  const out = resolvePath(String(args.out ?? `out/seller-voices/${source}-${day}.jsonl`));
  const {count, path} = writeCases(rows, out);
  log(`写入 ${count} 条 → ${path}`);
  if (!count) log('一条都没抓到：检查网络、板块/标签是否存在，或稍后再试（别连续重试）');
  return {count, path};
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(`[voices] ${err?.message ?? err}`);
    process.exit(1);
  });
}
