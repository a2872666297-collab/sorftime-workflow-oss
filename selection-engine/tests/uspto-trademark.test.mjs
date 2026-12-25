// tests/uspto-trademark.test.mjs — 公开商标库查询与初筛（离线，0 积分、不发网络）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrademarkSearchBody,
  parseTrademarkResponse,
  assessTrademarkHits,
  suggestedNiceClasses,
  searchTrademarks,
  normalizeMark,
} from '../compliance/uspto-trademark.mjs';

test('查询体：mark 用 match，status=live 用 alive 过滤，class 补零', () => {
  const b = buildTrademarkSearchBody({mark: 'UHAPEER', niceClass: 8, status: 'live', size: 5});
  assert.equal(b.query.bool.must[0].match.wordmark, 'UHAPEER');
  assert.deepEqual(b.query.bool.filter[0], {term: {internationalClass: '008'}});
  assert.deepEqual(b.query.bool.filter[1], {term: {alive: true}});
  assert.equal(b.size, 5);
});

test('解析响应：非标准外壳和标准外壳都认', () => {
  const a = parseTrademarkResponse({
    hits: {
      totalValue: 2,
      hits: [
        {
          id: '1',
          source: {
            wordmark: 'FOO',
            ownerFullText: ['A'],
            alive: true,
            internationalClass: ['IC 020'],
            statusDescription: 'LIVE',
            goodsAndServices: 'trays',
          },
        },
      ],
    },
  });
  assert.equal(a.total, 2);
  assert.equal(a.hits[0].serial, '1');
  assert.equal(a.hits[0].alive, true);
  assert.deepEqual(a.hits[0].classes, ['IC 020']);
  const b = parseTrademarkResponse({hits: {total: {value: 1}, hits: [{_source: {wordmark: 'BAR', alive: false}}]}});
  assert.equal(b.hits[0].wordmark, 'BAR');
  assert.equal(parseTrademarkResponse(null).total, 0);
});

test('初筛：在册完全同名=high；在册包含词=medium；已死不响', () => {
  const r = assessTrademarkHits({
    mark: 'KATISYIO',
    niceClasses: ['20'],
    hits: [
      {serial: '1', wordmark: 'KATISYIO', alive: true, classes: ['IC 020'], status: 'REGISTERED', owner: [], goods: ''},
      {
        serial: '2',
        wordmark: 'KATISYIO HOME',
        alive: true,
        classes: ['IC 021'],
        status: 'REGISTERED',
        owner: [],
        goods: '',
      },
      {serial: '3', wordmark: 'KATISYIO', alive: false, classes: ['IC 020'], status: 'ABANDONED', owner: [], goods: ''},
      {serial: '4', wordmark: 'OTHER', alive: true, classes: ['IC 020'], status: 'REGISTERED', owner: [], goods: ''},
    ],
  });
  assert.equal(r.liveCount, 3);
  assert.equal(r.exactLive.length, 1);
  assert.equal(r.highRisk.length, 1);
  assert.equal(r.mediumRisk.length, 1);
  assert.equal(r.rows.find((x) => x.serial === '3').live, false);
});

test('相关分类建议：珠宝/皮革/工具各给参考类别', () => {
  assert.ok(suggestedNiceClasses('Velvet Jewelry Drawer Organizer Trays').includes('20'));
  assert.ok(suggestedNiceClasses('Leather Crafting Kit').includes('8'));
  assert.ok(suggestedNiceClasses('Something Unknown').length >= 3);
});

test('网络：200 解析、403 报 WAF、非 JSON 报错、超时不抛', async () => {
  const okFetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({hits: {totalValue: 1, hits: [{id: '1', source: {wordmark: 'FOO', alive: true}}]}}),
  });
  const ok = await searchTrademarks({mark: 'FOO', fetchImpl: okFetch});
  assert.equal(ok.ok, true);
  assert.equal(ok.total, 1);
  assert.equal(ok.hits[0].wordmark, 'FOO');

  const waf = await searchTrademarks({mark: 'FOO', fetchImpl: async () => ({ok: false, status: 403})});
  assert.equal(waf.ok, false);
  assert.match(waf.error, /waf/);

  const html = await searchTrademarks({
    mark: 'FOO',
    fetchImpl: async () => ({ok: true, status: 200, text: async () => '<html>challenge</html>'}),
  });
  assert.equal(html.ok, false);

  const boom = await searchTrademarks({
    mark: 'FOO',
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(boom.ok, false);
  assert.match(boom.error, /network down/);
});

test('归一化：大小写和标点不影响比对', () => {
  assert.equal(normalizeMark('UHA-PEER 88PCS'), 'uha peer 88pcs');
});
