// seller-taboos.mjs — 中国跨境卖家不碰的货（共识闸，按类目名 / 标题判，不看数据）
//
// 为什么单列一个文件（2026-12-06）：类目黑名单和品级黑名单里原本没有"枪"这个字，隐赚榜把 Gun Holsters /
// Gun Cleaning Kits 当成正经类目放了出来，清单里混进了肩挂枪套和 9mm 手枪清洁包。这一组规矩同时给
// 类目（category-rules.mjs）和品（product-rules.mjs）用，免得两边各写一份、又漏一边。
//
// 依据（核实日期 2026-12-06；只留判断本体，不留出处）
//   ① 平台（亚马逊美国站武器政策）
//      禁售：一切枪支（含古董收藏枪）、枪弹及其组件（弹头、弹壳、底火）、弹匣与扩容件、消音器（含模型和气枪版）、
//            枪的内部或活动零件（标成彩弹枪 / 气枪 / 玩具枪用途也禁）、没有法定标识的仿真枪 / 玩具枪。
//      明文允许：枪套、瞄具、固定枪托这类配件。
//   ② 国内（《枪支管理法》）
//      禁止制造、销售仿真枪；制造、配售、运输枪支的主要零部件和弹药，按枪支一样管。
//      "枪支散件"只认专门用于组成枪支的主要零部件，销钉、螺丝、弹簧这类通用件不算。
//      枪套、清洁包、枪柜不是枪支也不是主要零部件，国内不按枪支管。
//   ③ 出口（《军品出口管理条例》及海关口径）
//      军品出口经营权国家特许，普通卖家只能走军贸公司代理，海关凭军品出口许可证验放。
//      民用渠道和军用渠道的界线看军用特征，不看税号：海关口径把民用枪瞄准镜和军用枪瞄准具分开，
//      前者凭出口合同报关。跨境电商出口作战服、绑腿快拔枪套、战术背心，被按无证出口军品查处，案例已有。
//   ④ 海关禁限表：各种武器、仿真武器、弹药及爆炸物品禁止进出境；管制刀具属限制进出境，凭证明放行。
//   ⑤ 电子烟：2022 年 5 月起纳入烟草专卖监管。仅出口的电子烟要符合目的地法规，出口企业须持证并在统一交易平台备案；
//      物流渠道普遍把电子烟列为禁运或敏感货。
//   ⑥ 物流口径：货分普货 / 敏感货 / 禁运品。无电、无液、无粉、无磁、无品牌、无食品药品属性才是普货；
//      带电、液体膏体粉末、磁性、品牌仿牌、食品药品保健、电子烟、光盘、成人用品属敏感货，要走专门渠道。
//   ⑦ 成人用品：欧盟站官方指南要求遵守成套的图片、措辞、类目节点规范，仿真人偶禁售，违规移除销售权限。
//   ⑧ 二手 / 翻新 / 回收货：白牌生意是从 1688 进通款贴自己的牌，二手翻新的品牌货不是通款，还带着别人的商标。
//      这一条是生意逻辑，不是平台规则（二手翻新成色在各类目的限制，这次没取到政策原文）。
//   ⑨ 大麻修剪 / 筛粉器具（2026-12-21 用户复核 B097 后补）：大麻及相关吸毒器具按平台禁售品处理，不碰。
//      只认明确的大麻语境（trim tray / dry sift screen / kief / bud trimmer 等），不把普通育苗盘、园艺工具一起误伤。
//
// 没查实的别当事实用：亚马逊广告对武器 / 烟草 / 成人品的投放限制、收款渠道对涉枪品的风控，这次都没取到原文，不写进理由。
//
// 三档性质（铁律 4）
//   任何画像都拦：枪械弹药（平台禁售 + 国内禁售禁运）、防身警械（武器类）、烟具电子烟（出口监管 + 禁运）、
//                 二手翻新回收（不是通款）。
//   默认拦、卖家点名这个行业时只提醒：涉枪周边（平台允许，出口口径有风险）、成人用品（专规范，违规移除销售权限）。
//   这一层只管"中国卖家做不做"，重量、价格、评论都另算。

export const SELLER_TABOOS_AS_OF = '2026-12-21';

/** 任何画像都拦的标签；其余的按卖家画像走（默认拦 → 点名行业时待核 → 有资质时提醒） */
export const SELLER_TABOO_ALWAYS = Object.freeze(new Set(['枪械弹药', '防身警械', '烟具电子烟', '二手翻新回收']));
export const SELLER_TABOO_LABELS = Object.freeze([
  '枪械弹药',
  '涉枪周边',
  '防身警械',
  '烟具电子烟',
  '成人用品',
  '二手翻新回收',
]);

/** 每条标签的一句读法，进报告用 */
export const SELLER_TABOO_NOTES = Object.freeze({
  枪械弹药:
    '亚马逊禁售枪支、枪弹及组件、弹匣、消音器和枪的内部零件；国内禁止制造销售仿真枪，枪支主要零部件和弹药按枪支管，武器弹药禁止进出境',
  涉枪周边:
    '亚马逊明文允许枪套、瞄具这类配件，国内也不按枪支管；但出口时民用还是军用看军用特征，无证出口被按军品查处的案例已有',
  防身警械: '电击器、防狼喷雾、甩棍、指虎这类属于武器类，各州各国禁售不一，带压喷雾还是敏感货',
  烟具电子烟:
    '电子烟 2022 年起纳入烟草专卖监管，出口要持证备案，物流渠道普遍不收；大麻修剪、筛粉器具属于吸毒器具，不碰',
  成人用品: '有单独成套的上架规范（图片、措辞、节点），违规移除销售权限，仿真人偶禁售；部分物流渠道不承运',
  二手翻新回收: '二手、翻新、回收的品牌货不是 1688 能进的通款，还带着别人的商标',
});

// ---------------------------------------------------------------- 误伤豁免
// 标题里不是枪的 "gun"：工具、颜色、生活用品。先摘掉再判

const NOT_A_GUN = new RegExp(
  [
    // 工具枪
    String.raw`\b(?:glue|hot\s+glue|caulking|caulk|grease|spray|paint|heat|nail|staple|stapler|rivet|tattoo|wash|washing|foam|sandblast(?:ing)?|soldering|flux|blow|air\s+blow|texture|inflation|inflate|vacuum|suction|dispensing|epoxy|adhesive|resin|silicone|sealant|injection|price|pricing|label(?:ing|ler)?|tag|date|icing|frosting|piping|sauce|condiment|mustard|cream|crema|sausage|massage|percussion|fascia|lube|oil|watering|smoke|confetti|harpoon|spear)\s+guns?\b`,
    String.raw`\b(?:pressure\s+washer|paint\s+sprayer|air\s+chuck|tire\s+inflator|powder[- ]actuated|car\s+wash)\s+guns?\b`,
    // 打价枪、标签枪、缝布枪的整名（2026-12-07 真跑里 "Tag Attacher Guns" 被当成枪械类目剔除，就是这里漏了）
    String.raw`\b(?:tag\s+attacher|tag\s+attaching|price\s+marker|bar\s?code|stitch(?:ing)?|sealer|knitting|embroidery|felt|suction\s+cup)\s+guns?\b`,
    String.raw`\bcleaning\s+guns?\b`,
    // 颜色
    String.raw`\bguns?\s+metal(?:lic)?\b|\bgunmetal\b`,
  ].join('|'),
  'gi',
);
// "pistol grip" 是工具手柄：标题里有工具线索才摘，"Pistol Grip" 单独出现照拦
const TOOL_HINT =
  /\b(organizers?|organisers?|holders?|racks?|hooks?|trays?|storage|nozzle|sprayer|wand|drill|driver|saw|pruner|shears|lopper|riveter|caulk|staple|hose|shower|clipper|trimmer|screwdriver|watering|wash|wiper|tape|utility|knife|scissors|rake|shovel|broom|mop|duster|pump|pliers|wrench|valve|handle|cutter|bolt|bike|bicycle|scooter|skateboard|longboard|wheelchair|walker|cane|crutch|trowel|hoe|cultivator|snow|scraper|pneumatic|dispenser|stand|brush|pad|mat|shelf|pouch|garden|kitchen|bath|bathroom|cleaning|dust|lint|pet|dog|cat)\w*\b/i;
const PISTOL_GRIP = /\bpistol\s+grips?\b/gi;
// 放工具、放手机的枪套：不是枪套
const DEVICE_HOLSTER =
  /\b(?:drill|driver|tool|tools|multi[- ]?tool|oscillating|phone|cell\s?phone|mobile|radio|walkie[- ]?talkie|tablet|flashlight|bottle|hammer|pruner|shears|scissors|stapler|laptop|pen|pencil|marker|cable|hose|wand|detector|meter|pliers|wrench|screwdriver|scanner|sprayer|torch|tape|keys?|belt\s+clip)\s+holsters?\b|\bholsters?\s+for\s+(?:phones?|cell\s?phones?|tools?|drills?|radios?|tablets?|pens?|bottles?|markers?)\b/gi;
const NOT_A_GUN_2 = new RegExp(
  [
    // 杂志（印刷品）的收纳件：不是弹匣
    String.raw`\bmagazines?\s+(?:holders?|racks?|files?|box(?:es)?|storage|baskets?|bins?|crates?|organi[sz]ers?|tables?|walls?|clips?|stands?|covers?|displays?|nets?|caddies?|collectors?)\b`,
    // 不是枪的背带 / 吊带
    String.raw`\b(?:camera|baby|arm)\s+slings?\b|\bslings?hot\b|\bsling\s+(?:bags?|backpacks?|chairs?|loungers?|lounge|sofas?|seats?|swivel|accent|outdoor|patio|recliners?|rocking|gliders?|pets?|dogs?|cats?)\b`,
    String.raw`\brifle\s+paper(?:\s+co\.?)?\b`,
    // 不是弹药的 bullet / shell / casing / primer
    String.raw`\b(?:magic|silver|brass|golden)\s+bullet\b|\bbullet\s+(?:shaped|type|style|point\s+(?:pen|marker)|ice|mou?ld|cube|train|vase|planter|bottle|tumbler|cup|journal|notebook|keychain|pendant|necklace|lamp|light|head)\b|\bbulletproof\b`,
    String.raw`\b(?:sea|egg|taco|nut|coconut|walnut|peanut|pistachio)\s?shells?\b|\bshells?\s+(?:sheet|sheets|top|tops|chair|chairs|throw|throw\s+blanket|pendant|lamp|buttons?|wind\s+chime)\b`,
    String.raw`\b(?:curtain|pillow|cushion|window|door|bearing|watch|phone|pill|tea|candle)\s+casings?\b`,
    String.raw`\b(?:paint|wood|metal|face|eye|eyeshadow|makeup|fixing|spray|adhesion|bonding|multi[- ]purpose|rust)\s+primers?\b|\bprimers?\s+(?:for\s+(?:paint|wood|metal|face|skin|eyes?)|paint)\b`,
  ].join('|'),
  'gi',
);

/** 摘掉不是枪的措辞，剩下的 gun / pistol / holster 才按枪判 */
export function stripNotGun(title) {
  let text = String(title ?? '');
  text = text.replace(NOT_A_GUN, ' ');
  if (TOOL_HINT.test(text)) text = text.replace(PISTOL_GRIP, ' ');
  return text.replace(DEVICE_HOLSTER, ' ').replace(NOT_A_GUN_2, ' ');
}

// ---------------------------------------------------------------- 各组的措辞

/** 枪械弹药本体、零件、弹匣、消音器、仿真枪：任何画像都拦 */
const WEAPON_RE = new RegExp(
  [
    // 枪名、枪牌（Glock / Smith & Wesson）不在这里：标题写它多半是说明"给哪种枪用的"，归涉枪周边
    String.raw`\b(?:firearms?|ammo|ammunition|suppressors?|silencers?|muzzleloaders?|muskets?|crossbows?|picatinny|m-?lok|keymod|handguards?|magwells?)\b`,
    String.raw`\bar-?15\b|\bar-?10\b|\bak-?47\b|\bak-?74\b`,
    // 仿真枪、玩具枪、气枪：国内禁止制造销售仿真枪；平台对仿真枪玩具枪有标识要求
    String.raw`\b(?:airsoft|paintball)\b|\bbb\s+guns?\b|\bbb\s+pistols?\b|\bpellet\s+(?:guns?|pistols?|rifles?)\b|\bco2\s+(?:pistol|gun|rifle|revolver)s?\b|\b(?:toy|gel|orby|splatter|foam)\s+(?:guns?|blasters?)\b`,
    // 枪的零件
    String.raw`\b(?:upper|lower|stripped|80%)\s+receivers?\b|\bbuffer\s+tubes?\b|\bcharging\s+handles?\b|\bbolt\s+carriers?\b|\bflash\s+hiders?\b|\bmuzzle\s+(?:brakes?|devices?|loaders?|loading)\b|\brecoil\s+compensators?\b`,
    String.raw`\b(?:mag(?:azine)?\s+extensions?|extended\s+mags?|drum\s+mags?|pmags?|hexmag)\b`,
    // 弹匣本体：前面挂着枪名、枪牌或口径（Smith & Wesson Shield Magazine / Glock 17 Mag）；后面跟收纳件的算周边
    String.raw`\b(?:glock|ruger|springfield|sig|sauer|s&w|smith\s+(?:&|and)\s+wesson|hellcat|shield|p365|p320|beretta|walther|kimber|taurus|colt|1911|ar-?15|ak-?47|carbine|rifle|pistol|handgun|gun|shotgun|9\s?mm|\.22\b|\.45\b|\.40\b|\.380\b|\.38\b|10\s?mm|5\.56|7\.62|\.223|\.300)\s+(?:[\w&.+-]+\s+){0,4}m?(?:agazine|ag)\b(?!\s*(?:pouch(?:es)?|carriers?|wallets?|holsters?|holders?|covers?|bags?|racks?|loaders?|organi[sz]ers?))`,
    // 弹匣后面跟着收纳件（pouch / carrier / wallet）的是周边，不是弹匣本体
    String.raw`\b(?:rifle|pistol|gun|handgun|shotgun)\s+(?:magazines?|mags?)(?!\s*(?:pouch(?:es)?|carriers?|wallets?|holsters?|holders?|covers?|bags?|racks?))\b|\b(?:rifle|pistol|gun|handgun|shotgun)\s+(?:bolts?|triggers?|receivers?|barrels?)\b`,
    String.raw`\breloading\s+(?:press(?:es)?|dies?|kits?|equipment|bench|manual|blocks?|trays?|scale|trickler|tumbler)\b`,
    String.raw`\b(?:large|small|rifle|pistol|shotshell|209)\s+primers?\b|\bprimers?\s+for\s+reloading\b`,
    String.raw`\b(?:brass|nickel|spent|bullet)\s+casings?\b|\b(?:rifle|pistol|handgun|shotgun|centerfire|rimfire|caliber)\s+cartridges?\b`,
    // 弹药
    String.raw`\b(?:shotgun|rifle|handgun|pistol|12\s?gauge)\s+(?:slugs?|shells?|shell\s+holders?|shell\s+carriers?|shell\s+pouch(?:es)?)\b|\bshot\s?shells?\b|\bbuckshot\b|\bbirdshot\b`,
    // 口径不单独算弹药：霰弹枪清洁包标题里就写着 12 / 20 / 410 Gauge，弹药只认弹壳弹丸（上面那条）
    // 刀械里明显当武器用的
    String.raw`\b(?:throwing\s+(?:stars|knives|axes|tomahawks)|switchblades?|spring[- ]assisted|ballistic\s+knives?|sword\s+canes?|cane\s+swords?|karambit)\b`,
    // 德语
    String.raw`\b(?:schusswaffen?|feuerwaffen?|pistolen?|gewehre?|softair|schreckschuss|armbrust)\b`,
  ].join('|'),
  'i',
);

/** 涉枪周边：枪套、清洁保养、枪柜枪包、枪带枪托、瞄具、脚架。平台允许，出口口径有风险，默认不推荐 */
const GUN_GEAR_RE = new RegExp(
  [
    String.raw`\bholsters?\b`,
    String.raw`\b(?:iwb|owb)\b|\bconcealed\s+carry\b`,
    String.raw`\b(?:pistol|rifle|shotgun|gun|handgun)\s+(?:cleaning|cleaner|cleaners|oil|grease|solvent|socks?|cases?|safes?|vaults?|cabinets?|locks?|racks?|stands?|mounts?|magnets?|holders?|hangers?|hooks?|mats?|rests?|vises?|slings?|stocks?|grips?|lights?|lasers?|plugs?|wipes?|storage|display|travel|range|triggers?|barrels?|bipods?|scopes?|magazines?|huggers?)\b`,
    String.raw`\b(?:pistol|rifle|shotgun|gun)\s+(?:case|cases|safe|safes|box|boxes|mag|mags|carrying|wall|kit|bench)\b`,
    String.raw`\b(?:speed\s?loaders?|maglula|uplula|mag\s+loaders?)\b|\bmags?\s+(?:carriers?|pouch(?:es)?|wallets?|bags?)\b|\bmagazines?\s+(?:pouch(?:es)?|carriers?|wallets?|holsters?)\b`,
    String.raw`\b(?:rifle|gun|shotgun|tactical)\s+slings?\b|\b(?:one|two|three|single|1|2|3)[\s-]point\s+slings?\b|\bsling\s+(?:swivels?|mounts?|adapters?|loops?)\b|\bqds?\s+(?:sling|swivel|mount)\b`,
    String.raw`\b(?:rifle|shotgun|gun|tactical)\s+(?:stocks?|grips?)\b|\bbutt\s?stocks?\b|\bcheek\s+(?:rests?|risers?|pads?|combs?)\b|\bcomb\s+(?:raising|pads?|kits?)\b`,
    String.raw`\b(?:rifle|gun|pistol|handgun|shotgun|crossbow|airsoft|air|hunting|sniper)\s+(?:scopes?|sights?|optics?|lasers?)\b`,
    String.raw`\bred\s+dot\s+(?:sights?|scopes?|optics?|mounts?)\b|\breflex\s+(?:sights?|optics?|scopes?)\b|\bholographic\s+(?:sights?|optics?)\b|\blaser\s+(?:sights?|scopes?)\b|\bbore\s? sights?\b|\bboresights?\b|\b(?:iron|backup|flip[\s-]?up)\s+sights?\b`,
    String.raw`\bscopes?\s+(?:rings?|mounts?|mounting|rails?|bases?|levels?|caps?|covers?|sunshades?|shades?|throw|adapters?)\b`,
    String.raw`\b(?:gun|weapon)\s+(?:lights?|lasers?|mounts?)\b`,
    // 脚架只在枪械语境里算：相机三脚架也写 Bipod
    String.raw`\b(?:rifle|gun|hunting|shooting)\s+(?:[\w-]+\s+){0,2}bipods?\b|\bbipods?\s+for\s+(?:rifle|gun|hunting|shooting|ar-?15)\b|\bshooting\s+(?:sticks?|bags?|rests?|mats?|bench|table|cushions?)\b|\brange\s+bags?\b|\b(?:rifle|gun)\s+rests?\b|\bgun\s+vise\b`,
    String.raw`\bbore\s+(?:snakes?|cleaner|brush(?:es)?|cleaning|rods?)\b|\bhoppe'?s\b|\bhoppe\s+no\.?\s*9\b`,
    String.raw`\bcleaning\s+kits?\s+(?:for|with)\b[^,;]{0,40}\b(?:handguns?|pistols?|rifles?|shotguns?|firearms?|guns?|calibers?|9\s?mm|\.22\b|\.45\b|\.308\b|\.38\b|\.357\b)`,
    String.raw`\bcable\s+gun\s+locks?\b|\btrigger\s+locks?\b|\b(?:gun|pistol|rifle)\s+(?:cable\s+)?locks?\b`,
    // 德语
    String.raw`\b(?:waffenreinigung\w*|waffenöl|waffenkoffer|waffenschrank|pistolengurtel|gewehrriemen|zielfernrohr)\b`,
  ].join('|'),
  'i',
);

/** 防身警械：电击器、防狼喷雾、甩棍、指虎、防身钥匙扣 */
const SELF_DEFENSE_RE = new RegExp(
  [
    String.raw`\b(?:stun\s+(?:guns?|batons?|devices?|flashlights?|canes?)|tasers?)\b`,
    String.raw`\b(?:pepper\s+(?:sprays?|gels?)|mace\s+(?:brand\s+)?(?:sprays?|guns?)|bear\s+(?:sprays?|deterrents?)|tear\s+gas|defen[cs]e\s+sprays?)\b`,
    String.raw`\b(?:self[- ]defen[cs]e|kubotans?|kubatons?|night\s?sticks?|billy\s+clubs?|brass\s+knuckles|knuckle\s+dusters?|personal\s+defen[cs]e)\b`,
    String.raw`\b(?:telescopic|telescoping|expandable|extendable|tactical|security|police|riot)\s+(?:batons?|sticks?)\b`,
    String.raw`\bsafety\s+keychains?\b|\bdefen[cs]e\s+keychains?\b`,
    String.raw`\b(?:pfefferspray|reizgas|elektroschocker|verteidigungsspray)\b`,
  ].join('|'),
  'i',
);

/** 烟具电子烟：烟草、电子烟、水烟、吸毒器具 */
const SMOKE_RE = new RegExp(
  [
    String.raw`\b(?:tobacco|cigarettes?|cigars?|vapes?|vaping|e-?cigarettes?|e-?cigs?|nicotine|snus|hookahs?|shishas?|bongs?)\b`,
    String.raw`\b(?:e-?juice|e-?liquids?|vape\s+(?:juice|pens?|pods?|mods?|coils?|tanks?|batter(?:y|ies)|chargers?))\b`,
    String.raw`\b(?:herb|tobacco|weed|spice)\s+grinders?\b|\bgrinders?\s+for\s+(?:herbs?|spice|weed|tobacco|buds?)\b|\brolling\s+(?:papers?|trays?|machines?)\b`,
    String.raw`\bcigarette\s+(?:rolling|rollers?|cases?|holders?|tubes?)\b|\bcigars?\s+(?:cutters?|humidors?|cases?|ashtrays?|lighters?)\b|\bashtrays?\b`,
    String.raw`\b(?:tobacco|smoking|glass|herb)\s+pipes?\b|\bpipes?\s+for\s+(?:tobacco|smoking|herbs?)\b`,
    String.raw`\b(?:dab\s+(?:rigs?|pens?|jars?|kits?|stations?)|wax\s+(?:pens?|rigs?)|blunt\s+wraps?|joint\s+(?:rollers?|cones|wraps?)|pre-?roll(?:ed)?\s+(?:cones|tubes|wraps?))\b`,
    String.raw`\b(?:cannabis|marijuana|thc|cbd|cannabinoids?|kief)\b|\bhemp\s+(?:oils?|gummies|extracts?)\b`,
    // 大麻修剪 / 筛粉器具（2026-12-21）：B097NXNTJ3 的标题写 Trimming Tray / Herbals Collecting / Dry Sift Screen，
    // 旧词表只认 herb / weed grinder，漏了，只在模型常识闸留了一句“建议不做”。这类不是普通园艺托盘，按吸毒器具直接拦。
    // “dry sift” 必须带筛具名词，防止 Dry Sift Flour Sifter 烘焙筛被误伤。
    // “weed screen” 只认 box/kit/set，防止 Weed Screen Fabric 防草布被误伤。
    String.raw`\btrim(?:ming)?[\s-]?(?:trays?|bins?)\b`,
    String.raw`\bdry\s+sift(?:er|ing)?\s+(?:screen|screens|set|kit|box|boxes|tray|trays|sieve|sieves)\b`,
    String.raw`\b(?:weed|marijuana|cannabis)\s+(?:trays?|sifters?|sieves?)\b|\bweed\s+screens?\s+(?:box|boxes|kit|kits|set|sets)\b`,
    String.raw`\b(?:bud|bowl|leaf)\s+trimmers?\b|\btrimming\s+bowls?\b`,
    String.raw`\btrimming\s+machines?\s+for\s+(?:buds?|herbs?|cannabis)\b`,
    String.raw`\b(?:zigaretten?|e-zigarette|elektronische\s+zigarette|shisha|tabak|aschenbecher)\b`,
  ].join('|'),
  'i',
);

/** 成人用品 */
const ADULT_RE = new RegExp(
  [
    String.raw`\b(?:sex|sexual)\s+(?:toys?|dolls?|machines?|games?|swings?|furniture|pillows?|wedges?|cushions?|stimulants?)\b`,
    String.raw`\b(?:dildos?|vibrators?|masturbators?|penis\s+(?:pumps?|rings?|sleeves?|enlargers?)|cock\s+rings?|butt\s+plugs?|anal\s+(?:beads|plugs?|toys?|douches?)|prostate\s+massagers?|erection\s+(?:pumps?|rings?)|male\s+enhancement)\b`,
    String.raw`\b(?:bdsm|bondage|fetish\s+wear|condoms?|kegel\s+(?:balls|eggs?|trainers?|exercisers?|weights)|ben\s+wa\s+balls)\b`,
    String.raw`\b(?:personal|intimate|water[- ]based|silicone[- ]based)\s+lubricants?\b|\blubricants?\s+for\s+(?:men|women|couples|intimate|sex)\b`,
    String.raw`\badult\s+(?:toys?|games?|novelt(?:y|ies))\b|\bpleasure\s+(?:rings?|sleeves?)\b|\berotic\b`,
    String.raw`\b(?:sexspielzeug\w*|dildos?|vibratoren?|kondome|gleitmittel|penispumpe|liebeskugeln)\b`,
  ].join('|'),
  'i',
);

/** 二手翻新回收：不是 1688 能进的通款 */
const USED_RE = new RegExp(
  [
    String.raw`\b(?:refurbished|reconditioned|remanufactured|recertified|refinished|renewed)\b`,
    String.raw`\bpre[- ]owned\b|\bsecond[- ]?hand\b|\bopen[- ]box\b`,
    String.raw`\b(?:used|recycled|lake)\s+(?:golf\s+)?balls?\b|\bused\s+(?:balls?|books?|dvds?|cds?|video\s+games?|clothes|clothing|shoes?|tires?|car\s+parts?|cell\s+phones?)\b`,
    String.raw`\bcustomer\s+returns?\b|\b(?:liquidation|overstock|salvage)\s+lots?\b|\bunclaimed\s+(?:packages?|mail)\b`,
    String.raw`\b(?:gebraucht|generalüberholt|wiederaufbereitet)\b`,
  ].join('|'),
  'i',
);

const PRODUCT_TABOOS = [
  ['枪械弹药', WEAPON_RE],
  ['涉枪周边', GUN_GEAR_RE],
  ['防身警械', SELF_DEFENSE_RE],
  ['烟具电子烟', SMOKE_RE],
  ['成人用品', ADULT_RE],
  ['二手翻新回收', USED_RE],
];

// 不是枪的 "gun" 摘掉以后仍然剩下的 gun / pistol / rifle：标题里单独说"枪"的，按涉枪周边判（软线）
const BARE_GUN_RE = /\b(?:guns?|pistols?|revolvers?|handguns?|rifles?|shotguns?|glock|crossbows?)\b/i;

/**
 * 标题 → 命中的中国卖家禁忌标签（可能多个，按 PRODUCT_TABOOS 顺序）。
 * 先摘掉不是枪的措辞，再逐组匹配。
 */
export function sellerTabooReasons(title) {
  const raw = String(title ?? '');
  if (!raw.trim()) return [];
  const text = stripNotGun(raw);
  const out = [];
  for (const [label, re] of PRODUCT_TABOOS) {
    if (re.test(text) && !out.includes(label)) out.push(label);
  }
  // 只剩一个裸的 gun / pistol：说不上是哪一种枪械用品，按涉枪周边提醒，不当禁售品
  if (!out.length && BARE_GUN_RE.test(text)) out.push('涉枪周边');
  return out;
}

// ---------------------------------------------------------------- 类目级
// 类目名短、歧义小，直接按词组判。"Magazine Holders"（放杂志的）这里不拦，里面的品按标题逐个判

const CAT_WEAPON_RE = new RegExp(
  [
    String.raw`\b(?:firearms?|handguns?|revolvers?|shotguns?|ammo|ammunition|bullets?|cartridges?|suppressors?|silencers?|reloading|casings?|primers?|receivers?|muzzleloaders?|crossbows?|airsoft|paintball)\b`,
    String.raw`\bmagazines?\s+extensions?\b`,
    // 枪是核心名词的类目（Hunting Guns / Air Guns / BB Guns / Toy Guns / Pistols）：卖的是枪；电击枪、工具枪不算
    String.raw`(?<!\b(?:stun|grease|glue|heat|caulk|caulking|spray|paint|nail|staple|rivet|massage|tattoo|wash|foam|blow|price|label)\s)\b(?:air|hunting|pellet|bb|toy|machine|paintball|soft\s+air)\s+guns?\b`,
    String.raw`(?<!\b(?:stun|grease|glue|heat|caulk|caulking|spray|paint|nail|staple|rivet|massage|tattoo|wash|foam|blow|price|label)\s)\bguns?\s*(?:$|&|\band\b)`,
    String.raw`\b(?:pistols?|revolvers?|handguns?|rifles?|shotguns?)\s*(?:$|&|\band\b)`,
    String.raw`\b(?:schusswaffen?|feuerwaffen?|pistolen?|gewehre?|softair|armbrust)\b`,
  ].join('|'),
  'i',
);
const CAT_GEAR_RE = new RegExp(
  [
    String.raw`\bholsters?\b`,
    String.raw`\b(?:magazines?|mags?)\s+(?:loaders?|pouch(?:es)?|carriers?)\b|\bspeed\s?loaders?\b`,
    String.raw`\b(?:gun|rifle|shotgun|pistol|handgun|tactical|hunting|shooting)\s+(?:[\w-]+\s+){0,2}(?:scopes?|sights?|optics?|slings?|cases?|safes?|cabinets?|racks?|locks?|cleaning|cleaners?|storage|rests?|mounts?|lights?|lasers?|stocks?|grips?|vise|vises?|oils?|mats?|socks?)\b`,
    String.raw`\b(?:scopes?|sights?|optics?)\s+(?:mounts?|rings?|rails?)\b|\bred\s+dot\s+(?:sights?|scopes?)\b|\breflex\s+sights?\b|\bholographic\s+sights?\b|\bbore\s? sights?\b|\bbipods?\b|\bconcealed\s+carry\b`,
    String.raw`\b(?:waffenreinigung\w*|waffenkoffer|waffenschrank|zielfernrohr)\b`,
  ].join('|'),
  'i',
);
const CAT_GUN_NOUN = /\b(?:guns?|pistols?|revolvers?|handguns?|rifles?|shotguns?)\b/i;
const CAT_MAG_SELF =
  /\b(?:gun|rifle|pistol|shotgun|handgun|tactical|hi-?cap)[\w\s-]{0,24}\b(?:magazines?|mags?)\s*(?:$|&|\band\b)/i;
const CAT_SELF_DEFENSE_RE =
  /\b(?:stun\s+guns?|tasers?|pepper\s+sprays?|self[- ]?defen[cs]e|brass\s+knuckles|(?:telescopic|telescoping|expandable|tactical|self[- ]?defense)\s+batons?)\b|\b(?:pfefferspray|reizgas|elektroschocker)\b/i;
const CAT_SMOKE_RE =
  /\b(?:tobacco|cigarettes?|cigars?|vapes?|e-?cigarettes?|hookahs?|shishas?|bongs?|herb\s+grinders?|rolling\s+papers?|ashtrays?|lighters?|humidors?|smoking\s+pipes?|tobacco\s+pipes?)\b|\b(?:zigaretten?|e-zigarette|shisha|tabak|aschenbecher)\b/i;
const CAT_ADULT_RE =
  /\b(?:adult\s+(?:toys?|games?|novelt(?:y|ies))|sexual\s+wellness|condoms?|lubricants?|sex\s+toys?|fetish|dildos?|vibrators?|male\s+enhancers?|erotic)\b|\b(?:sexspielzeug\w*|dildos?|kondome|gleitmittel)\b/i;
const CAT_USED_RE =
  /\b(?:refurbished|reconditioned|remanufactured|recertified|refinished|renewed|pre[- ]owned|second[- ]?hand|used|open[- ]box|liquidation|overstock|salvage|gebraucht|generalüberholt)\b|\brecycled\s+(?:&\s+used\s+)?balls?\b|\breturns?\s+(?:pallets?|lots?)\b/i;

/** 类目名 → 命中的标签。枪械先认本体、再认周边：Gun Magazines 是弹匣本体，Gun Magazine Pouches 是周边。
 *  类目名先摘掉不是枪的 "gun'（打价枪、标签枪、热熔胶枪、喷枪）再判——2026-12-07 真跑里因为没摘，把两个打价枪类目当枪械剔了 */
export function sellerTabooCategoryReasons(name) {
  const raw = String(name ?? '');
  if (!raw.trim()) return [];
  const text = stripNotGun(raw);
  const out = [];
  const add = (label) => {
    if (!out.includes(label)) out.push(label);
  };
  if (CAT_WEAPON_RE.test(text)) add('枪械弹药');
  // 弹匣本体（Gun Magazines）是禁售品；"Gun Magazine Pouches / Speed Loaders" 是周边，上面按周边判
  if (
    !out.includes('枪械弹药') &&
    CAT_MAG_SELF.test(text) &&
    !/\b(?:magazines?|mags?)\s+(?:loaders?|pouch(?:es)?|carriers?)\b/i.test(text)
  )
    add('枪械弹药');
  const selfDefense = CAT_SELF_DEFENSE_RE.test(text);
  if (selfDefense) add('防身警械');
  if (CAT_GEAR_RE.test(text) || (!out.length && CAT_GUN_NOUN.test(text))) add('涉枪周边');
  if (CAT_SMOKE_RE.test(text)) add('烟具电子烟');
  if (CAT_ADULT_RE.test(text)) add('成人用品');
  if (CAT_USED_RE.test(text)) add('二手翻新回收');
  return out;
}
