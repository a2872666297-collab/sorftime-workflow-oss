// run-entry-category.mjs — 蓝海入口：每个过闸类目的候选准备（品级初排/免费硬筛/本地排序/常识闸/探索抽样）
// （2026-12-18 从 blueocean.mjs 拆出；逐字搬移，行为不变）
import {buildLowRankFrame, sampleLowRanked} from './exploration.mjs';
import {ageRankLimit} from './entry-policy.mjs';

export async function prepareEntryCategory(ctx, es, m, items) {
  const {SITE, POLICY, P_REVIEW_MAX, P_SALES_MIN} = ctx;
  const {P_SALES_MAX, P_PRICE_MIN, P_PRICE_MAX, P_AGE_MAX_MONTHS} = ctx;
  const {P_RATING_MIN, P_WEIGHT_MAX, PER_MARKET_DEEP, NO_SELLER_SENSE} = ctx;
  const {SEED_TAG, log, sellerTabooReasons, tabooHits} = ctx;
  const {saleDataIssue, productRowSignals, variationLimitReason, certificationFor} = ctx;
  const {ageMonthsOf, marginUnder, marginBand, marginOver} = ctx;
  const {rankOf, rankCandidatesLocally, sellerSenseGate, sellerSenseSummary} = ctx;
  const {SELLER_SENSE_LEDGER} = ctx;

  // 品级初排（2026-12-10 用户定调）：一个类目 20 条里只有几条会去查详情 / 反查词 / 单品走势（贵）。
  // 以前按接口返回的顺序查，等于抓阄；现在先拿手里已有的便宜字段算"离线的余量"，短板宽的先查。
  const cheapMargins = (p) => [
    {name: '评论', value: marginUnder(p.rating_count, P_REVIEW_MAX)},
    {name: '月销带', value: marginBand(p.monthly_sales_volume, P_SALES_MIN, P_SALES_MAX)},
    {name: '售价带', value: marginBand(p.price, P_PRICE_MIN, P_PRICE_MAX)},
    {name: '上架', value: marginUnder(ageMonthsOf(p.online_date), ageRankLimit(P_AGE_MAX_MONTHS))},
    {name: '评分', value: marginOver(p.ratings, P_RATING_MIN)},
  ];
  for (const p of items) p.__rank = rankOf(cheapMargins(p));
  items.sort((a, b) => (b.__rank.weak ?? -9) - (a.__rank.weak ?? -9) || (b.__rank.sum ?? -9) - (a.__rank.sum ?? -9));
  const dropped = {
    big: 0,
    brand: 0,
    old: 0,
    other: 0,
    seasonal: 0,
    cost: 0,
    festival: 0,
    ad: 0,
    taboo: 0,
    senseFlagged: 0,
    welded: 0,
    patentLegal: 0,
    dataQuality: 0,
    econPrecheck: 0,
  };
  // 先做 0 积分的标题硬筛，再叫本地模型；别让模型排/判那些标题就已经确定不能做的品。
  const filtered = items.filter((p) => {
    const taboo = sellerTabooReasons(p.title);
    if (taboo.length) {
      dropped.taboo += 1;
      es.recordDrop(p, m, '禁忌', taboo);
      return false;
    }
    const hitTaboos = tabooHits(ctx.PROFILE, p.title);
    if (hitTaboos.length) {
      dropped.profileTaboo = (dropped.profileTaboo ?? 0) + 1;
      es.recordDrop(p, m, '画像禁忌', hitTaboos);
      return false;
    }
    // 缺有效售价/Buybox 是数据不成立，不是"价格偏低"的偏好线，必须在任何付费调查前拦住。
    const priceIssue = saleDataIssue({price: p.price, buyboxSeller: p.buybox_seller});
    if (priceIssue) {
      dropped.dataQuality += 1;
      es.recordDrop(p, m, '有效报价', [priceIssue]);
      return false;
    }
    const rowSig = productRowSignals(p, {categoryAvgPrice: m.avgPrice});
    const variationReason = variationLimitReason({
      limit: POLICY.maxVariationCount,
      variationCount: rowSig.variationCount,
    });
    // 2026-12-19：画像入口策略把变体这道门设成软门槛时，不在这里淘汰，只留到 pick 里打标签
    if (
      (ctx.POLICY?.entryGateModes?.maxVariationCount ?? 'hard') !== 'soft' &&
      variationReason &&
      es.hasFiniteNumber(rowSig.variationCount)
    ) {
      dropped.profileVariation = (dropped.profileVariation ?? 0) + 1;
      es.recordDrop(p, m, '变体数', [variationReason]);
      return false;
    }
    const cert = certificationFor({title: p.title, category: m.name, site: SITE});
    if (POLICY.dropCertRequired && cert.hard.length) {
      dropped.profileCert = (dropped.profileCert ?? 0) + 1;
      es.recordDrop(p, m, '认证', cert.hard);
      return false;
    }
    return true;
  });
  items = filtered;
  if (!items.length) {
    log(`  ${m.name}：0 积分标题硬筛后没有候选，跳过`);
    return {ok: false, items};
  }
  // 入口也交给本地模型：它看这一批榜单行的标题、价格、月销、评论、评分、上架月数、品牌，
  // 先排个"先查谁"。它只看得到这些便宜字段，看不到还没查的成本、库存、专利；所以只影响核查顺序，
  // 不淘汰任何候选。模型不可用时保留上面的规则顺序。
  let entryRank = {ok: null, attempted: false, errors: [], calls: 0, ranked: 0, ms: 0, model: null};
  if (items.length > 1) {
    try {
      const wrapped = items.map((p) => ({
        p,
        row: {
          title: p.title,
          price: p.price,
          reviewCount: p.rating_count,
          star: p.ratings,
          salesMonthly: p.monthly_sales_volume,
          ageMonths: ageMonthsOf(p.online_date),
          brand: p.brand,
        },
      }));
      const preRanked = await rankCandidatesLocally(wrapped, {
        category: m.name,
        narrow: {weightKgMax: P_WEIGHT_MAX, priceMin: P_PRICE_MIN, priceMax: P_PRICE_MAX},
      });
      entryRank = {...preRanked.stats, attempted: true, ok: preRanked.stats.ok, ranked: preRanked.stats.ranked};
      if (preRanked.stats.ok) items = preRanked.order.map((x) => x.p);
      log(
        preRanked.stats.ok
          ? `  入口排序：本地模型 ${preRanked.stats.model ?? 'qwen4'} 排了 ${items.length} 个榜单候选（${preRanked.stats.calls} 次，${preRanked.stats.ms ?? 0}ms）`
          : `  入口排序：本地模型没排成（${String(preRanked.stats.errors?.[0] ?? '未知原因').slice(0, 100)}），保持规则顺序`,
      );
    } catch (e) {
      entryRank = {
        ...entryRank,
        attempted: true,
        ok: false,
        failed: 1,
        errors: [String(e?.message ?? e).slice(0, 160)],
      };
      log(`  入口排序：本地模型没排成（${String(e?.message ?? e).slice(0, 100)}），保持规则顺序`);
    }
  }
  es.entryRankings.push({market: m.name, ...entryRank});
  // 常识闸：拿"从 1688 进货、发 FBA、贴自己牌"的眼光过一遍这批标题（一次一块，不花数据额度）
  let senseById = new Map();
  let senseStats = null;
  if (!NO_SELLER_SENSE && items.length) {
    try {
      const r = await sellerSenseGate(
        items.map((p) => ({id: p.asin, title: p.title, brand: p.brand})),
        {category: m.name, review: false, log, ledger: SELLER_SENSE_LEDGER, note: 'blueocean'},
      );
      senseById = r.byId;
      senseStats = r.stats;
      const line = sellerSenseSummary(r.stats);
      if (line) log(`  常识闸：${line}`);
      else log('  常识闸：本地模型不在、也没配云端 AI，这一层没跑（关键词地板照旧）');
    } catch (e) {
      log(`  ${m.name} 常识闸没跑成：${String(e?.message ?? e).slice(0, 60)}`);
    }
  }
  // 阶段 2：在每类目名额截断之前留下低排名抽样框；只从靠后的名次里抽，不把优先候选当探索。
  for (const [i, p] of items.entries()) p.__marketRank = i + 1;
  const exploreMinRank = Math.max(es.perMarketCap + 1, Math.ceil(items.length / 2));
  const marketFrame = buildLowRankFrame(items, {market: m.name, minRank: exploreMinRank});
  es.EXPLORE_FRAME.push(...marketFrame);
  if (es.EXPLORE_SLOTS > es.EXPLORE_SELECTED.length && marketFrame.length) {
    const [chosen] = sampleLowRanked(marketFrame, {count: 1, seed: `${SEED_TAG}:${m.name}`});
    if (chosen) {
      const target = items[chosen.originalRank - 1];
      if (target) {
        target.__explore = true;
        chosen.selected = true;
        es.EXPLORE_SELECTED.push(chosen);
        log(`  探索抽查：${chosen.asin}（${m.name} 原排名 ${chosen.originalRank}）`);
      }
    }
  }
  // 贵的检查（详情 / 反查词 / 单品走势，每个品 3 次调用）只打在还有机会出货的品上。
  // 2026-12-10 冒烟实测：不封顶的话一个类目 20 条一路查下去，额度半路用光，
  // 后面的品全部变成"判不了"——而"判不了"不拦路，等于让最差的品蒙过关。
  // 上限留够：实测 6 条里 0 条能过（4 条运费超线、2 条广告超线），所以要给到 8 条以上才捡得到货。
  const expensiveCap = Math.min(20, Math.max(PER_MARKET_DEEP, es.perMarketCap * PER_MARKET_DEEP));
  return {ok: true, items, dropped, senseById, senseStats, expensiveCap};
}
