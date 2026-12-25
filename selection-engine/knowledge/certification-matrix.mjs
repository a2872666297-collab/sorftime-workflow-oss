// certification-matrix.mjs — 美国站认证/合规要求矩阵（2026-11-27 建）
//
// 2026-12-21 修：
//   · 旧 textile 触发词里裸 mat/towel/pillow/belt/boot/hat/bedding/glove 等太宽，把沥水垫、
//     毛巾钩、杯垫、猫玩具等误打「纺织/服装/家纺」。拆成两条：textile 只留服装用纺织品
//     （涉及 16 CFR 1610 阻燃测试，如适用）；textile_home 是家纺标签提醒，不进认证硬门。
//   · certGate=false 只是标签义务：如实提示，但不能让「没有认证能力」的画像直接淘汰。
//   · 依据 16 CFR 1610.1（只管服装用纺织品，帽子/手套/鞋等有例外，部分面料豁免）和
//     16 CFR 303.45（床品、毛巾、窗帘、桌布、地毯等属于 FTC 标签范围）；2026-12-21 已核。
//
// 为什么这个文件：
//   选品判据里一直只有一句"首单前不能要认证"，但"要认证"到底是要什么、要多久、官方依据在哪，
//   全仓库一个字都没有。品级判定因此只能把带电品一律毙掉（rules.mjs 的"带电认证"正则），
//   这是个粗暴替代：真正该问的不是"带不带电"，是"这条链要几张纸、卡在哪一步"。
//
// 纪律（对齐 economics/config.mjs 与 amazon-fee-schedule.mjs 的分级）：
//   'official'   = 美国联邦法规/机构官网原文（eCFR、CPSC、FDA、FCC）。法规是公开的，能核到原文。
//   'documented' = 公开资料明确写出、多方一致，但没有拿到机构原文逐字核对。
//   'consensus'  = 行业服务商普遍这么讲，缺官方确认（跨境圈的口径，可能过时）。
//   'pending'    = 待核：知道有这回事，但依据没坐实。**不许当规则用。**
//
// 三条界线，别越：
//   1. 本文件只覆盖**美国站**。欧盟 GPSR/CE、日本 PSE、澳洲 RCM 各自一套，混着写就是错。
//   2. 它回答"要不要办"，不回答"多少钱、多久"。周期与费用必须问检测机构，本文件不编。
//   3. 命中不等于"不能做"，只等于"这条链多一道手续"。真正一票否决的是做不到（活体、禁运），
//      认证是成本与时间，不是禁区——这个区分在 category-rules 与 product-rules 里已经写死，别搞混。
//
// 两个高频误解（已核实）：
//   - "儿童产品"法律定义是 **12 岁及以下**（CPSIA §108(e) / 16 CFR 1200），
//     "玩具"标准 ASTM F963 覆盖 **14 岁以下**。两个不是一回事，别互相当依据。
//   - 玩具强制标准是 **ASTM F963-23**（已并入 16 CFR part 1250），不是 -24。
//     网上不少文章写 F963-24，是错的。

export const CERT_MATRIX_VERSION = '2026-12-21.2';
/** 上次核对外部来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs），复核后必须改。 */
export const CERT_MATRIX_AS_OF = '2026-12-21';

/**
 * @typedef {object} CertRequirement
 * @property {string} id            规则 id（稳定，测试与报告都引用它）
 * @property {string} label         人话名称
 * @property {RegExp} trigger       命中条件（按商品标题/类目名判）
 * @property {string[]} requires    需要的文件/认证（人话，能直接写进报告）
 * @property {string[]} standards   对应法规/标准编号
 * @property {'official'|'documented'|'consensus'|'pending'} level  依据级别
 * @property {string} leadsWith     买家/卖家实际卡在哪一步（给运营看，不是法律意见）
 * @property {string} [caveat]      容易搞错的地方
 * @property {RegExp|((title:string, category:string, text:string)=>boolean)} [exclude]
 *                                  命中后先过一遍反证；命中反证就不算这条（挡衣架/挂钩这类撞词）。
 *                                  函数用于需要分清语境的规则（宠物玩具 ≠ 儿童玩具，植物标签 ≠ 手工材料）。
 * @property {string[]} [labelRequires] 标签义务（不是认证/测试），渲染时单列，不进认证硬门
 * @property {boolean} [certGate]   是否属于「没认证能力就淘汰」的认证硬门；默认 true。
 *                                  false = 只有标签/警示义务，如实提示但不能当认证门槛。
 */

// 宠物用品/园艺标签的撞词反证：猫玩具里的 toy、植物标签里的 Nursery/Marker 不是儿童产品或手工材料。
// 2026-12-21 复评：不能拿单词黑名单整串扫（会误杀真正的儿童玩具/服装）；先看类目和明确语境。
const CHILD_EVIDENCE =
  /\b(?:kids?|children|child|baby(?!\s+showers?\b)|babies|infant|toddler|boys?|girls?)\b|\bages?\s*\d|\b\d+\s*\+/i;
const PET_CATEGORY =
  /\b(?:pets?|cats?|catnips?|dogs?|pupp(?:y|ies)|kittens?|birds?|parrots?|fish|aquariums?|reptiles?|hamsters?|rabbits?|ferrets?|horses?|livestock|small animals?|litter)\b/i;
const PET_TITLE_PHRASE =
  /\b(?:for|of)\s+(?:your\s+)?(?:small\s+|medium\s+|large\s+)?(?:cats?|catnips?|dogs?|pets?|pupp(?:y|ies)|kittens?|birds?|fish|hamsters?|rabbits?|ferrets?)\b|\b(?:cats?|catnips?|dogs?|pets?|pupp(?:y|ies)|kittens?|birds?|hamsters?|rabbits?|ferrets?)\s+(?:litter|scratchers?|scratching|feeders?|fountains?|carriers?|crates?|cages?|leash(?:es)?|collars?|harness(?:es)?|treats?|grooming|toys?)\b/i;
function isPetContext(title, category) {
  const t = String(title ?? '');
  if (PET_CATEGORY.test(String(category ?? ''))) return true;
  if (CHILD_EVIDENCE.test(t)) return false;
  return PET_TITLE_PHRASE.test(t);
}
function isPlantLabelOnly(title, category) {
  const t = `${title ?? ''} ${category ?? ''}`.trim();
  if (!/\b(?:plant|garden|herb|vegetable|flower|seed)s?\s+(?:labels?|tags?|markers?|stakes?|signs?)\b/i.test(t))
    return false;
  if (CHILD_EVIDENCE.test(t)) return false;
  if (/\b(?:paint(?:ing)?|crayons?|art\s+(?:supply|supplies|kits?|set)|craft\s+kits?|diy)\b/i.test(t)) return false;
  return true;
}

const TEXTILE_TRIGGER =
  /\b(?:t-?shirts?|tees?|shirts?|blouses?|tank tops?|crop tops?|sweatshirts?|hoodies?|sweaters?|cardigans?|jackets?|coats?|parkas?|vests?|pants?|trousers?|jeans?|shorts|leggings?|tights|dress(?:es)?|skirts?|gowns?|pajamas?|pyjamas?|nightgowns?|nightshirts?|bathrobes?|robes?|loungewear|sleepwear|underwear|panties|briefs|boxers?|bras?|bralettes?|lingerie|swimsuits?|swimwear|bikinis?|rash guards?|bodysuits?|onesies?|jumpsuits?|overalls?|rompers?|uniforms?|activewear|sportswear|outerwear|rainwear|socks?|pantyhose|scarves|scarfs?|shawls?|bandanas?|aprons?|suspenders?|mittens?|saris?|kimonos?|abayas?|kaftans?|kurtas?|lehengas?)\b/i;
const TEXTILE_EXCLUDE =
  /\b(?:coat|pants?|trousers?|skirt|dress|shirts?|blouses?|sweaters?|sweatshirts?|hoodies?|jackets?|robes?|towels?|scarves|scarfs?|hats?|clothes|clothing|garment|fabric|lint)\s+(?:hooks?|hangers?|racks?|stands?|organi[sz]ers?|steamers?|brushes?|combs?|shavers?|scrapers?|removers?|rollers?|stretchers?|dryers?|washers?|trees?|holders?|horns?|boards?)\b|\bhangers?\b(?!\s+(?:loops?|tapes?|straps?|tabs?))|\b(?:garment|clothes|clothing)[\s-]+(?:steamers?|racks?)\b|\bsteamers?\b|\bsteaming\b|\b(?:ironing\s+(?:machine|board|glove|mat|pad)|wrinkle\s+remover|steam\s+iron|garment\s+iron|automatic\s+iron)\b|\bchristmas\s+tree\s+skirts?\b|\btree\s+skirts?\b|\b(?:drawer|closet|wardrobe|shelf|sock|tie|underwear)\s+organi[sz]ers?\b|\bstorage\s+(?:bins?|boxes|drawers?|organi[sz]ers?)\b|\b(?:wall|coat|door|shower|robe|towel|curtain|key|hat|scarf|belt|jewelry|utensil|pot|cup|mug|bathroom|kitchen)\s+hooks?\b|\bover[\s-]+(?:the[\s-]+)?door\s+hooks?\b|\b(?:crochet|knitting)\s+(?:hooks?|needles?|tools?|kits?)\b/i;
function excludeTextile(title, category) {
  const text = `${title ?? ''} ${category ?? ''}`.trim();
  if (TEXTILE_EXCLUDE.test(text)) return true;
  // 带 tee 的高尔夫球座不是衣服；同标题里还有 shirt/hoodie/socks 等其它衣物主体时仍按服装处理。
  if (/\bgolf\b/i.test(text) && /\btees?\b/i.test(text)) {
    const withoutTee = text.replace(/\btees?\b/gi, ' ');
    if (!TEXTILE_TRIGGER.test(withoutTee)) return true;
  }
  return false;
}

/** 美国站规则表。顺序即报告里的展示顺序：越靠前越常见。 */
export const US_CERT_RULES = Object.freeze([
  {
    id: 'electronics_rf',
    label: '电子/无线（射频类）',
    trigger:
      /\b(wireless|bluetooth|wi-?fi|rf|remote|transmitter|receiver|radio|zigbee|smart home|smart plug|smart bulb)\b/i,
    requires: ['FCC SDoC（普通电子）或 FCC ID（无线发射设备）', '产品本体与包装上的 FCC 标识'],
    standards: ['47 CFR Part 15', 'FCC SDoC / Certification'],
    level: 'official',
    leadsWith: '最常见死法不是没测，是**成品上没有 FCC 标**。BOM 里模块过认证 ≠ 整机过认证。',
    caveat: '用已认证的无线模块，主机仍可能要按整机重新确认（模块的使用条件、天线、外壳都可能变）。',
  },
  {
    id: 'electrical_safety',
    label: '接市电/发热/照明类电器',
    trigger:
      /\b(charger|adapter|power|plug|socket|outlet|voltage|watt|heater|heating|kettle|toaster|blender|fan|humidifier|dehumidifier|air purifier|vacuum|lamp|light|lighting|led|bulb|strip light|extension cord|surge protector|battery|rechargeable|power bank)\b/i,
    requires: ['UL 或 ETL 安全认证（listing，不是自我声明）', '亚马逊会到 UL 数据库比对证书真伪'],
    standards: ['UL 标准（按产品类别，如 UL 2054/2056 电池、UL 507 风扇、UL 588 灯串）'],
    level: 'documented',
    leadsWith: '亚马逊主动核对 UL 数据库（2026 年多个服务商一致说法），**假证/证书与型号对不上**是封链接的高发点。',
    caveat: '接市电、带发热元件、带电池——三类都可能触发，别只按"带不带电"判。',
  },
  {
    id: 'lithium_battery',
    label: '含锂电池/充电宝',
    trigger: /\b(lithium|li-?ion|power bank|battery pack|rechargeable battery|18650|21700)\b/i,
    requires: ['UN 38.3 运输测试报告与测试摘要', 'SDS（安全数据表）', '对应 UL 电池标准（如 UL 2054 / UL 2056）'],
    standards: ['UN 38.3 (UN Manual of Tests and Criteria)', 'UL 2054 / UL 2056'],
    level: 'consensus',
    leadsWith: 'UN 38.3 主要是**运输环节**的硬门槛：没有它空运直接走不了，海运也卡。',
    caveat: 'UN 38.3 是运输测试，不是产品安全认证；两者不能互相替代。',
  },
  {
    id: 'children_product',
    label: '儿童产品（12 岁及以下为主要使用者）',
    trigger:
      /\b(kids?|children|child|baby|babies|infant|toddler|toy|toys|nursery|teether|pacifier|stroller|crib|bib|sippy cup|high chair|playpen|swing|bouncer)\b/i,
    exclude: (title, category) => isPetContext(title, category) || isPlantLabelOnly(title, category),
    requires: [
      "CPC（Children's Product Certificate，儿童产品证书）",
      'CPSC 认可实验室出具的第三方检测报告',
      '产品与包装上的追踪标签',
    ],
    standards: ['CPSIA §108(e)', '16 CFR part 1200（儿童产品定义）', '16 CFR part 1107（第三方检测）'],
    level: 'official',
    leadsWith: 'CPC 不是"证"，是你自己根据检测报告出的**声明文件**——亚马逊要的是"报告 + 声明 + 标签"三件套对齐。',
    caveat:
      '12 岁及以下是**法律定义**（按预期主要使用者判，四个因素：厂商标称、包装宣传、消费者认知、CPSC 年龄判定指南）。' +
      '标个 "for ages 13+" 不能自动脱身——标签只是四个因素之一，实物尺寸/配色/造型照样会被认定。',
  },
  {
    id: 'toy_safety',
    label: '玩具（14 岁以下）',
    trigger:
      /\b(toy|toys|puzzle|blocks?|doll|dolls|figurine|playset|play set|board game|craft kit|slime|kinetic sand|stuffed animal|plush)\b/i,
    exclude: (title, category) => isPetContext(title, category) || isPlantLabelOnly(title, category),
    requires: ['ASTM F963-23 玩具安全测试', 'CPSIA 铅/邻苯二甲酸盐测试', '（如适用）小零件警示标签'],
    standards: [
      'ASTM F963-23',
      '16 CFR part 1250（玩具安全标准，强制）',
      '16 CFR part 1303（含铅涂料）',
      '16 CFR part 1307（邻苯）',
    ],
    level: 'official',
    leadsWith: 'F963-23 从 2024-04-20 起全面强制、已并入 16 CFR part 1250——**拿 F963-16/-20 的老报告可能不认**。',
    caveat: '玩具范围到 14 岁，比"儿童产品"的 12 岁再宽两年；两者标准要分别核，别只办一套。',
  },
  {
    id: 'food_contact',
    label: '食品接触（厨具/餐具/水杯/保鲜盒）',
    // ⚠️ 别放 kitchen|storage|container 这类宽泛词：类目名 "Home & Kitchen"
    //    让所有家居品全命中（抽屉收纳盒、LED 台灯都中招）。宽泛词不进正则，
    //    只认标题里明确指向"装食物/入口"的名词。
    trigger:
      /\b(food storage|food container|cookware|utensil|cutting board|serving (?:plate|tray|bowl)|dinnerware|tableware|baking (?:pan|dish|sheet)|muffin|cupcake|pitcher|jug|spatula|whisk|colander|strainer|measuring cup|mug|tumbler|water bottle|drinking (?:cup|bottle|straw)|bento|lunch box|reusable straw|chopsticks|baby bottle|sippy cup)\b|\bsilicone (?:mat|spatula|brush|baking)\b|\bfood[- ]grade\b|\bdish ?(?:rack|drainer)\b/i,
    requires: [
      'FDA 食品接触材料合规（21 CFR 对应章节）',
      'FDA 设施注册（如为生产/加工/包装设施）',
      '（加州）Prop 65 铅镉警示',
    ],
    standards: ['FDA 21 CFR parts 170–199', 'FDA FFR（Food Contact Notification，如适用）'],
    level: 'documented',
    leadsWith: '真正卡人的是**材质对应条款**：PP/PE/硅胶/不锈钢/竹木各走各的章节，报告要写清材质牌号与迁移测试条件。',
    caveat: '"BPA free" 是营销话术，不是合规文件；不能替代 FDA 条款引用。',
  },
  {
    id: 'cosmetics',
    label: '化妆品/个护（外用）',
    trigger:
      /\b(serum|lotion|cream|shampoo|conditioner|sunscreen|perfume|deodorant|lipstick|mascara|foundation|concealer|cleanser|moisturizer|nail polish|essential oil|body wash|soap|makeup|cosmetic)\b/i,
    requires: ['FDA MoCRA 合规（设施注册 + 产品列名）', '成分清单与标签合规', '（加州）Prop 65 警示'],
    standards: ['FD&C Act as amended by MoCRA (2022)', '21 CFR parts 700–740', 'California Prop 65'],
    level: 'official',
    leadsWith:
      'FDA **不签发"化妆品认证证书"**——谁跟你说能办"FDA 认证"的，大概率在卖假服务。MoCRA 是注册与列名，不是发证。',
    caveat: '防晒、祛痘、去屑这类带"功效"的，可能被划成**非处方药（OTC drug）**，门槛完全不同。',
  },
  {
    id: 'supplements',
    label: '膳食补充剂',
    trigger: /\b(supplement|vitamin|protein powder|collagen|probiotic|herbal|extract capsule|softgel|gummies)\b/i,
    requires: ['FDA 设施注册', 'GMP 合规', 'COA（成分分析证书）', '标签合规（Supplement Facts 面板）'],
    standards: ['21 CFR part 111 (cGMP)', 'DSHEA 1994'],
    level: 'documented',
    leadsWith: '跨境小卖家碰这个基本是自找麻烦：成分、宣称、标签任何一处不合规都是整批扣。',
    caveat: '本规则只作提示，不建议默认放行——补充剂在选品黑名单里，见 product-rules 的"入口食品"。',
  },
  {
    id: 'textile',
    label: '服装用纺织品（阻燃测试，如适用）',
    // 2026-12-21 收窄：旧词表里的裸 mat/towel/pillow/hat/belt/boot/bedding/glove 把
    // 沥水垫、毛巾钩、杯垫、猫玩具等全打成纺织（最新一轮一次误杀 72 条）。这里只留
    // 真的穿着类；exclude 挡掉衣架/挂钩/熨烫/收纳等非服装语境。家纺走 textile_home（只提醒）。
    // 16 CFR 1610.1(c) 的帽子、手套、鞋例外也已去掉；FTC 标签单独放 labelRequires，不混进认证测试。
    trigger: TEXTILE_TRIGGER,
    exclude: excludeTextile,
    requires: [
      '16 CFR 1610 服装纺织品阻燃测试（如适用：只看服装用纺织品，帽子/手套/鞋等有例外，部分面料豁免）',
      '（儿童睡衣）16 CFR 1615/1616 更严的阻燃标准',
    ],
    labelRequires: ['FTC 纤维成分与产地标签'],
    standards: [
      'FTC Textile Fiber Products Identification Act',
      '16 CFR part 1610',
      '16 CFR parts 1615/1616（儿童睡衣）',
    ],
    level: 'official',
    leadsWith: '先看 16 CFR 1610 是否适用：它只管服装用纺织品，还要按面料/克重判豁免；别把家纺也往这条塞。',
    caveat:
      '儿童睡衣是全美召回高发品类，阻燃标准比成人服装严一个档；别拿成人报告顶。FTC 纤维/产地标签是标签义务，不是认证证书。',
  },
  {
    id: 'textile_home',
    label: '家纺/家居纺织品（标签提醒）',
    // 2026-12-21 新拆：床品、毯子、毛巾、窗帘等归 FTC 纤维标签；不是 16 CFR 1610 的服装阻燃线。
    // exclude 挡掉毛巾钩/窗帘杆/花篮这类撞词，以及「可水洗毯子纱线」这种描述里提了一嘴的品。
    trigger:
      /\b(?:blankets?|throws?|afghans?|quilts?|comforters?|duvets?|duvet covers?|bedspreads?|bedding sets?|bed sheets?|sheet sets?|pillowcases?|pillow cases?|pillow shams?|pillow covers?|curtains?|draper(?:y|ies)|valances?|tablecloths?|place ?mats?|table runners?|napkins?|towels?|bath towels?|hand towels?|beach towels?|washcloths?|dish ?cloths?|bath mats?|floor mats?|door mats?|yoga mats?|rugs?|carpets?|mattress pads?|cushion covers?)\b/i,
    exclude:
      /\b(?:hangers?|rods?|tracks?|rails?|wands?|rings?|stands?|racks?)\b|\b(?:wall|coat|door|shower|towel|robe|curtain)\s+hooks?\b|\bover[\s-]+(?:the[\s-]+)?door\s+hooks?\b|\b(?:hat|cowboy|fedora)\s+(?:brush|brushes|cleaning|steamer|shaper|stretcher|rack|holder)\b|\b(?:boot|shoe)\s+(?:tray|trays|mat|mats|rack|racks|organizer|storage|box|bench|cover)\b|\b(?:dish drying|dish|drying|bar|litter|cat litter|mouse|desk|sink|shelf|cup|mug|coaster|chair|yoga|floor|door|bath|welcome|entry)\s+mats?\b|\bmouse ?pads?\b|\b(?:cat|dog|pet)\s+(?:bed|beds|toy|toys|scratch(?:er|ing)?|litter|water mat|tree|tower|post)\b|\b(?:pet hair|lint)\s+remov(?:er|al)\b|\blint\s+roller\b|\bbaskets?\b|\bplant labels?\b|\bnasal pillow\b|\bcpap\b|\b(?:curtain|towel|sheet|tablecloth|placemat|blanket|quilt)\s+(?:rods?|hooks?|rings?|holders?|hangers?|tiebacks?)\b|\b(?:rod|hooks?|rings?)\s+(?:for|to hold)\s+curtains?\b|\byarns?\b|\btrivets?\b|\bsanitary napkin\b|\b(?:gift baskets?|spa gift|care package|self care)\b|\b(?:compression sack)\b|\b(?:broom|vacuum|cleaner|shampooer|water pump|solenoid|detailing bag|buffer)\b|\b(?:hanging|pull.?out|under.?sink).{0,25}\b(?:cloth|towel)\b.{0,15}\bbar\b|\b(?:afghan|tunisian|crochet)\s+hooks?\b/i,
    requires: ['FTC 纤维成分、原产国、制造商/进口商身份标签（标签义务，不是认证）'],
    standards: ['FTC Textile Fiber Products Identification Act', '16 CFR part 303'],
    level: 'official',
    certGate: false,
    leadsWith: '这类是家纺/家居纺织品：要核的是 FTC 标签（如适用），不是认证；别按「要认证就淘汰」直接砍。',
    caveat: '16 CFR 1610 不管毯子、毛巾、床品，它只覆盖服装用纺织品；儿童睡衣才另走 1615/1616。',
  },
  {
    id: 'prop65',
    label: '加州 Prop 65（化学暴露警示）',
    trigger: /.^/, // 空正则不命中；Prop 65 是"全品类适用"，由函数注入而不是靠标题触发，见 assessCertification
    requires: ['（销往加州时）化学物质暴露警示标签，或能证明低于安全港阈值'],
    standards: ['California Health & Safety Code §25249.5 et seq.', 'Prop 65 清单（约 900 种物质）'],
    level: 'official',
    leadsWith: '加州不是"多贴一张纸"这么简单：铅、镉、DEHP、双酚 A 都在清单上，塑料件、涂层、印花都可能中。',
    caveat: 'Prop 65 的原告是职业打假律师，不是监管——**小卖家被起诉的比例比被亚马逊下架还高**。',
  },
  {
    id: 'art_materials',
    label: '艺术/手工材料',
    trigger: /\b(crayon|paint|pigment|marker|chalk|clay|glitter|craft supply|modeling dough|finger paint)\b/i,
    exclude: (title, category) => isPlantLabelOnly(title, category),
    requires: ['LHAMA 合规标签（可能致慢性健康危害的警示）', '（儿童用）CPSIA + ASTM F963'],
    standards: ['LHAMA', '16 CFR §1500.14(b)(8)'],
    level: 'official',
    leadsWith: '就算是成人手工材料也要过 LHAMA——这条最容易被忽略，因为它不叫"认证"，叫"标签要求"。',
  },
]);

/** 按品类名做一次粗归一，报告里显示用。 */
const CATEGORY_HINT = [
  [/kitchen|cookware|dining|tableware/i, '厨房/餐饮'],
  [/home|furniture|bedding|bath|storage/i, '家居'],
  [/apparel|clothing|shoe|jewel/i, '服装鞋包饰品'],
  [/electronic|computer|phone|accessor/i, '电子'],
  [/toy|game/i, '玩具'],
  [/beauty|personal care|cosmetic/i, '美妆个护'],
  [/health|household/i, '健康/家清'],
  [/sport|outdoor/i, '运动户外'],
  [/pet/i, '宠物'],
];

/**
 * 判一条商品/类目要办哪些认证。
 *
 * 纪律：
 *   - 只按**标题 + 类目名**判，判不了就说判不了，不猜。
 *   - 返回的每条都带 level；level 为 'pending' 的不算结论。
 *   - Prop 65 单独标：它全品类适用，但只有销往加州才需要——作提示，不作否决。
 *
 * @param {object} p
 * @param {string} [p.title]     商品标题
 * @param {string} [p.category]  类目名（一个或多个，可传 'Home & Kitchen'）
 * @param {object} [opts]
 * @param {boolean} [opts.shipsToCalifornia=true]  是否销往加州（默认 true：亚马逊 US 站通常覆盖加州）
 * @returns {{hits: object[], notes: string[], pending: string[], prop65: boolean, categoryHint: string, unknown: boolean}}
 */
export function assessCertification({title = '', category = ''} = {}, {shipsToCalifornia = true} = {}) {
  const text = `${title} ${category}`.trim();
  const ruleText = text.replace(/\bbaby\s+showers?\b/gi, ' ');
  if (!text) {
    return {
      hits: [],
      notes: ['没有标题也没有类目名，认证判不了'],
      pending: [],
      prop65: false,
      categoryHint: '未识别',
      unknown: true,
    };
  }

  const hits = [];
  for (const rule of US_CERT_RULES) {
    if (rule.id === 'prop65') continue; // 单独处理
    const excluded =
      rule.exclude &&
      (typeof rule.exclude === 'function' ? rule.exclude(title, category, ruleText) : rule.exclude.test(ruleText));
    if (excluded) continue; // 撞词反证：衣架/挂钩/垫子这类不是服装家纺；宠物/园艺词看语境
    if (!rule.trigger.test(ruleText)) continue;
    hits.push({
      id: rule.id,
      label: rule.label,
      requires: [...rule.requires],
      standards: [...rule.standards],
      level: rule.level,
      certGate: rule.certGate !== false,
      leadsWith: rule.leadsWith,
      ...(rule.labelRequires?.length ? {labelRequires: [...rule.labelRequires]} : {}),
      ...(rule.caveat ? {caveat: rule.caveat} : {}),
    });
  }

  const categoryHint = CATEGORY_HINT.find(([re]) => re.test(category || text))?.[1] ?? '未识别';
  const notes = [];

  // 判不了的诚实说判不了：标题里只有材质/尺寸这类词，谁也不敢替你定品类。
  if (!hits.length) {
    notes.push('标题与类目名都没命中已知认证线——这不等于"不需要认证"，只等于"本矩阵没认出品类"');
    // 没强制认证线 ≠ 不用管合规：Prop 65 是全品类适用的，而且原告是职业打假律师。
    if (shipsToCalifornia) {
      notes.push(
        '没命中强制认证线，但销往加州仍有 Prop 65 暴露风险（铅/镉/DEHP/双酚 A 等，清单约 900 种）' +
          '——需要材质声明或警示标签，别当"无事"',
      );
    }
  }

  // 儿童/玩具这条最容易自欺：标题写 kids 却没写清年龄段。
  const looksChildish = /\b(kids?|children|baby|toddler|toy)\b/i.test(ruleText);
  if (looksChildish && !hits.some((h) => h.id === 'children_product' || h.id === 'toy_safety')) {
    notes.push('标题带儿童字眼但没命中儿童线，需人工确认年龄段（12 岁/14 岁两条线不同）');
  }

  return {
    hits,
    notes,
    pending: hits.filter((h) => h.level === 'pending').map((h) => h.label),
    prop65: Boolean(shipsToCalifornia),
    categoryHint,
    unknown: false,
  };
}

/** 人话摘要：报告里直接贴这一段。 */
export function summarizeCertification(result) {
  if (!result || result.unknown) return '认证：判不了（缺标题/类目）';
  if (!result.hits.length) {
    return `认证：本矩阵没认出品类（${result.categoryHint}），需人工核——**没认出不等于不需要**`;
  }
  const certHits = result.hits.filter((h) => h.certGate !== false);
  const labelHits = result.hits.filter((h) => h.certGate === false);
  const labelNames = labelHits.map((h) => h.label).join('、');
  if (!certHits.length) {
    return `合规提醒：命中 ${labelHits.length} 条标签线——${labelNames}（标签义务，不是认证硬门）`;
  }
  const names = certHits.map((h) => h.label).join('、');
  const weakest = certHits.find((h) => h.level === 'consensus' || h.level === 'documented');
  const tail = weakest ? `（其中「${weakest.label}」依据只到 ${weakest.level}，需复核）` : '';
  const labelTail = labelHits.length ? `；另有标签提醒：${labelNames}（不是认证硬门）` : '';
  const labelRequires = [...new Set(certHits.flatMap((h) => h.labelRequires ?? []))];
  const requireTail = labelRequires.length ? `；另有标签义务：${labelRequires.join('；')}（不是认证硬门）` : '';
  return `认证：命中 ${certHits.length} 条线——${names}${tail}${labelTail}${requireTail}`;
}

/** 审计入口：测试用它保证每条规则都有 id/label/level，且 pending 不会混进结论。 */
export function certAudit() {
  return {
    version: CERT_MATRIX_VERSION,
    ruleCount: US_CERT_RULES.length,
    rules: US_CERT_RULES.map((r) => ({
      id: r.id,
      label: r.label,
      level: r.level,
      certGate: r.certGate !== false,
      ...(r.labelRequires?.length ? {labelRequires: r.labelRequires} : {}),
      standards: r.standards,
    })),
  };
}
