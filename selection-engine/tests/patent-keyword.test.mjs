// patent-keyword.test.mjs — 官方源关键词专利检索（2026-12-01 平台修好后接入）
//
// 钉三件事：
//   1. 真实回包（30 条）能映射成 公开号/申请人/日期，且只留前 3 条（不把整包塞进报告）；
//   2. 没数据 / 没关键词都不抛异常，也不许在空关键词时发请求；
//   3. 流程里默认不查（0 次），开了才查前 N 个词，额度按 60/次计。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const calls = [];
fakeMcp((tool, args) => {
  calls.push({tool, args});
  if (tool !== 'patent_search_from_keyword') return undefined;
  return String(args.keyword).toLowerCase().includes('shower')
    ? fixture('patent.search_from_keyword.shower-caddy')
    : 'No data available.';
});

const {OFFICIAL_PATENT_CREDITS, fromPatentKeywordSearch, searchPatentsByKeyword} =
  await import('../compliance/patent-keyword.mjs');
const {parseProxySetting, resolveProxyUrl} = await import('../compliance/patent-screen.mjs');
const {screenCandidatesPatents} = await import('../programs/select/flow.mjs');

test('官方关键词专利检索：30 条真实回包 → 只留前 3 条，字段映射对得上', () => {
  const res = fromPatentKeywordSearch(fixture('patent.search_from_keyword.shower-caddy'), {keyword: 'shower caddy'});
  assert.equal(res.ok, true);
  assert.equal(res.total, 30, '实测一次回 30 条');
  assert.equal(res.items.length, 3, '只留前 3 条，别把整包塞进 select.json');
  assert.equal(res.items[0].publicationNo, 'US6520351B1');
  assert.equal(res.items[0].applicant, 'ZADRO, INC.');
  assert.equal(res.items[0].applicationDate, '2000-10-24');
  assert.equal(OFFICIAL_PATENT_CREDITS, 60, '计费口径写死 60 额度/次');
  assert.equal(tmp.length > 0, true);
});

test('官方关键词专利检索：查不到就说查不到，空关键词不发请求', async () => {
  const none = await searchPatentsByKeyword('no-such-thing-xyz');
  assert.equal(none.ok, false);
  assert.equal(none.total, 0);
  assert.match(String(none.note), /没有命中/);
  const before = calls.length;
  const empty = await searchPatentsByKeyword('   ');
  assert.equal(empty.ok, false);
  assert.equal(calls.length, before, '空关键词不许发请求');
});

test('流程接线：只对前 N 个有命中的词做官方核对，额度按 60/次计', async () => {
  const candidates = [
    {id: 'A1', mainKeyword: 'shower caddy'},
    {id: 'A2', mainKeyword: 'towel bar'},
    {id: 'A3', mainKeyword: 'soap dish'},
  ];
  const screen = async ({keyword}) => ({
    ok: true,
    source: 'google-patents',
    keyword,
    total: 5,
    riskLevel: 'medium',
    items: [{title: keyword}],
  });
  const seen = [];
  const searchOfficial = async (keyword) => {
    seen.push(keyword);
    return {ok: true, keyword, total: 30, items: [{publicationNo: 'US1'}]};
  };
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentKeywordLookups: 2},
    screen,
    searchOfficial,
  });
  assert.equal(summary.officialLookups, 2, '只查前 2 个词');
  assert.equal(summary.officialHits, 2);
  assert.equal(summary.officialCredits, 120, '2 次 × 60 额度');
  assert.deepEqual(seen, ['shower caddy', 'towel bar']);
  assert.ok(candidates[0].patentScreen.official.items.length);
  assert.equal(candidates[2].patentScreen.official, undefined, '第 3 个词不该查');
});

test('流程接线：默认一次都不查官方源（省钱是默认）', async () => {
  const candidates = [{id: 'A1', mainKeyword: 'shower caddy'}];
  const screen = async ({keyword}) => ({
    ok: true,
    source: 'google-patents',
    keyword,
    total: 5,
    riskLevel: 'medium',
    items: [],
  });
  let called = 0;
  const summary = await screenCandidatesPatents(candidates, {
    settings: {},
    screen,
    searchOfficial: async () => {
      called += 1;
      return {ok: true, total: 0, items: []};
    },
  });
  assert.equal(called, 0);
  assert.equal(summary.officialLookups, 0);
  assert.equal(summary.officialCredits, 0);
});

test('代理发现：环境变量优先，其次 Windows 系统代理；认不出的格式返回 null', () => {
  assert.equal(parseProxySetting('127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxySetting('http=127.0.0.1:8080;https=127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxySetting('socks5://127.0.0.1:7898'), null, '不走未实现的 socks');
  assert.equal(parseProxySetting(''), null);
  assert.equal(
    resolveProxyUrl({
      env: {HTTPS_PROXY: 'http://127.0.0.1:9000'},
      platform: 'win32',
      queryWinReg: () => '127.0.0.1:7897',
    }),
    'http://127.0.0.1:9000/',
  );
  assert.equal(
    resolveProxyUrl({env: {}, platform: 'win32', queryWinReg: () => '127.0.0.1:7897'}),
    'http://127.0.0.1:7897/',
  );
  assert.equal(resolveProxyUrl({env: {}, platform: 'linux'}), null);
});

test('免费专利源挂掉时：开了 --patent-keyword-lookups 就用官方源兜底并标清花费', async () => {
  const candidates = [
    {id: 'A1', mainKeyword: 'shower caddy'},
    {id: 'A2', mainKeyword: 'towel bar'},
    {id: 'A3', mainKeyword: 'soap dish'},
  ];
  const screen = async ({keyword}) => ({
    ok: false,
    source: 'unavailable',
    keyword,
    total: null,
    riskLevel: null,
    items: [],
    note: '请求超时（8000ms）',
  });
  const seen = [];
  const searchOfficial = async (keyword) => {
    seen.push(keyword);
    return {ok: true, keyword, total: keyword === 'shower caddy' ? 12 : 0, items: []};
  };
  const summary = await screenCandidatesPatents(candidates, {
    settings: {patentKeywordLookups: 2},
    screen,
    searchOfficial,
  });
  assert.equal(summary.ok, true, '官方兜底成功，整轮算查成');
  assert.equal(summary.source, 'official-patent-keyword');
  assert.equal(summary.officialLookups, 2);
  assert.equal(summary.officialHits, 1);
  assert.equal(summary.officialCredits, 120);
  assert.deepEqual(seen, ['shower caddy', 'towel bar']);
  assert.match(String(summary.note), /已改走官方专利接口兜底/);
});
