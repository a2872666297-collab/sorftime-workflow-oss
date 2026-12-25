// dive-claim-evidence 测试共用的离线夹具（从 dive-claim-evidence.test.mjs 抽出）。
import {offlineEnv, fakeMcp} from './_offline.mjs';

const tmp = offlineEnv();
const mcpCalls = fakeMcp((tool) => {
  if (tool === 'product_variations') {
    return {
      data: [
        {
          asin: 'B0TEST0001',
          property: 'Color:Black-4 PCS',
          sales_volume: -1,
          sales_amount_date: '-1',
          item_index: 1,
          item_total: 2,
        },
        {
          asin: 'B0OTHER001',
          property: 'Color:White-2 PCS',
          sales_volume: 500,
          sales_amount_date: '48小时内',
          item_index: 2,
          item_total: 2,
        },
      ],
    };
  }
  if (tool === 'product_reviews') {
    return {
      data: [
        {
          review_date: '20261201',
          star_rating: 5,
          title: 'Great pack',
          content: 'I got the set of 4 and they fit the headrest.',
          variant_attribute: 'Color=Black-4 PCS',
        },
        {
          review_date: '20261202',
          star_rating: 4,
          title: 'Pretty good',
          content: 'Came as a set of 2 for my other car.',
          variant_attribute: 'Color=White-2 PCS',
        },
        {
          review_date: '20261203',
          star_rating: 1,
          title: 'Not leather',
          content: 'The title says leather but this is faux leather.',
          variant_attribute: 'Color=Black-4 PCS',
        },
      ],
    };
  }
  return undefined;
});

const {startRun} = await import('../platforms/core/budget.mjs');
const {fromProductVariations, fromProductReviews} = await import('../platforms/amazon/product.mjs');
const {runDeepDive} = await import('../programs/dive/flow.mjs');
const {renderDossierMarkdown} = await import('../economics/cost-stack.mjs');
const {
  analyzeListingClaims,
  packCountsFromText,
  skuSalesAttributionGuard,
  verifiedChildSalesTrend,
  hasVariantProperty,
} = await import('../economics/claim-evidence.mjs');

export {
  analyzeListingClaims,
  fromProductReviews,
  fromProductVariations,
  hasVariantProperty,
  mcpCalls,
  packCountsFromText,
  renderDossierMarkdown,
  runDeepDive,
  skuSalesAttributionGuard,
  startRun,
  tmp,
  verifiedChildSalesTrend,
};
