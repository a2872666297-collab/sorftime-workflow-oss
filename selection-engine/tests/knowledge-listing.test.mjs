// knowledge-listing.test.mjs — Listing 硬规则与流量归因（全程离线：纯函数，不发请求）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIAGNOSIS_ORDER,
  LISTING_FALLACIES,
  LISTING_HARD_RULES,
  TITLE_LIMITS,
  checkMainImage,
  checkTitle,
  listingAudit,
  renderListingNotes,
} from '../knowledge/listing-optimization.mjs';

test('Listing 知识自检：硬规则都有来源与后果，经验条目里不许出现百分比', () => {
  const a = listingAudit();
  assert.ok(a.ok, a.problems.join('；'));
  assert.ok(LISTING_HARD_RULES.length >= 6);
  // 语料是个人经历不是统计样本：这条自检就是防止谁一时手快写个"80% 的卖家…"
  assert.equal(
    /\d+\s*%/.test(JSON.stringify([...DIAGNOSIS_ORDER, ...LISTING_FALLACIES])),
    false,
    '经验条目里不许出现具体百分比',
  );
});

test('标题 75 字符线：到日子才按新线判，没到日子只说"上线后会不会过"', () => {
  const ok = checkTitle({title: 'a'.repeat(75), today: '2026-11-27'});
  assert.equal(ok.status, 'ok');
  assert.equal(ok.length, 75);

  const over = checkTitle({title: 'a'.repeat(76), today: '2026-11-27'});
  assert.equal(over.status, 'over');
  assert.equal(over.ok, false);
  assert.match(over.note, /超 1 个/);
  assert.match(over.note, /AI 推荐标题/);

  // 生效日之前：可以预警，但状态是 not_yet，不能当成"现在就违规"
  const before = checkTitle({title: 'a'.repeat(76), today: '2026-07-26'});
  assert.equal(before.status, 'not_yet');
  assert.match(before.note, /2026-07-27 才生效/);
});

test('标题：非亚马逊平台不许套亚马逊的 75 字符', () => {
  for (const platform of ['walmart', 'shopee', 'tiktok', 'temu']) {
    const r = checkTitle({title: 'a'.repeat(200), platform, today: '2026-11-27'});
    assert.equal(r.status, 'unknown', `${platform} 本次没核实上限，就该是 unknown`);
    assert.equal(r.ok, null);
    assert.match(r.note, /不套亚马逊的 75/);
  }
  assert.equal(TITLE_LIMITS.amazon.chars, 75);
  assert.equal(TITLE_LIMITS.walmart, null, '没核实的平台要留 null，不许填个像模像样的数');
});

test('标题：空标题判不了，不是"合规"', () => {
  const r = checkTitle({title: '   ', today: '2026-11-27'});
  assert.equal(r.status, 'empty');
  assert.equal(r.ok, null);
});

test('主图硬项：白底 / 85% 填充 / 1000px / 不许有字', () => {
  const bad = checkMainImage({whiteBackground: false, fillPct: 60, longestPx: 800, hasText: true});
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.findings.map((f) => f.id),
    ['bg', 'fill', 'px', 'text'],
  );
  assert.match(bad.findings[1].msg, /低于 85% 下限/);

  assert.equal(checkMainImage({whiteBackground: true, fillPct: 85, longestPx: 1000, hasText: false}).ok, true);

  // 一项都没给：判不了，不许说"合规"
  const none = checkMainImage({});
  assert.equal(none.ok, false);
  assert.equal(none.checked, 0);
  assert.match(none.note, /判不了/);
});

// 这条来自语料里 44★ 那条：产品、价格、页面都差不多，销量却差几倍——
// 结论是先去比流量入口和有效成交词，页面排最后。顺序错了，改一百遍主图也没用。
test('归因顺序：流量入口在前，页面排最后', () => {
  const keys = DIAGNOSIS_ORDER.map((s) => s.key);
  assert.deepEqual(keys, ['trafficEntries', 'keywordQuality', 'organicOrderShare', 'page']);
  assert.equal(DIAGNOSIS_ORDER.at(-1).key, 'page', '页面必须是最后一步');
  assert.ok(
    DIAGNOSIS_ORDER.every((s) => s.why && s.ask),
    '每一步都要写"为什么"和"怎么问"',
  );
});

test('常见误区：涵盖了"词多所以卖得好""卖不动先改图"这两种最贵的错', () => {
  const ids = LISTING_FALLACIES.map((f) => f.id);
  assert.ok(ids.includes('word-count'));
  assert.ok(ids.includes('page-first'));
  assert.ok(
    LISTING_FALLACIES.every((f) => f.instead),
    '每条误区都要给替代做法，光说"不对"没用',
  );
});

test('档案提示：亚马逊说清有几条硬规则，别的平台明确说没核实', () => {
  const amazon = renderListingNotes({platform: 'amazon', title: 'a'.repeat(80), today: '2026-11-27'}).join('\n');
  assert.match(amazon, /超 5 个/);
  assert.match(amazon, /已核实的 Listing 硬规则/);

  const shopee = renderListingNotes({platform: 'shopee', title: 'A Desk Organizer', today: '2026-11-27'}).join('\n');
  assert.match(shopee, /不要套亚马逊的 75 字符/);
});
