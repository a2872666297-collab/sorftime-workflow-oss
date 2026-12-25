// fto-triage-section-parts.mjs — FTO triage 子表构建（TRO 证据 / 检索范围 / 律师问题 / 下一步）
// （从 fto-triage-sections.mjs 拆出，行为不变）
import {numOrNull, s} from './fto-triage-facts.mjs';
import {summarizeSearchLog} from './ip-depth-search.mjs';

export function buildTroRows(candidate, f) {
  const {brand, today, judged, hitsTotal, relatedRows, activeRelated, expiredRelated, unresolvedRelated} = f;
  const {relatedCount, unrelatedCount, strongPending, img, designHits, designVerified, designBlocking} = f;
  const {blockingRows, blockingReviewed, visionA, visionB, visionC, allFiguresReviewed, secondPass} = f;
  const {unverifiedDesign, keywordUsed, statusLooked, keywordDate, designDate, ownBrandRows} = f;

  // ── TRO / 临时禁令风险证据表（只列已核事实与缺口，不预测概率）──
  const troRows = [
    {
      item: '关键词专利：相关且仍在权',
      date: keywordDate ?? '未记录',
      fact:
        activeRelated.length > 0
          ? `${activeRelated.length} 件：${activeRelated.map((r) => r.no || r.title).join('、')}`
          : expiredRelated.length || relatedRows.length || judged
            ? `0 件（命中 ${hitsTotal ?? judged} 条；AI 判相关 ${relatedCount} / 无关 ${unrelatedCount}；相关命中已核状态：${
                expiredRelated.length ? `${expiredRelated.length} 条已过期` : '见明细'
              }）`
            : '未查到记录',
      source: keywordUsed
        ? statusLooked
          ? 'Sorftime patent_search_from_keyword / patent_request'
          : 'Sorftime patent_search_from_keyword'
        : '无（未做关键词检索）',
      meaning: activeRelated.length
        ? '存在相关在权命中：上架即暴露在投诉/TRO 风险下，需律师或改款'
        : '没有相关在权实用专利进入 claim chart；过期状态仍以官方记录/律师核对为准',
    },
    {
      item: '关键词专利：未核 / 状态矛盾',
      date: keywordDate ?? '未记录',
      fact:
        strongPending + unresolvedRelated.length > 0
          ? `未核 ${strongPending + unresolvedRelated.length} 条`
          : `0 条${numOrNull(candidate.patentRisk?.failures) !== null ? `（核验失败 ${numOrNull(candidate.patentRisk?.failures)} 次）` : '（未核/失败记录：无）'}`,
      source: keywordUsed ? '候选专利判定记录' : '无（未做关键词检索）',
      meaning: '未核不等于无关；若存在未核命中应先补核',
    },
    {
      item: '外观设计专利：在权命中',
      date: designDate ?? '未记录',
      fact:
        designBlocking > 0
          ? `${designBlocking} 件：${blockingRows.map((h) => h.no).join('、')}；视觉复核 ${blockingReviewed}/${designBlocking}（C ${visionC.length} / A ${visionA.length} / B ${visionB.length}）`
          : designBlocking === 0
            ? '0 件'
            : img
              ? '未记录'
              : '未做外观图搜',
      source: img ? 'Sorftime patent_search_from_image / patent_request + 视觉比对' : '无（未做外观图搜）',
      meaning:
        designBlocking > 0
          ? `在权外观命中存在；视觉初判 ${visionA.length || visionB.length || visionC.length ? `C ${visionC.length} / A ${visionA.length} / B ${visionB.length}` : '未分级'}${secondPass ? '（含第二遍）' : '（单遍）'}${allFiguresReviewed ? '' : '、未看全套附图'}；${visionA.length || visionB.length ? '有 A/B 命中需律师/改款' : '初判错配不等于无专利风险、不能排除 TRO 风险'}`
          : '没有在权外观命中记录；不等于无外观风险',
    },
    {
      item: '外观设计专利：覆盖缺口',
      date: designDate ?? '未记录',
      fact: !img
        ? '未做外观图搜'
        : `${designHits === null ? '外观命中数未记录' : `命中 ${designHits} 条`}，核了 ${designVerified ?? 0} 条状态${
            unverifiedDesign ? `，${unverifiedDesign} 条未核` : ''
          }；${allFiguresReviewed ? '已看全套附图' : '每件仅用搜索命中的附图（未取全套）'}`,
      source: img ? '候选 patentImage / visionReview' : '无（未做外观图搜）',
      meaning: '未核命中与未看附图不能当无专利风险；补查或律师复核前按待核处理',
    },
    {
      item: '诉讼 / TRO / 权利人执法历史',
      date: '未检索',
      fact: '未检索（没有可用诉讼/TRO 数据源，未假装查过）',
      source: '无',
      meaning: '无法据此判断对方是否发起过 TRO 或诉讼；需律师/商业数据库补查',
    },
    {
      item: '品牌与商标',
      date: today,
      fact: `列表品牌 ${brand ?? '缺'}（竞品，不能复用）；拟用自有品牌 ${
        ownBrandRows.length
          ? ownBrandRows
              .map(
                (b) =>
                  `${b.brand ?? '?'}（${b.ok ? (b.exactLive.length ? '同名在册' : b.liveCount ? `近似 ${b.liveCount} 条` : '本次未检出同名') : b.conflict ? '同名冲突' : '没查成'}）`,
              )
              .join('、')
          : '未提供，未查'
      }`,
      source: ownBrandRows.length ? '美国商标公开检索（不是 clearance）' : '无（未提供拟用品牌，未查）',
      meaning: '不得复用竞品品牌/logo；自有品牌未查或近似命中时需换名/律师核',
    },
    {
      item: '实物与商品状态',
      date: today,
      fact: `${candidate.ftoStructureConfirmed === true ? '结构已确认' : '未拆实物，结构与材料未确认'}；选品阶段（未上架）`,
      source: '候选主图 / 标题 / 供应商信息',
      meaning: '标题与主图只能作弱证据；拿样确认前不能下结构相关结论',
    },
  ];
  return troRows;
}

export function buildSearchScope(candidate, f) {
  const {relatedRows, img, designHits, designVerified, allFiguresReviewed, unverifiedDesign, keywordUsed} = f;
  const {statusLooked, keywordDate, designDate} = f;

  // ── 检索范围与没查什么（2026-12-22：按本轮实际跑过的检索记录动态写）──
  const searchSummary = summarizeSearchLog(Array.isArray(candidate.patentSearchLog) ? candidate.patentSearchLog : []);
  const expanded = searchSummary.expanded ?? [];
  const phraseExpanded = expanded.filter((x) => !x.error && (x.kind === 'title_phrase' || x.kind === 'ad_keyword'));
  const applicantExpanded = expanded.filter((x) => !x.error && x.kind === 'applicant');
  const toolsUsed = [];
  if (keywordUsed) {
    const bits = [];
    if (searchSummary.attempts > 0) {
      bits.push(`${searchSummary.queries} 个检索词、${searchSummary.attempts} 次检索`);
      if (searchSummary.errors > 0) bits.push(`另有 ${searchSummary.errors} 次调用失败`);
      if (searchSummary.didPages) bits.push(`翻到第 ${searchSummary.pages} 页`);
      if (phraseExpanded.length) bits.push(`标题短语扩展 ${phraseExpanded.length} 个`);
      if (applicantExpanded.length) bits.push(`申请人扩展 ${applicantExpanded.length} 个`);
      toolsUsed.push(`Sorftime patent_search_from_keyword（${bits.join('，')}）`);
    } else if ((searchSummary.attemptedTotal ?? 0) > 0) {
      toolsUsed.push(`Sorftime patent_search_from_keyword（${searchSummary.attemptedTotal} 次调用均失败）`);
    } else {
      toolsUsed.push('Sorftime patent_search_from_keyword（单页，旧记录未记扩展日志）');
    }
  }
  if (img) toolsUsed.push('Sorftime patent_search_from_image');
  if (statusLooked) toolsUsed.push('Sorftime patent_request（按件计费）');
  const designCoverageLine = !img
    ? '外观图搜未做；没有外观状态核验与附图比对'
    : designHits === null
      ? `外观命中数未记录，已核状态 ${designVerified ?? 0} 条；${allFiguresReviewed ? '已看全套附图' : '未取全套附图逐张比对'}`
      : `外观 ${designHits} 条命中中已核状态 ${designVerified ?? 0} 条${
          unverifiedDesign ? `，${unverifiedDesign} 条未核` : ''
        }；${allFiguresReviewed ? '已看全套附图' : '未取全套附图逐张比对'}`;
  const notSearched = ['语义同义词扩展检索（未做；只做标题词面短语扩展）'];
  if (!searchSummary.didTitlePhrase && !searchSummary.didAdKeyword) notSearched.push('标题短语扩展检索（未做）');
  if (!searchSummary.didApplicant) notSearched.push('申请人扩展检索（未做）');
  if (!searchSummary.didPages) notSearched.push('翻页检索（本轮只查了第 1 页）');
  for (const fail of searchSummary.failed ?? []) {
    notSearched.push(`失败未补的检索：${fail.kind}「${fail.keyword ?? '?'}」第 ${fail.page ?? 1} 页（${fail.error}）`);
  }
  notSearched.push(
    'CPC 分类号扩展检索（Sorftime 专利检索接口不支持按 CPC 过滤）',
    '同族扩展检索（专利详情回包没有同族字段）',
    '审查历史、诉讼、PTAB/IPR、转让与维持费官方记录',
    designCoverageLine,
    '非美国法域（制造地、欧盟/英国等）',
    '商标图形、普通法、州法权利',
    '商业专利数据库与上游连接器（未接入，不假装查过）',
  );
  const searchScope = {
    tools: toolsUsed.length ? toolsUsed.join('、') : '未做专利检索（没有检索记录）',
    keyword: keywordUsed ? s(candidate.patentKeyword) || null : null,
    searchDate:
      [keywordDate ? `关键词 ${keywordDate}` : null, designDate ? `外观 ${designDate}` : null]
        .filter(Boolean)
        .join('；') || '未检索（无日期记录）',
    relatedStatuses: relatedRows.map((r) => ({no: r.no, status: r.status})),
    depth: s(candidate.patentIpDepth) || null,
    attempts: searchSummary.attempts || null,
    expanded,
    notSearched,
    note: '美国站销售/许诺销售/进口为本次 triage 假设范围（35 U.S.C. §271(a) 所列行为）；制造地未查。',
  };
  return searchScope;
}

export function buildOpenQuestions(f) {
  const {title, aiApplied, judged, expiredRelated, img, designBlocking, blockingRows, visionA, visionB} = f;
  const {visionC, allFiguresReviewed, secondPass, unverifiedDesign, brandChecked} = f;

  // ── 待律师问题清单 ──
  const openQuestions = [];
  if (expiredRelated.length) {
    openQuestions.push(
      `${expiredRelated
        .map((r) => r.no)
        .filter(Boolean)
        .join(
          '、',
        )} 的官方状态为已过期（Sorftime patent_request）；是否还有同族、继续申请/分案/复审仍在权？其权利要求是否覆盖本品（${title || '该商品'}）？`,
    );
  }
  if (!aiApplied && judged > 0) {
    openQuestions.push(
      '关键词相关性退回标题实词口径：哪些命中与本品同品类/同功能？是否需要在律师或 AI 复核后补核状态？',
    );
  }
  if ((designBlocking ?? 0) > 0) {
    openQuestions.push(
      `外观在权 ${blockingRows.map((h) => h.no).join('、')}：视觉初判 C ${visionC.length} / A ${visionA.length} / B ${visionB.length}${
        secondPass ? '（已做第二遍独立确认）' : '（单遍，缺第二遍独立确认）'
      }${allFiguresReviewed ? '' : '、未看全套附图'}${
        visionB.length ? '；B 级需律师判断' : ''
      }${visionA.length ? '；A 级需改款/律师' : ''}；是否需普通观察者/整体外观分析？${unverifiedDesign ?? 0} 条未核外观命中是否需扩查？`,
    );
  } else if (!img) {
    openQuestions.push('外观图搜未做（没有记录）：是否需补做外观图搜/律师确认覆盖范围？');
  } else {
    openQuestions.push('外观图搜没有在权命中记录：是否需补做全套图搜/律师确认覆盖范围？');
  }
  openQuestions.push(
    '若后续发现相关在权实用/发明专利：逐特征 claim chart 的字面比对、等同原则、审查历史禁反言、无效分析由律师判断。',
  );
  openQuestions.push(
    '对方权利人的执法/诉讼/TRO 历史、专利转让与维持费状态、是否存在可获得的许可：需律师或商业数据库核查。',
  );
  openQuestions.push(
    brandChecked
      ? '拟用自有品牌在公开库的近似商标是否构成混淆？图形、普通法、各州权利未查；注册前需律师/商标代理人核。'
      : '拟用自有品牌尚未提供：提供后先做公开库 knockout，再评估近似/混淆与类别（图形、普通法、各州权利未查）。',
  );
  openQuestions.push(
    '已接触上述具体专利；继续上架/销售的故意侵权风险与后续书面路径（意见书/设计规避/许可）需律师确认。',
  );
  openQuestions.push('非美国法域（制造地、其他销售国）与美国海关/平台投诉风险未做；如需跨境销售需当地律师。');
  return openQuestions;
}

export function buildNextSteps(f) {
  const {designBlocking, ownBrandRows} = f;

  const nextSteps = [
    '先拿样确认实物结构、材料、尺寸与工艺，再把结构确认结果回填；未确认前不要下大单/开模。',
    ownBrandRows.length
      ? '自有品牌商标按公开库结果处理：同名在册就换名；近似命中交律师/商标代理人核。'
      : '向流程提供拟用自有品牌（--seller-brand=<品牌>），让流程自动做公开库商标初筛（不是 clearance）。',
    (designBlocking ?? 0) > 0
      ? `外观在权 ${designBlocking} 件做第二遍独立复核并取全套附图；上架前如仍不放心或要出正式 FTO，交执业专利律师。`
      : '如需正式 FTO，交执业专利律师做全面检索与逐项分析。',
    '保留本底稿、原始证据和日期；不要外发或把它当作“不侵权/安全”证明。',
  ];
  return nextSteps;
}
