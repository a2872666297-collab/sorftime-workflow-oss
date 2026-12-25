// compare.mjs — 跨平台对比：同一品类在各平台的需求体量 / 均价 / 利润 / 进入成本
//
// 这张表最容易骗人：把 Amazon 的 Top100 月销、TikTok 的 Top300 月销、Walmart 的 20 条搜索结果
// 放在一起比，看起来"跨平台"了，其实口径完全不同；利润列更是只有部分平台有。
// 所以本表的硬规定：
//   1. 每一行必须写"口径"（类目层级 + TopN + 数据来源 + 数据日期），不许只写平台名。
//   2. 平台没给的列写"缺"，绝不用 0、行业均值或"估算"补。
//   3. 只比实测指标（需求体量、均价、利润/件、单件广告成本）和一条派生指标（利润率 = 利润÷均价）；
//      不出现回测结论，不出现评分，并且明说"不能得出什么"。
//   4. 结论必须带数据充分性：多少格是实测、多少是派生、多少缺。
import {readFileSync} from 'node:fs';
import {fieldStatus, DEFAULT_TOPIC} from './platforms.mjs';
import {profitJudgement} from './metrics.mjs';
import {rankedMarkets} from './load.mjs';
import {MISSING, fmtInt, fmtMoney, fmtPct, mdTable, sourceLabel, sufficiencyLine} from './format.mjs';
// 跨平台可比性（2026-11-27 接）：哪几项真能比、哪几项折算就是造数
import {renderComparabilityNote} from '../../knowledge/comparability.mjs';
import {PLATFORM_MODELS, compareModels} from '../../knowledge/platform-models.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 对照题材：默认收纳整理；给了 --topic-file 就用文件里的；其余参数在它之上覆盖（不改 DEFAULT_TOPIC 常量）。
 * @param {{label?:string, amazonNode?:string, tiktokNode?:string, walmartQuery?:string, topicFile?:string}} [opts]
 */
export function resolveTopic({
  label = null,
  amazonNode = null,
  tiktokNode = null,
  walmartQuery = null,
  topicFile = null,
} = {}) {
  let topic;
  if (topicFile) {
    topic = JSON.parse(readFileSync(topicFile, 'utf8'));
  } else {
    topic = JSON.parse(JSON.stringify(DEFAULT_TOPIC));
  }
  if (label) topic.label = label;
  if (amazonNode)
    topic.selectors = {
      ...(topic.selectors ?? {}),
      amazon: {
        ...(topic.selectors?.amazon ?? {}),
        marketId: String(amazonNode),
        scope: `类目 Top100 · node ${amazonNode}`,
      },
    };
  if (tiktokNode)
    topic.selectors = {
      ...(topic.selectors ?? {}),
      tiktok: {
        ...(topic.selectors?.tiktok ?? {}),
        marketId: String(tiktokNode),
        scope: `类目 Top300 · node ${tiktokNode}`,
      },
    };
  if (walmartQuery)
    topic.selectors = {
      ...(topic.selectors ?? {}),
      walmart: {marketId: null, query: String(walmartQuery), scope: `搜索结果前 20 条 · “${walmartQuery}”`},
    };
  return topic;
}

/** 一个平台在对照表里的一行：选中的类目 → 五个格子 + 数据状态 */
function platformRow(day, topic) {
  const platform = day.platform;
  const selector = topic.selectors?.[platform] ?? null;
  const spec = day.spec;
  const roleNote =
    spec.role === 'supply'
      ? '不适用（供应链平台，只给采购成本）'
      : spec.role === 'social'
        ? '不适用（社媒，只做需求验证）'
        : null;
  const hit = selector?.marketId ? rankedMarkets(day).find((x) => x.metrics.id === String(selector.marketId)) : null;
  const metrics = hit?.metrics ?? null;
  const sampleCount = selector?.query
    ? day.products.filter((p) => p?.provenance?.args?.name === selector.query).length
    : day.products.length;
  const money = (v) => fmtMoney(v, {currency: metrics?.currency ?? spec.currency});

  const cells = {
    demand: metrics?.hasValue.demand ? `${fmtInt(metrics.demand.monthlySalesVolume)} 件/月` : MISSING,
    avgPrice: metrics ? money(metrics.demand.avgPrice) : MISSING,
    profit: metrics ? money(metrics.profit.avg) : MISSING,
    margin: metrics ? fmtPct(metrics.profit.marginPct) : MISSING,
    adCost: metrics ? money(metrics.entryCost.adCostPerOrder) : MISSING,
  };
  const measured = [cells.demand, cells.avgPrice, cells.profit, cells.adCost].filter((v) => v !== MISSING).length;
  const derived = cells.margin !== MISSING ? 1 : 0;
  const missing = 5 - measured - derived;

  let status;
  if (roleNote) status = roleNote;
  else if (!day.date && !selector) status = '未采集（本期无快照，本次也没选品类）';
  else if (!day.date) status = '未采集（本期无快照）';
  else if (!selector) status = '本次未选品类（没有指定 node/关键词）';
  else if (!metrics) {
    // 采集接了的平台：没数说的是"这个题材选的类目本期没采到"，不是平台没有类目报表
    const demandStatus = fieldStatus(platform, 'demand').status;
    const why = demandStatus === 'platform_gap' ? '平台无类目指标' : spec.live ? '本期没采到这个类目' : '没有类目报表';
    status = sampleCount ? `只有 ${sampleCount} 条商品样本，${why}` : `缺：${why}`;
  } else if (!metrics.hasValue.profit) {
    // 哪一格真有数就说哪一格（2026-12-08 修：以前写死"需求/均价有数"，Shopee 的走势只给月销、不给均价，也说成了有）
    const has = [metrics.hasValue.demand ? '需求' : null, cells.avgPrice !== MISSING ? '均价' : null].filter(Boolean);
    status = `${has.length ? `${has.join('/')}有数` : '需求/均价都缺'}；利润列缺（${fieldStatus(platform, 'profit').status === 'platform_gap' ? '平台无此字段' : '未采集'}）`;
  } else if (!metrics.hasValue.entryCost) {
    status = '需求/利润有数；进入成本缺（没有 CPC/预算数据）';
  } else {
    status = '需求/利润/进入成本都有数';
  }

  return {
    platform,
    label: day.label,
    role: spec.role,
    selected: Boolean(selector && selector.marketId),
    date: hit ? day.kinds.markets.date : day.date,
    scope: selector?.scope ?? (roleNote ? '不适用' : !day.date ? '未采集' : '本次未选'),
    marketId: selector?.marketId ?? null,
    sampleCount,
    cells,
    status,
    metrics,
    market: hit?.market ?? null,
    sufficiency: {measured, derived, missing},
  };
}

function buildConclusion(rows) {
  const withProfit = rows.filter((r) => r.metrics?.hasValue.profit);
  const withDemand = rows.filter((r) => r.metrics?.hasValue.demand);
  const demandScopeNote = (() => {
    const scopes = withDemand.map((r) => `${r.label}=${r.scope ?? '口径未标'}`);
    return scopes.length >= 2 ? `需求体量口径不同（${scopes.join('；')}），只能看量级，不能当同一把尺子` : null;
  })();

  if (!withProfit.length) {
    return `本期没有任何平台拿到平台原生利润锚点，跨平台利润对比无法成立；能看的只有需求体量${demandScopeNote ? `，且${demandScopeNote}` : ''}。`;
  }
  if (withProfit.length === 1) {
    const only = withProfit[0];
    const m = only.metrics;
    const money = (v) => fmtMoney(v, {currency: m.currency});
    const parts = [
      `只有 ${only.label} 能给平台原生利润（${m.displayName ?? m.id}：利润率 ${fmtPct(m.profit.marginPct)}，利润 ${money(m.profit.avg)}/件）`,
      '其余平台利润列为缺，**跨平台利润率对比不成立**',
    ];
    if (demandScopeNote) parts.push(demandScopeNote);
    const judgement = profitJudgement(m);
    const detail = (judgement.detail ?? '').replace(/。+$/, '');
    parts.push(`广告费对比：${judgement.head}${detail ? ` —— ${detail}` : ''}`);
    return `${parts.join('；')}。`;
  }
  const sorted = [...withProfit].sort((a, b) => b.metrics.profit.marginPct - a.metrics.profit.marginPct);
  const best = sorted[0];
  const worst = sorted.at(-1);
  const parts = [
    `${withProfit.length} 个平台能算利润率：最高 ${best.label}「${best.metrics.displayName ?? best.metrics.id}」${fmtPct(best.metrics.profit.marginPct)}，最低 ${worst.label} ${fmtPct(worst.metrics.profit.marginPct)}`,
    '各平台利润锚点都是平台原生口径（非我们的成本模型），跨平台排名只作方向参考',
  ];
  if (demandScopeNote) parts.push(demandScopeNote);
  return `${parts.join('；')}。`;
}

/**
 * 跨平台对比（纯函数）。入参是 loadPlatforms 的结果。
 * @returns {{topic:object, conclusion:string, sufficiency:object, rows:object[], markdown:string}}
 */
export function buildCrossPlatform(all, {topic = null} = {}) {
  const t = topic ?? resolveTopic({});
  const rows = all.map((day) => platformRow(day, t));

  const valueRows = rows.filter((r) => !['supply', 'social'].includes(r.role) && r.selected);
  const measured = valueRows.reduce((s, r) => s + r.sufficiency.measured, 0);
  const derived = valueRows.reduce((s, r) => s + r.sufficiency.derived, 0);
  const missing = valueRows.reduce((s, r) => s + r.sufficiency.missing, 0);
  const conclusion = buildConclusion(rows);

  const lines = [];
  const push = (s = '') => lines.push(s);
  push(`## 跨平台对比 · ${t.label}`);
  push();
  push(`> ${conclusion}`);
  push();
  const na = (r, v) => (r.role === 'supply' || r.role === 'social' ? '—' : v);
  push(
    mdTable(
      ['平台', '口径', '数据日期', '需求体量', '均价', '利润/件', '利润率', '单件广告成本', '数据状态'],
      rows.map((r) => [
        r.label,
        r.scope,
        r.date ?? (r.role === 'supply' || r.role === 'social' ? '—' : MISSING),
        na(r, r.cells.demand),
        na(r, r.cells.avgPrice),
        na(r, r.cells.profit),
        na(r, r.cells.margin),
        na(r, r.cells.adCost),
        r.status,
      ]),
    ),
  );
  push();
  push('**数据充分性**');
  push();
  push(
    `- ${sufficiencyLine({measured, derived, missing})}——只统计真正参与对比的平台（${valueRows.map((r) => r.label).join('、') || '无'}）。`,
  );
  // 逐列统计"有多少平台真的拿到了数"，比一句"部分列缺"有用得多
  const colCount = {
    demand: valueRows.filter((r) => r.cells.demand !== MISSING).length,
    avgPrice: valueRows.filter((r) => r.cells.avgPrice !== MISSING).length,
    profit: valueRows.filter((r) => r.cells.profit !== MISSING).length,
    margin: valueRows.filter((r) => r.cells.margin !== MISSING).length,
    adCost: valueRows.filter((r) => r.cells.adCost !== MISSING).length,
  };
  push(
    `- 各列拿到数的平台数（分母 ${valueRows.length}）：需求体量 ${colCount.demand}、均价 ${colCount.avgPrice}、利润/件 ${colCount.profit}、利润率 ${colCount.margin}、单件广告成本 ${colCount.adCost}。实测类 = 平台字段；派生类 = 利润率（利润÷均价）与 ACOS。`,
  );
  push(
    '- **不能得出的结论**：跨平台利润率排名、跨平台"哪个更值得做"、跨平台广告成本对比——这些要么只有 1 个平台有数据，要么口径不同。',
  );
  push();
  // 跨平台可比性（2026-11-27 接 knowledge 层）：比一句"口径不同"更有用的，
  // 是告诉人哪几项真能比、哪几项折算就是造数。
  push('**跨平台能比什么、不能比什么**');
  push();
  for (const line of renderComparabilityNote()) push(`- ${line}`);
  push();
  // 平台模式差异（2026-11-27 接 knowledge 层）：口径可比性回答"数能不能比"，
  // 这一节回答"生意本身一样不一样"——Temu 全托管你是供货商，亚马逊你是自己开店买流量。
  const models = valueRows.map((r) => r.platform).filter(Boolean);
  if (models.length >= 2) {
    const dm = compareModels(models[0], models[1]);
    if (dm.modelDiffs?.length) {
      push(
        `**这两个平台的生意不是一回事（${PLATFORM_MODELS[models[0]]?.label ?? models[0]} vs ${PLATFORM_MODELS[models[1]]?.label ?? models[1]}）**`,
      );
      push();
      for (const d of dm.modelDiffs) push(`- ${d.topic}：${d.a ?? '未建模'} ／ ${d.b ?? '未建模'}`);
      push();
      push(`- ${dm.note}`);
      push();
    }
  }
  const judge = rows.find((r) => isNum(r.metrics?.entryCost.acosAtMarketPricePct));
  if (judge) {
    const e = judge.metrics.entryCost;
    const money = (v) => fmtMoney(v, {currency: judge.metrics.currency});
    push('**同一 ACOS、两个价格基数（这是最容易被误读的地方）**');
    push();
    push(
      `- ${judge.label} 的单件广告成本 ${money(e.adCostPerOrder)}（第1页预算÷日销 ${money(e.page1Cac)}；CPC÷购买转化率 ${money(e.cpcCac)}，${
        e.crossCheckOk ? '两条口径互证一致' : '两条口径不一致，需复查'
      }）。`,
    );
    push(
      `- 按类目均价 ${money(judge.metrics.demand.avgPrice)} 折算 ACOS ${fmtPct(e.acosAtMarketPricePct)}；按关键词 SERP 均价 ${money(e.serpPrice)} 折算 ACOS ${fmtPct(e.acosAtSerpPricePct)}；盈亏平衡线 ${fmtPct(judge.metrics.profit.marginPct)}（=利润率，派生）。`,
    );
    push(
      '- 两个价格基数差 ' +
        (isNum(e.serpPrice) && isNum(judge.metrics.demand.avgPrice) && judge.metrics.demand.avgPrice > 0
          ? `${(e.serpPrice / judge.metrics.demand.avgPrice).toFixed(1)} 倍`
          : '未知') +
        '，结论会翻转——所以不能只报一个 ACOS 就下结论。',
    );
    push();
  }
  push(`- ${t.note ?? '同题材、不同平台类目层级不同，口径见上表。'}`);
  for (const r of rows) {
    if (r.market?.provenance) push(`- ${r.label} 类目：${sourceLabel(r.market.provenance)}`);
    else if (r.role === 'supply') push(`- ${r.label}：供应链平台，不参与需求侧对比（采购成本在 economics）`);
    else if (r.role === 'social') push(`- ${r.label}：社媒，只做需求验证，不参与市场体量对比`);
    else if (r.date) push(`- ${r.label}：本期有快照，但这个题材选的类目没采到（商品样本 ${r.sampleCount} 条）`);
    else push(`- ${r.label}：本期无快照`);
  }
  push();

  return {
    topic: {key: t.key ?? null, label: t.label, note: t.note ?? null, selectors: t.selectors ?? {}},
    conclusion,
    sufficiency: {measured, derived, missing, platformsCompared: valueRows.length},
    rows: rows.map((r) => ({
      platform: r.platform,
      label: r.label,
      role: r.role,
      date: r.date,
      scope: r.scope,
      name: r.metrics?.displayName ?? null,
      status: r.status,
      sampleCount: r.sampleCount,
      demand: r.cells.demand,
      avgPrice: r.cells.avgPrice,
      profitPerUnit: r.cells.profit,
      profitMarginPct: r.cells.margin,
      adCostPerOrder: r.cells.adCost,
      raw: r.metrics
        ? {
            monthlySalesVolume: r.metrics.demand.monthlySalesVolume,
            monthlySalesAmount: r.metrics.demand.monthlySalesAmount,
            avgPrice: r.metrics.demand.avgPrice,
            profitAvg: r.metrics.profit.avg,
            profitMarginPct: r.metrics.profit.marginPct,
            breakevenAcosPct: r.metrics.profit.breakevenAcosPct,
            cpc: r.metrics.entryCost.cpc,
            adCostPerOrder: r.metrics.entryCost.adCostPerOrder,
            acosAtMarketPricePct: r.metrics.entryCost.acosAtMarketPricePct,
            acosAtSerpPricePct: r.metrics.entryCost.acosAtSerpPricePct,
            serpPrice: r.metrics.entryCost.serpPrice,
          }
        : null,
      provenance: r.market?.provenance ?? null,
    })),
    markdown: lines.join('\n'),
  };
}
