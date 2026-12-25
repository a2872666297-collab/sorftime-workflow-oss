// run-deps.mjs — 蓝海主程序的运行期依赖加载（2026-12-18 从 blueocean.mjs 拆出；加载顺序不变）
import {mod} from './run-paths.mjs';

export async function loadRuntimeDeps() {
  const {startRun, guardedCall, stats, CREDIT_PER_TOOL, isBudgetStopError} = await import(
    mod('selection-engine/platforms/core/budget.mjs')
  );
  const {beginSpan, endSpan} = await import(mod('selection-engine/runtime/trace.mjs'));
  // 平台一律走注册表（platforms/index.mjs）：上层只按能力名调用，不写平台路径——换平台不改这里。
  // 能力名对应平台模块的哪个导出，收在 platforms/amazon/adapter.mjs 里（协议强制"只引用、不包新逻辑"）。
  const {getAdapter} = await import(mod('selection-engine/platforms/index.mjs'));
  const {callCapability} = await import(mod('selection-engine/platforms/core/protocol.mjs'));
  const amazonAdapter = await getAdapter('amazon');
  const {isKnownBrand} = await import(mod('selection-engine/knowledge/known-brands.mjs'));
  const {adBillLabel} = await import(mod('selection-engine/programs/blueocean/report.mjs'));
  const {funnelCounts} = await import(mod('selection-engine/programs/blueocean/funnel.mjs'));
  const {canSpend, runBatches, poolFrom} = await import(mod('selection-engine/programs/blueocean/queue.mjs'));
  const {
    attemptSignature,
    readAttemptLedger,
    readAttemptSeeds,
    appendAttemptLedger,
    ensureAttemptLedgerWritable,
    blockingNoProgressAttempt,
    trailingStartedCount,
  } = await import(mod('selection-engine/runtime/progress-ledger.mjs'));
  const {grantEntryGate, transferEntryGate, hasEntryGate, assertQualifiedCandidate, assertOnlyReordered} = await import(
    mod('selection-engine/programs/blueocean/qualification.mjs')
  );
  const {collectAdBill, adBillVerdict} = await import(mod('selection-engine/programs/blueocean/ad-audit.mjs'));
  const {runTask: runLocalTask, blueoceanCategoryRankInput} = await import(mod('selection-engine/local/tasks.mjs'));
  const {
    sameGoodsVerdict,
    patentLegalVerdict,
    patentStateOf,
    SAME_GOODS_LINES,
    buildPatentRelevanceInput,
    patentRelevanceMap,
    summarizePatentRelevance,
    keywordPatentNoRelevantReason,
  } = await import(mod('selection-engine/programs/blueocean/screening.mjs'));
  // 外观图搜闸（2026-12-11）：复用 compliance 的 IP 筛查，图搜 + 逐件核法律状态
  const {screenIpRisk, hitsFromResponse} = await import(mod('selection-engine/compliance/ip-check.mjs'));
  const {headWords, imageRivalStructure, sameStyleKind} = await import(mod('selection-engine/audit/same-style.mjs'));
  // 算账闭环：复用深挖同一套成本表（1688 报价 → 关税 → 头程 → 佣金/履约/退货 → 毛利）
  const {accountPick, accountVerdict, strictAccountGate, commercialBudgetVerdict, landedUnitCost, amazonAdapterFor} =
    await import(mod('selection-engine/programs/blueocean/account.mjs'));
  const {gradeCandidate} = await import(mod('selection-engine/programs/blueocean/grade.mjs'));
  // 多子体候选月销（2026-12-17）：列子体 → 查子体 variation_sales_trend（单候选最多 8 个）→ 最高月销代表候选
  const {resolveBlueoceanChildSales, MAX_CHILD_TREND_LOOKUPS} = await import(
    mod('selection-engine/programs/blueocean/child-sales.mjs')
  );
  // 商标/版权没有接口：人工签收文件不到，就不许叫"可做"
  const {recordEvidence, findEvidence, evidenceDir, EVIDENCE_ROOT} = await import(
    mod('selection-engine/programs/blueocean/evidence.mjs')
  );
  const {claimsFromPdf} = await import(mod('selection-engine/programs/blueocean/claims-pdf.mjs'));
  const {splitClaims, featureOverlap} = await import(mod('selection-engine/programs/blueocean/claims.mjs'));
  const {resolveVisionProvider, callVision} = await import(
    mod('selection-engine/programs/blueocean/vision-review.mjs')
  );
  const {visionAvailable, visionCompare} = await import(mod('selection-engine/programs/blueocean/vision.mjs'));
  const {designLevelFromVision, evidenceStatusOf, aiReviewStatusOf, workflowStatusOf} = await import(
    mod('selection-engine/programs/blueocean/patent-investigate.mjs')
  );
  const {judgeHighRiskDesign} = await import(mod('selection-engine/programs/blueocean/design-decision.mjs'));
  const {applyBridgeVision, applyApiVision, writeBridgeRequest} = await import(
    mod('selection-engine/programs/blueocean/vision-apply.mjs')
  );
  const {recordScreenEvidence, collectVisionComparisons} = await import(
    mod('selection-engine/programs/blueocean/patent-image-evidence.mjs')
  );
  const {searchTrademarks, assessTrademarkHits, suggestedNiceClasses} = await import(
    mod('selection-engine/compliance/uspto-trademark.mjs')
  );
  const {decide} = await import(mod('selection-engine/programs/blueocean/dual-track.mjs'));
  const {ipManualOf, IP_MANUAL_DIR} = await import(mod('selection-engine/programs/blueocean/ip-manual.mjs'));
  const {fromProductDetail} = await import(mod('selection-engine/programs/select/adapters/amazon.mjs'));
  // 2026-12-10 用户定调：把老选品那两层拦截接回蓝海这条线（之前蓝海的候选里混进了"战术皮革钥匙扣"）
  const {sellerTabooReasons} = await import(mod('selection-engine/programs/select/seller-taboos.mjs'));
  const {directionWords} = await import(mod('selection-engine/programs/select/direction-words.mjs'));
  const {sellerSenseGate, sellerSenseSummary, SELLER_SENSE_LEDGER, rankCandidatesLocally} = await import(
    mod('selection-engine/programs/select/flow.mjs')
  );

  return {
    startRun,
    guardedCall,
    stats,
    CREDIT_PER_TOOL,
    isBudgetStopError,
    beginSpan,
    endSpan,
    getAdapter,
    callCapability,
    amazonAdapter,
    isKnownBrand,
    adBillLabel,
    funnelCounts,
    canSpend,
    runBatches,
    poolFrom,
    attemptSignature,
    readAttemptLedger,
    readAttemptSeeds,
    appendAttemptLedger,
    ensureAttemptLedgerWritable,
    blockingNoProgressAttempt,
    trailingStartedCount,
    grantEntryGate,
    transferEntryGate,
    hasEntryGate,
    assertQualifiedCandidate,
    assertOnlyReordered,
    collectAdBill,
    adBillVerdict,
    runLocalTask,
    runUtilityReview: (input) => runLocalTask('patent-utility-review', input),
    blueoceanCategoryRankInput,
    sameGoodsVerdict,
    patentLegalVerdict,
    patentStateOf,
    SAME_GOODS_LINES,
    buildPatentRelevanceInput,
    patentRelevanceMap,
    summarizePatentRelevance,
    keywordPatentNoRelevantReason,
    screenIpRisk,
    hitsFromResponse,
    headWords,
    imageRivalStructure,
    sameStyleKind,
    accountPick,
    accountVerdict,
    strictAccountGate,
    commercialBudgetVerdict,
    landedUnitCost,
    amazonAdapterFor,
    gradeCandidate,
    resolveBlueoceanChildSales,
    MAX_CHILD_TREND_LOOKUPS,
    recordEvidence,
    findEvidence,
    evidenceDir,
    EVIDENCE_ROOT,
    claimsFromPdf,
    splitClaims,
    featureOverlap,
    resolveVisionProvider,
    callVision,
    visionAvailable,
    visionCompare,
    designLevelFromVision,
    evidenceStatusOf,
    aiReviewStatusOf,
    workflowStatusOf,
    judgeHighRiskDesign,
    applyBridgeVision,
    applyApiVision,
    writeBridgeRequest,
    recordScreenEvidence,
    collectVisionComparisons,
    searchTrademarks,
    assessTrademarkHits,
    suggestedNiceClasses,
    decide,
    ipManualOf,
    IP_MANUAL_DIR,
    fromProductDetail,
    sellerTabooReasons,
    directionWords,
    sellerSenseGate,
    sellerSenseSummary,
    SELLER_SENSE_LEDGER,
    rankCandidatesLocally,
  };
}
