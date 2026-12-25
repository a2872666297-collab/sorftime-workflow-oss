// run-keyword-patent-steps.mjs — 关键词专利闸的检索/法律风险/结果归档子步骤（从 run-keyword-patent.mjs 拆出，行为不变）
import {countNewHits, summarizeSearchLog} from './ip-depth-search.mjs';
import {expandKeywordSearch} from './keyword-patent-depth.mjs';
import {checkStatusConflicts} from './patent-status-conflict.mjs';
import {handleStrongUtilityBlocking} from './keyword-patent-utility-branch.mjs';

export async function searchKeywordHits(ctx, p, {word, DEPTH}) {
  const {
    SITE,
    PATENT_DENSE_MAX,
    FUNNEL,
    log,
    headWords,
    guardedCall,
    recordEvidence,
    CREDIT_PER_TOOL,
    stats,
    patentCountriesFor,
    isBudgetStopError: isBudgetStop,
  } = ctx;
  const country = p.patentCountries ?? patentCountriesFor(SITE);
  const attempts = [];
  // 2026-12-22 深度接线：每次检索（主词/兜底/翻页/标题短语/申请人）都记一行，
  // FTO 底稿据此如实写检索范围（没跑过的角度不能写已查）。
  const searchLog = [];
  const seenNos = new Set();
  let wordUsed = word;
  let raw;
  let list;
  const noteSeen = (l) => {
    const added = countNewHits(seenNos, Array.isArray(l) ? l : []);
    return added;
  };
  const runSearch = async (kw, {page = 1, kind = 'keyword'} = {}) => {
    const args = page > 1 ? {keyword: kw, country, page_index: page} : {keyword: kw, country};
    // 第 1 页保持旧写法（静态守卫按这个字面量看"货名 + 站点受理局"）；翻页才加 page_index。
    const r =
      page > 1
        ? await guardedCall('patent_search_from_keyword', {keyword: kw, country, page_index: page})
        : await guardedCall('patent_search_from_keyword', {keyword: kw, country});
    const l = r?.data ?? r?.data?.Data ?? r?.Data ?? [];
    const hits = Array.isArray(l) ? l.length : 0;
    // 每次检索（含兜底词/扩展词/翻页）都进证据账本：各自 raw、各自 60 积分，别只记最后一次
    try {
      recordEvidence({
        asin: p.asin,
        tool: 'patent_search_from_keyword',
        args,
        response: r,
        cost: CREDIT_PER_TOOL.patent_search_from_keyword ?? 60,
        runId: stats().runId,
        note:
          kw === word && kind === 'keyword'
            ? 'blueocean keyword'
            : kind === 'fallback'
              ? 'blueocean keyword fallback'
              : `blueocean keyword ${kind}${page > 1 ? ` p${page}` : ''}`,
      });
    } catch {
      /* 留痕失败不拦判定 */
    }
    return {r, l, hits};
  };
  const first = await runSearch(word);
  raw = first.r;
  list = first.l;
  attempts.push({keyword: word, hits: first.hits});
  searchLog.push({kind: 'keyword', keyword: word, page: 1, hits: first.hits, newHits: noteSeen(first.l)});
  // 2026-12-20 兜底：货名 5 词回 No data available 时，换核心词重查：先试主词 adKeyword，再试货名前 2 个实词；
  // 不论成败都把尝试过的词与原因写进 p.patentKeywordFallback（无数据不能当干净）。
  if (!Array.isArray(list) || list.length === 0) {
    const fallbacks = [];
    const adKw = String(p.adKeyword ?? '').trim();
    if (adKw && adKw !== word) fallbacks.push(adKw);
    try {
      const two = headWords(String(p.title ?? ''), {brand: p.brand ?? null, maxWords: 2}).join(' ');
      if (two && two !== word && !fallbacks.includes(two)) fallbacks.push(two);
    } catch {
      /* 取不到短词就不试 */
    }
    for (const fb of fallbacks) {
      try {
        const rr = await runSearch(fb, {kind: 'fallback'});
        attempts.push({keyword: fb, hits: rr.hits});
        searchLog.push({
          kind: 'fallback',
          keyword: fb,
          page: 1,
          hits: rr.hits,
          newHits: noteSeen(rr.l),
        });
        if (Array.isArray(rr.l) && rr.l.length > 0) {
          raw = rr.r;
          list = rr.l;
          wordUsed = fb;
          break;
        }
      } catch (e) {
        if (isBudgetStop(e)) throw e;
        attempts.push({keyword: fb, error: String(e?.message ?? e).slice(0, 120)});
        searchLog.push({kind: 'fallback', keyword: fb, page: 1, error: String(e?.message ?? e).slice(0, 120)});
      }
    }
  }
  const emptySearch = !Array.isArray(list) || list.length === 0;

  // 2026-12-22 深度接线：仅 deep / max 才花这笔钱；实现在 keyword-patent-depth.mjs
  // （翻页 / 标题短语 / 同一申请人 / 去重合并，多轮都记 searchLog）。
  const expanded = await expandKeywordSearch({
    p,
    depth: DEPTH,
    wordUsed,
    list,
    searchLog,
    runSearch,
    noteSeen,
    isBudgetStop,
  });
  if (expanded.changed) {
    list = expanded.list;
    raw = {data: list};
  }
  p.patentIpDepth = DEPTH.key;
  p.patentSearchLog = searchLog;
  p.patentSearchExpansion = summarizeSearchLog(searchLog);
  // 2026-12-22 深度：deep/max 把关键词命中里的 USD 外观也列出来（designExtra）。
  // 只记录事实，不假装已经做过图搜/视觉比对；FTO 底稿会把未做视觉复核写进缺口。
  if (DEPTH.designExtra) {
    const allDesignRows = (Array.isArray(list) ? list : [])
      .filter((h) => /^USD\d+S/i.test(String(h?.publication_no ?? '')))
      .map((h) => ({
        no: String(h.publication_no),
        title: String(h.title ?? '').slice(0, 120),
        date: h.publication_date ?? null,
        applicant: h.applicant ?? null,
      }));
    if (allDesignRows.length) {
      p.patentKeywordDesigns = allDesignRows.slice(0, 20);
      p.patentKeywordDesignsTotal = allDesignRows.length;
    }
  }
  if (expanded.changed) {
    log(
      `   专利扩展检索 ${p.asin}：深度 ${DEPTH.key}，共 ${searchLog.length} 次检索（含翻页/标题短语/申请人），去重后命中 ${list.length} 条`,
    );
  }

  if (wordUsed !== word) {
    p.patentKeywordFallback = {
      original: word,
      used: wordUsed,
      attempts,
      reason: '原词「' + word + '」检索无数据，改查「' + wordUsed + '」',
    };
    p.patentKeyword = wordUsed;
    log('   专利检索：' + p.asin + ' 原词「' + word + '」无数据，改用「' + wordUsed + '」命中 ' + list.length + ' 条');
  } else if (emptySearch) {
    p.patentKeywordFallback = {
      original: word,
      used: null,
      attempts,
      reason: '原词「' + word + '」检索无数据' + (attempts.length > 1 ? '，兜底词重查也无数据' : '，无可用兜底词'),
    };
    log(
      '   专利检索：' +
        p.asin +
        ' 原词「' +
        word +
        '」无数据' +
        (attempts.length > 1 ? '，兜底词也无数据' : '') +
        '，按没核处理',
    );
  }
  FUNNEL.patentKeywordChecked += 1;
  const patentRaw = Array.isArray(list) ? {data: list} : raw;
  if (Array.isArray(list)) {
    p.patentHits = list.length;
    const checkedAt = new Date().toISOString();
    p.patentKeywordCheckedAt = checkedAt;
    const coreTokens = String(p.title ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !['with', 'for', 'and', 'the', 'set', 'pack', 'pcs', 'inch'].includes(w))
      .slice(0, 6);
    p.patentSample = list.slice(0, 5).map((x) => {
      const title = String(x?.title ?? '');
      const no = x?.publication_no ?? null;
      const hitWord = coreTokens.find((w) => title.toLowerCase().includes(w)) ?? null;
      return {
        no,
        title: title.slice(0, 80),
        date: x?.publication_date ?? null,
        office: no ? (String(no).match(/^[A-Z]{2}/)?.[0] ?? null) : null,
        wordHit: hitWord,
        checkedAt,
        keyword: wordUsed,
        diveStatus: '未核实',
      };
    });
    p.patentRelevant = p.patentSample.some((x) => x.wordHit);
  }
  p.patentDense = p.patentHits !== null && p.patentHits >= PATENT_DENSE_MAX;
  p.patentFlagged = p.patentDense || p.patentRelevant;
  return {list, patentRaw};
}

export async function evaluateKeywordLegalRisk(ctx, p, {DEPTH, patentRaw}) {
  const {
    PATENT_LEGAL_LOOKUPS,
    hitsFromResponse,
    buildPatentRelevanceInput,
    runLocalTask,
    patentRelevanceMap,
    summarizePatentRelevance,
    patentLegalVerdict,
    log,
  } = ctx;
  // 关键词命中先用 AI 读标题筛相关性，只对相关命中核法律状态（无相关不花钱；默认全部相关命中都核，2026-12-21 用户定调）。
  // AI 没跑成（没模型/超时）就退回标题实词口径，不把"没判到"当成"无关"。
  let relevanceByNo = null;
  if (PATENT_LEGAL_LOOKUPS > 0 && patentRaw) {
    try {
      const parsed = hitsFromResponse(patentRaw, {tool: 'patent_search_from_keyword'});
      if (parsed.dataAvailable) {
        const prepared = buildPatentRelevanceInput(p.title, parsed.hits);
        if (prepared.input.hits.length) {
          const res = await runLocalTask('patent-relevance', prepared.input);
          if (res?.ok) {
            const map = patentRelevanceMap(res, prepared.byId);
            const summary = summarizePatentRelevance({byId: prepared.byId, map, res, hits: parsed.hits});
            if (summary.applied) {
              relevanceByNo = map;
              p.patentRelevanceReview = summary;
              log(
                `   专利相关性 ${p.asin}：AI 读了 ${summary.judged} 条标题（同品 ${summary.same} / 相关 ${summary.related} / 无关 ${summary.unrelated}）`,
              );
            }
          } else {
            p.patentRelevanceReview = {
              applied: false,
              reason: 'AI 相关性复核没跑成，退回标题实词口径',
              errors: Array.isArray(res?.errors) ? res.errors.slice(0, 2) : [],
            };
          }
        }
      }
    } catch (e) {
      p.patentRelevanceReview = {
        applied: false,
        reason: `AI 相关性复核出错，退回标题实词口径：${String(e?.message ?? e).slice(0, 80)}`,
      };
    }
  }
  // 2026-12-21 用户定调：同品再多也先把本轮允许的最相关几件核掉，不再因为“核不完”一件都不核。
  // 没轮到的件由 patentLegalVerdict 的 strongPending 如实记缺口，继续后续阶段并按等级出候选。
  let risk = null;
  if (PATENT_LEGAL_LOOKUPS > 0 && patentRaw) {
    risk = await patentLegalVerdict(patentRaw, {
      maxLookups: PATENT_LEGAL_LOOKUPS,
      productTitle: String(p.title ?? ''),
      relevanceByNo,
      knownLookups: Array.isArray(p.patentKnownLookups) ? p.patentKnownLookups : [],
    });
  }
  p.patentRisk = risk
    ? {
        level: risk.riskLevel,
        hits: risk.hits,
        verified: risk.verified,
        failures: risk.failures,
        reason: risk.reason,
        unrelatedLookups: risk.unrelatedLookups ?? 0,
        unrelatedBlocking: risk.unrelatedBlocking ?? 0,
        unrelatedExpired: risk.unrelatedExpired ?? 0,
        unrelatedRows: risk.unrelatedRows ?? [],
        lookedUp: risk.lookedUp ?? [],
        weakBlockingNos: Array.isArray(risk.weakBlockingNos) ? risk.weakBlockingNos : undefined,
      }
    : null;
  // deep/max：法律状态说"过期"但预估到期日在未来时，去公开专利页再读一次（免费，不花积分）。
  // 只记录冲突与公开页说了什么，不擅自按哪一边判；拿不到就照实写核对失败。
  if (DEPTH.verifyConflicts && Array.isArray(risk?.lookedUp) && risk.lookedUp.length) {
    try {
      p.patentStatusConflicts = await (ctx.checkStatusConflicts ?? checkStatusConflicts)(risk.lookedUp, {
        log,
      });
    } catch (e) {
      p.patentStatusConflicts = [];
      p.patentStatusConflictError = String(e?.message ?? e).slice(0, 120);
    }
  }
  p.patentKeywordLevel = risk?.riskLevel ?? 'unknown';
  p.patentWeakHits = risk?.weakHits ?? 0;
  p.patentWeakPending = risk?.weakPending ?? 0;
  p.patentWeakSamples = risk?.weakSamples ?? [];
  p.patentStrongPending = risk?.strongPending ?? 0;
  p.patentNoHits = (p.patentHits ?? 0) === 0;
  return risk;
}

export async function resolveKeywordPatentOutcome(ctx, p, {DEPTH, list, risk}) {
  const {
    FUNNEL,
    UTILITY_REVIEW,
    log,
    claimsFromPdf,
    evidenceDir,
    splitClaims,
    featureOverlap,
    recordEvidence,
    stats,
    runUtilityReview,
    isBudgetStopError: isBudgetStop,
    workflowStatusOf,
    keywordPatentNoRelevantReason,
    PATENT_LEGAL_LOOKUPS,
  } = ctx;
  if (risk?.blocked) {
    // 发明/实用新型先看权利要求；外观在权仍交给后续的视觉分级/拦截。
    if ((risk.strongBlockingDesign ?? 1) === 0 && (risk.strongBlockingUtility ?? 0) > 0) {
      // 2026-12-21 复核更正：在权只说明专利还有效，不等于这个商品侵权。
      // 自动第二遍（或可选人工）明确“有对应特征”才淘汰；明确“无对应技术特征”才 cleared。
      // 2026-12-22 深度接线：读几件权利要求由 --ip-depth 的 blueoceanClaimsTop 决定（quick 2 / standard 2 = 接线前 / deep 10 / max 全部）；
      // 实现在 keyword-patent-utility-branch.mjs（权利要求抽取、全部独立权利要求、自动第二遍、淘汰/缺口）。
      return handleStrongUtilityBlocking({
        p,
        risk,
        depth: DEPTH,
        utilityReview: UTILITY_REVIEW,
        funnel: FUNNEL,
        log,
        claimsFromPdf,
        evidenceDir,
        splitClaims,
        featureOverlap,
        recordEvidence,
        stats,
        runUtilityReview,
        isBudgetStop,
        workflowStatusOf,
      });
    }
    FUNNEL.keywordBlocked += 1;
    p.patentConfirmedBlocking = true;
    p.patentStatus = 'paused';
    return {status: 'paused', stage: 'keyword', reason: risk.reason};
  }
  const noRelevant = keywordPatentNoRelevantReason(risk);
  if (noRelevant) {
    // 2026-12-21 用户定调：标题级审阅无相关就是本轮结论，带“可能有漏检”的定语通过；
    // 不再写成“专利没查清/证据缺口”，也不降低证据等级。
    p.patentStatus = 'cleared';
    p.patentKeywordLevel = 'low';
    if (p.patentRisk) p.patentRisk.level = 'low';
    p.patentNoRelevant = true;
    p.patentKeywordNote = noRelevant;
    return {status: 'pass', stage: 'keyword'};
  }
  // 2026-12-20：区分「没拿到可用数据」（非数组）与「数据可用但 0 命中」（空数组）；
  // 没拿到数据 / 状态核实失败写成等级缺口继续；0 命中与只初筛也是未知缺口。
  const noUsableData = !Array.isArray(list);
  const noUsableRisk = PATENT_LEGAL_LOOKUPS > 0 && risk === null;
  if (noUsableData || noUsableRisk) {
    p.patentStatus = 'manual';
    return {
      status: 'manual',
      stage: 'keyword',
      reason: risk?.reason || '专利检索没拿到可用数据/状态没核完，按没核处理',
    };
  }
  // 到了自定上限、或状态核实失败但已经拿到部分结果：不在本关多记一条通用缺口，
  // 由 gradeCandidate 统一写成一条 PATENT_WEAK（自定上限 / 接口失败分开说），避免重复扣级。
  if ((p.patentStrongPending ?? 0) > 0 || (p.patentWeakPending ?? 0) > 0 || (risk?.failures ?? 0) > 0) {
    p.patentStatus = 'graded';
  } else if (!p.patentStatus) {
    // 只有明确的弱相关备注才是 cleared_with_notes；无相关走上面的 cleared 分支，已是结论。
    p.patentStatus = (p.patentWeakHits ?? 0) > 0 ? 'cleared_with_notes' : 'cleared';
  }
  if (p.patentDense) log(`   专利：${p.asin} 命中 ${p.patentHits} 条，沉底待核（不砍）`);
  return {status: 'pass', stage: 'keyword'};
}
