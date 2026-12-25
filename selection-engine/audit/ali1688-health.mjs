import {readRawLines} from './raw-log-store.mjs';

const counts = {};
const detail = [];
// 留痕已按日 / 按 run 切成多份（2026-12-14）：统一入口按写入顺序把各来源连起来读，
// 这里不能再自己 open demo_raw.jsonl —— 否则新写进 demo_raw/ 的记录一条都读不到。
for await (const line of readRawLines({rawPath: 'demo_raw.jsonl'})) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    continue;
  }
  if (!String(o.tool ?? '').includes('1688')) continue;
  counts[o.tool] = (counts[o.tool] ?? 0) + 1;
  if (o.tool === 'ali1688_product_request') detail.push(o);
}

const shapes = {dataDoc: 0, numericKeys: 0, other: 0};
const classes = {ok: 0, stubAllZero: 0, priceZeroWithTiers: 0, stockZeroWithPrice: 0, noData: 0, other: 0};
const ids = new Set();
const samples = {};
for (const o of detail) {
  const r = o.response ?? {};
  const d = r.data;
  const id = String(o.args?.product_id ?? '');
  if (id) ids.add(id);
  if (d && typeof d === 'object') shapes.dataDoc += 1;
  else if (
    Array.isArray(r) ||
    (typeof r === 'object' && Object.keys(r).length && Object.keys(r).every((k) => /^\d+$/.test(k)))
  )
    shapes.numericKeys += 1;
  else shapes.other += 1;

  if (!d) {
    classes.noData += 1;
    samples.noData ??= {args: o.args, response: r};
    continue;
  }
  const tiers = Array.isArray(d.wholesale_price_range) ? d.wholesale_price_range.length : 0;
  const price = Number(d.price);
  const stock = Number(d.stock_count);
  const sales = Number(d.sales_of_30d);
  if (price > 0 && tiers > 0 && stock > 0) {
    classes.ok += 1;
    samples.ok ??= {args: o.args, title: d.title, price, tiers: d.wholesale_price_range, stock, sales};
  } else if (price === 0 && tiers === 0 && stock === 0 && sales === 0) {
    classes.stubAllZero += 1;
    samples.stub ??= {
      args: o.args,
      title: d.title,
      price,
      tiers: d.wholesale_price_range,
      stock,
      sales,
      store: d.store_name,
    };
  } else if (price === 0 && tiers > 0) {
    classes.priceZeroWithTiers += 1;
    samples.priceZeroWithTiers ??= {args: o.args, title: d.title, price, tiers: d.wholesale_price_range, stock, sales};
  } else if (stock === 0 && price > 0 && tiers > 0) {
    classes.stockZeroWithPrice += 1;
    samples.stockZeroWithPrice ??= {args: o.args, title: d.title, price, tiers: d.wholesale_price_range, stock, sales};
  } else {
    classes.other += 1;
  }
}

const searches = {};
for (const name of ['ali1688_similar_product', 'ali1688_product_search_from_image']) {
  searches[name] = {calls: 0, totalRows: 0, empty: 0};
}
// 第二遍：搜图 / 相似货的调用（同一条统一入口，再读一遍全部来源）
for await (const line of readRawLines({rawPath: 'demo_raw.jsonl'})) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    continue;
  }
  if (!searches[o.tool]) continue;
  const rows = Array.isArray(o.response?.data)
    ? o.response.data.length
    : Array.isArray(o.response)
      ? o.response.length
      : 0;
  searches[o.tool].calls += 1;
  searches[o.tool].totalRows += rows;
  if (!rows) searches[o.tool].empty += 1;
}

// 2026-12-18 审计修 F-014：数据完整率直接写进输出（以前只有绝对条数，报告里看不出 7.4% vs 63%）
const pctOf = (n, total) => (total ? Math.round((n / total) * 1000) / 10 : null);
const completeness = {
  detailCalls: detail.length,
  ok: classes.ok,
  okPct: pctOf(classes.ok, detail.length),
  stubAllZero: classes.stubAllZero,
  stubAllZeroPct: pctOf(classes.stubAllZero, detail.length),
  noData: classes.noData,
  noDataPct: pctOf(classes.noData, detail.length),
  note: '全零占位（stubAllZero）是接口没返回数据，不是 0 元/没货；按 unknown 处理，不能当数值报价',
};
console.log(
  JSON.stringify(
    {
      counts,
      detailCalls: detail.length,
      uniqueIds: ids.size,
      shapes,
      classes,
      completeness,
      searches,
      samples,
    },
    null,
    1,
  ),
);
