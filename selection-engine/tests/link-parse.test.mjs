// tests/link-parse.test.mjs — 卖家丢链接：认出平台与商品 id（离线，不联网）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseLink, extractUrl, extractUrls, extractGoods, linkLine} from '../programs/link-parse.mjs';

test('Amazon：/dp/、/gp/product/、?asin= 都能认', () => {
  assert.equal(parseLink('https://www.amazon.com/dp/B0GMFM5TYL?ref=x').id, 'B0GMFM5TYL');
  assert.equal(parseLink('https://www.amazon.com/gp/product/B0GMFM5TYL').id, 'B0GMFM5TYL');
  assert.equal(parseLink('https://www.amazon.com/x?asin=B0GMFM5TYL').id, 'B0GMFM5TYL');
  const r = parseLink('https://www.amazon.co.uk/dp/B0GMFM5TYL');
  assert.equal(r.platform, 'amazon');
  assert.equal(r.site, 'GB');
});

test('Walmart / Shopee / Temu / TikTok 各自的 id 位置', () => {
  assert.equal(parseLink('https://www.walmart.com/ip/Ktaxon-Shoe-Rack/864680004').id, '864680004');
  assert.equal(parseLink('https://shopee.sg/Berkley-FireLine-i.111.25605157228').id, '25605157228');
  assert.equal(parseLink('https://www.temu.com/utensil-holder-g-605766295626790.html').id, '605766295626790');
  assert.equal(parseLink('https://shop.tiktok.com/view/product/1731798750895051454').id, '1731798750895051454');
});

test('短链和搜不出 id 的页面：明确说不行，不猜', () => {
  const short = parseLink('https://amzn.to/3xyz');
  assert.equal(short.ok, false);
  assert.match(short.note, /短链/);
  const search = parseLink('https://www.amazon.com/s?k=shoe+rack');
  assert.equal(search.ok, false);
  assert.match(search.note, /没抽出商品 id/);
  const unknown = parseLink('https://example.com/product/123');
  assert.equal(unknown.ok, false);
  assert.match(unknown.note, /不认识的平台/);
});

test('卖家话里夹着链接：先取出 URL', () => {
  assert.equal(
    extractUrl('帮我看看这个 https://www.amazon.com/dp/B0GMFM5TYL 能不能做'),
    'https://www.amazon.com/dp/B0GMFM5TYL',
  );
  assert.equal(extractUrl('没有链接'), null);
});

test('一句话说明解析结果', () => {
  assert.match(linkLine(parseLink('https://www.amazon.com/dp/B0GMFM5TYL')), /amazon US 商品 B0GMFM5TYL/);
  assert.match(linkLine({ok: false, note: '短链'}), /没解析出来：短链/);
});

test('类目链接：认 node，不当商品链接', () => {
  const r = parseLink('https://www.amazon.com/b?node=3735851');
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'category');
  assert.equal(r.nodeId, '3735851');
  assert.match(linkLine(r), /类目 node=3735851/);
  const w = parseLink('https://www.walmart.com/cp/kitchen/1234567');
  assert.equal(w.kind, 'category');
  assert.equal(w.nodeId, '1234567');
});

test('Shopee / Temu 类目链接也认 node', () => {
  const s = parseLink('https://shopee.sg/category/11013064/Plain-T-shirts');
  assert.equal(s.kind, 'category');
  assert.equal(s.nodeId, '11013064');
  const t = parseLink('https://www.temu.com/category/60601.html');
  assert.equal(t.kind, 'category');
  assert.equal(t.nodeId, '60601');
});

test('一句话里多个商品：链接和裸 ASIN 都能抽出来', () => {
  const goods = extractGoods('对比 https://www.amazon.com/dp/B0GMFM5TYL 和 https://www.amazon.com/dp/B0CQYDSVY9');
  assert.equal(goods.length, 2);
  assert.deepEqual(
    goods.map((g) => g.id),
    ['B0GMFM5TYL', 'B0CQYDSVY9'],
  );
  assert.deepEqual(
    extractGoods('B0GMFM5TYL 和 B0CQYDSVY9').map((g) => g.id),
    ['B0GMFM5TYL', 'B0CQYDSVY9'],
  );
  assert.equal(extractGoods('帮我选品').length, 0);
  assert.equal(extractUrls('a https://x.com/1 b https://y.com/2').length, 2);
});

test('店铺链接：认出店铺 id，不当商品', () => {
  const a = parseLink('https://www.amazon.com/sp?seller=A294P4X9EWVXLJ');
  assert.equal(a.kind, 'shop');
  assert.equal(a.sellerId, 'A294P4X9EWVXLJ');
  const s = parseLink('https://shopee.sg/shop/123456');
  assert.equal(s.kind, 'shop');
  assert.equal(s.sellerId, '123456');
  assert.match(linkLine(a), /店铺 A294P4X9EWVXLJ/);
});

test('商品链接带商品名：给合规当关键词用；亚马逊 dp 没有 slug', () => {
  assert.equal(parseLink('https://shopee.sg/Berkley-FireLine-i.111.25605157228').slug, 'Berkley FireLine');
  assert.equal(parseLink('https://www.temu.com/utensil-holder-g-605766295626790.html').slug, 'utensil holder');
  assert.equal(parseLink('https://www.walmart.com/ip/Ktaxon-Shoe-Rack/864680004').slug, 'Ktaxon Shoe Rack');
  assert.equal(parseLink('https://www.amazon.com/dp/B0GMFM5TYL').slug, null);
});

test('TikTok 商品链接能认；通用路径词不当商品名；vt 短链拒绝', () => {
  const r = parseLink('https://www.tiktok.com/shop/product/1729481395631395179');
  assert.equal(r.kind, 'product');
  assert.equal(r.platform, 'tiktok');
  assert.equal(r.id, '1729481395631395179');
  assert.equal(r.slug, null, 'product 是通用路径词，不算商品名');
  const short = parseLink('https://vt.tiktok.com/ZS123abc/');
  assert.equal(short.ok, false);
  assert.match(short.note, /短链/);
});
