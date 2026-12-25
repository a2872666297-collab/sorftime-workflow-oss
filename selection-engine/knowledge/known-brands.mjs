// knowledge/known-brands.mjs — 已知大牌名单（只用于白牌排除）
//
// 为什么要有它（2026-12-02）：
//   白牌铺货要的是"能从 1688 拿货、贴自己牌子卖的通款"。
//   但"品牌字段有值"不等于"牌子货"——中国卖家的壳品牌（KAMANINA 窗帘杆、EDEGG 杯垫）
//   也是品牌，可那些品就是通款，能复制。
//   真碰不得的是有商标、有型号体系的大牌（Command、Chef'n、OXO 这类）。
//
// 名单是**显式知识**，不猜：
//   · 在名单里 → 白牌排除（商标风险）
//   · 不在名单里 → 不排除，只在报告里把品牌标出来，让卖家自己核
//
// 局限（必须写在这里，别让人当权威）：
//   · 名单**不完整**，只覆盖跨境常见大牌；新品牌进不来就会被漏掉——漏掉不算"安全"。
//   · 名单判断的是商标风险，不是专利风险。专利要单独查（compliance 环节）。
//   · 别拿它做"这牌子大不大/好不好卖"的判断，只做"白牌能不能直接碰"。
//
// 维护：发现白牌排除名单误判（把通款当大牌）或漏判（有商标的没排掉），直接改这里。

/** 常见大牌（小写、去空格前先归一） */
export const KNOWN_BRAND_WORDS = Object.freeze([
  '3m',
  'command',
  'scotch',
  'post-it',
  'anker',
  'aukey',
  'baseus',
  'ugreen',
  'belkin',
  "chef'n",
  'chefn',
  'oxo',
  'lodge',
  'le creuset',
  'all-clad',
  'cuisinart',
  'kitchenaid',
  'instant pot',
  'ninja',
  'crock-pot',
  'keurig',
  'hamilton beach',
  'rubbermaid',
  'sterilite',
  'simplehuman',
  'iris',
  'mdesign',
  // 2026-12-10 补：家居收纳的出海品牌（SONGMICS 系），有完整品牌体系与评价积累，白牌贴牌拼不过
  'songmics',
  'vasagle',
  'feandrea',
  'dyson',
  'bissell',
  'shark',
  'irobot',
  'roomba',
  'yeti',
  'hydro flask',
  'contigo',
  'thermos',
  'igloo',
  'coleman',
  'pyrex',
  'anchor hocking',
  'corelle',
  'farberware',
  'libbey',
  'black+decker',
  'black & decker',
  'dewalt',
  'stanley',
  'craftsman',
  'milwaukee',
  'makita',
  'bosch',
  'ryobi',
  'ridgid',
  'worx',
  'greenworks',
  'sun joe',
  'karcher',
  'mtm hydro',
  'husqvarna',
  'stihl',
  'vive',
  'vive health',
  'drive medical',
  'medline',
  'omron',
  'braun',
  'gorilla',
  'loctite',
  'wd-40',
  'weathertech',
  'chemical guys',
  "meguiar's",
  'meguiars',
  'turtle wax',
  'joseph joseph',
  'idesign',
  'interdesign',
  'umbra',
  'yamazaki',
  'simple modern',
  'owala',
  'brumate',
  'bounty',
  'tide',
  'clorox',
  'lysol',
  'febreze',
  'glade',
  'air wick',
  'yankee candle',
  'bath & body works',
  'method',
  "mrs. meyer's",
  'ikea',
  'amazon basics',
  'mainstays',
  'better homes & gardens',
  'threshold',
  'room essentials',
  'zinus',
  'casper',
  'tempur-pedic',
  'sealy',
  'serta',
  'graco',
  'chicco',
  'britax',
  'munchkin',
  'boon',
  'kong',
  'chuckit',
  'furminator',
  'petsafe',
  'frisco',
  'pilot',
  'bic',
  'sharpie',
  'crayola',
  "elmer's",
  // 旅行箱包直营大牌（2026-12-04 核实：2015 年创立的纽约直营旅行品牌，靠行李箱起家、社媒营销起量，
  // 自家收纳袋定价靠品牌力，白牌复制不了；当天初筛里它的四件套收纳袋被当成了可做）
  'away',
  // 2026-12-06 补：隐赚榜选品清单里漏进来的牌子货——轻奢卡包、贺卡、电脑护腕、高尔夫球、钢笔袋，
  // 品牌字段写得很清楚，只是名单里没有。以下都是有注册商标、有自家设计的品牌，不是中国卖家的壳牌
  'michael kors',
  'hallmark',
  'kensington',
  'kipling',
  'victorinox',
  'swiss army',
  'titleist',
  'callaway',
  'taylormade',
  'srixon',
  'footjoy',
  'bridgestone golf',
  'pxg',
  'nike',
  'adidas',
  'under armour',
  'oakley',
  'wilson',
  'spalding',
  'rawlings',
  'easton',
  'pelican',
  'nalgene',
  'camelbak',
  'thermacell',
  'osprey',
  'samsonite',
  'travelon',
  'logitech',
  'jbl',
  'bose',
  'sony',
  'philips',
]);

/** 归一：小写、去重音符（Kärcher → karcher）、弯引号统一、压缩空格 */
export const normBrand = (s) =>
  String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/**
 * 这个品牌是不是已知大牌。
 * 命中规则：全等，或品牌串里含名单词（"Command" / "3M Command" 都算）。
 */
export function isKnownBrand(brand) {
  const b = normBrand(brand);
  if (!b) return false;
  if (KNOWN_BRAND_WORDS.includes(b)) return true;
  return KNOWN_BRAND_WORDS.some((w) => w.length > 2 && (b === w || b.startsWith(`${w} `) || b.includes(` ${w}`)));
}
