// select-term-direction.test.mjs — 卖家点的产品词就是方向词（2026-12-08）
//
// 由来：链上真跑，卖家问"收纳这一类，亚马逊和沃尔玛哪个先做"，ask.json 里 term 写了 "storage organizer"，
// 两个平台的选品却都没按这个词找：亚马逊那步按站点词表盲扫（扫到"跳绳""毛巾夹子"），沃尔玛那步扫热词榜。
// 原因：只有标了 directionsFromTerm 的预设才把 --term 当方向词，其余预设拿着 --term 照旧盲扫。
// 这里钉死：给了产品词就按它找；给了 --directions、或预设自带方向词 / 指定了词来源的，照旧。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {termDirection} from '../programs/select/direction-words.mjs';
import {SELECT_PRESETS} from '../programs/select/presets.mjs';

test('给了产品词、没给 --directions、预设没自带方向词 → 这个词（小写、去空格）就是方向词', () => {
  assert.equal(
    termDirection({term: 'Storage Organizer ', preset: SELECT_PRESETS['selection-white-label']}),
    'storage organizer',
  );
  assert.equal(termDirection({term: 'wired earphones'}), 'wired earphones');
  // 多个词的产品名照样是一个方向词（"搜类目"接口认长短语）
  assert.equal(termDirection({term: '4 tier wire shelving'}), '4 tier wire shelving');
});

test('卖家直接给了 --directions：以它为准，产品词不当方向词', () => {
  assert.equal(termDirection({term: 'storage organizer', hasDirectionsArg: true}), null);
});

test('预设自带方向词、或指定了词来源（热词榜 / Reddit）的：照预设走，产品词不当方向词', () => {
  assert.equal(
    termDirection({term: 'storage organizer', preset: SELECT_PRESETS['selection-standard']}),
    null,
    '预设自带 12 个方向词',
  );
  assert.equal(
    termDirection({term: 'storage organizer', preset: SELECT_PRESETS['walmart-hot-keyword-scan']}),
    null,
    '预设指定了热词榜',
  );
  assert.equal(
    termDirection({term: 'cat bowl', preset: SELECT_PRESETS['reddit-demand-mining']}),
    null,
    '词从 Reddit 挖，产品词另有用处',
  );
});

test('没给产品词、或给的是空白：没有方向词可用', () => {
  assert.equal(termDirection({}), null);
  assert.equal(termDirection({term: undefined}), null);
  assert.equal(termDirection({term: null}), null);
  assert.equal(termDirection({term: '   '}), null);
});

test('入口接上了：select.mjs 解析方向词时要调 termDirection（别只留一个没人用的函数）', () => {
  const src = readFileSync(new URL('../programs/select.mjs', import.meta.url), 'utf8');
  assert.match(
    src,
    /else if \(termDirection\(\{term: args\.term, hasDirectionsArg: args\.directions !== undefined, preset\}\)\)/,
  );
  assert.match(src, /directionSource = 'term'/);
  // 日志里"方向词 N 个（来源）"的那句，要能把"你点的产品词"这个来源说出来
  assert.match(src, /directionSource === 'term'\s*\?\s*'你点的产品词'/);
});
