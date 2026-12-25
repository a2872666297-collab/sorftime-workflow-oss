// brief-collect.test.mjs — 日报采集：五个平台"一条响应 → 快照行"都拿真实回包夹具走一遍。
// 2026-12-08 之前这个模块（日报里唯一发请求的地方）一条测试都没有，而且只认 amazon / tiktok。
// 全程离线：请求换成夹具，不发真实请求、不花额度；快照写到临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {offlineEnv, fakeMcp, fixture} from './_offline.mjs';

const tmp = offlineEnv();
const {BudgetExceeded} = await import('../platforms/core/budget.mjs');
const {collectPlatform} = await import('../programs/brief/collect.mjs');
const {readSnapshotDay} = await import('../programs/brief/store.mjs');
const {productView, categoryView} = await import('../programs/brief/rows.mjs');
const {platformSpec, PLATFORM_ORDER} = await import('../programs/brief/platforms.mjs');
const {collectFlow} = await import('../programs/brief/flow.mjs');

const DAY = '2026-12-08';
const clean = (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);

/**
 * 用真实回包夹具顶上请求。responder(tool, args) → 夹具名（'walmart.category_report.file-organizers'）、
 * {raw: …}（现造的回包）、或抛错；没登记的工具直接报错——测试里不许出现"意外调了别的工具"。
 */
function collect(platform, {categories = [], keywords = [], site, fields, pages = 1, responder, maxCalls = 40} = {}) {
  const series = mkdtempSync(join(tmp, `series-${platform}-`));
  const calls = [];
  const call = async (tool, args) => {
    calls.push({tool, args});
    const hit = responder(tool, args);
    if (hit === undefined) throw new Error(`测试没给 ${tool} 准备回包`);
    const name = typeof hit === 'string' ? hit : null;
    return {
      response: name ? fixture(name) : hit.raw,
      args,
      sourceFile: name ? `platforms/${name.split('.')[0]}/fixtures/${name}.json` : null,
      fetchedAt: `${DAY}T00:00:00.000Z`,
    };
  };
  return {
    series,
    calls,
    run: () =>
      collectPlatform({platform, date: DAY, series, categories, keywords, site, fields, pages, maxCalls, call}),
  };
}
const rowsOf = (platform, kind, series) => readSnapshotDay(platform, kind, DAY, {series});

test('五个需求侧平台都能实采；1688 / 社媒照旧声明"不产需求侧数据"', () => {
  for (const p of ['amazon', 'tiktok', 'walmart', 'shopee', 'temu'])
    assert.equal(platformSpec(p).live, true, `${p} 应该能实采`);
  assert.equal(platformSpec('ali1688').live, false);
  assert.equal(platformSpec('social').live, false);
  assert.ok(PLATFORM_ORDER.includes('walmart') && PLATFORM_ORDER.includes('shopee') && PLATFORM_ORDER.includes('temu'));
});

test('Walmart：类目报表 → 类目行（Top100 窗口）；商品只能按词搜，不按类目 id', async () => {
  const w = collect('walmart', {
    categories: ['90000001'],
    keywords: ['storage organizer'],
    responder: (tool) =>
      ({
        walmart_category_report_by_node_id: 'walmart.category_report.file-organizers',
        walmart_product_search_from_name: 'walmart.product_search.storage-organizer',
      })[tool],
  });
  const r = await w.run();
  assert.equal(r.fields.join(','), 'markets,products');
  assert.deepEqual(r.warnings, []);
  const markets = rowsOf('walmart', 'markets', w.series);
  assert.equal(markets.length, 1);
  const cv = categoryView(markets[0]);
  assert.equal(cv.id, '90000001');
  assert.ok(cv.name, '类目名报表的 node_tree 自带');
  assert.ok(cv.monthlySalesVolume > 0 && cv.avgPrice > 0, `月销 ${cv.monthlySalesVolume} / 均价 ${cv.avgPrice}`);
  assert.ok(cv.top3ProductShare > 0 && cv.top3ProductShare < 100, '前三份额是 Top100 窗口口径');
  assert.equal(cv.currency, 'USD');
  assert.ok(
    [cv.top3BrandShare, cv.top3SellerShare, cv.shopCount, cv.avgStar].every(clean),
    '缺的就是 null，不许是 NaN / -1',
  );

  const products = rowsOf('walmart', 'products', w.series);
  assert.equal(products.length, 20);
  const views = products.map(productView);
  assert.equal(views[0].id, '5582671626');
  assert.ok(views.every((p) => p.id && p.title));
  assert.ok(views.every((p) => p.monthlySales !== null));
  assert.deepEqual(
    w.calls.find((c) => c.tool === 'walmart_product_search_from_name').args,
    {name: 'storage organizer', page: 1},
    '按词搜，不是按类目节点',
  );
  assert.deepEqual(w.calls.find((c) => c.tool === 'walmart_category_report_by_node_id').args, {node_id: '90000001'});
  assert.equal(r.rowsSeen, r.rowsAdded, '看到的行数只记一次');
});

test('Walmart：没给词就不采商品，照实说，不拿类目 id 去搜', async () => {
  const w = collect('walmart', {
    categories: ['90000001'],
    responder: (tool) => ({walmart_category_report_by_node_id: 'walmart.category_report.file-organizers'})[tool],
  });
  const r = await w.run();
  assert.equal(r.fields.join(','), 'markets');
  assert.ok(r.warnings.some((x) => /只能按词搜/.test(x)));
  assert.equal(
    w.calls.some((c) => c.tool === 'walmart_product_search_from_name'),
    false,
  );
});

test('Shopee：类目走势一个维度一次调用，行里只落最新一点；商品走平台直供的畅销榜', async () => {
  const s = collect('shopee', {
    categories: ['11011338'],
    site: 'SG',
    fields: ['markets', 'products'],
    responder: (tool) =>
      ({
        shopee_category_trend: 'shopee.category_trend.water-bottles',
        shopee_category_request: 'shopee.category_request.11011338',
      })[tool],
  });
  const r = await s.run();
  assert.deepEqual(r.warnings, []);
  const trendCalls = s.calls.filter((c) => c.tool === 'shopee_category_trend');
  assert.equal(trendCalls.length, 1, '默认只拉月销这一个维度');
  assert.deepEqual(trendCalls[0].args, {node_id: '11011338', site: 'SG', trend_index: 'MonthlySalesVolume'});
  const [row] = rowsOf('shopee', 'markets', s.series);
  const cv = categoryView(row);
  assert.equal(cv.id, '11011338');
  assert.equal(cv.currency, 'SGD', '币种跟站点走');
  assert.ok(cv.monthlySalesVolume > 0);
  assert.equal(row.trendSeries, undefined, '整条走势序列不进快照行');
  const products = rowsOf('shopee', 'products', s.series);
  assert.equal(products.length, 20);
  assert.equal(productView(products[0]).id, '47008281040');
  assert.deepEqual(s.calls.find((c) => c.tool === 'shopee_category_request').args, {
    site: 'SG',
    page: 1,
    node_id: '11011338',
  });
});

test('Shopee：畅销榜没数据或报错时落回多维筛选版；额度用尽不落回', async () => {
  const run = async (first) => {
    const s = collect('shopee', {
      categories: ['11011338'],
      site: 'SG',
      fields: ['products'],
      responder: (tool) => {
        if (tool === 'shopee_category_request') return first();
        return tool === 'shopee_product_search' ? 'shopee.product_search.water-bottles' : undefined;
      },
    });
    const r = await s.run();
    return {r, s, rows: rowsOf('shopee', 'products', s.series)};
  };
  const empty = await run(() => ({raw: {data: {sub_category: true, products: []}}}));
  assert.equal(empty.rows.length, 20, '畅销榜空 → 落回多维筛选版拿到 20 行');
  assert.deepEqual(
    empty.s.calls.map((c) => c.tool),
    ['shopee_category_request', 'shopee_product_search'],
  );

  const broken = await run(() => {
    throw new Error('返回非预期字符串');
  });
  assert.equal(broken.rows.length, 20, '畅销榜报错也落回');

  // 额度用尽：不落回，原样上抛（采到的都已落盘；这一类没采完）
  const dead = await (async () => {
    const s = collect('shopee', {
      categories: ['11011338'],
      site: 'SG',
      fields: ['products'],
      responder: (tool) => {
        if (tool === 'shopee_category_request') throw new BudgetExceeded('本次运行已达调用上限');
        return undefined;
      },
    });
    await assert.rejects(s.run(), /调用上限/);
    return s;
  })();
  assert.equal(dead.calls.length, 1, '额度用尽不再花第二次');
  assert.equal(rowsOf('shopee', 'products', dead.series).length, 0);
});

test('Temu：类目检索行 → 类目行（只有 top10 口径）；商品走类目畅销榜', async () => {
  const t = collect('temu', {
    categories: ['1723'],
    responder: (tool) =>
      ({
        temu_category_search: 'temu.category_search.kitchen-storage',
        temu_category_request: 'temu.category_request.1723',
      })[tool],
  });
  const r = await t.run();
  assert.equal(r.fields.join(','), 'markets,products');
  const cv = categoryView(rowsOf('temu', 'markets', t.series)[0]);
  assert.equal(cv.id, '1723');
  assert.ok(cv.monthlySalesVolume > 0);
  assert.ok(cv.top10ProductShare !== null && cv.top10ProductShare > 0);
  assert.equal(cv.top3ProductShare, null, 'Temu 只给 top10，不许冒充 top3');
  assert.equal(rowsOf('temu', 'products', t.series).length, 20);
  assert.deepEqual(t.calls.find((c) => c.tool === 'temu_category_search').args, {site: 'US', node_id: '1723'});
  assert.deepEqual(t.calls.find((c) => c.tool === 'temu_category_request').args, {
    node_id: '1723',
    site: 'US',
    page: 1,
  });
});

test('亚马逊老路照旧：三类都采，关键词行带类目关联，站点传给商品行', async () => {
  const a = collect('amazon', {
    categories: ['3744031'],
    keywords: ['storage organizer'],
    site: 'US',
    responder: (tool) =>
      ({
        category_report: 'amazon.category_report.3744031',
        product_search: 'amazon.product_search.storage-organizer',
        keyword_detail: 'amazon.keyword_detail.storage-organizer',
      })[tool],
  });
  const r = await a.run();
  assert.equal(r.fields.join(','), 'keywords,markets,products');
  const kw = rowsOf('amazon', 'keywords', a.series)[0];
  assert.ok(kw.relatedMarketNames && Object.keys(kw.relatedMarketNames).length > 0);
  const markets = rowsOf('amazon', 'markets', a.series);
  assert.ok(markets.length === 1 && categoryView(markets[0]).monthlySalesVolume > 0);
  const products = rowsOf('amazon', 'products', a.series);
  assert.equal(products.length, 20);
  assert.ok(
    products.every((p) => p.provenance?.args?.amz_site === 'US' || p.locale === 'US'),
    '调用参数原样留在留痕里',
  );
  // 看到的行数 = 三类落盘行数之和（以前商品行被记了两遍）
  assert.equal(r.rowsSeen, markets.length + products.length + 1, `看到 ${r.rowsSeen} 行`);
});

test('额度采到一半用完：采到的已落盘，没采完的那一类记进 partial', async () => {
  const w = collect('walmart', {
    categories: ['90000001'],
    keywords: ['storage organizer'],
    responder: (tool) => {
      if (tool === 'walmart_product_search_from_name') throw new BudgetExceeded('本次运行已达调用上限');
      return {walmart_category_report_by_node_id: 'walmart.category_report.file-organizers'}[tool];
    },
  });
  await assert.rejects(w.run(), /调用上限/);
  assert.equal(rowsOf('walmart', 'markets', w.series).length, 1, '类目那一类已经落盘');
});

test('没接采集映射的平台（1688 / 社媒）：一条请求都不发就报错', async () => {
  let calls = 0;
  await assert.rejects(
    collectPlatform({
      platform: 'mercado',
      date: DAY,
      series: mkdtempSync(join(tmp, 'series-mercado-')),
      categories: ['1'],
      call: async () => (calls += 1),
    }),
    /采集映射未接入/,
  );
  assert.equal(calls, 0);
});

test('从入口一路走到发请求：Shopee 不给 --site 就用平台默认站点 SG（和选品 / 深挖一致），参数原样到接口', async () => {
  const seen = [];
  fakeMcp((tool, args) => {
    seen.push({tool, args});
    if (tool === 'shopee_category_trend') return fixture('shopee.category_trend.water-bottles');
  });
  const series = mkdtempSync(join(tmp, 'series-flow-'));
  const logs = [];
  const r = await collectFlow(
    {platform: 'shopee', categories: '11011338', fields: 'markets', series, max: '5'},
    {day: DAY, log: (m) => logs.push(m)},
  );
  assert.deepEqual(seen, [
    {tool: 'shopee_category_trend', args: {node_id: '11011338', site: 'SG', trend_index: 'MonthlySalesVolume'}},
  ]);
  assert.equal(r.rowsAdded, 1);
  assert.equal(categoryView(rowsOf('shopee', 'markets', series)[0]).currency, 'SGD');
  assert.ok(logs.some((l) => /shopee 快照/.test(l)));
  // 显式给了站点就用给的
  const seen2 = [];
  fakeMcp((tool, args) => {
    seen2.push({tool, args});
    if (tool === 'shopee_category_trend') return fixture('shopee.category_trend.water-bottles');
  });
  await collectFlow(
    {platform: 'shopee', categories: '11011338', fields: 'markets', series, max: '5', site: 'PH'},
    {day: DAY, log: () => {}},
  );
  assert.equal(seen2[0].args.site, 'PH');
});
