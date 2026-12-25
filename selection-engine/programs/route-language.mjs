// route-language.mjs — 卖家一句话的语言识别（实体/品类词/平台/意图）与帮助常量（从 route.mjs 按职责拆出）

export const NEEDS_PRODUCT = new Set(['stage', 'dive']);
/** 环节编号与名字（与 workflows.json 的 13 个环节一致） */
export const STAGE = {
  select: {num: 1, name: '选品', program: 'select', blockKey: 'select'},
  listing: {num: 2, name: 'Listing 诊断', program: 'stage', blockKey: 'listing'},
  keywords: {num: 3, name: '关键词布局', program: 'stage', blockKey: 'keywords'},
  ads: {num: 4, name: '广告/词值不值得投', program: 'stage', blockKey: 'ads'},
  reviews: {num: 5, name: '评论改款', program: 'stage', blockKey: 'reviews'},
  pricing: {num: 6, name: '定价', program: 'stage', blockKey: 'pricing'},
  competition: {num: 7, name: '竞争结构', program: 'stage', blockKey: 'competition'},
  launch: {num: 8, name: '上市节奏', program: 'stage', blockKey: 'launch'},
  replenish: {num: 9, name: '备货资金', program: 'stage', blockKey: 'replenish'},
  crossplatform: {num: 10, name: '跨平台', program: 'stage', blockKey: 'crossplatform'},
  brand: {num: 11, name: '品牌布局', program: 'stage', blockKey: 'brand'},
  compliance: {num: 12, name: '合规认证', program: 'stage', blockKey: 'compliance'},
  social: {num: 13, name: '站外需求', program: 'stage', blockKey: 'social'},
};
/**
 * 意图表：每条纹路 = 关键词 + 要跑的环节（按顺序）。
 * 顺序有意义：诊断链先修前一个不过的（例如 Listing 不过就别先看广告）。
 */
/** 从话里认品牌/店铺名：只认"X 这个牌子/品牌/店铺/这家店"这种明确说法 */
export function entityFrom(utterance = '') {
  const s = String(utterance ?? '');
  const m = s.match(
    /(?:看看|查查|帮我看看|分析)\s*([A-Za-z0-9\u4e00-\u9fa5][\w\u4e00-\u9fa5 .&'-]{1,30}?)\s*(?:这个|的)?(?:牌子|品牌|店铺|这家店|卖家)/,
  );
  if (!m) return null;
  const v = m[1].trim();
  if (['这个', '那个', '一下', '我的'].includes(v)) return null;
  return v;
}
/** 从话里认类目词：想听"我想做 X 类目 / 看看 X 这个品类"，抽出来当选品方向 */
export function termFrom(utterance = '') {
  const STOP = new Set(['这个', '那个', '一个', '我的', '我们', '看看', '这个类目', '这类', '什么']);
  const s = String(utterance ?? '');
  const m = s.match(/(?:做|进入|看看|分析|选)\s*([^\s，。；、]{2,16}?)\s*(?:这个)?(?:类目|品类|细分类目)/);
  if (m) return STOP.has(m[1].trim()) ? null : m[1].trim();
  const md = s.match(/(?:做|找|看看|做做)\s*(.{2,24}?)\s*(?:这个)?(?:方向|赛道)/);
  if (md) {
    const v = md[1].trim().replace(/^[的\s]+|[的\s]+$/g, '');
    return v && !STOP.has(v) ? v : null;
  }
  const m2 = s.match(/([^\s，。；、]{2,16}?)\s*(?:这个)?(?:类目|品类)/);
  if (!m2) return null;
  const v = m2[1].trim();
  return STOP.has(v) ? null : v;
}
/** 话里提到的所有平台，按出现顺序（"我亚马逊和 TikTok 都做" → [amazon, tiktok]） */
export function platformsFrom(utterance = '') {
  const s = String(utterance ?? '');
  return PLATFORM_MENTIONS.map((x) => ({platform: x.platform, at: s.search(x.re)}))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.platform);
}
/** 卖家话里提到的平台：提到就按提到的主平台跑 */
export const PLATFORM_MENTIONS = Object.freeze([
  {platform: 'temu', re: /temu|特木/i},
  {platform: 'tiktok', re: /tiktok|tk\s*shop|抖音小店/i},
  {platform: 'shopee', re: /shopee|虾皮/i},
  {platform: 'walmart', re: /walmart|沃尔玛|沃乐玛/i},
  {platform: 'amazon', re: /amazon|亚马逊/i},
]);
export const INTENTS = Object.freeze([
  {
    id: 'select',
    patterns: [
      '选品',
      '什么好做',
      '做什么',
      '有什么好卖',
      '什么好卖',
      '好卖',
      '找品',
      '方向',
      '类目',
      '品类',
      '测品',
      '测款',
      '试水',
      '打样',
      '挑品',
      '选货',
    ],
    stages: ['select'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'can-i-sell',
    patterns: ['能不能做', '这个产品', '值得做吗', '有没有机会'],
    stages: ['listing', 'compliance'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'no-orders',
    patterns: ['没单', '不出单', '没销量', '为什么卖不动'],
    stages: ['listing', 'keywords', 'reviews', 'pricing'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'listing',
    patterns: ['listing', '标题', '主图', '五点', '详情页'],
    stages: ['listing'],
    needs: [],
    defaultArgs: {},
  },
  {id: 'keywords', patterns: ['关键词', '埋词', '搜索词', '词库'], stages: ['keywords'], needs: [], defaultArgs: {}},
  {id: 'ads', patterns: ['广告', 'acos', 'ppc', '投词', '出价', 'cpc'], stages: ['ads'], needs: [], defaultArgs: {}},
  {
    id: 'pricing',
    patterns: ['定价', '贵不贵', '价格带', '降价', '比价'],
    stages: ['pricing'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'competition',
    patterns: ['对手', '竞争', '挤不挤', '谁在卖', '卖家结构'],
    stages: ['competition'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'launch',
    patterns: ['什么时候上', '上市', '上新节奏', '旺季前'],
    stages: ['launch'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'money',
    patterns: ['要多少钱', '多少钱能做', '成本多少', '算账', '投入多少', '要多少本金', '资金够不够'],
    stages: ['replenish'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'replenish',
    patterns: ['备货', '备多少', '资金', '断货', '压货'],
    stages: ['replenish'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'cross',
    patterns: ['扩到', '跨平台', '多平台', '要不要扩'],
    stages: ['crossplatform'],
    needs: ['keyword'],
    defaultArgs: {},
  },
  // 身份词不进意图匹配：说"我是卖家/新手"不等于要品牌布局（2026-12-02 误路由的根因之一）
  {id: 'brand-shop', patterns: ['牌子', '品牌', '店铺', '这家店'], stages: ['brand'], needs: [], defaultArgs: {}},
  {id: 'brand', patterns: ['白牌', '自有品牌', '商标', '要不要做品牌'], stages: ['brand'], needs: [], defaultArgs: {}},
  {
    id: 'compliance',
    patterns: ['专利', '侵权', '认证', '合规', '禁售', '资质'],
    stages: ['compliance'],
    needs: [],
    defaultArgs: {},
  },
  {
    id: 'social',
    patterns: ['需求', '站外', 'reddit', 'quora', '口碑', '舆情'],
    stages: ['social'],
    needs: [],
    defaultArgs: {},
  },
]);
/** 各环节"判不过"的标签：链跑到这里就停，先修它，别往后看（后面的诊断会被它带偏） */
export const BLOCK_LABELS = Object.freeze({
  listing: '重做',
  keywords: '词要重写',
  ads: '别投',
  reviews: '硬伤',
  pricing: '打不动',
  competition: '别进',
  launch: '别上',
  replenish: '会断货',
  crossplatform: '别扩',
  brand: '别碰',
  compliance: '有风险',
});
export const HELP = Object.freeze({
  title: '入口：一句话 / 一个链接 / 什么都不说，都能跑',
  usage: [
    'node selection-engine/programs/route.mjs "<卖家原话>" [参数]',
    '  --platform=amazon|walmart|shopee|temu|tiktok   平台（默认 amazon）',
    '  --id=<商品 id>                                  有商品时给（或直接贴链接）',
    '  --keyword="<主词>"                              扩张/广告类问题需要',
    '  --capital-cap=<美金>                            首批资金上限（默认 500）',
    '  --mode=铺货|精铺|精品|品牌化                    卖家自己说的打法',
    '  --factory / --own-brand                         有工厂 / 有自有品牌',
    '  --remember                                      把画像记下来，下次不用重说',
    '  --run                                           真的执行（默认只出计划，不花积分）',
  ],
  supported: [
    '选品 / 什么好做 / 想做 X 类目 / 类目链接',
    '这个品能不能做（给 ASIN 或商品链接）',
    '没单 / listing 诊断 / 关键词 / 广告 / 定价 / 对手',
    '上市节奏 / 备货 / 跨平台 / 品牌·店铺名 / 专利认证 / 站外需求',
  ],
  limits: [
    '短链（amzn.to、s.shopee）解析不了，要完整链接或商品 id',
    '没听懂就走默认套餐：先扫一轮，给 3 个方向',
    '最多问 2 个问题，其余用默认画像跑，报告里写清假设',
  ],
});
/** 默认套餐：卖家什么都没说 / 没听懂时跑 */
export const DEFAULT_PACKAGE = Object.freeze({
  id: 'default',
  stages: ['select'],
  defaultArgs: {},
  note: '没听懂 / 卖家没给具体问题：先按默认方向词轻扫一轮，出 3 个方向给卖家挑',
});
/** 关键词匹配（保守：命中几个词就按几个词算，命中不了走默认） */
export function matchIntents(text = '') {
  const s = String(text ?? '').toLowerCase();
  const hits = [];
  for (const it of INTENTS) {
    const matched = it.patterns.filter((p) => s.includes(p.toLowerCase()));
    if (matched.length) hits.push({intent: it, matched, score: matched.length});
  }
  hits.sort((a, b) => b.score - a.score);
  return hits;
}
