// run-patent-image.mjs — 蓝海：外观专利闸（图搜 + 逐件核状态 + 视觉复核；从 blueocean.mjs 拆出，行为不变）
// 2026-12-25 high 风险分支拆到 run-patent-image-high.mjs
import {resolveHighRiskImage} from './run-patent-image-high.mjs';

export function createPatentImageScreen(ctx) {
  const {
    PATENT_IMAGE_GATE,
    PATENT_IMAGE_LOOKUPS,
    IP_DEPTH,
    FUNNEL,
    log,
    CREDIT_PER_TOOL,
    stats,
    recordEvidence,
    recordScreenEvidence,
    screenIpRisk,
    patentStateOf,
    decide,
    visionAvailable,
    collectVisionComparisons,
    visionCompare,
    designLevelFromVision,
    evidenceStatusOf,
    aiReviewStatusOf,
    workflowStatusOf,
    isBudgetStopError: isBudgetStop,
  } = ctx;
  const reviewState = ctx.patentReviewState;
  // 外观专利闸（2026-12-11 用户定调：默认查前 2 个，查的是外观专利，不是关键词）。
  // 图搜 + 逐件核法律状态；有在权命中就直接不进候选——这比压货、打 TRO 便宜。
  // 放在广告账前面：专利先拦，省得给一个不能卖的品查广告。
  const patentImage = {limit: PATENT_IMAGE_GATE, checked: 0, dropped: [], stopped: null};

  /** 外观专利阶段：图搜 + 逐件核状态；high=暂停、low=cleared、其余 manual */
  async function imagePatentScreen(p, state) {
    const need = ctx.canSpend('patent', state);
    if (!need.ok) return {status: 'unchecked', stage: 'patent', reason: need.reason};
    if (PATENT_IMAGE_GATE <= 0) {
      p.patentStatus = 'manual';
      return {status: 'manual', stage: 'patent', reason: '外观图搜没开（--patent-image-gate=0），专利没查完'};
    }
    const image = p.image ?? p.signals?.imageUrl ?? null;
    if (!image) {
      p.patentImage = {level: 'unknown', reason: '没有主图，图搜不了'};
      p.patentStatus = 'manual';
      return {status: 'manual', stage: 'patent', reason: '没有主图，图搜不了'};
    }
    try {
      const risk = await screenIpRisk({imageUrl: image, productTitle: p.title, maxStatusLookups: PATENT_IMAGE_LOOKUPS});
      const blocking = (risk.hits ?? []).filter((h) => h.legalStatus?.bucket === 'blocking');
      const hitRow = (h) => ({
        no: h.publicationNo ?? null,
        title: String(h.title ?? '').slice(0, 80),
        applicant: h.applicant ?? null,
        date: h.publicationDate ?? null,
        similarity: h.similarity ?? null,
        status: h.legalStatus?.bucket ?? null,
        photo: h.photo ?? null,
      });
      p.patentImage = {
        checkedAt: new Date().toISOString(),
        level: risk.riskLevel,
        hits: risk.hits?.length ?? null,
        blocking: risk.counts?.blockingCount ?? blocking.length,
        verified: risk.statusLookup?.resolved ?? 0,
        failures: risk.statusLookup?.failures ?? 0,
        reason: risk.reason ?? null,
        blockingHits: blocking.slice(0, 3).map(hitRow),
        // PR-A：全部在权命中（上限 10）落盘，人工复核/续接不再重买图搜
        allBlocking: blocking.slice(0, 10).map(hitRow),
      };
      // PR-A：图搜+状态核实的派生证据进账本（原始回包在 screenIpRisk 内部，先记结果与费用）
      recordScreenEvidence({
        asin: p.asin,
        image,
        title: p.title,
        risk,
        blockingRows: p.patentImage.allBlocking,
        creditPerTool: CREDIT_PER_TOOL,
        runId: stats().runId,
        recordEvidence,
      });
      // PR-B：真视觉复核（只有配了视觉模型才跑；没配就保持 manual/uncertain）
      const visionOk = visionAvailable();
      const vision = visionOk
        ? await collectVisionComparisons({
            asin: p.asin,
            image,
            productTitle: p.title,
            blocking,
            visionCompare,
            designLevelFromVision,
            recordEvidence,
            runId: stats().runId,
            // 2026-12-22 复评修：SORFTIME_VISION_* 这条视觉通道也按深度看全部/多张附图；
            // deep/max 不再只取前 3 件在权外观（limit=3 是 quick/standard 的老行为）。
            designPhotos: IP_DEPTH?.designPhotos ?? 1,
            limit:
              (IP_DEPTH?.designPhotos ?? 1) !== 1
                ? Math.max(1, blocking.filter((h) => h.patentType === 'design').length)
                : 3,
          })
        : {rows: [], levels: []};
      const visionRows = vision.rows;
      p.patentImage.vision = visionRows;
      // 2026-12-22 三次复评：SORFTIME_VISION_*（collectVisionComparisons）的视觉行以前只进
      // patentImage.vision，而 FTO/grade/report 只读 visionReview → 等于白看。这里归一成
      // visionReview 同形（verdict=level、confidence、notes）补进去；后续 applyApiVision 同号会覆盖。
      {
        const legacyVisionRows = visionRows
          .filter((r) => r && r.no)
          .map((r) => ({
            no: r.no,
            verdict: String(r.level ?? r.verdict ?? 'unknown').toUpperCase(),
            confidence: r.confidence ?? null,
            notes:
              String(r.reason ?? (Array.isArray(r.differences) ? r.differences.join('；') : '')).slice(0, 120) || null,
          }));
        if (legacyVisionRows.length) {
          const have = new Set((p.patentImage.visionReview ?? []).map((r) => String(r.no)));
          const add = legacyVisionRows.filter((r) => !have.has(String(r.no)));
          if (add.length) p.patentImage.visionReview = [...(p.patentImage.visionReview ?? []), ...add];
        }
      }
      const visionLevels = vision.levels;
      const imageAvailable = Boolean(risk.dataAvailable);
      const evidence = evidenceStatusOf({
        keyword: {attempted: true, available: p.patentHits !== null && p.patentHits !== undefined},
        image: {attempted: true, available: imageAvailable, visionAvailable: visionOk},
        patents: blocking.map((h) => ({
          type: h.patentType ?? 'unknown',
          statusRaw: h.legalStatus?.raw ?? h.legalStatus?.code ?? 2,
          figures: h.photo ? [h.photo] : [],
          claimsText: null,
        })),
      });
      const designForAi = visionLevels.length
        ? visionLevels.map((level) => ({level}))
        : blocking.filter((h) => h.patentType === 'design').map(() => ({level: null}));
      const ai = aiReviewStatusOf({
        design: designForAi,
        utility: p.patentUtilityPending ? [{claimsAnalyzed: false}] : [],
        visionAvailable: visionOk,
      });
      p.evidenceStatus = evidence;
      p.aiReviewStatus = ai;
      p.workflowStatus = workflowStatusOf({commercial: p.commercialStatus ?? 'unknown', evidence, ai});
      patentImage.checked += 1;
      FUNNEL.imageChecked = patentImage.checked;
      log(
        `   外观专利 ${p.asin}：${risk.riskLevel}｜命中 ${p.patentImage.hits ?? '缺'}｜在权 ${p.patentImage.blocking ?? '缺'}`,
      );
      if (risk.riskLevel === 'high') {
        return await resolveHighRiskImage(ctx, p, {
          risk,
          blocking,
          image,
          reviewState,
          visionLevels,
          evidence,
          visionOk,
        });
      }
      if (risk.riskLevel === 'low') {
        // 图搜 low：有弱相关提示 → cleared_with_notes（可继续经营验证，但报告必须披露）；
        // 没有弱相关、关键词也有命中 → cleared；其余（0 条/弱相关之外）只能 manual。
        const ipState = patentStateOf({
          strongPending: p.patentStrongPending ?? 0,
          weakHits: p.patentWeakHits ?? 0,
          noKeywordHits: Boolean(p.patentNoHits),
          imageLevel: 'low',
        });
        if (ipState === 'cleared' || ipState === 'cleared_with_notes') {
          // 2026-12-11：图搜 low 且关键词闭合，也要过一遍双轨——商业没过的品不叫 ready
          const d = decide({
            commercial: p.commercialStatus ?? 'unknown',
            ip: {evidenceStatus: evidence, aiReviewStatus: ai},
          });
          p.workflowStatus = d.workflow;
          if (d.workflow === 'ready') {
            p.patentStatus = ipState;
            return {status: 'pass', stage: 'patent'};
          }
          p.patentStatus = 'manual';
          return {status: 'manual', stage: 'patent', reason: `IP 未闭合（${d.workflow}）：${d.recommendation}`};
        }
        p.patentStatus = 'manual';
        return {
          status: 'manual',
          stage: 'patent',
          reason: '图搜过了，但关键词检索 0 条、无法确认，按口径不判 cleared',
        };
      }
      p.patentStatus = 'manual';
      return {status: 'manual', stage: 'patent', reason: risk.reason ?? '图搜没给出明确结论'};
    } catch (e) {
      if (isBudgetStop(e)) {
        patentImage.stopped = String(e.message ?? '').split('\n')[0];
        p.patentImage = {level: 'unknown', reason: '查外观专利时额度到线，没查完'};
        return {status: 'unchecked', stage: 'patent', reason: patentImage.stopped};
      }
      p.patentImage = {level: 'unknown', reason: `外观图搜没查成：${String(e?.message ?? e).slice(0, 100)}`};
      p.patentStatus = 'manual';
      return {status: 'manual', stage: 'patent', reason: p.patentImage.reason};
    }
  }
  return {patentImage, imagePatentScreen};
}
