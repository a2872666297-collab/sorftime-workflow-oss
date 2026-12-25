// evals/cases/regression-select.mjs — 选品主流程回归用例（reg-01～reg-02）（从 evals/cases/regression.mjs 拆出）
import {runFlow} from '../../programs/select/flow.mjs';
import {toRow, viabilityOf} from '../../programs/select/rules.mjs';
import {buildDossier} from '../../economics/cost-stack.mjs';
import {salesCaliber} from '../../economics/sales-caliber.mjs';
import {reviewArtifact} from '../../runtime/reviewer.mjs';
import {mkTmp, STEADY_POINTS, YARN_BOWL_ASIN_POINTS, YARN_PULSE_POINTS} from './regression-fixtures.mjs';

export const REGRESSION_SELECT_CASES = [
  {
    id: 'reg-01-select-steady-yield',
    name: '初筛出货量与节流轨迹：跳过季节类目、不烧多余接口、出 6 个干净可做品',
    category: 'selection-e2e',
    critical: true,
    async run() {
      const dir = mkTmp('reg01');
      const calls = {trend: [], kw: [], sales: [], details: [], salesHistory: [], sellerProfile: [], kwDetail: []};
      const adapter = {
        platform: 'amazon',
        site: 'US',
        currency: 'USD',
        pageSize: 20,
        salesPaging: 'paged',
        labels: {id: 'ASIN', fulfillment: 'FBA', currency: '$'},
        caps: {
          opportunityBoard: false,
          bestSellers: true,
          keywords: true,
          keywordCpc: true,
          adData: true,
          fulfillmentShare: true,
          productFacts: true,
          categoryTrend: true,
          salesHistory: true,
          chinaSeller: true,
          ownedShare: true,
          seasonFlag: true,
          subCategoryRank: true,
        },
        async discoverMarkets({page}) {
          if (page !== 1) return [];
          return [
            {
              id: '1001',
              name: 'Yarn Storage',
              demand: {monthlySales: 50000, avgPrice: 25},
              competition: {avgReviewCount: 200},
            },
            {
              id: '1002',
              name: 'Desk Organizers',
              demand: {monthlySales: 60000, avgPrice: 26},
              competition: {avgReviewCount: 180},
            },
          ];
        },
        async findMarkets() {
          return [];
        },
        async getMarket(rec) {
          return {
            ...rec,
            demand: {monthlySales: 60000, avgPrice: 26},
            competition: {
              avgReviewCount: 180,
              top3BrandShare: 25,
              top3ProductShare: 20,
              amazonOwnedShare: 2,
              chinaSellerShare: 40,
              newProduct3mShare: 18,
            },
            quality: {returnRate: 3.5},
          };
        },
        async getCategoryTrend(nodeId) {
          calls.trend.push(nodeId);
          return nodeId === '1001' ? {points: YARN_PULSE_POINTS} : {points: STEADY_POINTS};
        },
        async listKeywords(nodeId) {
          calls.kw.push(nodeId);
          return [{keyword: 'desk organizer', searchVolume: 20000, cpc: 0.6, purchaseCvr: 12}];
        },
        async keywordDetail(kw) {
          calls.kwDetail.push(kw);
          return {name: kw, keywords: {cpc: 0.6, purchaseCvr: 12}};
        },
        async listBestSellers({nodeId, page}) {
          calls.sales.push(`${nodeId}:${page}`);
          if (page > 1) return {products: [], pageCount: 1};
          return {
            pageCount: 1,
            products: Array.from({length: 10}, (_, i) => ({
              id: `B0EVAL000${i}`,
              title: `Bamboo Desk Organizer Tray ${i}`,
              price: 25.99,
              salesMonthly: 220 + i * 10,
              salesYearly: 2600,
              reviewCount: 28 + i,
              star: 4.6,
              onlineDate: '2026-03-01',
              subCategories: [{name: 'Desk Organizers', nodeId: '1002', rankInSub: 100 + i}],
            })),
          };
        },
        async getDetail(id) {
          calls.details.push(id);
          return {weightKg: 0.45, fulfillmentFee: 5.1, platformFulfilled: true, sellerCountry: 'CN'};
        },
        async getSalesHistory(id) {
          calls.salesHistory.push(id);
          return {monthly: []};
        },
        async sellerProfile(id) {
          calls.sellerProfile.push(id);
          return {total: 10};
        },
      };

      const rep = await runFlow(dir, {
        adapter,
        useLocal: false,
        platformName: 'Amazon US',
        settings: {
          preset: 'selection-low-barrier',
          platform: 'amazon',
          site: 'US',
          directions: ['desk organizer'],
          usingDefaultDirections: true,
          markets: 2,
          perMarket: 6,
          source: 'sales',
          deep: 0,
          seed: 'eval-reg-01',
          historyFile: null,
          ledgerFile: null,
          product: {priceMin: 18, priceMax: 55, reviewMax: 150, fulfillmentShareMax: 0.25, weightKgMax: 1},
          market: {priceMin: 18, priceMax: 55, avgReviewMax: 300},
        },
        now: new Date('2026-12-03T00:00:00Z'),
      });
      const rev = reviewArtifact({kind: 'select', report: rep, markdown: '# 选品报告\n出 6 个可做品'});
      const outcomeOk = rep.summary.byVerdict.可做 === 6 && rev.verdict === 'pass';
      const trajectoryOk =
        calls.trend.includes('1001') &&
        !calls.kw.includes('1001') &&
        !calls.sales.some((s) => s.startsWith('1001:')) &&
        calls.salesHistory.length === 0 &&
        calls.sellerProfile.length === 0 &&
        calls.kwDetail.length === 0 &&
        calls.details.length === 6;
      const totalCalls = calls.trend.length + calls.kw.length + calls.sales.length + calls.details.length;
      return {
        outcomeOk,
        trajectoryOk,
        sideEffectErrors: 0,
        toolCalls: totalCalls,
        details: [`可做=${rep.summary.byVerdict.可做}`, `审核=${rev.verdict}`, `调用=${totalCalls}`],
      };
    },
  },

  {
    id: 'reg-02-seasonal-pulse-incident',
    name: '历史事故回放：猫形毛线碗旺季脉冲在初筛降待核、在深挖判不通过',
    category: 'incident-regression',
    critical: true,
    async run() {
      const row = toRow(
        {
          id: 'B0F8NQP59J',
          title: 'Cute Cat Shaped Wooden Yarn Bowl for Crocheting Gifts',
          price: 29.99,
          salesMonthly: 193,
          salesYearly: 620,
          reviewCount: 45,
          star: 4.7,
          onlineDate: '2025-07-02',
        },
        1,
        new Date('2026-12-03'),
      );
      const v = viabilityOf(
        {...row, weightKg: 0.48, fulfillmentFee: 5.8, fulfillmentShare: 0.193},
        {adShare: 0.2, marketAvgPrice: 25, marketAvgReviews: 200, marketNewSharePct: 15},
      );
      const demand = salesCaliber({points: YARN_BOWL_ASIN_POINTS, asOf: '2026-12-03'});
      const dossier = buildDossier({
        platform: 'amazon',
        product: {id: 'B0F8NQP59J', title: row.title, price: 29.99, currency: 'USD'},
        lines: {
          goods: {usd: 4.5, source: 'mcp'},
          duty: {usd: 1.1, source: 'official'},
          freight: {usd: 1.2, source: 'config'},
          referral: {usd: 4.5, source: 'detail'},
          fulfillment: {usd: 5.8, source: 'detail'},
          returns: {usd: 1.5, source: 'derived'},
        },
        ads: {adCostPerOrderUsd: 6.0},
        demand,
        targetMonthlyProfitUsd: 1000,
        asOf: '2026-12-03',
      });
      const rev = reviewArtifact({kind: 'dive', report: {dossier}, markdown: '# 深挖档案\n结论：不通过'});
      const outcomeOk =
        v.verdict === '待核' &&
        demand.seasonality?.level === 'pulse' &&
        dossier.gate === 'fail' &&
        rev.verdict === 'pass';
      const trajectoryOk = v.pending.some((p) => /旺季脉冲/.test(p)) && v.pending.some((p) => /异形|外观专利/.test(p));
      return {
        outcomeOk,
        trajectoryOk,
        sideEffectErrors: 0,
        toolCalls: 0,
        details: [`初筛=${v.verdict}`, `深挖=${dossier.gate}`, `季节=${demand.seasonality?.level}`],
      };
    },
  },
];
