// lead-images.test.mjs — 清单的图落盘、离线图墙、盖章。全程离线：
// 下载函数是注入的假件，不碰图片 CDN，更不碰 Sorftime；文件都写进临时目录。
import './_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {
  collectItems,
  downloadImages,
  fetchOne,
  renderGallery,
  safeName,
  stampReview,
  IMAGE_CONCURRENCY,
} from '../audit/lead-images.mjs';
import {tempDir} from './_tmpdir.mjs';

const res = (status, buf, type = 'image/jpeg') => ({
  ok: status < 400,
  status,
  headers: {get: (k) => (String(k).toLowerCase() === 'content-type' ? type : null)},
  body: {
    async *[Symbol.asyncIterator]() {
      yield buf;
    },
  },
});

const picks = () => ({
  day: '2026-12-08',
  leads: [
    {id: 'B0AAAAAAAA', title: 'Coat Hooks Heavy Duty, 6 Pack', image: 'https://m.media-amazon.com/images/I/aaa.jpg'},
    {id: 'B0BBBBBBBB', title: '没有图的品', image: null},
  ],
  crowded: [{id: 'B0CCCCCCCC', title: '类目难进的品', image: 'https://img.example.com/c.jpg?w=1000'}],
  backups: [{id: 'B0DDDDDDDD', title: '备胎的品', image: 'https://m.media-amazon.com/images/I/ddd._AC_SX679_.jpg'}],
});

test('下载一张图：成了带字节数；非图片、空响应、超大小都算失败；失败重试一次', async () => {
  const good = async () => res(200, Buffer.from([1, 2, 3]));
  assert.deepEqual(await fetchOne('https://x/a.jpg', {fetchImpl: good}), {
    ok: true,
    bytes: 3,
    buf: Buffer.from([1, 2, 3]),
  });

  // 第一次 500、第二次成：只重试一次
  let n = 0;
  const flaky = async () => {
    n += 1;
    if (n === 1) throw new Error('HTTP 500');
    return res(200, Buffer.from('ab'));
  };
  const r = await fetchOne('https://x/a.jpg', {fetchImpl: flaky});
  assert.equal(r.ok, true);
  assert.equal(n, 2);

  // 两次都失败：原因带回来
  const bad = async () => {
    throw new Error('HTTP 404');
  };
  const two = await fetchOne('https://x/a.jpg', {fetchImpl: bad});
  assert.equal(two.ok, false);
  assert.match(two.reason, /HTTP 404/);

  // 回的是网页不是图片：不收
  const html = await fetchOne('https://x/a.jpg', {
    fetchImpl: async () => res(200, Buffer.from('<html></html>'), 'text/html'),
  });
  assert.equal(html.ok, false);
  assert.match(html.reason, /不是图片/);

  // 空响应和超大小：都不收
  const empty = await fetchOne('https://x/a.jpg', {fetchImpl: async () => res(200, Buffer.alloc(0))});
  assert.equal(empty.ok, false);
  const big = await fetchOne('https://x/a.jpg', {fetchImpl: async () => res(200, Buffer.alloc(10)), maxBytes: 5});
  assert.equal(big.ok, false);
  assert.match(big.reason, /上限/);
});

test('图落盘：线索 + 类目难进 + 备胎都下到 images/<编号>.jpg；亚马逊地址换小图；没图的、失败的单独列出；图墙是离线的', async () => {
  const root = tempDir('lead-img-');
  const dir = join(root, '2026-12-08', 'images');
  const calls = [];
  const download = async (url, item) => {
    calls.push({url, id: item.id});
    if (item.id === 'B0CCCCCCCC') return {ok: false, reason: 'HTTP 500'};
    return {ok: true, buf: Buffer.from(`jpg-${item.id}`)};
  };
  const r = await downloadImages(picks(), {dir, day: '2026-12-08', download});
  assert.equal(r.stats.total, 4);
  assert.deepEqual(
    [r.stats.downloaded, r.stats.failed, r.stats.missing],
    [2, 1, 1],
    '三条带图的下成两条，类目难进那条失败；没图的一条单列',
  );
  // 文件真的在盘上
  assert.equal(readFileSync(join(dir, 'B0AAAAAAAA.jpg'), 'utf8'), 'jpg-B0AAAAAAAA');
  assert.equal(readFileSync(join(dir, 'B0DDDDDDDD.jpg'), 'utf8'), 'jpg-B0DDDDDDDD');
  assert.equal(existsSync(join(dir, 'B0BBBBBBBB.jpg')), false, '没图的品没有文件');
  // 亚马逊地址换成 300 宽的小图，别的地址原样
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      'https://m.media-amazon.com/images/I/aaa._AC_SX300_.jpg',
      'https://img.example.com/c.jpg?w=1000',
      'https://m.media-amazon.com/images/I/ddd._AC_SX300_.jpg',
    ],
  );
  // 图墙：同一目录上一级，格子固定大小，每格编号 + 标题 + 分组，图片是相对路径（离线能开）
  const html = readFileSync(join(root, '2026-12-08', 'lead-images.html'), 'utf8');
  assert.match(html, /src="images\/B0AAAAAAAA\.jpg"/);
  assert.match(html, /\.cell\{width:230px;height:330px/);
  assert.match(html, /Coat Hooks Heavy Duty, 6 Pack/);
  assert.match(html, /线索|备胎/);
  assert.doesNotMatch(html, /https?:\/\/m\.media-amazon\.com/, '图墙不引外链，断网也要能看');
  assert.match(html, /下载失败 <b>1<\/b>/);
  assert.match(html, /HTTP 500/);
  assert.match(html, /没图的 <b>1<\/b>/);
  assert.match(html, /B0BBBBBBBB/);
  assert.match(html, /不是"值得做"/);
  // 头部的章：还没盖
  assert.match(html, /图还没人看过/);
});

test('图落盘：并发不超过 4 个；下过的文件不重复下，--force 才重下', async () => {
  const root = tempDir('lead-img-');
  const dir = join(root, 'images');
  const items = Array.from({length: 6}, (_, i) => ({
    id: `B0AAAAAAA${i}`,
    title: `品${i}`,
    image: `https://x/${i}.jpg`,
  }));
  let inflight = 0;
  let max = 0;
  let calls = 0;
  const download = async () => {
    calls += 1;
    inflight += 1;
    max = Math.max(max, inflight);
    await new Promise((r) => setTimeout(r, 3));
    inflight -= 1;
    return {ok: true, buf: Buffer.from('x')};
  };
  const full = {...picks(), leads: items, crowded: [], backups: []};
  const r1 = await downloadImages(full, {dir, download});
  assert.equal(calls, 6);
  assert.ok(max <= IMAGE_CONCURRENCY, `同时最多 ${IMAGE_CONCURRENCY} 个，实测 ${max}`);
  assert.equal(r1.stats.downloaded, 6);
  // 重跑：全都已有，一张都不重下
  const r2 = await downloadImages(full, {dir, download});
  assert.equal(calls, 6);
  assert.equal(r2.stats.kept, 6);
  // --force：全部重下
  const r3 = await downloadImages(full, {dir, download, force: true});
  assert.equal(calls, 12);
  assert.equal(r3.stats.downloaded, 6);
});

test('collectItems：只收线索、类目难进、备胎；不碰的、剔除的、并掉的不看图', () => {
  const p = {
    leads: [{id: 'A', title: 'a', image: 'u1'}],
    crowded: [{id: 'C', title: 'c', image: 'u3'}],
    backups: [{id: 'D', title: 'd'}],
    dropped: [{id: 'X', title: 'x', image: 'ux'}],
    cut: [{id: 'Y', title: 'y', image: 'uy'}],
    dupes: [{id: 'Z', title: 'z', image: 'uz'}],
  };
  const items = collectItems(p);
  assert.deepEqual(
    items.map((x) => [x.id, x.group]),
    [
      ['A', '线索'],
      ['C', '类目难进'],
      ['D', '备胎'],
    ],
  );
  assert.deepEqual(collectItems(null), []);
});

test('safeName：编号里的怪字符换掉，别把文件名写坏', () => {
  assert.equal(safeName('B0AAAAAAAA'), 'B0AAAAAAAA');
  assert.equal(safeName('12,3/4.png'), '12_3_4.png');
});

test('renderGallery：纯函数出的和落盘的一致；有章时写"图已看过"加时间', () => {
  const items = [
    {id: 'A', title: 'a', group: '线索', status: 'ok', file: '/tmp/images/A.jpg'},
    {id: 'B', title: 'b', group: '备胎', status: 'failed', reason: '超时', image: 'https://x/b.jpg'},
  ];
  const plain = renderGallery({day: '2026-12-08', items});
  assert.match(plain, /图还没人看过/);
  const stamped = renderGallery({day: '2026-12-08', items, stamp: {reviewedAt: '2026-12-08T10:00:00Z'}});
  assert.match(stamped, /图已看过：2026-12-08T10:00:00Z/);
  assert.doesNotMatch(stamped, /图还没人看过/);
  // 标题里的尖括号要转义
  const sneaky = renderGallery({
    day: 'd',
    items: [{id: 'A', title: '<b>坏</b>', group: '线索', status: 'ok', file: 'A.jpg'}],
  });
  assert.doesNotMatch(sneaky, /<b>坏<\/b>/);
  assert.match(sneaky, /&lt;b&gt;坏&lt;\/b&gt;/);
});

test('盖章：没看过写"图还没人看过"，--reviewed 换成"图已看过"加时间；json 里记 reviewedAt；重盖不重复', () => {
  const root = tempDir('lead-stamp-');
  const mdPath = join(root, 'hidden-profit-picks.md');
  const jsonPath = join(root, 'hidden-profit-picks.json');
  writeFileSync(mdPath, '# 隐赚榜选品汇总（2026-12-08）\n\n正文在这。\n');
  writeFileSync(jsonPath, `${JSON.stringify({day: '2026-12-08', leads: [{id: 'A'}]}, null, 1)}\n`);

  const r = stampReview({mdPath, jsonPath});
  assert.equal(r.ok, true);
  let md = readFileSync(mdPath, 'utf8');
  assert.match(md, /> 图还没人看过：/);
  const lines = md.split('\n');
  assert.equal(
    lines.findIndex((l) => l.startsWith('# ')),
    0,
    '章在标题后面',
  );
  assert.equal((md.match(/^> 图(已看过|还没人看过)：/gm) ?? []).length, 1);
  assert.equal(JSON.parse(readFileSync(jsonPath, 'utf8')).imageReview.reviewedAt, null);

  stampReview({mdPath, jsonPath, reviewedAt: '2026-12-08T10:00:00.000Z'});
  md = readFileSync(mdPath, 'utf8');
  assert.match(md, /> 图已看过：2026-12-08T10:00:00\.000Z（lead-images 盖章/);
  assert.doesNotMatch(md, /图还没人看过/);
  assert.equal((md.match(/^> 图(已看过|还没人看过)：/gm) ?? []).length, 1, '重盖是替换，不是再插一行');
  assert.match(md, /正文在这/, '正文不动');
  const saved = JSON.parse(readFileSync(jsonPath, 'utf8'));
  assert.equal(saved.imageReview.reviewedAt, '2026-12-08T10:00:00.000Z');
  assert.deepEqual(saved.leads, [{id: 'A'}], '清单别的字段不动');
});

test('盖章：md 写不进不炸，照实返回；json 缺了也只写 md', () => {
  const root = tempDir('lead-stamp-');
  const mdPath = join(root, 'no-dir', 'x.md');
  const jsonPath = join(root, 'x.json');
  mkdirSync(root, {recursive: true});
  writeFileSync(jsonPath, '{"day":"d"}');
  const r = stampReview({mdPath, jsonPath});
  assert.equal(r.mdUpdated, false);
  assert.equal(r.jsonUpdated, true);
  assert.equal(r.ok, true);
  assert.equal(JSON.parse(readFileSync(jsonPath, 'utf8')).imageReview.reviewedAt, null);
});

test('清单行里没带主图、但之前下到本地的那张还在：直接用本地那张，不算"没图"（照记分牌登记找回来的线索就是这种）', async () => {
  const root = tempDir('lead-images-local-');
  const dir = join(root, 'images');
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'B0BBBBBBBB.jpg'), Buffer.from('old'));
  const r = await downloadImages(picks(), {
    dir,
    download: async () => {
      return {ok: true, buf: Buffer.from('new')};
    },
  });
  const byId = Object.fromEntries(r.items.map((x) => [x.id, x]));
  assert.equal(byId.B0BBBBBBBB.status, 'kept');
  assert.match(byId.B0BBBBBBBB.reason, /之前下到本地的那张/);
  assert.equal(r.stats.missing, 0);
  assert.equal(r.stats.kept, 1);
  assert.equal(readFileSync(join(dir, 'B0BBBBBBBB.jpg'), 'utf8'), 'old', '本地那张没被碰、也没重新下');
  assert.match(readFileSync(join(root, 'lead-images.html'), 'utf8'), /images\/B0BBBBBBBB\.jpg/, '图墙上照样有它');
});

test('--force 重下没成、本地原来那张还在：沿用原来那张，不挪进"下载失败"（2026-12-08：一张超时，图墙上那条就被挪走了，可图好好地在本地）', async () => {
  const one = {
    day: '2026-12-08',
    leads: [{id: 'B0AAAAAAAA', title: 'x', image: 'https://m.media-amazon.com/images/I/aaa.jpg'}],
  };
  const root = tempDir('lead-images-refail-');
  const dir = join(root, 'images');
  await downloadImages(one, {dir, download: async () => ({ok: true, buf: Buffer.from('first')})});
  const r = await downloadImages(one, {
    dir,
    force: true,
    download: async () => ({ok: false, reason: '15000ms 内没下完'}),
  });
  assert.equal(r.items[0].status, 'kept');
  assert.match(r.items[0].reason, /重下没成.*沿用之前下到本地的那张/);
  assert.equal(r.stats.failed, 0);
  assert.equal(readFileSync(join(dir, 'B0AAAAAAAA.jpg'), 'utf8'), 'first');
  // 本地没有那张、下载又没成：照旧算失败
  const r2 = await downloadImages(one, {
    dir: join(tempDir('lead-images-fail-'), 'images'),
    download: async () => ({ok: false, reason: 'HTTP 500'}),
  });
  assert.equal(r2.items[0].status, 'failed');
  assert.equal(r2.stats.failed, 1);
});
