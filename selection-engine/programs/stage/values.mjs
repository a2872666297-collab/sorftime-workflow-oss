// programs/stage/values.mjs — 环节线取数（基础项；广告/评论/定价/跨平台/合规/站外见 values-more.mjs）
import {num, pairCount, bulletCountOf, attrValueOf, hasKeyword, bulletTexts, ageMonthsOf} from './metrics.mjs';
import {stageValueMore} from './values-more.mjs';

const UNHANDLED = Symbol('stageValue.unhandled');

function contentValues(ctx, path, p, c) {
  switch (path) {
    case 'titleLength': {
      const t = p.title ?? null;
      return typeof t === 'string' && t.trim() ? t.trim().length : null;
    }
    case 'hasTitle': {
      // 商品记录一定取到了：title 为空/缺失是**事实**（这条 listing 没标题），不是"没采到"。
      // 只有整个字段拿不到（undefined）才算 unknown。
      const t = p.title;
      if (t === undefined) return null;
      return typeof t === 'string' ? t.trim().length > 0 : Boolean(t);
    }
    case 'imageCount': {
      // 四个来源都认（2026-12-02 实测）：Amazon main_image[]、Walmart/Shopee 原始 photo[]、
      // 适配器归一化后的 photoCount / photos[]
      if (Number.isFinite(num(c?.photoCount))) return num(c.photoCount);
      const arr = c?.main_image ?? c?.photo ?? c?.photos ?? c?.images ?? null;
      return Array.isArray(arr) ? arr.length : null;
    }
    case 'hasImage': {
      // 内容取到了但主图数组是空 → 事实是"没有主图"（否决）；内容整个没取到 → unknown。
      if (!c) return null;
      if (Number.isFinite(num(c.photoCount))) return num(c.photoCount) > 0;
      const arr = c.main_image ?? c.photo ?? c.photos ?? c.images ?? null;
      if (!Array.isArray(arr)) return null;
      return arr.length > 0;
    }
    case 'aplusCount':
      return Array.isArray(c?.a_plus_images) ? c.a_plus_images.length : null;
    case 'bulletCount':
      return bulletCountOf(c);
    case 'attributeCount': {
      // Amazon：property/product_info 扁平键值对；Walmart 归一化：attributes[{name,value}]；原始 attribute[{name,value}]
      const pairs = pairCount(c?.property) ?? pairCount(c?.product_info);
      if (pairs !== null) return pairs;
      if (Array.isArray(c?.attributes)) return c.attributes.length || null;
      if (Array.isArray(c?.attribute)) return c.attribute.length || null;
      return null;
    }
    case 'descriptionLength': {
      // Amazon 独立 description；Walmart 描述在 attributes 里的 Description/Short Description
      const d = c?.description ?? attrValueOf(c, /description/i);
      return typeof d === 'string' && d.trim() ? d.trim().length : null;
    }
    case 'descriptionWords': {
      const d = c?.description ?? attrValueOf(c, /description/i);
      if (typeof d !== 'string' || !d.trim()) return null;
      return d.trim().split(/\s+/).length;
    }
    case 'hasCoupon': {
      // Shopee 内容里有券字段：归一化后叫 coupon（可能为 null = 确实没券），原始叫 coupon_str。
      // ⚠️ 用 ?? 会把 null 当"没这个字段"，所以先判断字段存不存在。
      const hasCouponField = c && Object.prototype.hasOwnProperty.call(c, 'coupon');
      const s = hasCouponField ? c.coupon : c?.coupon_str;
      if (!hasCouponField && s === undefined) return null;
      return typeof s === 'string' ? s.trim().length > 0 : Boolean(s);
    }
    // ── TikTok 商品卡：没有独立 content 接口，数据在商品记录 raw 里 ──────────
    default:
      return UNHANDLED;
  }
}

function rawValues(ctx, path, p) {
  switch (path) {
    case 'rawPhotoCount': {
      const arr = p?.raw?.photo ?? p?.raw?.images ?? p?.images ?? null;
      if (Array.isArray(arr)) return arr.length;
      // TikTok 实测只回**首图 URL 字符串**（不是数组）：拿不到总数，不能当 1 张判"图太少"
      if (typeof arr === 'string' && arr.trim()) return null;
      if (Number.isFinite(num(p?.raw?.photo_count))) return num(p.raw.photo_count);
      return null;
    }
    case 'hasVideo': {
      const videoCount = num(p?.raw?.video_count);
      if (videoCount !== null) return videoCount > 0;
      if (typeof p?.raw?.has_video === 'boolean') return p.raw.has_video;
      return null; // 字段没有 = 没采到，不是"没有视频"
    }
    case 'hasFreeShipping': {
      const freeShip = p?.raw?.is_free_shipping;
      if (typeof freeShip === 'boolean') return freeShip;
      if (freeShip === 0 || freeShip === 1) return Boolean(freeShip);
      return null;
    }
    case 'videoCount': {
      const videoCount = num(p?.raw?.video_count);
      return videoCount === null ? null : videoCount;
    }
    case 'shopTop500Count': {
      const top500 = num(ctx?.sellerProfile?.top500ProductCount);
      return top500 === null ? null : top500;
    }
    case 'shopStar': {
      const star = num(ctx?.sellerProfile?.shopStar);
      return star === null ? null : star;
    }
    case 'shopTypeKnown': {
      // 店铺类型（本土/跨境/旗舰等）：Shopee/TikTok 的店铺画像里有；没有就是没采到
      const sp = ctx?.sellerProfile;
      const shopType = sp?.shopType ?? sp?.type ?? sp?.managedType ?? sp?.raw?.shop_type ?? null;
      if (shopType === null || shopType === undefined) return null;
      return String(shopType).trim().length > 0;
    }
    case 'creatorCount': {
      const authorCount = num(p?.raw?.author_count);
      return authorCount === null ? null : authorCount;
    }
    case 'reviewCount':
      return num(p?.reviewCount);
    case 'reviewsPerMonth': {
      // 评价增速：评论数 / 上架月数。口径自己定的，用来替代拿不到的主题聚合
      const n = num(p?.reviewCount);
      const age = ageMonthsOf(p, ctx?.now);
      if (n === null || age === null || age <= 0) return null;
      return Math.round((n / age) * 100) / 100;
    }
    case 'hotKeywordCount':
      return Array.isArray(ctx?.hotKeywords) ? ctx.hotKeywords.length : null;
    case 'titleHasHotKeyword': {
      const list = Array.isArray(ctx?.hotKeywords) ? ctx.hotKeywords : null;
      const title = p?.title;
      if (!list || !list.length || typeof title !== 'string' || !title.trim()) return null;
      const lower = title.toLowerCase();
      return list.some((k) => {
        const w = String(k ?? '')
          .toLowerCase()
          .trim();
        return w.length > 2 && lower.includes(w);
      });
    }
    // 广告（非 Amazon 平台）：只有搜索量/CPC/首页统计，没有点击与转化率
    // TikTok：达人佣金后的到手价 vs 类目均价（佣金接口不给，用 --commission-pct，默认 15%）
    default:
      return UNHANDLED;
  }
}

function keywordValues(ctx, path, p, c, v) {
  switch (path) {
    case 'commissionNetVsAvgPct': {
      const price = num(p?.price);
      const avg = num(ctx?.market?.competition?.avgPrice);
      const comm = num(ctx?.options?.commissionPct);
      if (price === null || price <= 0 || avg === null || avg <= 0) return null;
      const net = price * (1 - (comm ?? 15) / 100);
      return Math.round((Math.abs(net - avg) / avg) * 1000) / 10;
    }
    case 'keywordSearchVolume': {
      const d = ctx?.keywordDetail;
      return num(d?.monthlySearchVolume ?? d?.searchVolume ?? d?.search_volume);
    }
    case 'keywordCpc': {
      const d = ctx?.keywordDetail;
      const cpc = num(d?.cpc ?? d?.cpcBid ?? d?.bid);
      // Shopee 实测：没有 CPC 数据时回 0（不是"免费"），当 0 处理会把"判不了"伪装成"很便宜"
      return cpc === null || cpc <= 0 ? null : cpc;
    }
    case 'keywordProductCount': {
      const d = ctx?.keywordDetail;
      return num(d?.productCount ?? d?.product_count);
    }
    case 'firstPageAvgReview': {
      const d = ctx?.keywordDetail;
      return num(d?.firstPageAvgReviews ?? d?.first_page_avg_reviews);
    }
    case 'firstPageAvgPrice': {
      const d = ctx?.keywordDetail;
      return num(d?.firstPageAvgPrice ?? d?.first_page_avg_price);
    }
    case 'star':
      return num(p.star);
    case 'variationCount': {
      if (!v) return Array.isArray(c?.variants) ? c.variants.length || null : null;
      if (Number.isFinite(num(v.count))) return num(v.count);
      if (Array.isArray(v.variations)) return v.variations.length;
      return null;
    }
    // ── 关键词覆盖（95） ──────────────────────────────────────────────
    case 'trafficCount':
      return Array.isArray(ctx?.traffic) ? ctx.traffic.length : null;
    case 'trafficTopKeyword':
      return ctx?.keyword ?? null;
    case 'titleHasKeyword':
      return hasKeyword(p?.title, ctx?.keyword);
    case 'titleHead80HasKeyword': {
      const t = p?.title;
      if (typeof t !== 'string' || !t.trim() || !ctx?.keyword) return null;
      return hasKeyword(t.slice(0, 80), ctx.keyword);
    }
    case 'bulletHasKeyword': {
      const bullets = bulletTexts(c);
      if (!bullets) return null;
      return hasKeyword(bullets.join(' '), ctx?.keyword);
    }
    default:
      return UNHANDLED;
  }
}

/** 取数：环节线里的 read.path → 实测值。拿不到返回 null（绝不返回 0 冒充） */
export function stageValue(ctx, path) {
  const p = ctx?.product ?? {};
  const c = ctx?.content ?? null;
  const v = ctx?.variations ?? null;
  let out = contentValues(ctx, path, p, c);
  if (out !== UNHANDLED) return out;
  out = rawValues(ctx, path, p);
  if (out !== UNHANDLED) return out;
  out = keywordValues(ctx, path, p, c, v);
  if (out !== UNHANDLED) return out;
  const more = stageValueMore(ctx, path, p, c, v, UNHANDLED);
  return more === UNHANDLED ? null : more;
}
