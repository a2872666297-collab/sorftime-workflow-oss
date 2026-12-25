// tests/title-veto-phrases.test.mjs — 标题否决按"词在句子里说的是什么"豁免（不花积分）
//
// 2026-12-02 第四次真跑（148 行）里被词表整类误杀的：
//   刮水器 27 条全灭（glass 是擦的表面、blade 是硅胶刮条）、喂鸟器 45 条全灭（seed capacity 是装鸟食）、
//   弹力带（Light 是阻力等级）、训练腰带、贴膜刮板上的 Adhesive Vinyl、收纳件的用途清单（for … Toys）。
// 每条豁免都配一条"真该拦"的反例，豁免放宽了测试会叫。
import test from 'node:test';
import assert from 'node:assert/strict';
import {productVetoReasons} from '../programs/select/product-rules.mjs';

const pass = (title) => {
  const r = productVetoReasons(title);
  assert.deepEqual(r, [], `不该否决：${title}`);
};
const veto = (title, label) => {
  const r = productVetoReasons(title);
  assert.ok(r.includes(label), `该按「${label}」否决：${title}（实际 ${JSON.stringify(r)}）`);
};

test('清洁工具里的 glass 是要擦的表面，不是玻璃制品', () => {
  pass("30-55' Window Squeegee for Car Windshield, Shower Glass, Glass Door");
  pass('PHYEX 2-Pack Shower Squeegee for Glass Doors & Window');
  pass(
    'Silicone Floor Squeegee with 55-Inch Long Handle, 12-Inch Single Cast Silicone Blade, 360° Swivel Joint - Multifunction Floor Squeegee for Garage, Concrete Floor, Shower Floor, Glass Windows',
  );
  pass(
    '2Inch Water Glass Wiper Water Blade Rubber Mini Squeegee Window Squeegee Side Mirror Squeegee for Household, Car Glass Cleaning - 4Pack',
  );
  // 真是玻璃的照拦
  veto('LUJII Pine Cone Shaped Hand Blown Glass Hummingbird Feeder for Outdoors Hanging', '易碎玻璃陶瓷');
  veto('Birdream Squirrel Proof Bluebird Feeders, Glass Bowl, Blue', '易碎玻璃陶瓷');
  veto('Glass Food Storage Containers with Lids, Window Squeegee Included', '易碎玻璃陶瓷');
  veto('Ceramic Dinnerware Set, 16 Piece', '易碎玻璃陶瓷');
});

test('硅胶 / 橡胶刮条不是刀刃；真刀剪照拦', () => {
  pass('2PCS Replacement Silicon Rubber Squeegee Blade, 10 Inch Black');
  pass('Eyliden Floor Squeegee for Water Removal, 17" Dual-Layer EVA Soft Blade');
  pass('Floor Squeegee Broom for Pet Hair Removal, Silicone Rubber Blade with 51.77" Detachable Handle');
  veto('5-Blade Stainless Steel Herb Scissors, Vegetable Shears & Cilantro Chopper', '刃具喷雾化学品');
  veto('Razor Blade Scraper for Glass Cooktop', '刃具喷雾化学品');
  veto('Fiskars Titanium Non-Stick Micro-Tip Scissors', '刃具喷雾化学品');
  veto('Gorilla Super Glue Gel, 2 Pack', '刃具喷雾化学品');
});

test('贴膜刮板上的 Adhesive Vinyl 是被贴的膜：不是胶水，也不是唱片', () => {
  pass(
    '3 Piece Felt Edge Squeegee, 4inch - 5inch - 6inch Vinyl Wrap Squeegee, Scratch-Free for Decals, Adhesive Vinyl, Window Film, Wallpaper',
  );
  veto('Vinyl Record Storage Box', '音像出版物/IP周边');
  veto('The Beatles Vinyl Album, Abbey Road', '音像出版物/IP周边');
});

test('喂鸟器的 seed capacity / seed cake 是装鸟食的容器，不是活体种子', () => {
  pass('BirdCraft Tube Bird Feeder for Outdoor Hanging – Large 2 lb Seed Capacity Wild Bird Feeder');
  pass('Audubon Park 11236 Seed Cake Basket Feeder');
  pass('Perky-Pet Clear Outdoor Window Bird Feeder with Strong Suction Cups – 1/2 Lb Seed Capacity');
  veto("FBO: for Birds Only Wild Bird Seed 4' Cylinders - Squirrels Don’t Like It!", '活体种子');
  veto('Organic Basil Seeds for Planting, 500 Pack', '活体种子');
});

test('Light 是阻力等级 / 颜色 / 材色，不是灯', () => {
  pass('THERABAND High Resistance Band Set of 2, Light and Medium Loop, 15-25 lb');
  pass('SPRI Flat Resistance Bands 3-Pack, Light/Medium/Heavy');
  pass('Potato and Onion Storage Bin, Stackable Bamboo Pantry Organizer and Storage, Light Bamboo');
  veto('Toy Microwave with Light and Sound, Realistic Toy Kitchen Appliances, Blue', '带电电池照明电子');
  veto('LED Clip Light, 3 Modes, Eye-Caring', '带电电池照明电子');
  veto('Bedtime Moon Night Light for Kids Room', '带电电池照明电子');
  veto('Electric Can Opener, Battery Operated', '带电电池照明电子');
});

test('训练腰带、"挂在腰带上" 不是衣着；用途清单里的衣物珠子不是衣服', () => {
  pass('SKLZ Acceleration Trainer Release Resistance Training Belt, Black');
  pass('Unger ErgoTec Ninja Bucket on a Belt-black');
  pass(
    'Hiceeden 24 Pack Mini Plastic Storage Bins with Lid, 3.3”×2.6”×2” Clear Latch Small Storage Box, Stackable Organizer Container for Crafts, Jewelry Beads, Office Supplies, 8 Colors',
  );
  veto("Men's Leather Belt for Jeans", '成衣鞋包');
  veto("Women's Fuzzy Socks with Grippers", '成衣鞋包');
  veto('Cotton Crew Socks 6 Pack, Shoe Size 9-12', '成衣鞋包');
});

test('收纳件用途清单里的 toys / nursery / playroom 是"放什么、放哪个房间"，不是玩具', () => {
  pass(
    'Lawei 4 Pack Plastic Storage Bins with Lid, White Stackable Storage Basket Organizer Box, Sturdy Containers Organizing Lidded Bins for Shelves, Cabinet, Desk, Pantry, Bedroom, Book, Toys',
  );
  pass(
    'Nicunom 6 Pack Cubby Bin Storage Bins, Multi-Purpose Plastic Storage Bins Stackable Organizer Storage Cubbies for Home, Nursery, Playroom, Classroom',
  );
  pass(
    '13 x 13 Inch Cube Storage Bins, 4 Pack Large Collapsible Fabric Storage Bin with Ropes, Foldable Storage Cubes for Home, Office,Closet, Clothes, Toys Organizer (White & Beige)',
  );
  // 没有 for 清单的 "Kids Toys Storage" 仍按儿童措辞拦（保守：这类品要不要 CPC 判不了，先不推给新手）
  veto('Kids Toys Storage', '儿童婴幼儿');
  veto('Wooden Dollhouse for Kids Ages 3-8', '儿童婴幼儿');
  veto('Baby Silicone Teether 3 Pack', '儿童婴幼儿');
});
