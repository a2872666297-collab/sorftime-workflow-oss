// seller-voices.test.mjs — 卖家经验抓取器的离线回归测试（2026-11-27 建）
//
// 被审查的硬要求（这个文件对外分发，安全与合规要求比内部代码更死）：
//
//   1. **零凭证**：不许出现 cookie / token / 账号 / 密码这类参数或代码路径。
//      别人用这套工作流时不该碰到原作者的任何账号信息。
//   2. **域名白名单**：只允许三个站，任何其它域名直接拒——防止脚本变成通用抓取器（SSRF）。
//   3. **只抓公开内容**：回复需要登录态，本脚本不碰。
//   4. **测试完全离线**：只测解析与校验，不发一个真实请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

import {
  ALLOWED_HOSTS,
  WEARESELLERS_BOARDS,
  assertAllowed,
  parseCocoloopList,
  parseCocoloopPost,
  parseReddit,
  parseWearesellersList,
  parseWearesellersPost,
  stripHtml,
  toCaseRow,
  writeCases,
} from '../collect/seller-voices.mjs';
import {tempDir} from './_tmpdir.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '../collect/seller-voices.mjs');

test('零凭证：源码里不许出现 cookie / token / 账号参数', () => {
  const src = readFileSync(SRC, 'utf8');
  // 允许出现"不碰凭证"这类说明文字，但不许有实际的凭证读取/传参代码
  const forbidden = [
    /readFileSync\([^)]*cookie/i,
    /readFileSync\([^)]*\.secret/i,
    /process\.env\.[A-Z_]*(TOKEN|COOKIE|PASSWORD|SECRET)/,
    /headers:\s*\{[^}]*\bcookie\b/i,
    /--(cookie|token|password|account|user|pass)\b/i,
  ];
  for (const re of forbidden) {
    assert.doesNotMatch(src, re, `源码里出现了凭证相关代码：${re}`);
  }
  // 必须显式声明"零凭证"这个设计
  assert.match(src, /零凭证|不读任何账号/, '要写明零凭证是设计，不是遗漏');
});

test('域名白名单：只放三个站，别的一律拒', () => {
  assert.deepEqual([...ALLOWED_HOSTS].sort(), [
    'ask.cocoloop.cn',
    'reddit.com',
    'wearesellers.com',
    'www.reddit.com',
    'www.wearesellers.com',
  ]);

  // 放行
  for (const u of [
    'https://www.wearesellers.com/category-1',
    'https://ask.cocoloop.cn/t/shopee',
    'https://www.reddit.com/search.json?q=x',
  ]) {
    assert.doesNotThrow(() => assertAllowed(u), u);
  }

  // 拒绝：外部域名 / 内网地址 / 非 http
  for (const bad of [
    'https://example.com/x',
    'http://127.0.0.1:10086/command',
    'http://localhost/x',
    'file:///etc/passwd',
    'ftp://www.wearesellers.com/x',
    'not a url',
  ]) {
    assert.throws(() => assertAllowed(bad), `应该拒绝：${bad}`);
  }
});

test('知无不言列表解析：qid + 标题，去重，跳过空标题', () => {
  const html = `
    <a href="https://www.wearesellers.com/question/122361">亚马逊退货率高怎么办，求分析</a>
    <a href="/question/122218">TikTok 小店选品思路</a>
    <a href="https://www.wearesellers.com/question/122361">重复的应该被去重</a>
    <a href="/question/999999">x</a>
    <a href="/other/link/123">不是帖子</a>
  `;
  const list = parseWearesellersList(html);
  assert.equal(list.length, 2, '重复条目和过短标题都要过滤');
  assert.deepEqual(
    list.map((x) => x.qid),
    ['122361', '122218'],
  );
  assert.match(list[0].title, /亚马逊退货率/);

  // 空输入不许崩
  assert.deepEqual(parseWearesellersList(''), []);
  assert.deepEqual(parseWearesellersList(null), []);
});

test('知无不言帖子解析：og:description 优先，退回 question-detail，标题去掉站名后缀', () => {
  const withOg = `<html><head><title>退货率 20% 还能做吗 - 知无不言跨境电商社区</title>
    <meta property="og:description" content="我们做家居类目，最近退货率涨到 20%，想问问同行一般怎么降到 10% 以下，有没有实操经验" />
    </head><body></body></html>`;
  const a = parseWearesellersPost(withOg);
  assert.match(a.title, /退货率 20% 还能做吗/, '标题要去掉「- 知无不言…」后缀');
  assert.doesNotMatch(a.title, /知无不言/);
  assert.match(a.body, /退货率涨到 20%/, '要能从 og:description 拿到正文');

  const withDiv = `<html><head><title>工厂质检 - 知无不言</title></head><body>
    <div class="question-detail">工厂老是混不良品，我们开始每批全检，退货率明显下来了，这一步不能省</div><div>回复区</div>
    </body></html>`;
  const b = parseWearesellersPost(withDiv);
  assert.match(b.body, /工厂老是混不良品/, 'og 拿不到时要退回 question-detail');

  const empty = parseWearesellersPost('');
  assert.equal(empty.title, '');
  assert.equal(empty.body, '');
});

test('CocoLoop 解析：列表与详情都要能取（URL 是 /questions/ 复数）', () => {
  const list = parseCocoloopList(`
    <a href="/questions/10231">Shopee 新加坡站怎么起量</a>
    <a href="https://ask.cocoloop.cn/questions/10232">Lazada 物流踩坑记录</a>
    <a href="/questions/10231">重复的应去重</a>
    <a href="/questions/10233">太短</a>
  `);
  assert.equal(list.length, 2, '重复的去重、过短标题过滤');
  assert.deepEqual(
    list.map((x) => x.id),
    ['10231', '10232'],
  );

  const post = parseCocoloopPost(`<html><head><title>Shopee 起量经验 | CocoLoop</title>
    <meta name="description" content="做 Shopee 新加坡站半年，最关键的是选品和首图，广告只是放大器不是起量器，这个顺序搞反会烧很多钱" />
    </head><body><article>补一句：首图点击率差的话，再好的品也起不来，这个我们踩过大坑</article></body></html>`);
  assert.match(post.title, /Shopee 起量经验/);
  assert.doesNotMatch(post.title, /CocoLoop/, '标题要去掉站名');
  assert.match(post.body, /广告只是放大器/, '正文要从 meta name=description 拿');
  assert.match(post.body, /首图点击率/, '回答（article）也要并进正文——回答常常比提问值钱');

  assert.deepEqual(parseCocoloopList(''), []);
  assert.doesNotThrow(() => parseCocoloopPost(null));
});

test('Reddit 解析：公开 JSON 形状要对，缺字段不崩', () => {
  const json = {
    data: {
      children: [
        {
          data: {
            id: 'abc',
            title: 'Return rate too high',
            selftext: 'my returns hit 15%...',
            author: 'u1',
            ups: 42,
            subreddit: 'FulfillmentByAmazon',
            permalink: '/r/x/comments/abc/t/',
            created_utc: 1700000000,
          },
        },
        {data: {id: 'def', title: 'No body post', selftext: '', ups: 3}},
        {data: {id: 'ghi'}}, // 没标题的应被过滤
      ],
    },
  };
  const posts = parseReddit(json);
  assert.equal(posts.length, 2, '没标题的过滤掉');
  assert.match(posts[0].url, /reddit\.com\/r\/x/);
  assert.equal(posts[0].upvotes, 42);
  assert.match(posts[0].created, /^\d{4}-\d{2}-\d{2}/);

  assert.deepEqual(parseReddit({}), []);
  assert.deepEqual(parseReddit(null), []);
  assert.deepEqual(parseReddit({data: {children: []}}), []);
});

test('输出格式：字段对齐现有语料，能直接混用', () => {
  const row = toCaseRow({
    source: 'wearesellers',
    platformHint: '跨境卖家经历',
    lang: 'zh',
    platform: 'amazon',
    url: 'https://www.wearesellers.com/question/122361',
    title: '退货率 20% 还能做吗',
    body: '我们做家居类目…',
  });
  for (const k of [
    'id',
    'source',
    'platform_hint',
    'lang',
    'platform',
    'url',
    'thread_title',
    'author',
    'upvotes',
    'text',
    'numbers',
  ]) {
    assert.ok(k in row, `缺字段：${k}`);
  }
  assert.equal(row.source, 'wearesellers');
  assert.deepEqual(row.numbers, [], 'numbers 必须是空数组，不编');
  // 长文本要截断，别把整页塞进语料
  const long = toCaseRow({source: 'x', title: 't', body: 'a'.repeat(9000)});
  assert.equal(long.text.length, 4000);
});

test('HTML 清洗：脚本样式去掉，实体还原', () => {
  assert.equal(stripHtml('<p>a &amp; b</p>'), 'a & b');
  assert.equal(stripHtml('<script>evil()</script>正文'), '正文');
  assert.equal(stripHtml('a<br/>b'), 'a\nb');
  assert.equal(stripHtml(null), '');
});

test('落盘：写 jsonl，一行一条，不覆盖已有语料除非显式给路径', async () => {
  const {readFileSync: read} = await import('node:fs');
  const dir = tempDir('voices-');
  const out = join(dir, 'x.jsonl');
  const r = writeCases(
    [toCaseRow({source: 's', title: 't1', body: 'b1'}), toCaseRow({source: 's', title: 't2', body: 'b2'})],
    out,
  );
  assert.equal(r.count, 2);
  const lines = read(out, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.doesNotThrow(() => JSON.parse(lines[0]), '每行都必须是合法 JSON');
});

test('板块表：知无不言的板块编号别写错（写错就是抓到别人的板块）', () => {
  assert.equal(WEARESELLERS_BOARDS.amazon, 1);
  assert.equal(WEARESELLERS_BOARDS.tiktok, 81);
  assert.equal(WEARESELLERS_BOARDS.temu, 79);
  assert.ok(Object.keys(WEARESELLERS_BOARDS).length >= 5);
});
