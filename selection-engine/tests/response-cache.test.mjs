// response-cache.test.mjs — 取数缓存：按天失效 + 结构版本（2026-11-27 新增的部分）
// 全程离线：只在临时目录里读写文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {CACHE_SCHEMA, readFresh, writeCache, slug} from '../platforms/core/response-cache.mjs';
import {tempDir} from './_tmpdir.mjs';

const dir = () => tempDir('sorftime-cache-');
/** 派生记录的路径形状（markets/ 下由代码映射出来的记录） */
const derivedPath = (d, name = 'm.json') => join(d, 'markets', '2026-11-27', name);
/** 原始回包的路径形状（boards/ 下是服务端原样返回） */
const rawPath = (d, name = 'b.json') => join(d, 'boards', '2026-11-27', name);
/** 绕过 writeCache 手写一个文件（用来模拟"升级前写入的旧记录"和坏文件） */
const writeRaw = (file, text) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
};

test('基本读写：写进去读得出来，payload 原样返回、不被时间戳污染', () => {
  const d = dir();
  const f = derivedPath(d);
  writeCache(f, {hello: 'world'});
  assert.deepEqual(readFresh(f), {hello: 'world'});
  assert.equal(readFresh(join(d, 'nope.json')), null);
});

// 这条是这次改造的正题：给 marketRecord 加字段后，缓存里还是旧结构，
// 程序读了一整天旧记录却看不出问题，只能手动挪缓存目录才验证成功。
test('派生记录带结构版本：版本对不上就当没缓存', () => {
  const d = dir();
  const f = derivedPath(d, 'market.json');
  writeCache(f, {reviewHeadroomPct: 6.4});

  // 同版本：命中
  assert.deepEqual(readFresh(f, {schema: CACHE_SCHEMA}), {reviewHeadroomPct: 6.4});
  // 换了版本（相当于 adapter 改了输出结构）：不命中，逼调用方重新拉
  assert.equal(readFresh(f, {schema: CACHE_SCHEMA + 1}), null);
  assert.equal(readFresh(f, {schema: CACHE_SCHEMA - 1}), null);
});

test('旧记录没有 schema 字段：派生路径下算作失效，原始回包路径照旧可用', () => {
  const d = dir();
  const legacy = derivedPath(d, 'old.json');
  writeRaw(legacy, JSON.stringify({savedAt: new Date().toISOString(), payload: {a: 1}}));
  assert.equal(readFresh(legacy), null, '升级前写入的派生记录必须失效，否则新字段永远读不到');

  // 原始回包由服务端定形状，不该因为我们的代码版本号被作废——那只会白花额度
  const raw = rawPath(d, 'board.json');
  writeRaw(raw, JSON.stringify({savedAt: new Date().toISOString(), payload: {data: [1, 2, 3]}}));
  assert.deepEqual(readFresh(raw, {schema: CACHE_SCHEMA + 99}), {data: [1, 2, 3]}, '原始回包不看结构版本');
});

// 只有我们映射的目录才校验版本：directions/（方向词→类目，TTL 30 天）这类原始回包一起作废，
// 会白烧几十个调用去重查方向词。这条锁住这个边界。
test('只有派生目录校验版本：directions / detail / search / top 这些原始回包要能继续用', () => {
  const d = dir();
  for (const dirName of ['directions', 'detail', 'search', 'top', 'boards']) {
    const f = join(d, dirName, 'x.json');
    writeRaw(f, JSON.stringify({savedAt: new Date().toISOString(), payload: {raw: dirName}}));
    assert.deepEqual(
      readFresh(f, {maxAgeDays: 30, schema: CACHE_SCHEMA + 99}),
      {raw: dirName},
      `${dirName}/ 是服务端原样返回的回包，不该被代码版本号作废`,
    );
  }
  // 而这三个目录是我们的映射结果，必须校验
  for (const dirName of ['markets', 'keywords', 'deep']) {
    const f = join(d, dirName, '2026-11-27', 'x.json');
    writeRaw(f, JSON.stringify({savedAt: new Date().toISOString(), payload: {mapped: dirName}}));
    assert.equal(readFresh(f), null, `${dirName}/ 是我们映射的记录，没有 schema 就该失效`);
  }
});

test('按天失效仍然有效：超过 maxAgeDays 就重新拉', () => {
  const d = dir();
  const f = derivedPath(d, 'aged.json');
  writeCache(f, {x: 1});
  const now = Date.now() + 3 * 86400000;
  assert.equal(readFresh(f, {maxAgeDays: 2, now}), null, '三天前的数据按两天 TTL 已经过期');
  assert.deepEqual(readFresh(f, {maxAgeDays: 5, now}), {x: 1});
  // 时间戳在未来（时钟回拨）：当没缓存，别拿未来的数据
  assert.equal(readFresh(f, {maxAgeDays: 5, now: Date.now() - 86400000}), null);
});

test('坏文件当没缓存，不抛错', () => {
  const d = dir();
  const f = derivedPath(d, 'broken.json');
  writeRaw(f, '{不是合法 JSON');
  assert.equal(readFresh(f), null);
  const f2 = derivedPath(d, 'empty.json');
  writeRaw(f2, JSON.stringify({savedAt: new Date().toISOString()}));
  assert.equal(readFresh(f2), null, '没有 payload 也算坏文件');
});

test('写盘格式：带 savedAt 与 schema，payload 独立一层', () => {
  const d = dir();
  const f = derivedPath(d, 'fmt.json');
  writeCache(f, {k: 'v'});
  const rec = JSON.parse(readFileSync(f, 'utf8'));
  assert.deepEqual(rec.payload, {k: 'v'});
  assert.equal(rec.schema, CACHE_SCHEMA);
  assert.ok(Number.isFinite(Date.parse(rec.savedAt)));
});

test('slug：中文会变空串，调用方要自己兜底', () => {
  assert.equal(slug('Desk Organizer'), 'desk-organizer');
  assert.equal(slug('收纳盒'), '');
  assert.equal(slug(null), '');
});
