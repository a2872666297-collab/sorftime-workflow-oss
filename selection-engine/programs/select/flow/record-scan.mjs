// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：recordScanResults
import {mergeMarketHistory} from '../rules.mjs';
import {physicalPassOf, recordPhysicalProbes, savePhysicalPrior} from '../physical-prior.mjs';
import {shanghaiDay, writeJson} from '../../shared.mjs';

export async function recordScanResults(ctx) {
  const {
    adapter,
    allMarkets,
    day,
    formSig,
    history,
    log,
    now,
    physKey,
    physLinesOn,
    physPrior,
    productNarrow,
    ruleSig,
    scanSig,
    settings,
  } = ctx;

  // 记类目战绩：这一轮每个类目出了多少可做/被排除的原因，下一轮挑类目与跳过都靠它
  if (settings.historyFile) {
    const records = allMarkets.map((m) => ({
      nodeId: String(m.rec.id),
      name: m.rec.name,
      status: m.market?.status ?? '未取到',
      reason: m.market?.reason ?? null,
      viable: m.counts?.可做 ?? 0,
      picked: m.picks?.length ?? 0,
      salesPages: m.sales?.pageCount ?? null,
      preset: settings.preset ?? null,
      platform: adapter.platform ?? null,
      site: adapter.site ?? null,
      // 查了几个详情、判了几行："刚扫过又没出货"的类目几天内不重复扫，靠这两个数认"完整扫过"
      probed: m.details?.calls ?? 0,
      judged: m.rows?.length ?? 0,
    }));
    writeJson(
      settings.historyFile,
      mergeMarketHistory(history, records, {day: shanghaiDay(now), ruleSig, formSig, scanSig}),
    );
  }

  // 实测形态先验（2026-12-03 夜）：把本轮每个详情的"过没过重量线"累加进表，下一轮排先后用。
  // 只记重量、售价都采到的；履约费占比 2026-12-04 晚起只提醒、不当硬线，"通过"不再看它（表版本 3）。写不下去不拦路
  let priorLearned = 0;
  if (settings.physicalPriorFile && physLinesOn) {
    const observations = allMarkets.flatMap((m) =>
      (m.flagged ?? [])
        .filter((x) => x?.row?.detailLookedUp)
        .map((x) => ({
          title: x.row.title,
          price: x.row.price,
          categoryName: x.row.subCategories?.[0]?.name ?? m.rec?.name,
          nodeId: String(x.row.subCategories?.[0]?.nodeId ?? m.rec?.id ?? ''),
          passed: physicalPassOf({
            weightKg: x.row.weightKg,
            fulfillmentShare: x.row.fulfillmentShare,
            weightKgMax: productNarrow.weightKgMax,
            fulfillmentShareMax: null,
          }),
        })),
    );
    priorLearned = observations.filter((o) => o.passed !== null).length;
    if (priorLearned) {
      const saved = savePhysicalPrior(
        settings.physicalPriorFile,
        recordPhysicalProbes(physPrior, physKey, observations, {day}),
      );
      log?.(`实测形态表：本轮学进 ${priorLearned} 条详情${saved ? '' : '（表没写下去，下一轮用不上这一轮的经验）'}`);
    }
  }
  return {priorLearned};
}
