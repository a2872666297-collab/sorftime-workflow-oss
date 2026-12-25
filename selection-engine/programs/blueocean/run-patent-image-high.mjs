// run-patent-image-high.mjs — 蓝海外观专利 high 风险分支（桥接/API 视觉、全套附图判定、design-decision 接结果；从 run-patent-image.mjs 拆出，行为不变）
export async function resolveHighRiskImage(
  ctx,
  p,
  {risk, blocking, image, reviewState, visionLevels, evidence, visionOk},
) {
  const {
    VISION_CFG,
    VISION_BRIDGE,
    VISION_STATS,
    IP_DEPTH,
    log,
    applyBridgeVision,
    applyApiVision,
    writeBridgeRequest,
    judgeHighRiskDesign,
  } = ctx;
  // 2026-12-12：不需要 API 的桥接模式；2026-12-13：桥接/API 两段循环搬进 vision-apply.mjs，
  // 这里只接结果，不再把读写和调用混在判定流程里。2026-12-24：bridge 由 run-setup 按通道选择算好（harness/auto 回退）。
  if (VISION_BRIDGE && blocking.length) {
    const r = applyBridgeVision({
      asin: p.asin,
      blocking,
      review: reviewState.review,
      confirmed: reviewState.confirmed,
      stats: VISION_STATS,
      log,
    });
    reviewState.review = r.review;
    reviewState.confirmed = r.confirmed;
    // 桥接结果也要落进 patentImage.visionReview，等级缺口按它算"在权命中看没看图"（2026-12-18 评审补）。
    if (r.found && Array.isArray(r.rows) && r.rows.length) {
      const newNos = new Set(r.rows.map((x) => String(x.no)));
      p.patentImage.visionReview = [
        ...(p.patentImage.visionReview ?? []).filter((x) => !newNos.has(String(x.no))),
        ...r.rows,
      ];
    }
    // 桥接模式没有结果文件时把"要看哪些图"写成请求包，带视觉的 AI 填 <ASIN>.result.json 即可，
    // 不用再事后手动跑 vision-bridge 脚本（2026-12-18）。
    if (!r.found) {
      const wrote = writeBridgeRequest({
        asin: p.asin,
        productImage: image,
        productTitle: p.title,
        blocking,
      });
      if (wrote) log(`   视觉复核（桥接）${p.asin}：已写看图请求 out/vision-bridge/${p.asin}.request.json`);
    }
  }
  // 2026-12-12：配了视觉模型（本地 qwen4 或 VISION_* API）就当场看图，不再等人。
  if (VISION_CFG && blocking.length) {
    const r = await applyApiVision({
      asin: p.asin,
      blocking,
      productImage: image,
      productTitle: p.title,
      review: reviewState.review,
      confirmed: reviewState.confirmed,
      stats: VISION_STATS,
      config: VISION_CFG,
      callVision: ctx.callVision,
      log,
      // 2026-12-22 深度：quick/standard=1（旧行为：只看搜索命中那张图）；deep 最多 6 张；max 全套。
      designPhotos: IP_DEPTH?.designPhotos ?? 1,
    });
    reviewState.review = r.review;
    reviewState.confirmed = r.confirmed;
    if (r.visionRows.length) {
      const newNos = new Set(r.visionRows.map((x) => String(x.no)));
      p.patentImage.visionReview = [
        ...(p.patentImage.visionReview ?? []).filter((x) => !newNos.has(String(x.no))),
        ...r.visionRows,
      ];
    }
    const failedVision = r.visionRows.filter((x) => x?.error);
    if (failedVision.length) {
      p.patentImage.visionFailures = failedVision.map((x) => ({no: x.no, error: x.error}));
    }
  }
  // 2026-12-22 复评修：两套现役视觉通道（SORFTIME_VISION_* 的 vision.rows 与 VISION_* 的
  // visionReview）都算数；只有**每一件**在权外观的**全部**附图都看完（allFiguresReviewed）才为 true。
  // 少看一张（deep 只截 6 张）、调用失败、photos 缺失退回单图、或旧判缓存 → false。
  if ((IP_DEPTH?.designPhotos ?? 1) !== 1) {
    const designBlocking = blocking.filter((h) => h.patentType === 'design');
    if (designBlocking.length) {
      const allVisionRows = [...(p.patentImage.vision ?? []), ...(p.patentImage.visionReview ?? [])];
      const reviewed = new Map(allVisionRows.filter((x) => x?.allFiguresReviewed).map((x) => [String(x.no), x]));
      p.patentImage.allFiguresReviewed = designBlocking.every((h) => reviewed.has(String(h.publicationNo)));
      p.patentImage.designPhotosLimit = IP_DEPTH.designPhotos === 0 ? 'all' : IP_DEPTH.designPhotos;
    }
  }
  // 2026-12-11 第十阶段后：图搜在权不再直接 paused。A/B/C 只能看附图复核；
  // PR-B 起优先用真视觉结果（visionLevels），没有视觉才退回人工复核文件/无分级。
  // 2026-12-13：判定逻辑搬到 design-decision.mjs（纯函数），这里只接结果、落状态。
  const judged = judgeHighRiskDesign({
    blocking,
    review: reviewState.review,
    confirmed: reviewState.confirmed,
    visionLevels,
    baseEvidence: evidence,
    visionOk,
    utilityPending: Boolean(p.patentUtilityPending),
    commercialStatus: p.commercialStatus ?? 'unknown',
    strongPending: p.patentStrongPending ?? 0,
    weakHits: p.patentWeakHits ?? 0,
    noKeywordHits: Boolean(p.patentNoHits),
    imageLevel: 'high',
    riskReason: risk.reason,
  });
  p.patentDesignLevels = judged.levels;
  p.patentImage.independentReview = judged.independentReview;
  p.evidenceStatus = judged.evidenceFinal;
  p.aiReviewStatus = judged.aiHigh;
  p.workflowStatus = judged.workflow;
  if (judged.status === 'pass') {
    p.patentStatus = 'cleared';
    return {status: 'pass', stage: 'patent'};
  }
  // 2026-12-21 用户定调：外观看图 A/B/C（含存疑/错配）不再 paused/manual 停住，
  // 风险等级原样写进 patentImage/patentDesignLevels，由 gradeCandidate 记为已核实风险结论（不扣证据等级）。
  p.patentStatus = 'graded';
  return {
    status: 'manual',
    stage: 'patent',
    reason: p.patentImage.visionFailures?.length
      ? `图搜在权命中 ${blocking.length} 件；视觉复核调用失败 ${p.patentImage.visionFailures.length} 件（${String(p.patentImage.visionFailures[0].error).slice(0, 80)}），不是自定上限；按证据缺口继续不直接暂停`
      : judged.reason,
    reasonCodes: [judged.levels?.length ? 'PATENT_IMAGE_RISK' : 'PATENT_IMAGE_PARTIAL'],
  };
}
