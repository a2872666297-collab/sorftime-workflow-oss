// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：runMarketScan
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {scanMarketPrior} from './scan-prior.mjs';
import {scanMarketKeywords} from './scan-keywords.mjs';
import {fetchMarketRows} from './scan-rows.mjs';
import {consolidateMarketRows} from './scan-consolidate.mjs';
import {evaluateMarketCandidates} from './scan-evaluate.mjs';
import {lookupMarketDetails} from './scan-details.mjs';
import {finalizeMarketPicks} from './scan-finalize.mjs';
import {advanceScanBatch} from './scan-tail.mjs';
import {createScanControls} from './run-scan-controls.mjs';

export async function runMarketScan(ctx) {
  const {day, history, log, outDir, scanSig, sellerSenseGate, settings} = ctx;
  let {ranked} = ctx;

  const allMarkets = [];
  const processed = new Set();
  // 续跑（2026-12-03）：撞上限后钱花完、扫了一半的结果不该扔。上一轮的 select.json 里有扫过的类目与清单，
  // --resume 时跳过这些类目（不重复花钱），并把上一轮的可做品并回这一轮的报告。
  const resumeFile = join(outDir, 'resume-state.json');
  let resumedPickRows = [];
  if (settings.resume) {
    try {
      const prev = JSON.parse(readFileSync(join(outDir, 'select.json'), 'utf8'));
      const state = existsSync(resumeFile) ? JSON.parse(readFileSync(resumeFile, 'utf8')) : null;
      // 续跑只在同一套规则下接着跑（含品级规则版本：改了品级规则，上一段"扫过了"的类目要重新看）
      const ids =
        state?.day === day && state?.ruleSig === scanSig
          ? (state.processedIds ?? [])
          : (prev.markets ?? []).map((m) => String(m.nodeId ?? ''));
      for (const id of ids) if (id) processed.add(String(id));
      resumedPickRows = Array.isArray(prev.picklist) ? prev.picklist : [];
      log?.(`续跑：跳过上一轮已扫的 ${processed.size} 个类目，并入上一轮清单 ${resumedPickRows.length} 条`);
    } catch {
      log?.('续跑：没找到上一轮结果（或读不了），按全新一轮跑');
    }
  }
  const writeResumeState = () => {
    try {
      writeFileSync(resumeFile, JSON.stringify({day, ruleSig: scanSig, processedIds: [...processed]}, null, 1) + '\n');
    } catch {
      // 存不下不拖垮主流程
    }
  };
  const describeMarket = (m) => {
    const h = history[String(m.rec.id)];
    const note = h ? `往轮可做 ${h.viable ?? 0}／已出 ${h.picked ?? 0}` : null;
    return `${m.rec.name}${note ? `（${note}）` : ''}`;
  };

  // 每个细分类目（2026-12-02 彻底扶正顺序，兑现铁律 8「先选市场后选品」）：
  //   先验市场（1 次调用）→ 垃圾类目当场排除（0 次拉榜、不占健康类目名额）→ 健康类目才拉词 → 数据库精准捞品 → 打标 → 判品 → 详情。
  // 补批：被秒毙的垃圾类目不占本轮健康类目名额；一批没出够可做品就继续补，直到出够或类目池用完。
  // 月销哨兵（2026-12-08）：榜单行月销缺、但同一行累计销量有数的（Temu 畅销榜 12 月初起整榜如此，
  // 见 knowledge/data-caliber.mjs 的 temuProductMonthlySales）。详情能带回月销的平台，这些行保留进待核；
  // 哨兵行数 > 0 时报告局限段要贴提醒（别让人把"没采到"读成"月销低于下限"）
  const scanControls = createScanControls(ctx, allMarkets);
  const {salesRefillOn, sentinelNoSalesOf, emptyDropped, blindScan, minDistinctMarkets} = scanControls;
  const {minIndustries, isYielding, distinctYielding, distinctIndustries, distinctGoalMet} = scanControls;
  const {zeroStreakN, zeroBaseline, zeroStreakNow, zeroStreakStop, trendMode, canPeekTrend} = scanControls;
  const {trendCheckedCount, nodeTopupPagesWanted, nodeTopupOn, adCvrStats, adCvrBlind} = scanControls;
  const {keywordsBeforeTrend, deliverableSoFar, deepReserveReached, priorBudgetOk} = scanControls;
  const {skipPriorForBudget} = scanControls;
  let batch = ranked.filter((m) => m.rec && String(m.rec.id ?? '') !== '').slice(0, settings.markets);
  log?.(`取前 ${batch.length} 个进入先验市场：${batch.map(describeMarket).join('、') || '（无）'}`);
  while (batch.length) {
    for (const m of batch) {
      // 零出货硬止损（2026-12-03 夜）：每个类目开扫前看一眼连续没出货到了线没有，到了这一批剩下的就不扫。
      // 必须放在开扫前：先验市场 / 词表为空那类提前跳过的类目走 continue，放在循环尾会漏掉它们
      if (zeroStreakStop()) {
        log?.(`连续 ${zeroStreakNow()} 个类目没出货，这一批剩下的不再扫`);
        break;
      }
      // 同理放在开扫前：批内每扫完一个类目就看一眼，到了预留线不再开扫下一个
      if (deepReserveReached()) {
        const bs = budgetStats();
        log?.(
          `市场扫描已用 ${bs.calls}/${bs.maxCalls} 次，到给深挖算账留的线了：不再开扫新类目（手里已有 ${deliverableSoFar()} 个可做的品）`,
        );
        break;
      }
      // 单个类目出错（网络、平台报错、解析不了）不拖垮整轮：记下原因，接着看下一个类目
      try {
        processed.add(String(m.rec.id));
        allMarkets.push(m);
        const nodeId = String(m.rec.id);
        const empty = {boards: [], rows: [], stoppedBy: null};
        m.keywords = [];
        m.names = [];
        m.boards = empty;
        m.rows = [];
        m.flagged = [];
        m.rankRows = [];
        m.picks = [];
        m.counts = {可做: 0, 待核: 0, 不做: 0};
        m.dropped = emptyDropped();

        const prior = await scanMarketPrior({...ctx, m, nodeId, priorBudgetOk, skipPriorForBudget});
        if (prior.flow === 'break') break;
        if (prior.flow === 'continue') continue;

        const kw = await scanMarketKeywords({
          ...ctx,
          m,
          nodeId,
          keywordsBeforeTrend,
          trendMode,
          canPeekTrend,
          trendCheckedCount,
          adCvrStats,
          priorBudgetOk,
          skipPriorForBudget,
          healthyEntered: scanControls.healthyEntered,
        });
        if (kw.flow === 'break') break;
        if (kw.flow === 'continue') continue;
        scanControls.healthyEntered = kw.healthyEntered;
        const chosenEarly = kw.chosenEarly;
        const kwRow = kw.kwRow;
        const cvr = kw.cvr;
        const trendGate = kw.trendGate;
        let trendDone = kw.trendDone;

        const boards = await fetchMarketRows({
          ...ctx,
          m,
          nodeId,
          nodeTopupOn,
          nodeTopupPagesWanted,
          salesRefillOn,
        });

        const rowsResult = await consolidateMarketRows({
          ...ctx,
          m,
          nodeId,
          sales: boards.sales,
          sentinelNoSalesOf,
          salesRefillOn,
        });
        if (rowsResult.flow === 'break') break;
        let rows = rowsResult.rows;

        const evaluated = await evaluateMarketCandidates({
          ...ctx,
          m,
          rows,
          chosenEarly,
          kwRow,
          cvr,
          salesRefillOn,
          sellerSenseGate,
        });

        const detailed = await lookupMarketDetails({
          ...ctx,
          m,
          nodeId,
          rows,
          evaluate: evaluated.evaluate,
          applySense: evaluated.applySense,
          unfixableHere: evaluated.unfixableHere,
          wantSalesRefill: evaluated.wantSalesRefill,
          localRank: evaluated.localRank,
          avgPrice: evaluated.avgPrice,
          minDistinctMarkets,
        });
        rows = detailed.rows;

        const finalized = await finalizeMarketPicks({
          ...ctx,
          m,
          rows,
          chosenEarly,
          trendGate,
          trendDone,
          trendMode,
          trendPaidLeft: scanControls.trendPaidLeft,
          trendCheckedCount,
          wantSalesRefill: evaluated.wantSalesRefill,
        });
        trendDone = finalized.trendDone;
        scanControls.trendPaidLeft = finalized.trendPaidLeft;
        if (finalized.flow === 'break') break;
      } catch (err) {
        // 额度用尽/账号停机是致命的：不能记成"这个类目出错"继续跑，否则整轮变成空报告。
        if (err?.quota) throw err;
        m.stoppedBy = `出错：${String(err.message ?? err).slice(0, 160)}`;
        // 2026-12-04 补：日志里带出第一帧位置。真跑出错只留一句话，事后查不到在哪一行，这一轮就白跑了
        // （当天真跑里 3 个类目 "reading 'some'" 就是这么丢的，只能靠回放找）。位置只进日志，不进报告。
        const where = String(err?.stack ?? '')
          .split('\n')
          .map((l) => l.match(/([A-Za-z0-9_.-]+\.mjs):(\d+):(\d+)/))
          .find(Boolean);
        log?.(
          `细分类目 ${m.rec?.name ?? m.rec?.id ?? '?'}：${m.stoppedBy}${where ? `（位置 ${where[1]}:${where[2]}）` : ''}`,
        );
        if (err instanceof BudgetExceeded) break;
      }
      // 出满跨类目目标就收手（2026-12-03）：以前要等整批 8 个扫完才判断，前 3 个类目已经各出可做品还要再烧 5 个类目（≈45 次调用）。
      // 现在批内每扫完一个类目就查一次；后面批次的收工判断照旧
      if (minDistinctMarkets !== null && !m.stoppedBy && distinctGoalMet()) {
        log?.(
          `已覆盖 ${distinctYielding()} 个出货类目、跨 ${distinctIndustries()} 个行业，本批提前收手，不再扫剩下的类目`,
        );
        break;
      }
    }
    const tail = await advanceScanBatch({
      ...ctx,
      allMarkets,
      processed,
      resumedPickRows,
      ranked,
      batch,
      healthyEntered: scanControls.healthyEntered,
      dynamicRefills: scanControls.dynamicRefills,
      dynamicWordSwitches: scanControls.dynamicWordSwitches,
      zeroBaseline,
      zeroStreakStopped: scanControls.zeroStreakStopped,
      trendMode,
      trendCheckedCount,
      adCvrStats,
      adCvrBlind,
      keywordsBeforeTrend,
      canPeekTrend,
      trendPaidLeft: scanControls.trendPaidLeft,
      nodeTopupPagesWanted,
      nodeTopupOn,
      salesRefillOn,
      sentinelNoSalesOf,
      emptyDropped,
      writeResumeState,
      describeMarket,
      isYielding,
      distinctYielding,
      distinctIndustries,
      distinctGoalMet,
      zeroStreakNow,
      zeroStreakStop,
      zeroStreakN,
      minDistinctMarkets,
      minIndustries,
      blindScan,
      deepReserveReached,
      deliverableSoFar,
      priorBudgetOk,
      skipPriorForBudget,
    });
    batch = tail.batch;
    ranked = tail.ranked;
    scanControls.dynamicRefills = tail.dynamicRefills;
    scanControls.dynamicWordSwitches = tail.dynamicWordSwitches;
    zeroBaseline.value = tail.zeroBaseline;
    scanControls.zeroStreakStopped = tail.zeroStreakStopped;
    if (tail.flow === 'break') break;
  }
  return {
    allMarkets,
    resumedPickRows,
    trendMode,
    trendCheckedCount,
    adCvrStats,
    adCvrBlind,
    zeroStreakStopped: scanControls.zeroStreakStopped,
    nodeTopupOn,
    salesRefillOn,
  };
}
