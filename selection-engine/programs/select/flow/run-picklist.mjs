// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：buildPicklist
import {compareForPick, EARLY_GUARDRAILS, interleaveByMarket, pickBlockKey, preDiveChecksOf} from '../rules.mjs';
import {targetCostOf} from '../../../economics/target-cost.mjs';
import * as LIFECYCLE_RULES from '../../../knowledge/lifecycle-rules.mjs';
import {briefProduct} from '../report.mjs';
import {opsFields} from './capital.mjs';
import {screenCandidatesPatents} from './screen-patents.mjs';

export async function buildPicklist(ctx) {
  const {adapter, allMarkets, day, latestLedger, limitations, log, opsById, resumedPickRows, settings} = ctx;
  let {patentScreen} = ctx;

  // 本轮"可做/待核"清单（跨市场合一张）——这是交付物本体，报告第一节就是它
  const nameCount = new Map();
  for (const m of allMarkets) nameCount.set(m.rec.name, (nameCount.get(m.rec.name) ?? 0) + 1);
  const calcTargetCost = (x, m) =>
    targetCostOf({
      price: x.row?.price ?? x.price ?? null,
      priceUsd: x.row?.priceUsd ?? x.priceUsd ?? null,
      currency: adapter.currency ?? 'USD',
      platform: adapter.platform,
      site: adapter.site,
      category: m.rec?.name ?? x.row?.category ?? '',
      fulfillmentFee: x.row?.fulfillmentFee ?? x.fulfillmentFee ?? null,
      returnRate: settings.returnRate ?? m.recFull?.quality?.returnRate ?? m.market?.returnRate ?? null,
    });
  const calcFallbackTargetCost = (x, m) => {
    const pp = x.pricePremium;
    if (!pp?.refPrice || pp.ratio < EARLY_GUARDRAILS.fallbackCheckRatio) return null;
    return targetCostOf({
      price: pp.refPrice,
      priceUsd: null,
      currency: adapter.currency ?? 'USD',
      platform: adapter.platform,
      site: adapter.site,
      category: m.rec?.name ?? x.row?.category ?? '',
      fulfillmentFee: x.row?.fulfillmentFee ?? x.fulfillmentFee ?? null,
      returnRate: settings.returnRate ?? m.recFull?.quality?.returnRate ?? m.market?.returnRate ?? null,
    });
  };
  const picklist = [];
  for (const m of allMarkets) {
    const marketLabel = nameCount.get(m.rec.name) > 1 ? `${m.rec.name}（node ${m.rec.id}）` : m.rec.name;
    for (const x of m.picks ?? []) {
      const row = {
        ...briefProduct(x),
        // 准入结论（2026-12-02）：没开深挖时准入挂在 pick 行上，不透传就白问了
        admission: x.admission ?? null,
        market: marketLabel,
        reportName: m.market?.name ?? null,
        nodeId: String(m.market?.nodeId ?? m.rec.id ?? ''),
        marketStatus: m.market?.status ?? null,
        mainKeyword: m.verify?.main ?? null,
        cpc: m.verify?.keywordRec?.keywords?.cpc ?? m.adGate?.cpc ?? null,
        targetCost: calcTargetCost(x, m),
        pricePremium: x.pricePremium ?? null,
        fallbackTargetCost: calcFallbackTargetCost(x, m),
        preDiveChecks: preDiveChecksOf(x.row, {
          siteCountry: adapter.site ?? null,
          premiumRatio: x.pricePremium?.ratio ?? null,
          marketSeasonality: m.market?.categoryTrend?.seasonality ?? null,
        }),
      };
      // 运营循环字段（2026-11-30）：深挖过的品直接用深挖行算好的那套（信号更全：有算账 / 专利 / 停止条件）；
      // 没深挖的用清单行自己的数算——两个入口写同一组字段名，报告只认 row.stage / layer / action / exitRules / capital / validUntil。
      const id = String(row.id ?? '').toUpperCase();
      Object.assign(
        row,
        opsById.get(id) ??
          opsFields(row, latestLedger.get(id) ?? null, {
            rules: LIFECYCLE_RULES,
            today: day,
            settings,
            currency: adapter.currency,
          }),
      );
      // seenBefore 老字段：没被选过就显式写 null（下游按真假判"新/旧"，null 与缺省等价，但契约里要求有这一项）
      if (row.seenBefore === undefined) row.seenBefore = null;
      picklist.push(row);
    }
  }
  // 续跑：把上一轮的可做品并回来（撞上限那轮不是白跑）
  if (settings.resume && resumedPickRows.length) {
    const have = new Set(picklist.map((r) => String(r.id)));
    let added = 0;
    for (const r of resumedPickRows) {
      if (!r?.id || have.has(String(r.id))) continue;
      picklist.push({...r, resumed: true});
      have.add(String(r.id));
      added += 1;
    }
    if (added) log?.(`续跑：并入上一轮 ${added} 条可做品（标注 resumed）`);
  }
  // 展示顺序（2026-12-02 用户指出：并列的清单让积分少的人选择困难）：按"谁现在就能下结论"排（compareForPick），
  // 只在同档（同判定、同样多待核项、同样齐的数据）内跨细分类目轮询打散，避免一屏全挤在同一类目；档与档之间不穿插。
  picklist.sort(compareForPick);
  const dispersed = interleaveByMarket(picklist, {blockKey: pickBlockKey});
  picklist.length = 0;
  picklist.push(...dispersed);
  // 2026-12-03 补：普通初筛（deep=0）没有 candidates 时，把免费 0 积分关键词专利初筛接到 picklist 上
  if (settings.patentScreen === true && !patentScreen) {
    patentScreen = await screenCandidatesPatents(picklist, {settings, log});
    if (patentScreen.attempted > 0) {
      limitations.push(
        '专利初筛只查美国外观设计的关键词命中：命中不证明侵权，0 命中不证明安全；外观图搜只对入围品做（一次 450 额度）。',
      );
      if (String(adapter.site ?? '').toUpperCase() !== 'US') {
        limitations.push(`本轮站点是 ${adapter.site ?? '未知'}：免费专利初筛只覆盖美国外观设计，其他国家的专利没查。`);
      }
    } else {
      limitations.push('专利初筛：本轮没有可查的候选（候选没有主词），没查不等于没问题。');
    }
  }
  return {patentScreen, calcTargetCost, nameCount, picklist};
}
