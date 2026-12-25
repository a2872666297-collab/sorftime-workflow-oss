// profit.mjs — 利润看板：只收"平台原生利润锚点"的品类，按利润率（或单件利润）排序
//
// 只收平台给的利润锚点（例如 Amazon category_report.category_products_price 里的平均单 listing 利润）。
// 数据不足的品类/平台一律进"待补区"，不混进主榜，也不拿 economics 的模型估算值冒充实测——
// 模型值可以算，但它属于"利润建模"阶段，标签不同，不能跟平台实测排在同一个榜里。
//
// 这是"排序"，不是"评分"：入榜条件只有一个（平台给了利润锚点），榜上名次只表示利润率高低，
// 不表示"值不值得做"——那要看选品 / 深挖程序。
import {fieldStatus} from './platforms.mjs';
import {profitJudgement} from './metrics.mjs';
import {rankedMarkets} from './load.mjs';
import {MISSING, fmtInt, fmtMoney, fmtPct, mdTable, sourceLabel} from './format.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 所有平台里有利润锚点的品类进 main，其余进 pending（待补） */
function candidateRows(all, {sort = 'margin'} = {}) {
  const main = [];
  const pending = [];
  for (const day of all) {
    const spec = day.spec;
    if (spec.role === 'supply' || spec.role === 'social') continue;
    const platform = day.platform;
    const label = day.label;
    const profitStatus = fieldStatus(platform, 'profit');
    if (!day.date) {
      pending.push({
        platform,
        label,
        name: '（整平台）',
        demandOk: false,
        reason: '本期无快照',
        missing: '需求/利润/进入成本',
        action: spec.live
          ? `brief --collect --platform=${platform} 采这个平台`
          : `先接入 ${platform} 的采集映射（brief/collect.mjs），再采类目数据`,
      });
      continue;
    }
    if (!day.markets.length) {
      pending.push({
        platform,
        label,
        name: '（无类目记录）',
        demandOk: false,
        reason: `只有 ${day.products.length} 条商品样本，没采类目报表`,
        missing: '需求/利润/进入成本',
        // 采集映射没接的平台，直接让人"去采类目报表"是做不到的，要先接映射
        action: !spec.live
          ? `先接入 ${platform} 的采集映射（brief/collect.mjs），再采类目数据`
          : spec.collect?.markets?.tool
            ? `brief --collect --platform=${platform} --fields=markets（${spec.collect.markets.tool}）`
            : `接入 ${platform} 的类目采集映射`,
      });
      continue;
    }
    for (const {market, metrics} of rankedMarkets(day)) {
      if (metrics.hasValue.profit) {
        main.push({
          platform,
          label,
          date: day.kinds.markets.date,
          metrics,
          judgement: profitJudgement(metrics),
          market,
        });
      } else {
        pending.push({
          platform,
          label,
          name: metrics.displayName ?? metrics.id,
          demandOk: metrics.hasValue.demand,
          reason: profitStatus.status === 'platform_gap' ? '平台无利润字段' : '未采到利润字段',
          missing: ['profit', 'entryCost', 'quality']
            .filter((f) => !metrics.hasValue[f])
            .map((f) => ({profit: '利润', entryCost: '进入成本', quality: '质量'})[f])
            .join('/'),
          action:
            profitStatus.status === 'platform_gap'
              ? '用 economics 单件模型反推（需 1688 采购价 + 平台费率）；模型值不进本榜'
              : '采该类目报表（含利润字段的平台）或用 economics 反推',
        });
      }
    }
  }
  const key =
    sort === 'profit' ? (r) => r.metrics.profit.avg ?? -Infinity : (r) => r.metrics.profit.marginPct ?? -Infinity;
  main.sort((a, b) => key(b) - key(a));
  return {main, pending};
}

/** 待补项按"平台 + 原因 + 缺什么 + 动作"归组，免得 90 个 TikTok 类目占 90 行 */
function aggregatePending(pending) {
  const groups = new Map();
  for (const p of pending) {
    const key = [p.platform, p.reason, p.missing, p.action].join('|');
    if (!groups.has(key))
      groups.set(key, {
        platform: p.platform,
        label: p.label,
        reason: p.reason,
        missing: p.missing,
        action: p.action,
        demandOk: false,
        names: [],
        standalone: false,
      });
    const g = groups.get(key);
    g.demandOk = g.demandOk || Boolean(p.demandOk);
    if (p.name === '（整平台）' || p.name === '（无类目记录）') g.standalone = true;
    else if (g.names.length < 6) g.names.push(p.name);
    g.count = (g.count ?? 0) + 1;
  }
  return [...groups.values()].map((g) => ({
    ...g,
    name: g.standalone
      ? '（整平台）'
      : g.count > 1
        ? `${g.count} 个类目（示例：${g.names.join('、')}${g.count > g.names.length ? '…' : ''}）`
        : (g.names[0] ?? '（未知类目）'),
    count: g.standalone ? 1 : g.count,
  }));
}

function buildConclusion(main, pendingGroups, pendingDetailCount = 0) {
  if (!main.length) {
    return `主榜为空：本期没有任何平台拿到平台原生利润锚点，**不排名、不拿估算值充数**。待补 ${pendingDetailCount} 项（见下表）。`;
  }
  const top = main[0];
  const pendingLabels = [...new Set(pendingGroups.map((p) => p.label))];
  const money = (v) => fmtMoney(v, {currency: top.metrics.currency});
  return (
    `主榜 ${main.length} 个品类（仅平台原生利润锚点）。第一名 ${top.label}「${top.metrics.displayName ?? top.metrics.id}」` +
    `利润率 ${fmtPct(top.metrics.profit.marginPct)}（利润 ${money(top.metrics.profit.avg)}/件）；` +
    (pendingDetailCount
      ? `另有 ${pendingDetailCount} 个品类/平台项因数据不足进待补区（${pendingLabels.join('、')}），不参与排名。`
      : '本期没有待补项。')
  );
}

/**
 * 利润看板（纯函数）。入参是 loadPlatforms 的结果。
 * @param {object[]} all
 * @param {{sort?:'margin'|'profit', limit?:number}} [opts]
 * @returns {{sort:string, conclusion:string, main:object[], pending:object[], pendingDetailCount:number, sufficiency:object, markdown:string}}
 */
export function buildProfitBoard(all, {sort = 'margin', limit = 10} = {}) {
  if (!['margin', 'profit'].includes(sort)) throw new Error(`sort 只能是 margin 或 profit，收到 ${sort}`);
  const {main, pending} = candidateRows(all, {sort});
  const pendingGroups = aggregatePending(pending);
  const conclusion = buildConclusion(main, pendingGroups, pending.length);
  const shown = main.slice(0, limit);
  const money = (r) => (v) => fmtMoney(v, {currency: r.metrics.currency});

  const lines = [];
  const push = (s = '') => lines.push(s);
  push('## 利润看板');
  push();
  push(`> ${conclusion}`);
  push();
  push(
    `排序：${sort === 'profit' ? '单件利润' : '利润率（利润÷类目均价）'}降序。` +
      '进入主榜的唯一条件 = 平台给了利润锚点；平台没给的，进待补区，不参与排名。名次只表示利润率高低，不是"值不值得做"的结论。',
  );
  push();

  push(`### 主榜（${main.length} 个${main.length > limit ? `，只列前 ${limit} 个` : ''}）`);
  push();
  if (shown.length) {
    push(
      mdTable(
        ['#', '品类（平台）', '数据日期', '均价', '利润/件', '利润率', '单件广告成本', '广告费对比', '来源'],
        shown.map((r, i) => [
          i + 1,
          `${r.metrics.displayName ?? r.metrics.id}（${r.label}）`,
          r.date ?? MISSING,
          money(r)(r.metrics.demand.avgPrice),
          money(r)(r.metrics.profit.avg),
          fmtPct(r.metrics.profit.marginPct),
          money(r)(r.metrics.entryCost.adCostPerOrder),
          r.judgement.head,
          r.market?.provenance ? sourceLabel(r.market.provenance, {withFile: false}) : '来源未记录',
        ]),
      ),
    );
    push();
    push(
      '- 盈亏平衡 ACOS 与利润率同式（都是 利润÷均价），所以本榜按利润率排序 = 按盈亏平衡 ACOS 排序；"广告费对比"直接拿两者比较。',
    );
    push();
    push('**广告费对比的依据**（拿利润率和 ACOS 比大小）');
    push();
    for (const r of shown) {
      const e = r.metrics.entryCost;
      const bits = [`${r.label}「${r.metrics.displayName ?? r.metrics.id}」：${r.judgement.detail}`];
      if (isNum(e.page1Cac) && isNum(e.cpcCac)) {
        bits.push(
          `单件广告成本两条口径：第1页预算÷日销 ${money(r)(e.page1Cac)}、CPC÷购买转化率 ${money(r)(e.cpcCac)}（${
            e.crossCheckOk ? '互证一致' : '不一致，需复查输入口径'
          }）；关键词 ${e.keyword ?? '?'} 搜索量 ${fmtInt(e.searchVolume)}/月。`,
        );
      }
      if (!isNum(r.metrics.demand.avgPrice)) bits.push('均价缺失，利润率口径无法复核。');
      push(`- ${bits.join('')}`);
    }
    push(
      '- 广告成本来自关键词接口的**关联关键词**（该关键词 SERP 实测包含这些类目的商品），不是某个类目的专属投放数据；换个关键词，ACOS 会变。',
    );
    push();
  } else {
    push('（没有品类同时具备"平台原生利润 + 均价"，所以主榜为空。这不是市场没机会，是数据不足以下排名。）');
    push();
  }

  push(`### 待补区（${pending.length} 项，不参与排名）`);
  push();
  if (pendingGroups.length) {
    push(
      mdTable(
        ['平台', '品类', '有需求数据?', '缺什么', '补齐动作'],
        pendingGroups.map((p) => [p.label, p.name, p.demandOk ? '有' : '缺', `${p.missing}（${p.reason}）`, p.action]),
      ),
    );
  } else {
    push('（没有待补项。）');
  }
  push();

  return {
    sort,
    conclusion,
    main: shown.map((r, i) => ({
      rank: i + 1,
      platform: r.platform,
      label: r.label,
      date: r.date,
      marketId: r.metrics.id,
      name: r.metrics.displayName ?? null,
      currency: r.metrics.currency ?? null,
      priceAvg: r.metrics.demand.avgPrice,
      profitAvg: r.metrics.profit.avg,
      profitMin: r.metrics.profit.min,
      profitMax: r.metrics.profit.max,
      profitMarginPct: r.metrics.profit.marginPct,
      breakevenAcosPct: r.metrics.profit.breakevenAcosPct,
      entryCost: r.metrics.entryCost,
      judgement: r.judgement,
      provenance: r.market?.provenance ?? null,
    })),
    pending: pendingGroups,
    pendingDetailCount: pending.length,
    sufficiency: {
      mainCount: main.length,
      pendingCount: pending.length,
      platformsWithProfit: [...new Set(main.map((r) => r.platform))],
      platformsPending: [...new Set(pending.map((p) => p.platform))],
    },
    markdown: lines.join('\n'),
  };
}
