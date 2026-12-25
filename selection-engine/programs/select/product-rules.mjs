// product-rules.mjs — 品级黑名单与形态判定（共识，按标题，不看数据）
//
// 类目过了共识闸，不等于品能做：一个 Storage 类目里照样混着电动、儿童、成衣、手机壳、配件。
// 这一层在看过榜单之后、排序之前把品按标题再判一遍，命中的不删行、只标原因，不进"可做"清单。
//
// 判定只放**标题能明确证明**的几类（合规/物流硬红线 + 物理上做不了）：
//   电动、刃具喷雾化学品、入口食品、美妆外用、成衣鞋包、型号适配/手机壳、活体种子、易碎、儿童、IP。
// 不判"卷、重、低值"——那些看数据（价格带、评论门槛、广告费占比）。
//
// 2026-11-25 校准：`light` 不能裸判——标题里 Light Blue / Light Grey 是颜色；
// `oil` 不能裸判——Olive Oil Dispenser 是收纳。这类词按词组判。

import {PET} from './category-rules.mjs';
import {sellerTabooReasons} from './seller-taboos.mjs';

/** 每条：[标签, 正则, 说明]。命中即"共识上不能做"，不看数据 */

// 电动宠物玩具（2026-12-06，从常识闸的漏网台账蒸馏回来，见 audit/seller-lens-gaps.mjs）：标题里一个"电池 / 电动"的字都没有，
// 写的是 automatic / remote controlled / projector 这类词，关键词层认不出来。宠物玩具必须和电动线索挨着（同一个逗号段、40 字以内）才算——
// "Interactive Dog Rope Toy" 这种拔河绳不是电动的。标题常把卖点拆成逗号小句（"… Cat Toy for Indoor Cats, Automatic Hide & Seek Bird"），
// 所以允许跨逗号，只卡 40 字以内
const PET_TOY_CUE =
  'automatic|automated|motorized|motorised|remote[\\s-]?controlled|motion[\\s-]?activated|self[\\s-]?moving|laser|projector|fluttering|flying';
const PET_WORD = '(?:cat|dog|pet|bird|kitten|puppy)s?';
const ELECTRIC_PET_TOY = new RegExp(
  `\\b(?:${PET_TOY_CUE})\\b[^;|]{0,40}\\b${PET_WORD}\\s+(?:[\\w-]+\\s+){0,3}(?:toy|toys)\\b` +
    `|\\b${PET_WORD}\\s+(?:[\\w-]+\\s+){0,3}(?:toy|toys)\\b[^;|]{0,40}\\b(?:${PET_TOY_CUE})\\b` +
    `|\\b${PET_WORD}\\s+(?:[\\w-]+\\s+){0,2}(?:${PET_TOY_CUE})\\b\\s+(?:[\\w-]+\\s+){0,2}(?:toy|toys)\\b`,
  'i',
);
export const PRODUCT_VETO = [
  [
    '带电电池照明电子',
    /\b(battery|batteries|rechargeable|electric|electrical|heated|heater|heating|cordless|usb|type-c|usb-c|solar|ultrasonic|repellers?|repellents?|deterrents?|vibrating|alarm watch|handsets?|gps|led|lighted|lamp|lamps|flashlight|night light|charger|charging|power bank|power strip|surge protector|extension cord|outlet|plug|socket|motor|humidifier|diffuser|speaker|bluetooth|air blower|compressed air|hand ?warmers?|heating pads?|heat packs?)\b|\b(light|lights)\b(?!\s*(?:[/&,]|(?:(?:and|or|to)\s+))?\s*(?:blue|grey|gray|green|pink|beige|brown|white|black|purple|red|yellow|orange|wood\w*|walnut|bamboo|oak|pine|cedar|maple|beech|teak|natural|rustic|medium|heavy|firm|extra|thin|thick)\b)/i,
  ],
  [
    '儿童婴幼儿',
    /\b(kids?|children|child|baby|babies|infant|toddler|toy|toys|nursery|teether|pacifier|stroller|crib)\b/i,
  ],
  // 2026-12-06 从常识闸的漏网台账里蒸馏回来的（audit/seller-lens-gaps.mjs）：下面两类标题里一个"电池 / 电动 / 喷雾"的字都没有，
  // 关键词层认不出来，本地模型按常识拦住了，复核属实后写回词表（电动宠物玩具的写法见上面 ELECTRIC_PET_TOY）
  ['带电电池照明电子', ELECTRIC_PET_TOY],
  // 纸屑礼炮 / 派对礼炮里是压缩气体，空运属危险品
  ['刃具喷雾化学品', /\b(?:confetti\s+(?:cannons?|poppers?|guns?)|party\s+poppers?|streamer\s+poppers?)\b/i],
  // 2026-12-03 实跑漏过：Modeling Compounds 类目里的 plastisol 鱼饵软胶 / UV dip resin / 松香 / modeling paste 全被当成"可做"，它们都是化工料
  [
    '刃具喷雾化学品',
    /\b(knife|knives|blade|scissors?|shears?|snips?|chainsaws?|saws?|drills?|grinders?|sanders?|trimmers?|mowers?|razor|spray|aerosol|duster|flammable|lighter|pesticide|insecticide|rodenticide|poison|adhesive|glue|paint|bleach|disinfectant|sanitizer|plastisol|rosin|modeling\s+paste|wax|resin|epoxy(?!\s+coat))\b/i,
  ],
  [
    '入口食品',
    /\b(dog food|cat food|pet food|kibble|treats?|grocery|snack pack|protein powder|vitamin|supplement|edible)\b/i,
  ],
  [
    '美妆外用',
    /\b(serum|lotion|shampoo|conditioner|sunscreen|perfume|deodorant|lipstick|mascara|foundation|concealer|cleanser|moisturizer|nail polish|essential oil|body wash)\b/i,
  ],
  [
    '成衣鞋包',
    // shoe 后面紧跟收纳/配件名词的是鞋架、鞋盒、鞋垫这类正经品类，不是鞋，否则鞋架类目会被整类判成"成衣鞋包"
    /\b(shirt|t-shirt|tee|pants|trousers|jeans|dress|skirt|sweater|sweatshirt|hoodie|pullover|cardigan|jacket|coat|socks?|shoe(?!\s+(?:racks?|organizers?|organisers?|storage|box(?:es)?|bins?|shelf|shelves|trees?|holders?|cabinets?|bags?|horns?|brush(?:es)?|stretchers?|insoles?|laces?|inserts?|cushions?|pads?|trays?|bench(?:es)?|stools?|hooks?|spacers?|deodorizers?|dryers?|washers?|soles?|grippers?|caddies?|hangers?|tidy|towers?|slots?|stackable|sleds?|stands?|carriers?|taps?|kits?|tissues?|wipes?|charms?|guards?)\b)|shoes|sneakers?|boots?|sandals?|slippers?|hat|cap|gloves?|scarf|shawl|belt|underwear|bra|panties|lingerie|swimsuit|bikini|pajamas?|leggings?|tights|bodysuit|blouse|corset|vest|robe|thobe|headband|hair clip|scrunchie|jewelry|earrings?|necklace|bracelet)\b/i,
  ],
  [
    '型号适配电子配件',
    // 2026-12-03 校准：只拦绑定具体电子品牌机型（iPhone/Samsung/iPad/Kindle/Garmin 等）以及明确的手机壳/贴膜/替换滤芯；
    // 通用 "Storage Slot for Phone, Keys" / "Car Desk for Laptop" 这类放手机/放电脑的收纳槽与小桌板不是电子配件，不再误杀。
    /\b(for|compatible with)\s+(iphone|samsung|galaxy|ipad|kindle|pixel|macbook|airpods?|apple watch|whoop|garmin|fitbit)\b|\b(garmin|whoop|fitbit)\b[^.]{0,24}\b(band|strap|watch|tracker)\b|\b(screen protector|phone case|phone cover|replacement (part|filter|blade|brush)|refill|cartridge)\b/i,
  ],
  ['活体种子', /\b(seeds?|bulbs?|live plants?|fertilizer|soil|mulch|compost)\b/i],
  ['易碎玻璃陶瓷', /\b(glass|ceramic|porcelain)\b/i],
  [
    '品牌IP风险',
    /\b(disney|marvel|pokemon|nintendo|hello kitty|star wars|harry potter|nfl|nba|barbie|lego|superhero|mickey|minions?|paladone|sanrio|stitch|bluey|cocomelon)\b/i,
  ],
  // 三个"类目看着能做、商品根本不是那个东西"的例子：
  //   ① Clocks 类目里是 La Crosse 品牌原子钟（1688 同款是 0.3 元的仿品，不是同一个东西）
  //   ② Party Games 类目里是 Halloween 主题游戏（8 月上架蹭万圣节，12 月就没量）
  //   ③ Photo Albums 类目里是 ENHYPEN 偶像专辑 + 小卡（IP 周边，碰不得）
  // 判据只能按标题的词表，词表不全就是不全——但这三类命中就别当蓝海。
  [
    '季节品',
    /\b(halloween|christmas|xmas|easter|valentine'?s?|thanksgiving|snowflake|santa|reindeer|pumpkin|advent calendar|birthday|anniversary|baby shower|graduation|stocking stuffers?|secret santa|white elephant|holiday gifts?)\b/i,
  ],
  [
    '音像出版物/IP周边',
    /\b(album|vinyl|soundtrack|photocards?|photocard|blu-?ray|dvd|cd|kpop|k-pop|bts|enhypen|blackpink|stray kids|twice|poster|comic|manga|novel|magazine|trading cards?|the elder scrolls|skyrim|minecraft|fortnite|roblox|zelda|mario|sonic|genshin)\b/i,
  ],
  // 抛货/大件（2026-12-01）：这类品 1688 报价常不给包装重，到岸成本算不出，毛利永远是空的。
  // 不是不能卖，是这一套流程算不了账——所以在品级就挡掉，别浪费算账的调用。
  // 抛货/大件（2026-12-01）：这类品 1688 报价常不给包装重，到岸成本算不出，毛利永远是空的。
  // 但**只判"物品本身"，不判它的收纳/配件**：blanket storage bag、curtain rod bracket 都是轻小件好品，
  // 2026-12-01 用户指正过——按词裸判会把这类误杀。所以后面跟 organizer/storage/rod/bracket 等词时豁免。
  // 2026-12-03 修：名词以前只认单数（doormat / blanket / rug…），"Doormats""Throw Blankets" 这类复数标题整个漏过；
  // 补复数，并把 Ottoman Tray / Dresser Drawer Organizer 这类轻小件加进豁免清单
  [
    '抛货大件',
    /\b(comforters?|duvets?|quilts?|bedspreads?|bed runners?|blankets?|pillows?|mattress(?:es)?|toppers?|bean bags?|poufs?|ottomans?|rugs?|doormats?|chair\s+mats?|curtains?|drapes?|shelving units?|bookcases?|wardrobes?|dressers?|bed frames?|sheet sets?|sheets? sets?|pillowcases?|shams?|cushion covers?|bed skirts?|canop(?:y|ies))\b(?!\s*(?:organizers?|organisers?|storage|holders?|racks?|bags?|box(?:es)?|bins?|clips?|hooks?|straps?|brackets?|rings?|rods?|ties?|hangers?|labels?|dispensers?|covers?|protectors?|liners?|sets? of|dividers?|trays?|drawers?))/i,
  ],
  // 巨型推车/收纳柜/超大容积折叠柜（实测 6.8kg–31kg，不受 organizer/storage 配件词豁免，避免浪费 product_detail 配额）
  [
    '超大重货柜车',
    /\b(rolling\s+(?:craft\s+|storage\s+|utility\s+)?carts?|storage\s+carts?|utility\s+carts?|yarn\s+cabinet|storage\s+cabinets?|foldable\s+storage\s+cabinets?)\b|\b(?:[3-9]\d{2}|\d{4,})\s*(?:qt|quarts?|gal|gallons?)\b/i,
  ],
  // 瓦数/功率 = 电器，带电认证过不了（实测：'650W Snow Machine' 靠 'machine' 判不出来）
  ['带电电池照明电子', /\b\d{2,4}\s?w\b|\b\d{1,3}\s?v(olt)?\b/i],
  // 2026-12-03 夜德站实测：德语标题里的无线 / 加热 / 植物灯 / 饮水机、陶瓷、狗窝绕过英文规则。只补硬红线的德语说法；
  // 狗窝归"抛货大件"（和被子枕头同一类：体积大、1688 常不给包装重，这套流程算不了账）。别的大件不加，重量看数据
  [
    '带电电池照明电子',
    /(kabellos|beheizbar|wachstumslicht|trinkbrunnen|katzenbrunnen|futterautomat|ladestation|elektrisch|\bakku\b|netzteil)/i,
  ],
  ['易碎玻璃陶瓷', /\b(keramik|porzellan|glas)\b/i],
  ['抛货大件', /(hundebett(?:en)?|hundekissen|hundeliege(?:n)?|katzennest(?:er)?)/i],
  // 2026-12-03 实测拦截：帕金森/关节炎/手抖防抖辅助餐具藏在普通 Utensils & Holders 类目里，
  // 标题带疾病与医疗辅助诉求（易触发平台医疗器械审核下架），且入口餐具涉食品接触材质要求
  [
    '医疗疾病辅助器械',
    /\b(parkinson'?s?|arthritis|alzheimer'?s?|dementia|hand\s+tremors?|tremors?|eating\s+aids?|daily\s+living\s+aids?|mobility\s+aids?|adaptive\s+utensils?|medical\s+devices?|blood\s+pressure|oximeters?|thermometers?|hearing\s+aids?|orthopedic|diabetic|neuropathy|incontinence|ostomy|catheters?|first\s+aid\s+kits?)\b/i,
  ],
  // 直接入口的餐具/银器/烹调分餐器具本体（涉食品接触材质合规）；仅真正卖刀叉收纳盒/餐具架/锅铲架的才在下方豁免
  [
    '食品接触餐具',
    /\b(silverware|flatware|cutlery|adaptive\s+utensils?|weighted\s+utensils?|utensil\s+sets?|spoons?\s+and\s+forks?|salad\s+(?:servers?|tongs?|hands?)|serving\s+(?:utensils?|spoons?|forks?|tongs?|sets?)|kitchen\s+tongs?|cooking\s+(?:utensils?|spoons?|tongs?)|spatulas?|ladles?|whisks?|colanders?|strainers?|peelers?)\b/i,
  ],
  // 型号编号（404-54667 / B0GX1HKZRN 这种）也是品牌货的强信号：通用收纳品不会在标题里带型号
  // 2026-12-03 校准：排除 2021-2024 / 2025-2027 这类年份区间，避免把车载适配年份当品牌型号误杀
  [
    '品牌型号品',
    /[®™©]|\b(official|authentic|genuine|licensed)\b|\b(?!(?:19|20)\d{2}-(?:19|20)\d{2}\b)\d{3,}-\d{2,}\b|\b[a-z]{2,6}\d{4,}\b/i,
  ],
];

/**
 * 标题 → 剔除原因（宠物措辞豁免"儿童"与"入口食品"里的 treat 词）
 * 2026-12-01：抛货判据做"配件豁免"——标题里带 organizer/storage/holder/rack/rod/bracket 这类，
 * 说明卖的是围绕大件的**小配件**（blanket storage bag、curtain rod bracket、pillow case organizer），
 * 不是大件本身。按词裸判会把这类轻小件好品误杀。
 */
const ACCESSORY_HINT =
  /\b(organizers?|organisers?|storage|holders?|racks?|bags?|box(?:es)?|bins?|clips?|hooks?|straps?|brackets?|rings?|rods?|ties?|hangers?|labels?|dispensers?|protectors?|liners?|dividers?|inserts?|frames?|stands?|caddies?|caddy|shelves?|shelf|mounts?|trays?|displays?|strips?)\b/i;

// 免打孔措辞（no-drill / drill-free / without drilling）不是电钻工具（2026-12-02 实跑误杀免打孔挂钩与浴帘杆）
const NO_DRILL_PHRASE = /\b(?:no|non|without|zero)[-\s]*drill(?:ing|s)?\b|\bdrill[-\s]*free\b/gi;
// 自带背胶的收纳/挂钩硬件不是胶水化学品；液体胶水/喷胶/去胶剂本身仍拦截
const REAL_CHEMICAL_HINT =
  /\b(glue|spray|aerosol|liquid|bottle|tube|epoxy|caulk|sealant|cement|resin|paint|bleach|disinfectant|sanitizer|cleaner|remover|primer)\b/i;
// 树脂/蜡料"本体"的措辞（液剂、套装、用量、浇铸）：标题里有这些才是卖化工料；"Resin Organizer / Wax Storage" 只是装它们的收纳件
const CRAFT_CHEM_SELF =
  /\b(?:liquid|paste|pour|casting|cure[sd]?|diy|formula|dip|dipping|powder|melts?)\b|\b\d+(?:\.\d+)?\s*(?:g|ml|oz|fl\.?\s*oz|lbs?|pounds?|grams?)\b/i;
// 衣物/配饰名紧跟收纳/挂钩词（robe hooks / coat hook / hat rack / jewelry box / scarf hanger）或
// 收纳词后接 "for <衣物>"（organizer for socks / hooks for coats），卖的是收纳件不是衣服本身（2026-12-02 实跑误杀浴袍挂钩）
const APPAREL_WORD =
  '(?:robes?|bathrobes?|coats?|jackets?|hats?|caps?|scar(?:f|ves)|shawls?|belts?|ties?|shirts?|t-shirts?|tees?|pants|trousers|jeans|dress(?:es)?|skirts?|sweaters?|sweatshirts?|hoodies?|socks?|underwear|bras?|panties|lingerie|jewelry|earrings?|necklaces?|bracelets?|shoes?|sneakers?|boots?|sandals?|slippers?|gloves?)';
const STORAGE_WORD =
  '(?:hooks?|hangers?|racks?|organizers?|organisers?|holders?|stands?|box(?:es)?|bins?|bags?|storage|dividers?|trays?|cases?|caddies?|caddy|shelves?|shelf|trees?|bars?|rods?|clips?|folders?|displays?|pegs?|mounts?)';
const APPAREL_STORAGE_PHRASE = new RegExp(
  `\\b${APPAREL_WORD}(?:\\s*(?:,|\\band\\b|&|\\/)\\s*${APPAREL_WORD})*\\s+${STORAGE_WORD}\\b`,
  'gi',
);
const STORAGE_FOR_APPAREL_PHRASE = new RegExp(
  `\\b${STORAGE_WORD}\\b[^.;]{0,36}\\bfor\\s+(?:[\\w-]+\\s+){0,2}${APPAREL_WORD}(?:\\s*(?:,|\\band\\b|&|\\/)\\s*(?:[\\w-]+\\s+){0,1}${APPAREL_WORD})*\\b`,
  'gi',
);
// 2026-12-02 第四次真跑（148 行）里整类被词表误杀的几类，逐个按"这个词在句子里说的是什么"豁免：
//   ① 刮水器 27 条全灭："Shower Glass, Glass Door" 是擦的表面，不是玻璃制品；"Silicone Blade" 是硅胶刮条，不是刀刃
//   ② 喂鸟器 45 条全灭："Seed Capacity / Seed Cake Feeder" 是装鸟食的容器，不是活体种子
//   ③ 弹力带："Light and Medium / Light-Medium-Heavy" 是阻力等级；"Light Bamboo" 是颜色，不是灯
//   ④ 训练腰带、"Bucket on a Belt" 不是衣着；贴膜刮板上的 "Adhesive Vinyl" 是被贴的膜，不是胶水/唱片
//   ⑤ "Storage Bins for Shelves, Desk, …, Toys" 是收纳件的用途清单，不是玩具
const CLEANING_TOOL_HINT =
  /\b(squeegees?|wipers?|scrapers?|scrubbers?|cleaners?|cleaning|brush(?:es)?|dusters?|tint tools?|applicators?)\b/i;
const GLASS_AS_SURFACE =
  /\b(?:window|shower|car|windshield|door|mirror|screen|stove|oven|tile|table|auto|bathroom|kitchen)[\w-]*\s+glass\b|\bglass\s+(?:doors?|windows?|showers?|tabletops?|cooktops?|stoves?|tops?|mirrors?|screens?|tiles?|wipers?|squeegees?|cleaners?|scraper|brush|sponge|cleaning)\b|\bfor\s+glass\b|\bglass\s+cleaning\b/gi;
const SOFT_BLADE =
  /\b(?:rubber|silicone|silicon|eva|tpu|plastic|natural rubber|soft|replacement\s+(?:silicone|rubber|silicon))\s+(?:squeegee\s+)?blades?\b|\b(?:squeegee|wiper)\s+blades?\b|\bwater\s+blades?\b/gi;
const VINYL_FILM_TOOL = /\b(squeegees?|application tools?|install(?:ation)? tools?|tint tools?|decals?|window film)\b/i;
const BELT_NOT_APPAREL =
  /\b(?:training|resistance|tool|safety|seat|weight|lifting|waist|speed)\s+(?:[\w-]+\s+)?belts?\b|\bon\s+a\s+belt\b|\bbelt\s+(?:clip|loop|bag|pouch|holster)\b/gi;
const KID_WORD = '\\b(?:kids?|children|child|baby|babies|infant|toddlers?|toys?|nursery|playroom|classroom)\\b';
// 铁定的婴幼儿词：和动物词同时出现时也不按宠物用品豁免
const STRONG_KID_CUE = /\b(baby|babies|newborn|infants?|toddlers?|cribs?|nursery|strollers?|pacifiers?|teethers?)\b/i;
const STORAGE_FOR_USES = new RegExp(`\\b${STORAGE_WORD}\\b([^.();]{0,50}?)\\bfor\\b([^.();]{0,90})`, 'gi');
/**
 * "收纳件 for A, B, C"：for 后面是用途清单，清单里的衣物 / 玩具 / 儿童房是"放什么"，不是卖的东西本身。
 * 只摘清单里命中的词，其余原样留着（"Toy Microwave" 没有 storage 词，照常拦截）。
 */
function stripUseListTargets(text, wordSource) {
  const wordRe = new RegExp(wordSource, 'i');
  return text.replace(STORAGE_FOR_USES, (m, mid, list) => {
    const cleaned = list
      .split(/(\s*(?:,|&|\band\b|\/)\s*)/i)
      .map((item) => (wordRe.test(item) ? item.replace(new RegExp(wordSource, 'gi'), ' ') : item))
      .join('');
    return m.slice(0, m.length - list.length) + cleaned;
  });
}

// 2026-12-03 补：卖的是装颜料/种子/刻字膜卷的收纳盒与挂架，不是颜料化学品、活体种子或黑胶唱片
const PAINT_STORAGE_PHRASE =
  /\bpaint(?:s|ing)?\s+(?:[\w-]+\s+){0,2}(?:organizers?|organisers?|holders?|racks?|storage|stands?|shelves?|shelf|trays?|cases?|box(?:es)?|caddies?|caddy|displays?)\b|\b(?:organizers?|organisers?|holders?|racks?|storage|stands?|trays?|cases?|caddies?|caddy)\b[^.;]{0,30}\bfor\s+(?:[\w-]+\s+){0,2}paint(?:s|\s+bottles?)?\b/gi;
const SEED_STORAGE_PHRASE =
  /\bseeds?\s+(?:[\w-]+\s+){0,2}(?:storage|organizers?|organisers?|box(?:es)?|cases?|binders?|keepers?|saving|envelopes?|holders?|containers?|kits?|bags?|books?)\b/gi;
const CRAFT_VINYL_STORAGE =
  /\b(?:craft\s+vinyl|vinyl\s+(?:rolls?|sheets?|wraps?|storage|organizers?|organisers?|holders?|racks?|dispensers?|hangers?|hanging))\b/i;
// 真正卖刀叉收纳盒/餐具架/锅铲垫（而不是卖沙拉夹/防抖勺顺带送个挂钩或礼盒）才豁免食品接触餐具
const TABLEWARE_STORAGE_PHRASE =
  /\b(?:silverware|flatware|cutlery|utensils?|spoons?|forks?|spatulas?|ladles?|tongs?)\s+(?:organizers?|organisers?|trays?|holders?|racks?|caddies?|caddy|stands?|rests?|dividers?|storage|drawer|box(?:es)?|bins?|baskets?)\b|\b(?:organizers?|organisers?|trays?|holders?|racks?|caddies?|caddy|stands?|dividers?|storage)\b[^.;]{0,36}\bfor\s+(?:[\w-]+\s+){0,2}(?:silverware|flatware|cutlery|utensils?|spoons?|forks?|spatulas?|ladles?|tongs?)\b/i;

export function productVetoReasons(title) {
  const text = String(title ?? '');
  const isPet = PET.test(text);
  const hasAccessory = ACCESSORY_HINT.test(text);
  const reasons = [];
  // 中国卖家不碰的货（seller-taboos.mjs，2026-12-06）：枪械弹药、涉枪周边、防身警械、烟具电子烟、成人用品、二手翻新回收
  for (const label of sellerTabooReasons(text)) if (!reasons.includes(label)) reasons.push(label);
  for (const [label, re] of PRODUCT_VETO) {
    let target = text;
    if (label === '刃具喷雾化学品') {
      // 剥离免打孔措辞，避免把 No-Drill 挂钩/浴帘杆误判成电钻
      target = target.replace(NO_DRILL_PHRASE, ' ');
      // 硅胶 / 橡胶刮条不是刀刃
      target = target.replace(SOFT_BLADE, ' ');
      // 放颜料瓶的亚克力架/颜料收纳盒不是油漆化学品
      target = target.replace(PAINT_STORAGE_PHRASE, ' ');
      // 卖挂钩/收纳架且没有胶水/喷雾词时，adhesive 指免钉背胶，不是化学品
      if (hasAccessory && !REAL_CHEMICAL_HINT.test(target)) {
        target = target.replace(/\b(?:self[-\s]*)?adhesive\b/gi, ' ');
      } else if (VINYL_FILM_TOOL.test(target) && !REAL_CHEMICAL_HINT.test(target)) {
        // 贴膜刮板标题里的 "Adhesive Vinyl" 是被贴的膜，不是胶水
        target = target.replace(/\badhesive\b/gi, ' ');
      }
      // 装树脂/蜡料的收纳件（Resin Storage Organizer / Wax Storage Box）卖的是收纳不是化工料：
      // 标题里没有液剂/用量/浇铸/套装措辞时，摘掉树脂/环氧/蜡这几个词再判（"UV Dip Resin 200g" 这类照拦）
      if (hasAccessory && !CRAFT_CHEM_SELF.test(target)) {
        target = target.replace(/\b(plastisol|rosin|resin|epoxy|wax)\b/gi, ' ');
      }
    } else if (label === '成衣鞋包') {
      // 剥离"浴袍挂钩/衣帽架/首饰盒/袜子收纳盒"这类收纳硬件短语，纯衣物鞋包照常拦截
      target = target.replace(APPAREL_STORAGE_PHRASE, ' ').replace(STORAGE_FOR_APPAREL_PHRASE, ' ');
      // 用途清单里的衣物（for Crafts, Jewelry Beads, Office Supplies）和训练腰带 / "挂在腰带上"
      target = stripUseListTargets(target, `\\b${APPAREL_WORD}\\b`).replace(BELT_NOT_APPAREL, ' ');
    } else if (label === '儿童婴幼儿' && hasAccessory) {
      // 收纳件用途清单里的 toys / nursery / playroom / classroom（放什么、放哪个房间），不是玩具
      target = stripUseListTargets(target, KID_WORD);
    } else if (label === '易碎玻璃陶瓷' && CLEANING_TOOL_HINT.test(target)) {
      // 清洁工具标题里的 glass 是要擦的表面；"Glass Bowl""Hand Blown Glass" 这类材质描述没有这些短语，照常拦截
      target = target.replace(GLASS_AS_SURFACE, ' ');
    } else if (label === '音像出版物/IP周边' && (VINYL_FILM_TOOL.test(target) || CRAFT_VINYL_STORAGE.test(target))) {
      // 贴膜/手工刻字膜卷架标题里的 vinyl 是膜材，不是黑胶唱片；"Vinyl Record" 不摘
      target = target.replace(/\bvinyl\b(?!\s*(?:records?|albums?|lps?)\b)/gi, ' ');
    } else if (label === '活体种子' && (/\bfeeders?\b/i.test(target) || SEED_STORAGE_PHRASE.test(target))) {
      // 喂鸟器或种子收纳盒/信封套盒：卖的是容器不是活体种子
      target = target.replace(/\bseeds?\b/gi, ' ');
    }
    if (!re.test(target)) continue;
    // 宠物玩具/用品豁免"儿童"；入口食品不豁免——宠物零食同样是食品，照样不能做。
    // 标题里有 baby / crib / nursery 这类铁定的婴幼儿词就不豁免（2026-12-06，常识闸台账里发现的）：
    // 婴儿床铃标题里印着小兔子、小鸟，被"宠物用品"整条豁免放了过去
    if (label === '儿童婴幼儿' && isPet && !STRONG_KID_CUE.test(text)) continue;
    // 刀叉收纳盒/餐具架（Silverware Organizer / Utensil Holder / Cutlery Tray）卖的是收纳件不是入口餐具；
    // 但带挂钩/礼盒的沙拉夹（"Salad Tongs with Hanging Hooks"）不再因普通 hasAccessory 误豁免
    if (label === '食品接触餐具' && (TABLEWARE_STORAGE_PHRASE.test(text) || isPet)) continue;
    // 大件本身才判抛货；卖的是围绕大件的小配件就不判
    if (label === '抛货大件' && hasAccessory) continue;
    reasons.push(label);
  }
  return reasons;
}

/** 多件装：整包与单件口径不同，要单独标出来，不能直接跟单件比价 */
export function looksMultipack(title) {
  return /\b(\d+|two|three|four|five|six|eight|ten|twelve)[- ]?(pack|pcs|pieces?|count|ct|set)\b|\bset of (\d+|two|three|four|five|six)\b/i.test(
    String(title ?? ''),
  );
}

/** 配件/替换件/耗材：标题能看出来的部分（本地模型另有一道）。"part of" 是英文常用短语（"…的一部分"），不是替换件 */
export function looksAccessory(title) {
  const cleaned = String(title ?? '').replace(/\bpart\s+of\b/gi, ' ');
  return /\b(replacement|refill|spare|compatible|attachment|accessory|parts?)\b|\bfor\b[^.]{0,24}\b(model|series|pro|max|plus)\b/i.test(
    cleaned,
  );
}

// 真正的宠物用品词（给宠物本身用的：猫砂/狗链/猫碗/狗窝/宠物包/喂鸟器），与"给人类用的动物造型工艺品"区分开
// 2026-12-03 修：车载宠物垫（Dog Car Seat Cover / Back Seat Extender for Dogs / Dog Car Barrier）被"Dog"误判成动物造型外观专利款；
// 补上"宠物 + 车载"复合词，(?:cat|dog|pet)\s+seats? 只认 "dog seat" 紧邻，认不出中间隔了 Car 的写法
const REAL_PET_SUPPLY =
  /\b(pets?|litter|leash(?:es)?|harness(?:es)?|collar|kennels?|crates?|aquariums?|terrariums?|feeders?|birdhouses?|birdbaths?|scratchers?|scratching|grooming|chews?|kibble|poop|waste bags?|carriers?|strollers?|catnip|for\s+(?:cats?|dogs?|pets?|pupp(?:y|ies)|kittens?|birds?|rabbits?|hamsters?|guinea\s+pigs?)|(?:cat|dog|pet)\s+(?:bowls?|food|water|trees?|towers?|houses?|beds?|toys?|flaps?|doors?|carriers?|litter|mats?|gates?|ramps?|crates?|seats?|vests?|coats?|brush(?:es)?|nail|shampoo|grooming|harness|leash|collar)|(?:dog|cat|pet)s?\s+(?:car\s+(?:seats?|seat\s+covers?|hammocks?|barriers?|doors?|ramps?|stairs?|ladders?)|seat\s+(?:covers?|belts?|anchors?|cushions?)|back\s+seat\s+(?:covers?|extenders?|protectors?)|front\s+seat\s+covers?|cargo\s+(?:covers?|liners?|mats?|bars?)|window\s+(?:perch(?:es)?|guards?)|travel\s+(?:bags?|bowls?|carriers?|kits?|water\s+bottles?)|booster\s+seats?|safety\s+seats?)|(?:(?:cat|dog|pet|puppy|kitten)s?\s+)(?:(?:cooling|heated|heating|heat|crates?|kennels?|training|pee|potty|litter|calming|washable|orthopedic|orthopaedic|self[- ]warming|snuffle|whelping|senior|large|medium|small|extra\s+large|xl|xxl|waterproof|place|door|couch|sofa|bed|bedding|non[- ]slip|anti[- ]slip|leak[- ]?proof|reusable|comfort|therapeutic|gel|memory\s+foam|plush|fluffy|soft|quilted|fleece|thermal|self[- ]cooling|pressure[- ]relieving)\s+){0,4}(?:mats?|pads?|beds?|cushions?|pillows?|liners?|bedding))\b/i;
// 宠物类目本身（2026-12-03）：行上的大类/子类目名写着 Pet Supplies / Dogs / Cats 时，标题里的 Dog / Cat 是"给谁用的"，
// 不是"做成什么造型"——宠物垫、宠物窝不该再按"动物造型外观专利风险"压成待核
const PET_CATEGORY_RE = /\bpets?\b|\bdogs?\b|\bpupp(?:y|ies)\b|\bkittens?\b|\bcats?\b/i;
export function petCategoryOf(row) {
  const names = [row?.category, ...(Array.isArray(row?.subCategories) ? row.subCategories.map((s) => s?.name) : [])]
    .filter(Boolean)
    .join(' | ');
  return PET_CATEGORY_RE.test(String(names));
}
// 非宠物用品里的动物/卡通/装饰造型词（如 Wooden Cat Yarn Bowl / Owl Planter / Mushroom Lamp）：天然高概率撞美国外观专利
const NOVELTY_SHAPE_RE =
  /\b(cat|kitty|kitten|dog|puppy|bear|panda|owl|frog|duck|rabbit|bunny|fox|elephant|dinosaur|dino|unicorn|dragon|skull|mushroom|cactus|gnome|butterfly|turtle|whale|octopus|llama|sloth|hedgehog|penguin)\b/i;
// 其中的动物词：在宠物类目里只是"给谁用"，不算造型款
const ANIMAL_SHAPE_RE =
  /\b(cat|kitty|kitten|dog|puppy|bear|panda|owl|frog|duck|rabbit|bunny|fox|elephant|dinosaur|dino|unicorn|dragon|butterfly|turtle|whale|octopus|llama|sloth|hedgehog|penguin)\b/i;
// 明显偏送礼/礼品向的标题措辞（往往集中在 Q4 节日季爆发，淡季销量断崖）
const GIFT_INTENT_RE =
  /\bgifts?\s+for\s+(?:mom|mother|dad|father|women|men|her|him|lovers?|knitters?|crocheters?|teachers?|friends?|coworkers?|grandma|grandpa|grandparents?|sister|brother|wife|husband|couples?|adults?|teens?)\b|\bfor\s+[\w-]+\s+lovers?\b/i;

/**
 * 0 积分外观专利高危早筛：给人类用的动物/卡通造型款（如猫咪造型木碗、猫头鹰花盆）天然容易撞外观专利。
 * 真宠物用品（猫包、狗碗、猫砂铲、喂鸟器）豁免，不误伤。
 * petCategory（2026-12-03）：行上的类目路径本身就是宠物类（Pet Supplies / Dogs / Cats）时，动物词只说明"给谁用"，
 * 不再当造型款（Dog Cooling Mat XL 实测 0.98kg、履约费 23.8%，就因为一个 Dog 字被压成待核）；蘑菇/仙人掌/独角兽这类非动物造型词照旧提示。
 */
export function designPatentRiskCue(title, {petCategory = false} = {}) {
  const text = String(title ?? '');
  if (!text || REAL_PET_SUPPLY.test(text)) return null;
  const m = text.match(NOVELTY_SHAPE_RE);
  if (!m) return null;
  if (petCategory && ANIMAL_SHAPE_RE.test(m[0])) return null;
  return {
    kind: 'novelty-shape',
    match: m[0],
    reason: `造型/动物外观款（命中「${m[0]}」，非宠物用品）外观专利风险高，深挖前先搜美国外观专利并确认能否改外观`,
  };
}

/** 0 积分专车专用识别（Tesla / Rivian / Ford / Toyota / Honda / Jeep / RAM 等）：与通用车载件区分开 */
const VEHICLE_FIT_RE =
  /\b(?:for|fit(?:s|ting)?(?:\s+for)?|compatible\s+with)\s+(?:(?:\d{4}(?:\s*[-–/]\s*\d{4}|\s+\d{4})*\s+)*(?:tesla|rivian|ford|toyota|honda|jeep|subaru|dodge|ram|chevy|chevrolet|gmc|hyundai|kia|bmw|mercedes|audi|lexus|mazda|nissan|volkswagen|vw|buick|cadillac|chrysler|acura|infiniti|volvo|porsche|mitsubishi|lincoln|bronco|wrangler|wagoneer|tacoma|tundra|f-?150|silverado|sierra|sienna|rav4|cr-?v|civic|accord|outback|forester|highlander|4runner))\b/i;

export function vehicleFitCue(title) {
  const text = String(title ?? '');
  if (!text) return null;
  const m = text.match(VEHICLE_FIT_RE);
  if (!m) return null;
  return {
    kind: 'vehicle-fit',
    match: m[0].trim(),
    reason: `专车专用件（「${m[0].trim()}」）：吃具体车型与年款改款，备货别压太深，核实 1688 公模是否匹配最新款`,
  };
}

/** 0 积分礼品向早筛：标题主打"送给某某的礼物"，常在 Q4 旺季脉冲、淡季断崖 */
export function giftSeasonalCue(title) {
  const text = String(title ?? '');
  if (!text) return null;
  const m = text.match(GIFT_INTENT_RE);
  if (!m) return null;
  return {
    kind: 'gift-intent',
    match: m[0],
    reason: `标题偏送礼向（「${m[0]}」），礼品款常在年底脉冲、淡季断崖，深挖前先核全年淡季月销`,
  };
}

/**
 * 隐赚指数的原始定义（评论数不多 + 未进 Top100）直接在月销榜上行判定。
 * 这一条是"低评高销"的信号，不是"能做"的证明：月销达标由 salesMin 单独判。
 */
export function lowReviewHighSales(row, {reviewMax = 300, top100 = 100, requireRank = true} = {}) {
  const ranks = (row?.subCategories ?? []).map((s) => s.rankInSub).filter((v) => typeof v === 'number' && v >= 0);
  const inTop100 = ranks.length ? ranks.some((r) => r <= top100) : null;
  const reviews = row?.reviewCount;
  const lowReview = typeof reviews === 'number' && reviews >= 0 ? reviews <= reviewMax : null;
  // requireRank=false：平台没有子类目名次（或预设不要求「未进 Top100」）时，只按评论数判
  if ((requireRank && inTop100 === null) || lowReview === null) {
    return {pass: null, inTop100, lowReview, reason: requireRank ? '子类目名次或评论数没采到' : '评论数没采到'};
  }
  if (!requireRank)
    return {pass: lowReview, inTop100, lowReview, reason: lowReview ? null : `评论 ${reviews} 超过 ${reviewMax}`};
  return {
    pass: !inTop100 && lowReview,
    inTop100,
    lowReview,
    reason: inTop100
      ? `已进子类目 Top${top100}（最好名次 ${Math.min(...ranks)}）`
      : lowReview
        ? null
        : `评论 ${reviews} 超过 ${reviewMax}`,
  };
}

// 正面白名单（2026-12-01 架构性调整）：不再问"要排除什么"——那是个开放集合，永远补不完
// （今天补了品牌品、季节品、K-pop、Skyrim、瓦数电器、抛货大件、配角豁免……下一轮还会冒出新的）。
// 改成问："**哪些形态是这门生意能做的**"。商品标题里必须出现这些"无电、无品牌、无 IP、
// 非食品、非季节"的通用形态名词，才允许进"可做"；不出现就待核（不是毙掉，是没证据说能做）。
export const ALLOWED_FORMS =
  /\b(organizers?|organisers?|holders?|racks?|caddies?|caddy|bins?|box(?:es)?|hooks?|hangers?|clips?|straps?|liners?|trays?|dispensers?|dividers?|shelves|shelf|stands?|bags?|pouch(?:es)?|sleeves?|wraps?|bands?|ties?|rings?|brackets?|mounts?|inserts?|spacers?|guards?|protectors?|labels?|stoppers?|drainers?|scrapers?|brush(?:es)?|sponges?|cloths?|towels?|mats?|placemats?|coasters?|napkins?|aprons?|gloves?|mitts?|pads?|covers?|cases?|pockets?|panels?|strips?|seals?)\b|(?:haken|halter|halterung|korb|matte|unterlagen?|untersetzer|bürsten?|taschen?|beutel|einsatz|einsätze|ablage|klammern|kabelbinder|tuch|tücher)(?=$|[^a-zäöüß])/i;

/** 标题是否落在"能做的形态"白名单里；返回命中的形态词（没命中就是 null） */
export function allowedForm(title) {
  const m = ALLOWED_FORMS.exec(String(title ?? ''));
  return m ? m[0].toLowerCase() : null;
}
