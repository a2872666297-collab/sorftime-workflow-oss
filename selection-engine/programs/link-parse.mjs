// link-parse.mjs — 卖家给链接，先转成"平台 + 商品 id"（2026-12-02）
//
// 入口最常见的是"卖家丢一个链接"，不是干净的 ASIN。这里只做**离线解析**：
// 从 URL 里抽平台与商品 id；短链（amzn.to / s.shopee.*）解析不了，明确说"要短链展开"，
// 不联网猜、不反问一堆。
//
// 支持的链接形态（2026-12-02 实测常见）：
//   Amazon   https://www.amazon.com/dp/B0XXXXXXXX  | /gp/product/B0XXXXXXXX | ?asin=B0XXXXXXXX
//   Walmart  https://www.walmart.com/ip/<slug>/123456789
//   Shopee   https://shopee.sg/<slug>-i.111.222222  | /product/111/222222
//   Temu     https://www.temu.com/<slug>-g-601099512345678.html
//   TikTok   https://shop.tiktok.com/view/product/1731798750895051454

/** 平台判定：域名 → 平台 + 站点 */
const DOMAINS = [
  {
    platform: 'amazon',
    re: /(^|\.)amazon\.(com|co\.uk|de|fr|it|es|ca|com\.mx|co\.jp|com\.au|in|ae|sg|nl|se|pl|com\.br|com\.tr)$/i,
    siteFrom: (h) =>
      ({
        'amazon.com': 'US',
        'amazon.co.uk': 'GB',
        'amazon.de': 'DE',
        'amazon.fr': 'FR',
        'amazon.it': 'IT',
        'amazon.es': 'ES',
        'amazon.ca': 'CA',
        'amazon.co.jp': 'JP',
        'amazon.com.au': 'AU',
        'amazon.in': 'IN',
        'amazon.com.mx': 'MX',
      })[h.toLowerCase()] ?? null,
  },
  {platform: 'walmart', re: /(^|\.)walmart\.com$/i, siteFrom: () => 'US'},
  {
    platform: 'shopee',
    re: /(^|\.)shopee\.(sg|com\.my|co\.th|vn|co\.id|ph|tw|com\.br)$/i,
    siteFrom: (h) =>
      ({
        'shopee.sg': 'SG',
        'shopee.com.my': 'MY',
        'shopee.co.th': 'TH',
        'shopee.vn': 'VN',
        'shopee.co.id': 'ID',
        'shopee.ph': 'PH',
        'shopee.tw': 'TW',
        'shopee.com.br': 'BR',
      })[h.toLowerCase()] ?? 'SG',
  },
  {platform: 'temu', re: /(^|\.)temu\.com$/i, siteFrom: () => 'US'},
  {platform: 'tiktok', re: /(^|\.)(shop\.tiktok\.com|tiktokshop\.com|tiktok\.com)$/i, siteFrom: () => 'US'},
];

/** 短链域名：解析不了，只能让卖家点开复制长链或直接给 ASIN */
const SHORT_LINKS = [/amzn\.to$/i, /a\.co$/i, /s\.shopee\./i, /shp\.ee$/i, /temu\.com\/.*short/i, /^vt\.tiktok\.com$/i];

/** 取出 URL（卖家可能只丢了链接，也可能夹在话里） */
export function extractUrl(text = '') {
  const m = String(text ?? '').match(/https?:\/\/[^\s，。；、）)】]+/i);
  return m ? m[0].replace(/[.,;]+$/, '') : null;
}

/**
 * 解析链接 → {platform, site, id, raw, note?}
 * @param {string} input URL 或含 URL 的话
 * @returns {{ok:boolean, platform?:string, site?:string|null, id?:string, url?:string, note?:string}}
 */
export function parseLink(input = '') {
  const url = extractUrl(input) ?? (String(input).startsWith('http') ? String(input).trim() : null);
  if (!url) return {ok: false, note: '没看到链接'};
  let u;
  try {
    u = new URL(url);
  } catch {
    return {ok: false, note: '链接格式不对', url};
  }
  const host = u.hostname.toLowerCase();
  const bare = host.replace(/^www\./, '');
  if (SHORT_LINKS.some((re) => re.test(bare))) {
    return {ok: false, note: '这是短链（amzn.to / s.shopee 等），解析不了：点开复制完整链接，或直接给商品 id', url};
  }
  const hit = DOMAINS.find((d) => d.re.test(bare));
  if (!hit) return {ok: false, note: `不认识的平台域名：${host}`, url};

  const path = decodeURIComponent(u.pathname);
  const platform = hit.platform;
  const site = hit.siteFrom(bare);
  let id = null;

  if (platform === 'amazon') {
    id =
      path.match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ??
      path.match(/\/gp\/product\/([A-Z0-9]{10})/i)?.[1] ??
      u.searchParams.get('asin') ??
      path.match(/\/([A-Z0-9]{10})(?:\/|$)/i)?.[1] ??
      null;
  } else if (platform === 'walmart') {
    id = path.match(/\/ip\/(?:[^/]+\/)?(\d{6,})/)?.[1] ?? u.searchParams.get('id') ?? null;
  } else if (platform === 'shopee') {
    // /product/111/222222 → 商品 id 是 222222；/<slug>-i.111.222222 同理
    id = path.match(/-i\.\d+\.(\d+)/)?.[1] ?? path.match(/\/product\/\d+\/(\d+)/)?.[1] ?? null;
  } else if (platform === 'temu') {
    id = path.match(/-g-(\d+)/)?.[1] ?? u.searchParams.get('goods_id') ?? null;
  } else if (platform === 'tiktok') {
    id = path.match(/\/product\/(\d+)/)?.[1] ?? u.searchParams.get('product_id') ?? null;
  }

  // 类目页：亚马逊 /b?node= / /s?node=；沃尔玛 /cp/；没有商品 id 但有类目 node
  // 商品名 slug：Shopee "Berkley-FireLine-i.111.222"、Temu "utensil-holder-g-..."、亚马逊 /dp/ 前的词
  const slugOf = () => {
    const segs = path.split('/').filter(Boolean);
    let seg = decodeURIComponent(segs.at(-1) ?? '').replace(/\.html$/, '');
    // 沃尔玛 /ip/<slug>/<id>：最后一段是纯数字 id，商品名在前一段
    if (/^[\d]+$/.test(seg) || /^[A-Z0-9]{10}$/.test(seg)) seg = decodeURIComponent(segs.at(-2) ?? '');
    const cut = seg.split(/-i\.|-g-/)[0];
    const words = cut.replace(/[^A-Za-z0-9]+/g, ' ').trim();
    // 通用路径词不算商品名（TikTok /shop/product/<id> 这种）
    if (/^(product|shop|item|goods|dp|ip|p)$/i.test(words)) return null;
    return words.length >= 3 ? words : null;
  };
  const node =
    platform === 'amazon'
      ? (u.searchParams.get('node') ?? path.match(/\/b\/(\d+)/)?.[1] ?? null)
      : platform === 'walmart'
        ? (path.match(/\/cp\/(?:[^/]+\/)?(\d+)/)?.[1] ?? null)
        : platform === 'shopee'
          ? (u.searchParams.get('categoryId') ??
            u.searchParams.get('category_id') ??
            path.match(/\/category\/(\d+)/)?.[1] ??
            null)
          : platform === 'temu'
            ? (u.searchParams.get('category_id') ??
              u.searchParams.get('categoryId') ??
              path.match(/\/category\/(\d+)/)?.[1] ??
              path.match(/-c-(\d+)/)?.[1] ??
              null)
            : null;
  if (!id && node) return {ok: true, kind: 'category', platform, site, nodeId: String(node), url};

  // 店铺页：亚马逊 /sp?seller= / /seller/<id>；Shopee /shop/<id>；Temu /store/<id>；TikTok /shop/<id>
  const shopId =
    platform === 'amazon'
      ? (u.searchParams.get('seller') ?? path.match(/\/seller\/([A-Z0-9]{8,})/i)?.[1] ?? null)
      : platform === 'shopee'
        ? (path.match(/\/shop\/(\d+)/)?.[1] ?? null)
        : platform === 'temu'
          ? (path.match(/\/store\/(\d+)/)?.[1] ?? u.searchParams.get('store_id') ?? null)
          : platform === 'tiktok'
            ? (path.match(/\/shop\/(\d+)/)?.[1] ?? null)
            : null;
  if (!id && shopId) return {ok: true, kind: 'shop', platform, site, sellerId: String(shopId), url};

  if (!id) return {ok: false, note: '从这个链接里没抽出商品 id（页面可能是店铺页/搜索页）', url, platform, site};
  return {ok: true, kind: 'product', platform, site, id: String(id), url, slug: slugOf()};
}

/** 一句话说明解析结果（给计划/日志用） */
export function linkLine(r) {
  if (!r?.ok) return `链接没解析出来：${r?.note ?? '未知原因'}`;
  if (r.kind === 'category') return `从链接认出：${r.platform} ${r.site ?? ''} 类目 node=${r.nodeId}`;
  if (r.kind === 'shop') return `从链接认出：${r.platform} ${r.site ?? ''} 店铺 ${r.sellerId}`;
  return `从链接认出：${r.platform} ${r.site ?? ''} 商品 ${r.id}`;
}

/** 话里所有 URL（不只第一个） */
export function extractUrls(text = '') {
  const out = [];
  const re = /https?:\/\/[^\s，。；、）)】]+/gi;
  let m;
  while ((m = re.exec(String(text ?? '')))) out.push(m[0].replace(/[.,;]+$/, ''));
  return out;
}

/**
 * 话里所有商品（链接优先；没有链接时认裸 ASIN）。
 * @returns {{platform:string, site:string|null, id:string, url?:string}[]}
 */
export function extractGoods(text = '') {
  const goods = [];
  for (const url of extractUrls(text)) {
    const r = parseLink(url);
    if (r.ok && r.kind !== 'category' && r.id) goods.push({platform: r.platform, site: r.site ?? null, id: r.id, url});
  }
  if (!goods.length) {
    const asins = String(text ?? '').match(/\bB0[A-Z0-9]{8}\b/g) ?? [];
    for (const id of [...new Set(asins)]) goods.push({platform: 'amazon', site: null, id, url: null});
  }
  // 去重（同一个 id 只留一次）
  const seen = new Set();
  return goods.filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true)));
}
