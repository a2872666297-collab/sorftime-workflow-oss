// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：lookupMarketDetails
import {applyProductDetails, caveatCountOf, HEAVY_FORM_STATUS, isMissing} from '../rules.mjs';
import {physicalPassScore} from '../physical-prior.mjs';
import {looksHeavyOrBulkyTitle, looksLightSmallTitle, PHYSICAL_FAIL_RE} from './market-rules.mjs';
import {pickDetailTargets} from './scan-decisions.mjs';
import {stageDetails} from './market-boards.mjs';

export async function lookupMarketDetails(ctx) {
  const {
    adapter,
    applySense,
    avgPrice,
    caps,
    evaluate,
    localRank,
    log,
    m,
    minDistinctMarkets,
    nodeId,
    physKey,
    physPrior,
    productNarrow,
    settings,
    unfixableHere,
    wantSalesRefill,
  } = ctx;
  let {rows} = ctx;

  const rankFirst = (a, b) => (a.rank === null ? (b.rank === null ? 0 : 1) : b.rank === null ? -1 : a.rank - b.rank);
  // 履约费闸：只查候选里的前 N 个，查到就按"履约费 ÷ 售价"判硬线；查不到的记"没采到"。
  // 2026-12-01：查单品详情现在有两个理由——① 要用履约费占比判硬线（亚马逊），
  // ② 要拿重量/尺寸去算到岸成本（沃尔玛：重量在 listing 内容里）。以前只认①，
  // 结果沃尔玛从不去查单品事实，毛利永远缺重量、永远算不出——不是没数据，是没去取。
  const wantFulfillmentGate = productNarrow.fulfillmentShareMax !== null && caps.fulfillmentShare;
  const wantFacts = caps.productFacts === true;
  // ③ 要给"月销没采到"的行补月销（2026-12-08）：榜单整榜月销是哨兵（Temu 12 月初起）时，
  // 详情（temu_product_request）里这个字段另有数，查了才有机会判月销线。每个品 1 次调用，
  // 名额照旧走每类目上限，只打在过了其他线的待核上（不做的进不了 orderedForDetail）
  if ((wantFulfillmentGate || wantFacts || wantSalesRefill) && settings.detailLookup !== 0) {
    // 2026-12-03 升级：
    // 1) 有重量上限（轻小件预设）时，先按标题把明显重货/大箱/带轮/超大套装降权往后排，避免前 4 个 detail 全打在 3kg 大件上；
    // 2) 未显式锁死 detailLookup 时，若首批查完因超重/缺重/高履约费导致可做不足 2 个，自动补抽最多 3 个剩余轻小件候选重评。
    // 3) 低价位降权（2026-12-03 回放后加，按 505 条历史单品详情实测）：售价低于类目均价 1.15 倍的品，
    //    "履约费占售价 ≤25%"只有 29% 能过（小件 FBA 费有 4–5 美元的地板，售价越低占比越高），$22–32 区间有 40%。
    //    只影响查详情的先后，不改任何判定。
    // 隐赚路线每类目多查 2 个详情（2026-12-03）：待核里一大半是"重量没采到"，
    // 4 个名额轮不到它们；多 2 个能把一部分待核变成明确结论。
    const defaultLookup = Math.max(settings.perMarket ?? 4, 4) + (settings.indexOnly ? 2 : 0);
    const explicitLookup = settings.detailLookup !== null && settings.detailLookup !== undefined;
    const limit = explicitLookup ? settings.detailLookup : defaultLookup;
    // 跨类目盲扫每个类目最多查几个详情（2026-12-04，--blind-detail-cap，默认 8；原 4——真跑里老出货的品排在第 5 位以后就没轮到查）：
    // 约一半的类目整体偏大、一个能过的都没有；有能过的类目里，第一个能过的基本落在前 4 个里。查满上限（默认 8）还没有就换下一个类目
    const capRaw =
      settings.blindDetailCap === undefined || settings.blindDetailCap === null
        ? 8
        : Math.trunc(Number(settings.blindDetailCap));
    // 盲扫上限就是上限本身，不再被每类目的默认详情名额（隐赚路线 6 个）压低——否则默认 8 永远只查得到 6 个
    const detailCap = minDistinctMarkets !== null && !explicitLookup && capRaw > 0 ? Math.max(2, capRaw) : limit;
    const preferLight = productNarrow.weightKgMax !== null && productNarrow.weightKgMax !== undefined;
    const cheapLine = preferLight && !isMissing(avgPrice) && avgPrice > 0 ? avgPrice * 1.15 : null;
    // 实测把握（physical-prior.mjs，2026-12-03 夜）：只在下面三条手工线索分不出先后时用来打破平局。
    // 按时间切一半学一半考过：按把握从低到高分四档，实际通过率 14% → 28%，有信号；但拿它整段替换手工线索没赢，
    // 所以只当平局裁决。没有表就是 null，等于没有这一项
    const formScore = physPrior
      ? (x) =>
          physicalPassScore(physPrior, physKey, {
            title: x.row?.title,
            price: x.row?.price,
            categoryName: m.rec.name,
            nodeId,
          })?.score ?? null
      : () => null;
    // 详情能救的先查，救不了的盲扫时不查（2026-12-04，见 rules.mjs 的 detailCanFix）：
    // 待核原因里详情解决不了的（专车专用件 / 红海类目 / 上架太短 / 广告费算不出…）查了详情也还是待核。
    // 真跑里汽车中控收纳类目 9 次详情全打在"专车专用"的品上，一个可做没出
    // 带提醒的排在后面（2026-12-04）：大词广告费超线、比同类贵都只贴提醒、不拦路，但同类目里有不用贴条的品时先查那些——
    // 盲扫出一个可做就换下一个类目，先后决定了留下的那个带不带提醒（履约费占比要查了详情才知道，这里先不计）
    const blindScanHere = minDistinctMarkets !== null;
    const orderedForDetail = m.flagged
      .filter((x) => x.verdict !== '不做')
      .map((x, idx) => ({
        x,
        idx,
        fixable: unfixableHere(x) ? 1 : 0,
        caveat: (x.adHeavy ? 1 : 0) + (x.premium ? 1 : 0),
        // 本地模型排的先后（0 = 最该先查；null = 没排到 / 没开本地模型，排在排过的后面）
        rank: localRank ? (localRank.get(String(x.row.id)) ?? null) : null,
        heavy: preferLight && looksHeavyOrBulkyTitle(x.row?.title) ? 1 : 0,
        light: preferLight && looksLightSmallTitle(x.row?.title) ? 1 : 0,
        cheap: cheapLine !== null && !isMissing(x.row?.price) && x.row.price < cheapLine ? 1 : 0,
        form: formScore(x),
      }))
      .filter((o) => !blindScanHere || o.fixable === 0)
      .sort(
        (a, b) =>
          a.fixable - b.fixable ||
          a.caveat - b.caveat ||
          rankFirst(a, b) ||
          a.heavy - b.heavy ||
          b.light - a.light ||
          a.cheap - b.cheap ||
          (b.form ?? -1) - (a.form ?? -1) ||
          a.idx - b.idx,
      )
      .map((o) => o.x);
    if (blindScanHere && m.flagged.some((x) => x.verdict === '待核' && unfixableHere(x))) {
      const skipped = m.flagged.filter((x) => x.verdict === '待核' && unfixableHere(x)).length;
      log?.(
        `细分类目 ${m.rec.name}：${skipped} 个待核的原因详情救不了（专车专用 / 红海类目 / 广告费算不出这类），不花详情在它们身上`,
      );
    }
    const targets = pickDetailTargets(orderedForDetail, {limit: detailCap, source: settings.source});
    // 跨类目盲扫（要凑够 N 个出货类目）时出满 1 个可做就不再多查：目标是"每个类目先出 1 个干净的"，
    // 省下的调用去扫下一个类目；单类目 / 卖家点名模式出满"每类目要几个"（perMarket）才停，不够接着查
    const viableTarget = minDistinctMarkets !== null ? 1 : Math.min(settings.perMarket ?? 4, 2);
    const stopAt = minDistinctMarkets !== null ? 1 : Math.max(2, Math.floor(Number(settings.perMarket) || 4));
    if (targets.length) {
      // 分轮查详情（2026-12-03 夜）：每轮 2 个，出够就停，不把 4–6 个名额一次花完。
      // 当晚实测详情只有约四分之一过得了重量运费线，能出货的类目头两个就见分晓；全栽的类目照旧查满再判"整批超重"
      const roundSize = Math.max(1, Math.floor(Number(settings.detailRound ?? 2)) || 2);
      let totalTargets = 0;
      let totalFound = 0;
      let totalCalls = 0;
      let stoppedEarly = false;
      // 整类偏大不设早停（2026-12-04 想过加"查满 4 个全超重就停"，撤了）：详情 1 积分一次，为了省 4 次漏掉第 5–8 个里能出货的不划算；
      // 一律查到每类目上限（--blind-detail-cap，默认 8）或者出够可做为止，全栽的照旧判"整类偏大"
      const isPhysicalFail = (f) =>
        f.verdict !== '可做' && (f.hard ?? []).some((h) => PHYSICAL_FAIL_RE.test(String(h)));
      for (let i = 0; i < targets.length; i += roundSize) {
        const roundIds = targets.slice(i, i + roundSize);
        const details = await stageDetails({adapter, ids: roundIds, log});
        rows = applyProductDetails(rows, details.found);
        totalTargets += roundIds.length;
        totalFound += [...details.found.values()].filter((x) => !x.missing).length;
        totalCalls += details.calls;
        m.flagged = applySense(evaluate(rows));
        if (details.calls === 0) break; // 一个都没查成（额度用完），后面的轮次不用再试
        // 盲扫要的是"不带提醒的可做"（2026-12-04）：履约费占比要查了详情才知道，带提醒的可做先记着，
        // 名额没用完就接着查，查到不用贴条的为止；查满了还没有，带提醒的照旧算出货（每类目上限兜底花费）
        const okNow = m.flagged.filter((x) => x.verdict === '可做');
        const enoughHere =
          minDistinctMarkets !== null
            ? okNow.filter((x) => caveatCountOf(x) === 0).length >= stopAt
            : okNow.length >= stopAt;
        if (enoughHere) {
          stoppedEarly = true;
          break;
        }
      }
      if (stoppedEarly) log?.(`细分类目 ${m.rec.name}：查了 ${totalTargets} 个详情已出够可做，剩下的名额不花`);

      const viableNow = m.flagged.filter((x) => x.verdict === '可做').length;
      const seenSet = new Set(targets);
      const hadPhysicalReject = targets.some((id) => {
        const f = m.flagged.find((x) => x.row.id === id);
        return f && f.verdict !== '可做';
      });
      const remainingIds = [...new Set(orderedForDetail.map((x) => x.row.id).filter((id) => !seenSet.has(id)))];
      // 整批都栽在重量/履约费上（2026-12-03 实证：公告板、水槽下收纳各 7 条详情全部 1.2–5.3kg）→ 这个类目形态就是偏大，
      // 补抽 3 个还是同样结局，白白多花 3 次。只要有一条是缺数据/广告费/品牌这类可补救原因，照常补抽
      // 至少查满 2 个才算数（2026-12-04）：品只从隐赚榜来以后，有的类目手里只有一两个候选，查 1 个超重就判"整类偏大、
      // 7 天不再进"是冤案——真跑里狗慢食碗第 4 个详情才出货
      const probed = targets
        .map((id) => m.flagged.find((x) => x.row.id === id))
        .filter((x) => x && x.row.detailLookedUp);
      const physicalOnlyFail = probed.length >= 2 && probed.every(isPhysicalFail) && probed.length === targets.length;
      if (physicalOnlyFail) {
        log?.(`细分类目 ${m.rec.name}：首批 ${probed.length} 个详情全部超重/履约费超线，这个类目形态偏大，不再补抽`);
        // 记成"排除"（2026-12-03 第三轮复盘）：以前这种类目仍算"候选"，下一轮换个种子又被扫一遍（各 8 次调用）。
        // 挑的是标题最轻的几个都超重，剩下的不会更好——和"无关键词词表"一样走 7 天记忆，同一套规则下不再进
        m.market.status = HEAVY_FORM_STATUS;
        m.market.reason = `查了 ${probed.length} 个标题最轻的候选，全部超重或履约费占售价超线：这个类目实物形态偏大，7 天内不再进（规则变了会重新看）`;
      }
      // 补抽只在"每类目要出几个"的模式下做；跨类目盲扫（每类目出 1 个就够）不补抽（2026-12-04）：
      // 当天三轮真跑里盲扫补抽 5 次、一个可做没补出来，每次白花 3 次详情
      if (
        !explicitLookup &&
        !physicalOnlyFail &&
        !m.stoppedBy &&
        viableNow < viableTarget &&
        hadPhysicalReject &&
        remainingIds.length &&
        minDistinctMarkets === null
      ) {
        const refillIds = remainingIds.slice(0, Math.min(3, limit));
        log?.(
          `细分类目 ${m.rec.name}：首批详情后仅 ${viableNow} 个可做（含超重/缺重/高履约），补抽 ${refillIds.length} 个轻小件候选复查`,
        );
        const refill = await stageDetails({adapter, ids: refillIds, log});
        rows = applyProductDetails(rows, refill.found);
        totalTargets += refillIds.length;
        totalFound += [...refill.found.values()].filter((x) => !x.missing).length;
        totalCalls += refill.calls;
        m.flagged = applySense(evaluate(rows));
      } else if (
        !explicitLookup &&
        !physicalOnlyFail &&
        !m.stoppedBy &&
        viableNow < viableTarget &&
        hadPhysicalReject &&
        minDistinctMarkets !== null
      ) {
        log?.(
          `细分类目 ${m.rec.name}：首批 ${probed.length} 个详情没出可做，跨类目盲扫不补抽（每类目出 1 个就够，省下的调用去扫下一个类目）${remainingIds.length ? '' : '；候选的详情已全部查完'}`,
        );
      }
      m.details = {targets: totalTargets, found: totalFound, calls: totalCalls};
    }
  }
  return {rows};
}
