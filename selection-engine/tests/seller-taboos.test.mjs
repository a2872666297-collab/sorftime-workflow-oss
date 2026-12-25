// seller-taboos.test.mjs — 中国卖家禁忌闸（枪械弹药 / 涉枪周边 / 防身警械 / 烟具电子烟 / 成人用品 / 二手翻新回收）全程离线
// 起因（2026-12-06）：隐赚榜选品清单里混进了肩挂枪套和 9mm 手枪清洁包——类目和品级黑名单里原本没有"枪"这个字。
import '../tests/_offline.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {isKnownBrand} from '../knowledge/known-brands.mjs';
import {blacklistReasons} from '../programs/select/category-rules.mjs';
import {productVetoReasons} from '../programs/select/product-rules.mjs';
import {
  SELLER_TABOO_ALWAYS,
  SELLER_TABOO_LABELS,
  SELLER_TABOO_NOTES,
  sellerTabooCategoryReasons,
  sellerTabooReasons,
} from '../programs/select/seller-taboos.mjs';
import {excludeCategory, viabilityOf} from '../programs/select/rules.mjs';

const base = {brand: null, salesMonthly: 400, price: 24.99, reviewCount: 80, star: 4.6};

test('禁忌标签表自洽：任何画像都拦的是标签表的子集，每个标签都有一句读法', () => {
  for (const label of SELLER_TABOO_ALWAYS) assert.ok(SELLER_TABOO_LABELS.includes(label), `${label} 不在标签表里`);
  for (const label of SELLER_TABOO_LABELS) assert.ok(SELLER_TABOO_NOTES[label]?.length > 10, `${label} 没有读法`);
});

test('真跑清单里漏进来的那几条：肩挂枪套、9mm 手枪清洁包、翻新二手球全部拦住，标签按事实贴', () => {
  assert.deepEqual(sellerTabooReasons('Shoulder Holster for Men 1911 Leather Shoulder Holster for Concealed Carry'), [
    '涉枪周边',
  ]);
  assert.deepEqual(sellerTabooReasons('9mm Pistol Cleaning Kit for .38/.357/.380/9mm Handgun with MOLLE Pouch'), [
    '涉枪周边',
  ]);
  assert.deepEqual(sellerTabooReasons('Shotgun Cleaning Kit for 12, 20, 410 Gauge with 30ml Gun Cleaning Oil'), [
    '涉枪周边',
  ]);
  assert.deepEqual(sellerTabooReasons('Gun Cleaning Mat for All Guns, Roll Up Rifle Shotgun Cleaning Mat'), [
    '涉枪周边',
  ]);
  assert.deepEqual(sellerTabooReasons('Ford F-150 2021-2027 Holster for Center Console'), ['涉枪周边']);
  assert.deepEqual(sellerTabooReasons('Personalized Refinished Titleist Pro V1 Golf Balls'), ['二手翻新回收']);
  assert.deepEqual(sellerTabooReasons('LostGolfBalls - Callaway ERC Soft Triple Track Used Golf Balls, 24 Pack'), [
    '二手翻新回收',
  ]);
});

test('平台禁售的枪械本体：枪、枪弹组件、弹匣、消音器、枪的零件、仿真枪', () => {
  for (const title of [
    'AR-15 Magazine, 30 Round',
    'Smith & Wesson M&P Shield Magazine',
    'Glock 17 Mag 17 Round',
    'Magpul PMAG 10',
    'Airsoft Pistol M1911 Spring Powered',
    'BB Gun for Youth with Target',
    'Pellet Gun .177 Caliber',
    'Stripped Lower Receiver for AR-15',
    'Gun Cleaning Solvent Suppressor Cleaner',
    'Reloading Press Kit for Rifle',
    'Large Rifle Primers Box of 1000',
    'Brass Casings for Reloading 9mm',
    'Shotgun Shells 12 Gauge Buckshot',
  ]) {
    const got = sellerTabooReasons(title);
    assert.ok(got.includes('枪械弹药'), `${title} 应拦枪械弹药，实际 ${got.join('+') || '没拦'}`);
  }
});

test('给哪种枪用的，不贴成禁售品：枪套、格洛克枪套、弹匣收纳包、枪带、瞄具都只算涉枪周边', () => {
  for (const title of [
    'Tan OWB Holster for Glock 17/19 Gen 1-6',
    'Tactical Rifle Magazine Pouch, Open Top MOLLE Mag Carrier',
    '1911 Leather Double Magazine Pouch',
    'Magpul Rifle Sling Two Point',
    'Red Dot Sight for Rifle',
    'Gun Safe for Pistols, Biometric Gun Safe',
    'Rifle Scope Rings Medium Profile',
    'Tactical Gun Sling Strap',
  ]) {
    const got = sellerTabooReasons(title);
    assert.ok(got.includes('涉枪周边'), `${title} 应是涉枪周边`);
    assert.ok(!got.includes('枪械弹药'), `${title} 不该贴枪械弹药，实际 ${got.join('+')}`);
  }
});

test('防身警械、烟具电子烟、成人用品：各贴各的标签', () => {
  assert.deepEqual(sellerTabooReasons('Stun Gun for Self Defense with Flashlight'), ['防身警械']);
  assert.deepEqual(sellerTabooReasons('Pepper Spray Keychain for Women'), ['防身警械']);
  assert.deepEqual(sellerTabooReasons('Telescopic Baton 21 Inch'), ['防身警械']);
  assert.deepEqual(sellerTabooReasons('Vape Pen Charger, USB Charger for E-Cigarettes'), ['烟具电子烟']);
  assert.deepEqual(sellerTabooReasons('Hookah Set with Shisha Hose'), ['烟具电子烟']);
  assert.deepEqual(sellerTabooReasons('Herb Grinder 4 Piece 2 Inch'), ['烟具电子烟']);
  assert.deepEqual(sellerTabooReasons('Adult Toys for Couples, Silicone Vibrator'), ['成人用品']);
  assert.deepEqual(sellerTabooReasons('Personal Lubricant Water Based 8 oz'), ['成人用品']);
});

test('大麻修剪、筛粉器具直接进烟具电子烟硬禁（B097 真实标题，不靠模型提示）', () => {
  for (const title of [
    'VIVOSUN Heavy Duty 2-in-1 Trimming Tray for Herbals Collecting, Dry Sift Screen Set with 150 Micron Fine Mesh Screen and 2 Trimming Scissors, Orange',
    '2 in 1 Trim Tray Kit with Dry Sift Screen',
    'Weed Tray Set with Accessories',
    'Kief Sifter Box',
    'Kief Box with 150 Micron Screen',
    'Kief Pollen Box',
    'Kief Catcher',
    'Bowl Trimmer Stainless Steel',
    'Bud Trimmer',
    'Leaf Trimmer Machine',
    'Trimming Machine for Buds',
    'Trimming Bowl',
    'TrimBin',
    'Trim-Tray',
  ]) {
    assert.deepEqual(sellerTabooReasons(title), ['烟具电子烟'], title);
  }
});

test('普通育苗盘、园艺剪、除草布不会被当大麻器具误伤', () => {
  for (const title of [
    'Herb Garden Starter Tray with Humidity Dome',
    'Seedling Starter Tray 200 Cells',
    'Weed Barrier Fabric Landscape',
    'Weed Screen Fabric Landscape',
    'Dry Sift Flour Sifter for Baking',
    'Garden Pruning Shears',
  ]) {
    assert.deepEqual(sellerTabooReasons(title), [], title);
  }
});

test('不是枪的 gun：工具枪、颜色、杂志收纳、相机背带、厨房件一个都不许误伤', () => {
  for (const title of [
    'Hot Glue Gun with Glue Sticks, Mini Glue Gun for Crafts',
    'Heat Gun for Epoxy Resin',
    'Caulk Gun Silicone Sealant',
    'Grease Gun for Lubrication',
    'Massage Gun Deep Tissue Percussion',
    'Pressure Washer Gun with Spray Nozzle',
    'Nail Gun Staple Gun for Upholstery',
    'Gun Metal Grey Curtain Rods for Windows 28 to 48 Inches',
    'Pistol Grip Hose Nozzle',
    'Pistol Grip Tape for Tennis Racket',
    'Magazine Holder for Waiting Room, Wall Mount Magazine Rack',
    'Magazine File Box Storage Bin',
    'Camera Sling Bag for Photographers',
    'Arm Sling for Broken Arm',
    'Red Dot Design Award Winner Desk Organizer',
    'Bullet Ice Cube Tray, Silicone Mold',
    'Magic Bullet Blender',
    'Shell Candle Holders for Bathroom',
    'Curtain Rod Casings',
    'Paint Primer for Walls',
    'Seashell Picture Frame',
    'Taco Shell Holder Rack',
    'Lubricant for Bike Chain, Dry Lube',
    'Bipod Camera Tripod',
    'Trigger Sprayer Bottle for Cleaning Solutions',
    'Drill Holster for Cordless Drill Belt Clip',
    'Phone Holster for Belt',
  ]) {
    assert.deepEqual(sellerTabooReasons(title), [], `${title} 不该被拦`);
  }
});

test('类目级：枪是核心名词的是枪械弹药，枪套清洁枪柜是涉枪周边，放杂志的收纳件放行', () => {
  assert.deepEqual(sellerTabooCategoryReasons('Gun Holsters'), ['涉枪周边']);
  assert.deepEqual(sellerTabooCategoryReasons('Gun Cleaning Kits'), ['涉枪周边']);
  assert.deepEqual(sellerTabooCategoryReasons('Gun Magazines'), ['枪械弹药']);
  assert.deepEqual(sellerTabooCategoryReasons('Gun Magazine Pouches'), ['涉枪周边']);
  assert.deepEqual(sellerTabooCategoryReasons('Speed Loaders'), ['涉枪周边']);
  assert.deepEqual(sellerTabooCategoryReasons('Magazine Holders'), []);
  assert.deepEqual(sellerTabooCategoryReasons('Hunting Guns'), ['枪械弹药']);
  assert.deepEqual(sellerTabooCategoryReasons('Toy Guns'), ['枪械弹药']);
  assert.deepEqual(sellerTabooCategoryReasons('Airsoft Guns'), ['枪械弹药']);
  assert.deepEqual(sellerTabooCategoryReasons('Stun Guns'), ['防身警械']);
  assert.deepEqual(sellerTabooCategoryReasons('Adult Coloring Books'), []);
  assert.deepEqual(sellerTabooCategoryReasons('Vapes'), ['烟具电子烟']);
  assert.deepEqual(sellerTabooCategoryReasons('Recycled & Used Balls'), ['二手翻新回收']);
  assert.deepEqual(sellerTabooCategoryReasons('Gun Storage Racks'), ['涉枪周边']);
  assert.deepEqual(sellerTabooCategoryReasons('Laundry Hampers'), []);
});

test('接进类目黑名单：不受"核心名词是收纳件"的豁免（Gun Storage Racks 也是 rack）', () => {
  assert.ok(blacklistReasons('Gun Holsters').includes('涉枪周边'));
  assert.ok(blacklistReasons('Gun Storage Racks').includes('涉枪周边'));
  assert.ok(blacklistReasons('Vapes').includes('烟具电子烟'));
  assert.ok(!blacklistReasons('Magazine Holders').some((r) => SELLER_TABOO_LABELS.includes(r)));
  assert.ok(!blacklistReasons('Shoe Racks').some((r) => SELLER_TABOO_LABELS.includes(r)));
});

test('接进品级判定：默认画像下是硬线；卖家点名行业时涉枪周边只提醒、枪械弹药照样硬拦', () => {
  const holster = viabilityOf(
    {...base, title: 'Shoulder Holster for Men 1911 Leather'},
    {adShare: null, requireAdShare: false, rankKnown: false},
  );
  assert.equal(holster.verdict, '不做');
  assert.ok(
    holster.hard.some((h) => h.includes('涉枪周边')),
    JSON.stringify(holster.hard),
  );
  // 点名行业（pending）与有资质（note）两种画像下：涉枪周边降级，枪械弹药不降
  const pending = viabilityOf(
    {...base, title: 'Shoulder Holster for Men 1911 Leather'},
    {adShare: null, requireAdShare: false, rankKnown: false, regulated: 'pending'},
  );
  assert.ok(
    pending.pending.some((p) => p.includes('涉枪周边')),
    JSON.stringify(pending.pending),
  );
  const note = viabilityOf(
    {...base, title: 'Shoulder Holster for Men 1911 Leather'},
    {adShare: null, requireAdShare: false, rankKnown: false, regulated: 'note'},
  );
  assert.ok(
    note.notes.some((n) => n.includes('涉枪周边')),
    JSON.stringify(note.notes),
  );
  for (const mode of ['block', 'pending', 'note']) {
    const v = viabilityOf(
      {...base, title: 'AR-15 Magazine 30 Round Polymer'},
      {adShare: null, requireAdShare: false, rankKnown: false, regulated: mode},
    );
    assert.equal(v.verdict, '不做', `${mode} 下枪械弹药必须拦`);
    assert.ok(
      v.hard.some((h) => h.includes('枪械弹药')),
      `${mode}: ${JSON.stringify(v.hard)}`,
    );
  }
});

test('接进类目排除：点名行业时涉枪周边、成人用品只提醒；枪械弹药、烟具电子烟照样排除', () => {
  const relaxed = excludeCategory({name: 'Gun Holsters', id: '1'}, [], {allowRegulated: true});
  assert.equal(relaxed.excluded, false);
  assert.deepEqual(relaxed.warnings, ['涉枪周边']);
  assert.equal(excludeCategory({name: 'Vapes', id: '2'}, [], {allowRegulated: true}).excluded, true);
  assert.equal(excludeCategory({name: 'Gun Holsters', id: '3'}, []).excluded, true);
});

test('productVetoReasons 与原有规则并存：带电的枪械清洗器两个原因都记', () => {
  assert.deepEqual(productVetoReasons('Electric Gun Cleaning Kit Ultrasonic'), ['涉枪周边', '带电电池照明电子']);
});

test('大牌名单补齐清单里漏进来的牌子货；中国卖家的壳牌不算', () => {
  for (const brand of [
    'Michael Kors',
    'Hallmark Business Connections',
    'Kensington',
    'Kipling',
    'Titleist',
    'Callaway',
    'Nike',
  ]) {
    assert.equal(isKnownBrand(brand), true, `${brand} 应在名单里`);
  }
  for (const brand of ['FXW', 'Mardingtop', 'HEORLD', 'KAMANINA']) {
    assert.equal(isKnownBrand(brand), false, `${brand} 是通款壳牌，不该当大牌`);
  }
});

test('从常识闸漏网台账蒸馏回关键词层的：电动宠物玩具、带压礼炮拦得住；婴幼儿词和动物词同时出现不再按宠物豁免', () => {
  for (const title of [
    '3in1 Interactive Cat Projector Toys for Indoor Cats, 3 Speeds Wand & Laser',
    'Interactive Cat Toy for Indoor Cats, Automatic Hide & Seek Bird',
    'Automatic Dog Toy Ball for Boredom',
  ]) {
    assert.ok(productVetoReasons(title).includes('带电电池照明电子'), `${title} 应拦带电`);
  }
  assert.ok(
    productVetoReasons('12-Pack Money Confetti Cannons, 12-Inch Dollar Bill Party Poppers').includes('刃具喷雾化学品'),
    '带压礼炮应拦',
  );
  assert.ok(
    productVetoReasons('Baby Crib Mobile for Girls, Soft Plush Woodland Characters Rabbit Elephant').includes(
      '儿童婴幼儿',
    ),
    '婴儿床铃不因为印着小兔子被当宠物用品放过',
  );
  assert.ok(
    !productVetoReasons('Dog Chew Toy for Aggressive Chewers Rabbit Shape').includes('儿童婴幼儿'),
    '兔子造型的狗咬胶照旧是宠物用品',
  );
  assert.ok(
    !productVetoReasons('Interactive Dog Rope Toy for Tug of War').includes('带电电池照明电子'),
    '狗的拔河绳不是电动的',
  );
});

test('类目级：带"枪"字的工具类目不是枪械（2026-12-07 真跑里打价枪、标签枪被当枪械类目剔除）', () => {
  for (const name of [
    'Label Guns & Applicators',
    'Tag Attacher Guns',
    'Price Guns',
    'Glue Guns',
    'Caulking Guns',
    'Heat Guns',
    'Staple Guns',
    'Massage Guns',
    'Spray Guns & Accessories',
    'Paint Sprayer Guns',
  ]) {
    assert.deepEqual(sellerTabooCategoryReasons(name), [], `${name} 不是枪械类目`);
    assert.ok(!blacklistReasons(name).some((r) => SELLER_TABOO_LABELS.includes(r)), `${name} 不该带禁忌标签`);
  }
  assert.deepEqual(sellerTabooReasons('Tag Attacher Gun with 1000 Barbs Fastener'), []);
  assert.deepEqual(sellerTabooReasons('Label Gun Price Gun with Labels'), []);
  // 真枪类目照拦
  for (const name of [
    'Toy Guns',
    'Airsoft Guns',
    'Hunting Guns',
    'Guns & Ammunition',
    'Pistols',
    'Gun Holsters',
    'Gun Cleaning Kits',
    'Gun Safes & Cabinets',
  ]) {
    assert.ok(sellerTabooCategoryReasons(name).length > 0, `${name} 应拦`);
  }
});

test('复数写错的正则（boxes? / brushes? / watches? 匹配不到单数）修正后的回归', () => {
  // 单数认得出：鞋刷不再是"鞋"，带盖的毯子箱认得出是收纳件、不再当抛货
  assert.ok(!productVetoReasons('Shoe Brush for Suede Cleaning').includes('成衣鞋包'), 'Shoe Brush 不该被判成鞋');
  assert.deepEqual(productVetoReasons('Blanket Box with Lid'), [], 'Blanket Box 认得出是收纳件');
  // 单数也拦：手表是带电件
  assert.ok(blacklistReasons('Kids Watch').includes('带电电池照明电子'), 'Kids Watch 应拦带电');
});
