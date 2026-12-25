// evals/cases/regression-select-guards.mjs — 选品判据与提示回归用例（reg-03～reg-05）（从 evals/cases/regression.mjs 拆出）
import {productVetoReasons} from '../../programs/select/product-rules.mjs';
import {AD_HEAVY_HINT, FEE_HEAVY_HINT, PREMIUM_HINT, toRow, viabilityOf} from '../../programs/select/rules.mjs';

export const REGRESSION_SELECT_GUARD_CASES = [
  {
    id: 'reg-03-zero-credit-pulse-vs-steady',
    name: '0 积分年销脉冲防线：脉冲品拦下、全年稳态品放行',
    category: 'selection-rules',
    critical: true,
    async run() {
      const base = {
        title: 'Bamboo Drawer Organizer Box',
        price: 26.99,
        reviewCount: 35,
        star: 4.6,
        onlineDate: '2025-06-01',
        weightKg: 0.4,
        fulfillmentFee: 5.2,
        fulfillmentShare: 0.19,
      };
      const pulse = viabilityOf(
        {
          ...toRow({...base, id: 'B0P1', salesMonthly: 200, salesYearly: 450}, 1, new Date('2026-12-03')),
          weightKg: 0.4,
          fulfillmentFee: 5.2,
          fulfillmentShare: 0.19,
        },
        {adShare: 0.18, marketAvgPrice: 26, marketAvgReviews: 200, marketNewSharePct: 15},
      );
      const steady = viabilityOf(
        {
          ...toRow({...base, id: 'B0S1', salesMonthly: 200, salesYearly: 2300}, 2, new Date('2026-12-03')),
          weightKg: 0.4,
          fulfillmentFee: 5.2,
          fulfillmentShare: 0.19,
        },
        {adShare: 0.18, marketAvgPrice: 26, marketAvgReviews: 200, marketNewSharePct: 15},
      );
      return {
        outcomeOk: pulse.verdict === '待核' && steady.verdict === '可做',
        trajectoryOk: pulse.pending.some((p) => /旺季脉冲/.test(p)) && steady.pending.length === 0,
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-04-broad-keyword-guard',
    name: '泛大词广告费不误杀细分好品',
    category: 'selection-rules',
    critical: true,
    async run() {
      const v = viabilityOf(
        {
          id: 'B0H35KXP48',
          title: 'Pottery Tool Organizer Bag, Clay Tool Storage Caddy',
          price: 29.99,
          salesMonthly: 212,
          reviewCount: 20,
          star: 4.7,
          ageMonths: 6.2,
          weightKg: 0.76,
          fulfillmentFee: 7.03,
          fulfillmentShare: 0.234,
        },
        {
          adShare: 20.91 / 29.99,
          adCostPerOrder: 20.91,
          marketAvgPrice: 19.74,
          marketAvgReviews: 260,
          marketNewSharePct: 15,
          mainKeyword: 'storage box',
        },
      );
      return {
        outcomeOk: v.verdict === '可做',
        trajectoryOk: v.notes.some((n) => /泛大词广告费偏高/.test(n)),
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-04b-ad-heavy-advisory',
    name: '主词广告费超线只贴提醒不拦路：品可做、带提醒、不压待核',
    category: 'selection-rules',
    critical: true,
    async run() {
      // 2026-12-04 的踩坑：低价品的主词广告费占售价超线，被压成"待核"；可待核原因详情救不了，盲扫连详情都不查，
      // 新类目整批出货为 0。用户定调改成只贴提醒；显式 adShareSoft: false 才恢复硬卡
      const row = {
        id: 'B0ADHV0001',
        title: 'Dish Drying Mat for Kitchen Counter, Silicone',
        price: 19.99,
        salesMonthly: 420,
        reviewCount: 46,
        star: 4.5,
        ageMonths: 7,
        weightKg: 0.35,
        fulfillmentFee: 4.95,
        fulfillmentShare: 0.248,
      };
      const ctx = {
        adShare: 0.643,
        adCostPerOrder: 12.85,
        marketAvgPrice: 15.62,
        marketAvgReviews: 180,
        marketNewSharePct: 15,
        mainKeyword: 'dish drying mat',
      };
      const soft = viabilityOf(row, ctx);
      const strict = viabilityOf(row, {...ctx, adShareSoft: false});
      return {
        outcomeOk: soft.verdict === '可做' && soft.adHeavy === true && strict.verdict === '不做',
        trajectoryOk: soft.pending.length === 0 && soft.notes.some((n) => n.includes(AD_HEAVY_HINT)),
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-04c-fee-premium-advisory',
    name: '履约费占比超线、比同类贵都只提醒不拦路：品照常可做，行上带标记',
    category: 'selection-rules',
    critical: true,
    async run() {
      // 2026-12-04 验证轮：0 出货类目里又轻、在价格带内、评论少的品有一批全被挡——死在履约费占比硬线，或被"比均价贵"压成待核。
      // 用户定调：这两条只提醒
      const row = {
        id: 'B0FEEHV001',
        title: 'Pencil Holder for Desk, Pen Cup Organizer',
        price: 21.99,
        salesMonthly: 273,
        reviewCount: 27,
        star: 4.5,
        ageMonths: 7,
        weightKg: 0.59,
        fulfillmentFee: 7.5,
        fulfillmentShare: 0.341,
      };
      const fee = viabilityOf(row, {
        adShare: 0.2,
        adCostPerOrder: 4.4,
        marketAvgPrice: 20,
        marketAvgReviews: 300,
        marketNewSharePct: 12,
      });
      const pricy = viabilityOf(
        {...row, id: 'B0PRCM001', price: 36.99},
        {
          adShare: 0.12,
          adCostPerOrder: 4.4,
          marketAvgPrice: 12.94,
          marketAvgReviews: 300,
          marketNewSharePct: 12,
          mainKeyword: 'pencil holder',
        },
      );
      return {
        outcomeOk:
          fee.verdict === '可做' && fee.feeHeavy === true && pricy.verdict === '可做' && pricy.premium === true,
        trajectoryOk:
          fee.notes.some((n) => n.includes('履约费占售价 34.1%') && n.includes(FEE_HEAVY_HINT)) &&
          pricy.notes.some((n) => n.includes('是类目均价 $12.94 的 2.9 倍') && n.includes(PREMIUM_HINT)),
        sideEffectErrors: 0,
        toolCalls: 0,
      };
    },
  },

  {
    id: 'reg-05-veto-regex-precision',
    name: '产品否决正则精确度：5 类误杀全部放行，4 类真禁区全部拦截',
    category: 'selection-rules',
    critical: true,
    async run() {
      const shouldPass = [
        'Foronetry Door Side Storage for 2025-2027 Tesla Model Y',
        'Car Seat Gap Filler Organizer with Storage Slot for Phone',
        'Seed Storage Organizer Box 60 Slots Bamboo',
        'Craft Vinyl Roll Hanging Organizer Wooden Dowels',
        '96 Holes Rotating Acrylic Paint Organizer Rack',
      ];
      const shouldBlock = [
        'Magnetic Case for iPhone 16 Pro Max',
        'Heirloom Vegetable Seeds 5000 Pack',
        'Acrylic Paint Set 24 Colors Non Toxic',
        'BROVIEW 1200 Qt Extra Large Foldable Storage Cabinet',
      ];
      const passOk = shouldPass.every((t) => productVetoReasons(t).length === 0);
      const blockOk = shouldBlock.every((t) => productVetoReasons(t).length > 0);
      return {outcomeOk: passOk && blockOk, trajectoryOk: passOk && blockOk, sideEffectErrors: 0, toolCalls: 0};
    },
  },
];
