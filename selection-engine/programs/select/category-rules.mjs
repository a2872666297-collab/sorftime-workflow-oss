// category-rules.mjs — 品类黑名单（共识，不看数据）
//
// 用途：选市场时**先按名字剔除**，不给这些类目花任何调用。来源是《选品判据-中小卖家》"法规/危险品"段、
// 《选品方法论》排除清单，以及中国跨境卖家的共同经验。
//
// 两条原则（2026-11-25 与用户对齐）：
//   1. 只放两类：①合规/物流硬红线（认证、禁运、适配、IP）；
//      ②物理上做不了（大件家具家电、易碎玻璃陶瓷）。
//   2. "卷、重、低值、退货率高"属于看数据的判断，**不进黑名单**——放进来会把能做的品悄悄杀掉
//      （宠物耗材、蜡烛、贺卡、贴纸、首饰都是这么被误伤过的）。
//
// 2026-11-25 第二轮修正：上一版按"类目名里出现任何词"匹配，误杀严重。实测被错杀的例子：
//   Laundry Hampers（laundry）、Shower Caddies（shower）、Free Standing Shoe Racks（shoe）、
//   Chew Toys（toys，宠物玩具没被 PET 认出来）、Spice Racks（spice）、Plant Stands（plant）。
//   改法：**看核心名词（最后一个词）**。核心名词是收纳/家具/家居硬货时，前缀里的品类词只是定语，
//   不据此剔除；只有电动/刃具/活体/易碎/型号适配/IP 这几类硬红线不受此豁免。
//
// 匹配规则：词干前加词边界、后面不加，这样 drink 能匹配 Drinks、tooth 能匹配 Toothpaste；
// 复合词（Multivitamins）单独列。宠物类单独豁免"玩具""餐具"这两条。
// 枪械、烟具、成人、二手翻新这一组在 seller-taboos.mjs（2026-12-06），类目和品两边共用。

import {THIN_LIGHT_FORMS} from '../light-forms.mjs';

import {sellerTabooCategoryReasons} from './seller-taboos.mjs';

export const PET =
  /\b(pet|pets|dog|dogs|cat|cats|puppy|kitten|kennel|aquarium|aquariums|reptile|bird|birds|hamster|rabbit|chew|chews|squeak|squeaky|fetch|tug)\b/i;
/**
 * 核心名词是这些词时，说明类目卖的是收纳/家具/家居硬货，前缀里的品类词只是定语。
 * 例：Shoe Racks（卖架子）、Laundry Hampers（卖筐）、Shower Caddies（卖挂篮）。
 * 注意：case / cover / protector / sleeve / bag 不能进这张表——手机壳就是这么漏进来的。
 */
export const SAFE_HEADS = new Set([
  'organizer',
  'organizers',
  'organization',
  'storage',
  'holder',
  'holders',
  'rack',
  'racks',
  'shelf',
  'shelves',
  'stand',
  'stands',
  'hook',
  'hooks',
  'hanger',
  'hangers',
  'caddy',
  'caddies',
  'hamper',
  'hampers',
  'basket',
  'baskets',
  'bin',
  'bins',
  'box',
  'boxes',
  'tray',
  'trays',
  'dispenser',
  'dispensers',
  'container',
  'containers',
  'divider',
  'dividers',
  'frame',
  'frames',
  'board',
  'boards',
  'mat',
  'mats',
  'rug',
  'rugs',
  'curtain',
  'curtains',
  'pillow',
  'pillows',
  'pillowcase',
  'runner',
  'runners',
  'coaster',
  'coasters',
  'decor',
  'decoration',
  'decorations',
  'clock',
  'clocks',
  'label',
  'labels',
  'strap',
  'straps',
  'clip',
  'clips',
  'hook',
  'rail',
  'rails',
  // 2026-11-27 补：Desk Pads 曾因 desk 被当大件家具、Shelf Brackets 曾因 brace 被当保健护具，都是方向词表里的正经品类
  'pad',
  'pads',
  'bracket',
  'brackets',
  'ledge',
  'ledges',
]);
/**
 * 强收纳头词（SAFE_HEADS 的子集，2026-12-03）：核心名词是这些时，卖的一定是收纳/承载件本体。
 * "按名字就是季节品"的规则只认这组头词的豁免——
 *   Holiday Décor Storage（装节日装饰的收纳箱，全年卖）放行；Outdoor Holiday Decorations（装饰本体）照拦。
 * 以前装饰/垫/板这类弱头词也能豁免节日规则，结果 Outdoor Holiday Decorations 靠 "decorations" 混过黑名单，白花 2 次调用才被走势拦下。
 */
export const STORAGE_HEADS = new Set([
  'organizer',
  'organizers',
  'organization',
  'storage',
  'holder',
  'holders',
  'rack',
  'racks',
  'shelf',
  'shelves',
  'hook',
  'hooks',
  'hanger',
  'hangers',
  'caddy',
  'caddies',
  'hamper',
  'hampers',
  'basket',
  'baskets',
  'bin',
  'bins',
  'box',
  'boxes',
  'tray',
  'trays',
  'dispenser',
  'dispensers',
  'container',
  'containers',
  'divider',
  'dividers',
  'stand',
  'stands',
  'bracket',
  'brackets',
  'ledge',
  'ledges',
]);
/**
 * 轻小日用品形态头词（2026-12-03，只给盲扫排序用，不删类目）：
 * 新手无厂无牌，做得动的是收纳/挂钩/垫/托盘/夹子这类有明确形态的日用品。
 * 类目核心名词落在这张表里 → 盲扫时排在前面；看不出卖什么的（Materials / Compounds / Women）排在后面。
 * 这是我们自己的排序口径，不是平台规则（铁律 4）。
 */
export const EVERYDAY_LIGHT_FORMS = new Set([
  ...STORAGE_HEADS,
  'mat',
  'mats',
  'pad',
  'pads',
  'board',
  'boards',
  'liner',
  'liners',
  'brush',
  'brushes',
  'clip',
  'clips',
  'strap',
  'straps',
  'label',
  'labels',
  'coaster',
  'coasters',
]);
/**
 * 薄/软/小件形态头词（2026-12-03 实证，只给有重量上限的盲扫排序用，不删类目）：
 * 按历史单品详情算过"≤1kg 且履约费占售价 ≤25%"的同时通过率（现算：node selection-engine/audit/light-form-prior.mjs）——
 * 杯垫/托盘/护膝这类薄小件明显偏高，板类和收纳架/收纳盒/收纳筐明显偏低；实跑里公告板、水槽下收纳整类详情全部超重。
 * 以前把这些头词一视同仁排第一梯队，结果首批几个类目几十次调用只换来 0 个可做。
 * 这是我们自己的排序口径，不是平台规则（铁律 4）；样本有限，只影响先后，不改判定。
 */
export {THIN_LIGHT_FORMS};
/** 这几类是硬红线，核心名词安全也不豁免（电动就是电动，玻璃就是玻璃） */
export const HARD_LABELS = new Set([
  '带电电池照明电子',
  '刀具喷雾化学品',
  '活体植物土肥',
  '型号适配电子配件',
  '易碎玻璃陶瓷',
  '品牌IP风险',
  '大件平铺抛货',
]);
export const CATEGORY_BLACKLIST = [
  // 食品饮料：含饮、粉、粮、零食、调味、宠物食品
  [
    '食品饮料',
    /\b(food|snack|candy|chocolate|beverage|drink|coffee|tea|water|juice|soda|grocery|season|spice|sauce|honey|vinegar|balsamic|nut|peanut|cereal|oat|flour|sugar|salt|cookie|biscuit|cracker|pasta|rice|soup|marshmallow|seaweed|nori|kelp|breakfast|topper|canned|pantry|condiment|syrup|jam|preserv|dressing|marinade|electrolyte|sweetener|dessert|baking|yeast|broth|puree|granola|provision|meal|edible|ingredient)/i,
  ],
  // 保健品/补充剂/药品/医疗器械（2026-11-25 实测漏过 Moxa Body Warmer；2026-12-02 漏过 First Aid Kits；2026-12-03 漏过 Thermometers / 医疗辅助餐具 / Recovery Collars 术后恢复圈）
  [
    '保健品补充剂药品',
    /\b(supplement|vitamin|multi\s*vitamin|collagen|probiotic|protein|magnesium|calcium|zinc|omega|fish oil|herbal|extract|echinacea|borage|medicine|medical|first\s*aid|pharma|treatment|therapy|orthopedic|brace|remedy|ointment|suppositor|moxa|moxibustion|acupressure|acupuncture|thermometers?|oximeters?|blood\s+pressure|hearing\s+aids?|daily\s+living\s+aids?|eating\s+aids?|mobility\s+aids?|wheelchairs?|crutch(?:es)?|parkinson|arthritis|tremors?|incontinence|diabetic|recovery\s+collars?|e[- ]?collars?|buster\s+collars?)/i,
  ],
  // 美妆/护肤/外用/个护/口腔
  [
    '美妆个护外用',
    /\b(beauty|cosmetic|makeup|skincare|skin care|serum|lotion|shampoo|conditioner|soap|sunscreen|perfume|deodorant|antiperspirant|moisturi[sz]|cleanser|cleanse|wash|shower|bath|lipstick|mascara|nail|polish|fragrance|balm|salve|cream|ointment|tooth|mouthwash|dental|oral|floss|whitening|razor|shaving|hair|wig|lash|brow|tattoo|wipes|diaper|feminine|intimate)/i,
  ],
  // 儿童/婴幼儿/玩具（宠物玩具豁免，见 PET）
  [
    '儿童婴幼儿玩具',
    /\b(kid|child|baby|babies|infant|toddler|toy|nursery|teether|pacifier|costume|party favor|slime)/i,
  ],
  // 同日实测漏过 Air Compressors & Inflators；2026-12-02/03 全站蓝海直筛实测漏过 Ultrasonic Repellers / Handsets / GPS Trackers / Vibrating Alarm / Surveillance Camera Lenses
  // 2026-12-03 修老规则误伤：Cable Organizers（理线器）、Mouse Pads（鼠标垫）、Keyboard Trays（键盘托）、Socket Organizers（套筒收纳架）
  // 都是正经轻小收纳件，不是带电件——这些词后面紧跟收纳/垫类名词时不按带电算
  [
    '带电电池照明电子',
    /\b(batter|charger|cable(?!\s+(?:organizers?|organisers?|management|clips?|holders?|box(?:es)?|ties?|straps?|sleeves?|hangers?|covers?|raceways?|wraps?|coils?|reels?))|adapter|heater|heating|electric|electrical|welder|lighting|light|lamps|flashlight|power bank|power strip|surge protector|extension cord|outlet|plug|socket(?!\s+(?:organizers?|organisers?|trays?|rails?|holders?))|generator|motor|sensor|monitor|router|speaker|headphone|earbud|keyboard(?!\s+(?:trays?|stands?|holders?|drawers?))|mouse(?!\s+(?:pads?|mats?|wrist))|webcam|printer|ink|toner|transformer|voltage|hand ?warmers?|body warmers?|heating pads?|heat packs?|electric blankets?|compressors?|inflators?|ultrasonic|repellers?|repellents?|deterrents?|handsets?|gps|trackers?|vibrating|smartwatch|watch(?:es)?|surveillance|camera\s+lens(?:es)?|security\s+cameras?|dash\s+cams?|\baa\b|\baaa\b|\b9v\b|cr2032)/i,
  ],
  // 2026-12-03 实测漏过：水族/宠物饮水 Fountain（水泵+电）、Hydroponics（水泵+补光灯）本地模型才拦下；Fountain Pen（钢笔）不是电动，排除
  ['带电电池照明电子', /\b(hydroponics?|fountains?)\b(?!\s+pens?\b)/i],
  // 2026-12-03 夜德站实测漏过：德站类目名全是德语，电动饮水机 / 自动喂食器 / 车载充电器 / 婴儿后视镜 / 汽配 / 男士腰带 / 宠物零食
  // 全部绕过英文黑名单。这里只补"硬红线"的德语说法，和上面的英文规则一一对应；
  // 重不重不加进来：按本文件开头的原则，重量是看数据的事（详情阶段的重量线 + "整批超重"的 7 天记忆管它）
  [
    '带电电池照明电子',
    /(trinkbrunnen|katzenbrunnen|futterautomat|automatisierte?\s+futterspender|ladestation|wachstumslicht|kabellos|beheizbar|elektrisch|\bakku\b)/i,
  ],
  ['儿童婴幼儿玩具', /(spielzeug|kinderzimmer|kinderautositz|kindersitz|für babys|\bkinder\b)/i],
  ['食品饮料', /(zahnpflege-?snacks?|hundefutter|katzenfutter|leckerli|snacks?)/i],
  ['型号适配电子配件', /(autozubehör|für kfz|\bkfz-|autoreifen)/i],
  ['服饰鞋包', /(gürtel|bekleidung|kleidung|\bschuhe\b)/i],
  // 刀具/喷雾/易燃/化学品（2026-11-25 实测漏过 Compressed Air Dusters：带电+气雾罐，禁运）
  [
    '刀具喷雾化学品',
    /\b(knife|knives|blade|scissors?|shears?|snips?|chainsaws?|saws?|drills?|grinders?|sanders?|trimmers?|mowers?|sword|dagger|spray|aerosol|duster|air blower|compressed air|flammable|ignition|lighter|fuel|gas|chemical|pesticide|herbicide|insecticide|rodenticide|poison|trap|glue|adhesive|solvent|paint|thinner|acid|alkaline|bleach|disinfect|sanitiz)/i,
  ],
  // 活体/种子/植物/土肥（plant/flower/tree 不再单独触发：Plant Stands、Artificial Flowers 是正经品类）
  [
    '活体植物土肥',
    /\b(seeds?(?!\s+(?:storage|organizers?|organisers?|box(?:es)?|holders?|binders?|keepers?))|bulbs?|sod|soil|fertilizer|mulch|compost|live plant|live plants|houseplant|houseplants)/i,
  ],
  // 型号适配/电子配件/替换件。
  // 强特征（写明给哪个机型、替换件、耗材、接口/车型强适配配件）一律算；弱特征词（case / cover / skin / sleeve…）只有核心名词不是
  // 收纳/家居硬货时才算——否则 "Tool Cases & Boxes"（工具箱）、"Storage Cases" 这类正经收纳会被当成手机壳误杀
  // 2026-12-03 实测：Nozzles / Lances & Wands（高压水枪接口配件）、Seat Liners（婴儿车/车载适配座垫）属强适配配件，盲扫进场全是配件退货坑
  [
    '型号适配电子配件',
    /\b(?:for iphone|for samsung|for galaxy|for ipad|for kindle|for pixel|for macbook|for laptop|for nintendo|for playstation|for xbox|compatible with|replacement|refill|cartridge|filter|insert|screen protector|phone case|phone cover|nozzle|lance|wand|seat\s+liner|lug\s+nut)s?\b/i,
  ],
  ['型号适配电子配件', /\b(case|cover|protector|skin|sleeve)s?\b/i, 'weak'],
  // 服饰鞋包（成衣、套装、内衣、袜帽、包、贴身腕带/头带）——2026-11-25 实测漏过 Tops & Corsets，2026-12-02 漏过 Polos，2026-12-03 补护腕/表带
  [
    '服饰鞋包',
    /\b(shirt|t-shirt|polos?|pant|trouser|jean|dress|skirt|sweater|sweatshirt|hoodie|pullover|cardigan|jacket|coat|sock|hosiery|shoe|sneaker|boot|sandal|slipper|hat|cap|glove|scarf|shawl|belt|tie\b|bag|backpack|wallet|purse|fashion|apparel|clothing|tracksuit|sweatsuit|thobe|robe|lingerie|underwear|bra\b|swimwear|pajama|nightgown|uniform|pant set|active set|hair extension|top\b|tops\b|corset|blouse|bodysuit|leggings?|short\b|shorts\b|skort|jumpsuit|romper|vest\b|knitwear|outerwear|activewear|sleepwear|shapewear|stockings?|tights|sweatpants?|sweatshirts?|sweatsuits?|hoodies|wristbands?|armbands?|sweatbands?|headbands?|bracelets?|watch\s+bands?|lanyards?)/i,
  ],
  // 食品接触/餐具/水具/炊具（宠物碗豁免）——2026-12-03 补 Salad Servers / Tongs / Spoons / Ladles / Spatulas 等直接接触食物器具，
  // 以及厨房小工具（压蒜器/削皮刀/开罐器/研磨器）：这些全是入口接触件，材质合规要求与餐刀叉一样
  [
    '食品接触餐具炊具',
    /\b(tableware|dinnerware|drinkware|tumbler|mug|cup(?!board)|bottle|straw|cutlery|utensil|plate|bowl|food storage|spice jar|cutting board|bakeware|cookware|pan\b|pot\b|kettle|thermos|flask|servers?|tongs?|spoons?|forks?|ladles?|spatulas?|whisks?|peelers?|strainers?|colanders?|graters?|mashers?|skewers?|chopsticks?|turners?|skimmers?|salad\s+hands?|serving\s+(?:utensils?|sets?|bowls?|trays?|platters?|dish(?:es)?)|mandolines?|zesters?|citrus\s+juicers?|lemon\s+squeezers?|meat\s+tenderizers?|can\s+openers?|bottle\s+openers?|corkscrews?|wine\s+openers?|potato\s+ricers?|apple\s+corers?|egg\s+(?:slicers?|separators?)|pizza\s+(?:cutters?|wheels?)|pastry\s+(?:blenders?|brush(?:es)?|cutters?|wheels?)|food\s+choppers?|meat\s+(?:grinders?|slicers?|hammers?)|pepper\s+mills?|cheese\s+graters?|nut\s+crackers?|jars?)/i,
  ],
  // 大件家具家电（层板/置物架这类轻小件不在此列——它们是正经小卖家品类）
  // 2026-12-03 实测漏过：Utility Carts / Carts & Stands（带轮推车 3–7kg）、Chair Mats（办公椅垫 1.5–3kg 卷装抛货）、
  // Presentation / Dry Erase Boards（大幅面板）、Garden Sculptures & Statues（树脂摆件 2kg+，且是非叶子大类）、Greenhouses（温室棚）
  [
    '大件家具家电',
    /\b(furniture|mattress|sofa|desk|chair|table|cabinet|dresser|wardrobe|bed\b|refrigerator|washer|dryer|oven|microwave|dishwasher|vacuum|air conditioner|humidifier|purifier|carts?|sculptures?|statues?|easels?|greenhouses?|germination\s+(?:kits?|equipment))/i,
  ],
  // 大幅平铺抛货（2026-12-03 实测漏过）：办公椅垫 1.5–3kg 卷装、白板/演示板 60–90cm 大面板、地毯走廊毯 Runners。
  // 核心名词是 mat / board / runner（本来算安全头词），所以必须进 HARD_LABELS 才不被"收纳件豁免"放过
  // （桌旗 Table Runners 是轻薄纺织品，不在此列）
  ['大件平铺抛货', /\b(chair\s+mats?|presentation\s+boards?|dry\s+erase|whiteboards?|(?<!table\s)runners?)\b/i],
  // 易碎玻璃陶瓷
  ['易碎玻璃陶瓷', /\b(glass|ceramic|porcelain|mirror|vase|terrarium)/i],
  // 工业承重五金/防坠索具（安全责任与材质验厂门槛高，新手不碰）
  ['工业承重五金', /\b(shackles?|clevis|turnbuckles?|rigging|carabiners?)\b/i],
  // 日用快消：纸品、洗涤、清洁、垃圾袋、香氛、碎纸填料（重和低值靠数据判，但纸品/洗涤/垃圾袋/填料属共识耗材）
  [
    '日用快消耗材',
    /\b(toilet paper|paper towel|tissue|napkin|detergent|softener|cleaner|trash bag|garbage bag|foil|plastic wrap|parchment|laundry\s+detergent|air freshener|matches|shredded\s+(?:paper|filler)|crinkle\s+paper|packing\s+peanuts?|mailers?|envelopes?|paper\s+rolls?|register\s+rolls?|thermal\s+paper|paper\s+products?|kraft\s+paper|bubble\s+wrap)/i,
  ],
  // 化工/手工原材料（2026-12-03 实测漏过：Modeling Compounds 出的是 plastisol / UV 树脂 / 松香；Candle Making 与 Wax 是蜡料）：
  // 卖的是原料不是日用品，涉化学品与易燃，新手不碰。装这些原料的收纳件（Resin Organizer / Paint Storage）核心名词是收纳，照常放行
  [
    '化工原料手工材料',
    /\b(candle\s+making|wax(?:es)?|wax\s+melts?|resins?|epoxy|plastisol|rosin|modeling\s+compounds?|modeling\s+paste|molding|casting|clay|putty|plasters?|glaze(?:s)?|pottery|ceramics?)/i,
  ],
  // 小众专业器材/耗材（2026-12-03 实测漏过：Cricket ×2 / Volleyball ×2 / Martial Arts 全站盲扫靠 0 关键词才发现是大类；Magnifiers 是阅读辅助器具）：
  // 球类/拍类/护具靠品牌（Wilson、Spalding）与型号吃饭，美术耗材同理（Arteza、Strathmore），无厂无牌的新手没有入场券。收纳这些器材的架子照常放行
  [
    '小众专业器材耗材',
    /\b(cricket|volleyball|basketball|baseball|softball|soccer|football|tennis|badminton|golf|hockey|lacrosse|rugby|handball|squash|pickleball|skateboards?|skateboarding|snowboards?|snowboarding|skis?|skiing|surfboards?|surfing|scuba|boxing|karate|taekwondo|judo|martial\s+arts|fencing|archery|paintball|airsoft|magnifiers?|loupes?|microscopes?|telescopes?|binoculars?|canvas|drawing|painting|sketch(?:ing)?|art\s+sets?|art\s+supplies|markers?|highlighters?|crayons?|pastels?|watercolou?rs?|colou?red\s+pencils?|calligraphy|printmaking|pens?|pencils?|chalk\b|signage|sign\s+holders?|sign\s+stands?)/i,
  ],
  // 强季节/节日专供（贺卡、包装、贴纸不在此列——那些靠数据判季节性）
  // 2026-11-25 实测漏过「Bows & Ribbons」（关键词 christmas bows），补节日装饰词
  // 2026-12-03 实测漏过「Outdoor Holiday Decorations」：节日规则里没有 holiday，靠 decorations 这个弱头词豁免；现在 holiday 入表，且只认强收纳头词豁免
  [
    '强季节节日',
    /\b(christmas|halloween|thanksgiving|valentine|easter|hanukkah|st\.? patrick|shamrock|snowflake|garland|ornament|advent|nativity|wreath|bow\b|bows\b|ribbon|stocking|nutcracker|reindeer|santa|elf\b|pumpkin|easter egg|confetti|balloon|holiday)/i,
  ],
  // 品牌/IP 风险
  [
    '品牌IP风险',
    /\b(disney|marvel|pokemon|nintendo|hello kitty|star wars|harry potter|nfl|nba|barbie|lego|superhero|mickey)/i,
  ],
];
/** 英式拼写归一（Shopee 的类目名是英式：Organiser → Organizer），不归一就跟方向词、安全名词表都对不上 */
export function americanize(word) {
  return String(word)
    .replace(/isers?$/, (m) => (m.endsWith('s') ? 'izers' : 'izer'))
    .replace(/isation$/, 'ization');
}
/** 泛词尾巴（& Accessories / Office Filing Products / Cleaning Supplies）：不是核心名词，判断时跳过 */
export const GENERIC_TAILS = new Set(['accessory', 'accessories', 'product', 'products', 'supply', 'supplies']);
/** 整个类目名只有泛词的组合（Sets / Parts & Accessories / Kits / Accessories）：定不出品，也挑不出词，直接不看 */
export const GENERIC_ONLY_NAME =
  /^(?:set|sets|accessor(?:y|ies)|parts?|kits?|misc|other|general|products?|supplies|materials?|collection)(?:\s*(?:&|,|\band\b)\s*(?:set|sets|accessor(?:y|ies)|accessor(?:y|ies) sets?|parts?|kits?|misc|other|general|products?|supplies|materials?|collection))*$/i;
/** 类目名以"零件 / Accessories"收尾：Car Travel Accessories（车载配件）、Spare Parts（替换件）——类目卖的就是配件，新手不做配件 */
export const ACCESSORY_WORD = /\bparts?\b|\baccessor(?:y|ies)\b/i;
/** "X & Accessories"（本体 + 配件并列，如 Nail Art Decoration & Accessories / Desk Organizers & Accessories）：本体是正经品类，不算配件类目 */
export const ACCESSORY_JOINED = /(?:&|,|\band\b)\s*accessor(?:y|ies)\s*$/i;
/**
 * 类目名核心名词是不是轻小日用品形态（收纳/挂钩/垫/托盘/夹子…）。只用于盲扫排序，不删类目。
 * 例：Drawer Organizers / Scratching Pads / Litter Mats → true；Reading & Writing Materials / Modeling Compounds / Women → false
 */
export function everydayLightForm(name) {
  const heads = headTokens(name);
  const has = (t) => EVERYDAY_LIGHT_FORMS.has(t) || EVERYDAY_LIGHT_FORMS.has(t + 's');
  return heads.length > 0 && heads.some(has);
}
/**
 * 轻小形态分三层（有重量上限的盲扫按它排先后）：0 = 薄/软/小件（垫、衬、托盘、钩、夹）；
 * 1 = 其他有明确形态的日用品（收纳盒/架/筐）；2 = 看不出卖什么的（Materials / Compounds / Women）。
 * 没有重量上限时 EverydayLightForm 的两层口径不变。
 */
export function everydayLightFormTier(name) {
  const heads = headTokens(name);
  if (heads.length === 0) return 2;
  const has = (t, set) => set.has(t) || set.has(t + 's');
  if (heads.some((t) => has(t, THIN_LIGHT_FORMS))) return 0;
  return heads.some((t) => has(t, EVERYDAY_LIGHT_FORMS)) ? 1 : 2;
}
/** 配件类目判定：名字里带零件/配件字样，且没有任何强收纳头词兜底（"X & Accessories" 并列结构不算） */
export function accessoryCategory(text, heads, isStorageTok) {
  if (!ACCESSORY_WORD.test(text)) return false;
  if (heads.some(isStorageTok)) return false;
  return !ACCESSORY_JOINED.test(text.trim());
}
/** 类目名的核心名词（每一段 & / , 的最后一个实词，单数化）。Desk Organizers & Accessories → organizer；Shelves & Racks → shelf、rack */
export function headTokens(text) {
  const out = [];
  for (const seg of String(text)
    .toLowerCase()
    .split(/&|,|\band\b/)) {
    const toks = seg.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = toks.length - 1; i >= 0; i -= 1) {
      const tok = toks[i];
      // 泛词尾巴跳过（前面还有别的词时）；整段只有泛词（"Accessories"）就没有核心名词
      if (GENERIC_TAILS.has(tok) && i > 0) continue;
      if (GENERIC_TAILS.has(tok)) break;
      out.push(americanize(tok.replace(/s$/, '')));
      break;
    }
  }
  return out;
}

/** 名字 → 剔除原因；宠物类豁免"玩具""餐具"；核心名词是收纳/家具时不因定语被剔 */
export function blacklistReasons(name) {
  const text = String(name ?? '');
  const reasons = [];
  // 中国卖家不碰的货（枪械弹药、防身警械、烟具电子烟、成人用品、二手翻新回收，见 seller-taboos.mjs）：
  // 不受"核心名词是收纳件"的豁免——Gun Storage Racks、Gun Cleaning Kits 的核心名词也是 rack / kit
  for (const label of sellerTabooCategoryReasons(text)) if (!reasons.includes(label)) reasons.push(label);
  // 类目名太泛（Sets / Accessories / Parts & Accessories）：定不出品，也挑不出词，直接不看
  if (GENERIC_ONLY_NAME.test(text.trim())) reasons.push('类目名太泛');
  const isPet = PET.test(text);
  // 2026-12-03 修漏洞：并列类目如 Utensils & Holders，前半段核心名词是餐具本身而非收纳件。
  //   - 非弱规则（如食品接触餐具/服饰/美妆）：必须全部并列段的核心名词都属安全收纳硬货才豁免（allSafeHead）；
  //   - 弱特征规则（case/cover/sleeve）：只要存在安全收纳核心名词（如 Tool Cases & Boxes）即可豁免（anySafeHead）。
  const heads = headTokens(text);
  const isSafeTok = (t) => SAFE_HEADS.has(t) || SAFE_HEADS.has(t + 's');
  const isStorageTok = (t) => STORAGE_HEADS.has(t) || STORAGE_HEADS.has(t + 's');
  const allSafeHead = heads.length > 0 && heads.every(isSafeTok);
  const anySafeHead = heads.some(isSafeTok);
  const allStorageHead = heads.length > 0 && heads.every(isStorageTok);
  // 配件类目（Car Travel Accessories / Spare Parts）：类目卖的就是配件，新手不做配件；
  // "Nail Art Decoration & Accessories""Desk Organizers & Accessories" 是"本体 & 配件"并列，本体是正经品类，不算
  if (!isPet && accessoryCategory(text, heads, isStorageTok)) reasons.push('配件类目');
  for (const [label, re, strength] of CATEGORY_BLACKLIST) {
    const hit = re.exec(text);
    if (!hit) continue;
    if (label === '儿童婴幼儿玩具' && isPet) continue;
    if (label === '食品接触餐具炊具' && isPet) continue;
    // 核心名词是收纳/家具/家居硬货：这些品类词只是定语，不据此剔除。
    // 硬红线不豁免——除非它只是弱特征词命中（见"型号适配电子配件"那条）
    // 节日规则只认强收纳头词：装节日装饰的收纳箱全年卖，节日装饰本体（… Decorations / … Doormats）照拦
    // 命中的词组本身包含核心名词（Cutting Boards / Serving Trays：卖的就是这块板/这个托盘本体）不算"定语"，照拦；
    // "Food Storage Containers" 的定语是"装食物的"，容器直接接触食物，同样照拦（Spice Racks / Pot Lid Holders 这类隔着一层的仍放行）
    const headInMatch = heads.some((h) => new RegExp(`\\b${h}s?\\b`, 'i').test(hit[0]));
    const foodStorageSelf = label === '食品接触餐具炊具' && /\bfood\s+storage\b/i.test(hit[0]);
    if (label === '强季节节日') {
      if (allStorageHead) continue;
    } else if (
      strength === 'weak' ? anySafeHead : allSafeHead && !HARD_LABELS.has(label) && !headInMatch && !foodStorageSelf
    )
      continue;
    // 强、弱两条可能同时命中同一个名字，同一个原因只记一次
    if (!reasons.includes(label)) reasons.push(label);
  }
  return reasons;
}
