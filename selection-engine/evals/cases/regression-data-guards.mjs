// evals/cases/regression-data-guards.mjs — 数据底座与盲扫门禁回归用例（reg-14～reg-16）（从 evals/cases/regression.mjs 拆出）
import {
  discoveryPreFilter,
  interleaveByTierThenDirection,
  looksHeavyOrBulkyTitle,
  scanDecision,
} from '../../programs/select/flow.mjs';
import {blacklistReasons, everydayLightForm} from '../../programs/select/category-rules.mjs';
import {designPatentRiskCue, productVetoReasons} from '../../programs/select/product-rules.mjs';
import {canonicalProductType, narrowMarket, NARROW, pickViable, rankMarkets} from '../../programs/select/rules.mjs';
import {pct, rate} from '../../platforms/core/schema.mjs';
import {isKnownBrand} from '../../knowledge/known-brands.mjs';

export const REGRESSION_DATA_GUARD_CASES = [
  {
    id: 'reg-14-medical-utensils-and-diversity-guard',
    name: '历史事故回放：拦截并列餐具豁免漏洞、帕金森辅助餐具医疗词、凯驰大牌与同款换词霸屏',
    category: 'selection-guards',
    critical: true,
    async run() {
      const catBlocked =
        blacklistReasons('Utensils & Holders').includes('食品接触餐具炊具') &&
        blacklistReasons('Nozzles').includes('型号适配电子配件') &&
        blacklistReasons('Tool Cases & Boxes').length === 0;
      const spoonVeto = productVetoReasons(
        'Adaptive Utensils for Hand Tremors, Weighted Silverware for Parkinsons & Arthritis',
      );
      const traySafe = productVetoReasons('Expandable Bamboo Silverware Organizer Tray for Kitchen Drawer');
      const brandsOk = isKnownBrand('Kärcher') && isKnownBrand('Vive') && !isKnownBrand('KAMANINA');
      const dedup = pickViable(
        [
          {verdict: '可做', row: {id: 'S1', tag: {productType: 'adaptive utensils'}}},
          {verdict: '可做', row: {id: 'S2', tag: {productType: 'weighted utensils'}}},
          {verdict: '可做', row: {id: 'S3', tag: {productType: 'adaptive utensil set'}}},
          {verdict: '可做', row: {id: 'D1', tag: {productType: 'desk organizer'}}},
        ],
        {count: 5, maxPerType: 2},
      );
      const dedupOk =
        canonicalProductType('adaptive utensils') === canonicalProductType('weighted utensil set') &&
        dedup.map((x) => x.row.id).join(',') === 'S1,S2,D1';
      return {
        outcomeOk: catBlocked && spoonVeto.includes('医疗疾病辅助器械') && traySafe.length === 0 && brandsOk && dedupOk,
        trajectoryOk: spoonVeto.includes('食品接触餐具') && dedup.length === 3,
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-15-data-foundation-and-safe-discovery',
    name: '系统性根治防线：pct/rate 不放大百倍、均衡=全年、发现层7道硬门禁、沙拉夹/护腕拦截与跨类目停机',
    category: 'selection-guards',
    critical: true,
    async run() {
      const unitOk = pct(0.71) === 0.71 && rate(0.27) === 0.27 && pct('0.73%') === 0.73;
      const balancedOk =
        narrowMarket(
          {
            id: '1',
            name: 'Desk Organizers',
            demand: {avgPrice: 25, monthlySalesVolume: 20000},
            competition: {amazonOwnedShare: 0.71},
            quality: {returnRate: 0.27},
            platformPeakSeason: '均衡',
          },
          [],
          NARROW.market,
          {today: new Date('2026-12-03T00:00:00Z')},
        ).seasonal === false;
      const gateOpts = {
        marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
        productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
        strictChinaSeller: true,
        today: new Date('2026-12-03T00:00:00Z'),
      };
      const preClean = discoveryPreFilter(
        {
          id: '10',
          name: 'Desk Organizers',
          demand: {avgPrice: 26},
          competition: {chinaSellerShare: 55, amazonOwnedShare: 0.7, top3BrandShare: 25, avgReviewCount: 240},
          platformPeakSeason: '均衡',
        },
        gateOpts,
      ).pass;
      const preBlock =
        !discoveryPreFilter(
          {
            id: '11',
            name: 'Salad Servers',
            demand: {avgPrice: 24},
            competition: {chinaSellerShare: 50, avgReviewCount: 200},
          },
          gateOpts,
        ).pass &&
        !discoveryPreFilter(
          {
            id: '12',
            name: 'Arm & Wristbands',
            demand: {avgPrice: 24},
            competition: {chinaSellerShare: 50, avgReviewCount: 200},
          },
          gateOpts,
        ).pass &&
        !discoveryPreFilter(
          {
            id: '13',
            name: 'Desk Organizers',
            demand: {avgPrice: 24},
            competition: {chinaSellerShare: 50, avgReviewCount: 5200},
          },
          gateOpts,
        ).pass &&
        !discoveryPreFilter(
          {
            id: '13b',
            name: 'Desk Organizers',
            demand: {avgPrice: 24},
            competition: {chinaSellerShare: 50, avgReviewCount: 3000, newProduct3mShare: 0},
          },
          gateOpts,
        ).pass &&
        discoveryPreFilter(
          {
            id: '13c',
            name: 'Scratching Pads',
            demand: {avgPrice: 22},
            competition: {
              chinaSellerShare: 80,
              amazonOwnedShare: 12,
              top3BrandShare: 30,
              avgReviewCount: 2772,
              newProduct3mShare: 1.4,
            },
            platformPeakSeason: '均衡',
          },
          gateOpts,
        ).pass &&
        !discoveryPreFilter(
          {
            id: '14',
            name: 'Desk Organizers',
            demand: {avgPrice: 24},
            competition: {chinaSellerShare: 50, avgReviewCount: 200},
            platformPeakSeason: '12月',
          },
          gateOpts,
        ).pass;
      const saladHookVeto = productVetoReasons('Acacia Wood Salad Tongs with Hanging Hooks').includes('食品接触餐具');
      const heavyOk =
        looksHeavyOrBulkyTitle('66QT Rolling Storage Bin on Wheels 8-Pack') &&
        !looksHeavyOrBulkyTitle('Bamboo Desk Organizer Tray');
      const stopOk =
        scanDecision({want: null, deliverable: 3, scanned: 2, cap: 15, distinctMarkets: 1, minDistinctMarkets: 3})
          .stop === false &&
        scanDecision({want: null, deliverable: 5, scanned: 4, cap: 15, distinctMarkets: 3, minDistinctMarkets: 3})
          .stop === true;
      return {
        outcomeOk: unitOk && balancedOk && preClean && preBlock && saladHookVeto && heavyOk && stopOk,
        trajectoryOk: unitOk && preClean && preBlock && stopOk,
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    // 2026-12-03 v5 实跑复盘：60 次调用只出 1 个可做（还是化工料）。四个根因的回归线，全部 0 工具调用
    id: 'reg-16-final-blind-scan-gates',
    name: '盲扫最后收口：类目名确定性门禁、日用品形态优先排序、类目名命中品级否决、化工料与复数抛货拦截、宠物车载垫不误报',
    category: 'selection-guards',
    critical: true,
    async run() {
      // ① v5 漏过的禁区类目，词表必须直接拦（不再靠本地模型碰运气）
      const nameBlocked =
        blacklistReasons('Outdoor Holiday Decorations').includes('强季节节日') &&
        blacklistReasons('Car Travel Accessories').includes('配件类目') &&
        blacklistReasons('Modeling Compounds').includes('化工原料手工材料') &&
        blacklistReasons('Cricket').includes('小众专业器材耗材') &&
        blacklistReasons('Chair Mats').includes('大件平铺抛货');
      const nameKept =
        blacklistReasons('Desk Organizers & Accessories').length === 0 &&
        blacklistReasons('Cable Organizers').length === 0 &&
        blacklistReasons('Scratching Pads').length === 0 &&
        blacklistReasons('Garlic Presses').length === 0;
      // ② 日用品形态优先：只改顺序，不改蓝海分
      const steady = {
        name: 'Scratching Pads',
        everydayForm: true,
        demand: {avgPrice: 20, monthlySalesVolume: 200000},
        competition: {top3BrandShare: 30, amazonOwnedShare: 12, avgReviewCount: 2772, newProduct3mShare: 1.4},
      };
      const fad = {
        name: 'Modeling Compounds',
        everydayForm: false,
        demand: {avgPrice: 18, monthlySalesVolume: 115000},
        competition: {top3BrandShare: 50, amazonOwnedShare: 17, avgReviewCount: 907, newProduct3mShare: 35.6},
      };
      const formOk = everydayLightForm('Scratching Pads') && !everydayLightForm('Modeling Compounds');
      const tierOrder = rankMarkets(
        [
          {rec: steady, score: {total: 45}},
          {rec: fad, score: {total: 58}},
        ],
        {take: 2, tierOf: (rec) => (rec.everydayForm ? 0 : 1)},
      ).map((x) => x.rec.name);
      const interleave = interleaveByTierThenDirection([
        {rec: {id: 'p1', direction: '宠物日用'}, tier: 0},
        {rec: {id: 'o1', direction: '办公桌面'}, tier: 0},
        {rec: {id: 's1', direction: '运动户外'}, tier: 1},
        {rec: {id: 'p2', direction: '宠物日用'}, tier: 0},
      ]).map((x) => x.rec.id);
      const rankOk = tierOrder[0] === 'Scratching Pads' && interleave.join(',') === 'p1,o1,p2,s1';
      // ③ 类目名命中品级否决 + 性别泛名
      const gateOpts = {
        marketNarrow: {...NARROW.market, priceMin: 18, priceMax: 55},
        productNarrow: {...NARROW.product, priceMin: 18, priceMax: 55},
        strictChinaSeller: true,
        today: new Date('2026-12-03T00:00:00Z'),
      };
      const gateOk =
        !discoveryPreFilter(
          {
            id: '21',
            name: 'Doormats',
            demand: {avgPrice: 23},
            competition: {chinaSellerShare: 78, avgReviewCount: 2569, newProduct3mShare: 1.4},
            platformPeakSeason: '均衡',
          },
          gateOpts,
        ).pass &&
        !discoveryPreFilter(
          {id: '22', name: 'Women', demand: {avgPrice: 21}, competition: {chinaSellerShare: 80, avgReviewCount: 2000}},
          gateOpts,
        ).pass &&
        discoveryPreFilter(
          {
            id: '23',
            name: 'Litter Mats',
            demand: {avgPrice: 21},
            competition: {chinaSellerShare: 82, avgReviewCount: 3527, newProduct3mShare: 0.9},
            platformPeakSeason: '均衡',
          },
          gateOpts,
        ).pass;
      // ④ 品级：plastisol 是化工料；Doormats 复数也是抛货；装树脂的收纳件不是化工料；宠物车载垫不是动物造型
      const productOk =
        productVetoReasons('Eupheng Medium Formula Plastisol for DIY Soft Fishing Lures').includes('刃具喷雾化学品') &&
        productVetoReasons('Throw Blankets for Couch').includes('抛货大件') &&
        !productVetoReasons('Resin Storage Organizer Box for Epoxy Resin Supplies').includes('刃具喷雾化学品') &&
        designPatentRiskCue('Dog Car Seat Cover for Back Seat, Hard Bottom Back Seat Extender for Dogs') === null &&
        designPatentRiskCue('Wooden Cat Yarn Bowl, Knitting Bowl with Holes') !== null;
      const ok = nameBlocked && nameKept && formOk && rankOk && gateOk && productOk;
      return {
        outcomeOk: ok,
        trajectoryOk: nameBlocked && rankOk && gateOk && productOk,
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },
];
