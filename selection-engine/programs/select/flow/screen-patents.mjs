// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：screen-patents.mjs
// 免费关键词级专利初筛（2026-11-30）：不花 Sorftime 额度，走 Google Patents 公开 JSON。
import {normalizeKeyword, screenPatents} from '../../../compliance/patent-screen.mjs';
// 官方源关键词专利检索（2026-12-01 平台修复后接入）：60 额度/次，只做交叉核对，默认不查
import {OFFICIAL_PATENT_CREDITS, searchPatentsByKeyword} from '../../../compliance/patent-keyword.mjs';

// ── 专利全量初筛（2026-11-30）────────────────────────────────────────────────
// 免费关键词级初筛（compliance/patent-screen.mjs）：只标"关键词有命中、要重点看"的品，
// 不做侵权判断、不砍品。付费外观图搜（450 额度/次）仍然只对入围品做——初筛在前，
// 是为了让"值不值得花 450"有依据，不是拿它替代图搜。
//
// 调用纪律（全部来自实测，见 patent-screen.mjs 头部）：
//   - 并发上限 4、单次超时 8s；同一个主词只查一次（同市场的候选共用主词，重复查会被源 503）；
//   - 失败只记 note，不拖垮整轮；一批全失败 → 判"源不可用"，停止本轮、只记一条。
export const PATENT_SCREEN_CONCURRENCY = 4;

/**
 * 对候选做免费关键词级专利初筛（纯编排：不联网的部分都可注入）。
 *
 * 结果写到每个候选的 `c.patentScreen`，items 只留前 3 条（不把整包塞进 select.json）。
 * **不读也不改 c.decision / c.patent / c.patentImage / layer / action**：
 * 命中只代表"要重点看"，绝不自动砍品；lifecycle 的 complianceFlag 仍只认图搜 high。
 *
 * @param {object[]} candidates 深挖候选行（要有 mainKeyword）
 * @param {object} opts
 * @param {object} [opts.settings] 读 patentScreenLimit / patentScreenFetch / patentScreenTimeoutMs
 * @param {Function} [opts.log]
 * @param {Function} [opts.screen] 注入检索函数（测试用），签名同 screenPatents
 * @returns {Promise<object>} 本轮初筛摘要（写进 report.patentScreen）
 */
export async function screenCandidatesPatents(
  candidates,
  {settings = {}, log = null, screen = screenPatents, searchOfficial = searchPatentsByKeyword} = {},
) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && typeof c === 'object') : [];
  const rawLimit = settings.patentScreenLimit;
  const limit =
    rawLimit === undefined || rawLimit === null || !Number.isFinite(Number(rawLimit))
      ? 20
      : Math.max(0, Math.trunc(Number(rawLimit)));
  const considered = list.slice(0, limit);
  const targets = considered.filter((c) => typeof c.mainKeyword === 'string' && c.mainKeyword.trim());
  const fetchImpl = typeof settings.patentScreenFetch === 'function' ? settings.patentScreenFetch : globalThis.fetch;
  const timeoutMs =
    Number.isFinite(Number(settings.patentScreenTimeoutMs)) && Number(settings.patentScreenTimeoutMs) > 0
      ? Number(settings.patentScreenTimeoutMs)
      : 8000;

  // 归一化后相同的主词只查一次：结果一样，重复请求只会更快触发源的 503
  const keyOf = (c) => {
    const norm = normalizeKeyword(c.mainKeyword);
    return norm ? norm.query : `raw:${String(c.mainKeyword).trim().toLowerCase()}`;
  };
  const unique = [...new Map(targets.map((c) => [keyOf(c), c])).values()];

  const call = (c) => callScreenPatents(c, {screenFn: screen, fetchImpl, timeoutMs});
  const {results, attempted, failed, stopped} = await runScreenBatches(unique, keyOf, call);

  const {assigned, usable, riskCounts} = applyScreensToTargets(targets, results, keyOf, settings);
  const withHits = targets.filter(
    (c) => Number.isFinite(Number(c.patentScreen?.total)) && Number(c.patentScreen.total) > 0,
  ).length;

  const attemptedResults = [...results.values()];
  const sourceFailures = attemptedResults.filter(isSourceFailure).length;
  // 源不可用：提前中止，或所有请求都是传输层失败（关键词不合法不算源坏）
  const sourceUnavailable = stopped || (attempted > 0 && sourceFailures === attempted);
  const firstSourceFailure = attemptedResults.find(isSourceFailure);
  const firstFailure = attemptedResults.find((r) => r?.ok === false);
  const remaining = unique.length - attempted;

  // 官方源交叉核对 / 免费源挂掉时的付费兜底（2026-12-01 接入，2026-12-03 夜补兜底）：
  //   · 免费源正常时：只核对有命中的前 N 个词（拿到申请人/公开号/日期）；
  //   · 免费源不可用时：直接拿官方源兜底查前 N 个候选（按主词去重，计费 60 额度/次，默认 0 不花钱）。
  const {officialUsed, officialOk, officialHits} = await runOfficialPatentLookups({
    targets,
    settings,
    sourceUnavailable,
    searchOfficial,
  });
  const rescuedByOfficial = sourceUnavailable && officialOk > 0;
  const note = screenSummaryNote({
    rescuedByOfficial,
    sourceUnavailable,
    firstSourceFailure,
    officialOk,
    officialUsed,
    officialHits,
    failed,
    firstFailure,
    remaining,
  });

  const summary = {
    enabled: true,
    ok: !sourceUnavailable || rescuedByOfficial,
    source: rescuedByOfficial ? 'official-patent-keyword' : sourceUnavailable ? 'unavailable' : 'google-patents',
    totalCandidates: list.length,
    limit,
    considered: considered.length,
    noKeyword: considered.length - targets.length,
    keywords: unique.length,
    attempted,
    failed,
    screened: usable,
    assigned,
    unscreened: targets.length - assigned,
    withHits,
    riskCounts,
    // 官方源交叉核对（2026-12-01）：查了几个词、命中几个、花了多少额度
    officialLookups: officialUsed,
    officialHits,
    officialCredits: officialUsed * OFFICIAL_PATENT_CREDITS,
    note,
    checkedAt: new Date().toISOString(),
  };

  logPatentScreenSummary({
    log,
    rescuedByOfficial,
    sourceUnavailable,
    firstSourceFailure,
    remaining,
    attempted,
    targets,
    unique,
    withHits,
    riskCounts,
    failed,
    note,
  });
  return summary;
}

const isSourceFailure = (r) => r?.ok === false && r?.source === 'unavailable';

async function callScreenPatents(c, {screenFn, fetchImpl, timeoutMs}) {
  try {
    return await screenFn({keyword: c.mainKeyword, country: 'US', limit: 20, fetchImpl, timeoutMs});
  } catch (err) {
    // screenPatents 自己保证不抛；这里再兜一层，任何异常都不许拖垮整轮
    return {
      ok: false,
      source: 'unavailable',
      keyword: String(c.mainKeyword ?? ''),
      total: null,
      items: [],
      riskLevel: null,
      note: `未捕获异常：${String(err?.message ?? err).slice(0, 160)}`,
    };
  }
}

async function runScreenBatches(unique, keyOf, call) {
  const results = new Map();
  let attempted = 0;
  let failed = 0;
  let stopped = false;
  // 分批并发（每批 ≤4）：模块自身不并发，并发只在这里控制
  for (let i = 0; i < unique.length; i += PATENT_SCREEN_CONCURRENCY) {
    const batch = unique.slice(i, i + PATENT_SCREEN_CONCURRENCY);
    const settled = await Promise.all(batch.map(async (c) => ({key: keyOf(c), res: await call(c)})));
    for (const x of settled) {
      results.set(x.key, x.res);
      attempted += 1;
      if (x.res?.ok !== true) failed += 1;
    }
    // 一整批全是传输层失败 → 源不可用：停止本轮，别把剩下的词也轰一遍
    if (settled.length && settled.every((x) => isSourceFailure(x.res))) {
      stopped = true;
      break;
    }
  }
  return {results, attempted, failed, stopped};
}

// 只留前 3 条命中，别把整包塞进 select.json
function compactScreenResult(res) {
  if (res?.ok !== true) {
    return {
      ok: false,
      source: res?.source ?? 'unavailable',
      keyword: res?.keyword ?? null,
      total: null,
      riskLevel: null,
      items: [],
      note: res?.note ?? '没查成',
      checkedAt: res?.checkedAt ?? null,
    };
  }
  return {
    ok: true,
    source: 'google-patents',
    keyword: res.keyword ?? null,
    total: Number.isFinite(Number(res.total)) ? Number(res.total) : null,
    riskLevel: res.riskLevel ?? null,
    items: (Array.isArray(res.items) ? res.items : []).slice(0, 3),
    note: res.note ?? null,
    checkedAt: res.checkedAt ?? null,
  };
}

function applyScreensToTargets(targets, results, keyOf, settings) {
  let assigned = 0;
  let usable = 0;
  const riskCounts = {none: 0, low: 0, medium: 0};
  for (const c of targets) {
    const res = results.get(keyOf(c));
    if (!res) continue; // 源不可用提前中止 → 剩下的候选没有 patentScreen，摘要里写"没查"
    c.patentScreen = compactScreenResult(res);
    // 专利密集标记（2026-12-10）：命中数超过 --patent-dense-max 就往后排（compareForPick 第一顺位的档内键）。
    // 线是自定线；阈值由调用方给，没给就不用 50，避免这里的默认值和入口写死的两份不一致。
    const denseMax = Number(settings.patentDenseMax);
    const hitsTotal = Number(c.patentScreen.total);
    c.patentDense = Number.isFinite(denseMax) && denseMax > 0 && Number.isFinite(hitsTotal) && hitsTotal >= denseMax;
    assigned += 1;
    if (c.patentScreen.ok) usable += 1;
    const level = c.patentScreen.riskLevel;
    if (level && Object.hasOwn(riskCounts, level)) riskCounts[level] += 1;
  }
  return {assigned, usable, riskCounts};
}

async function runOfficialPatentLookups({targets, settings, sourceUnavailable, searchOfficial}) {
  const officialLimit = Math.max(0, Math.trunc(Number(settings.patentKeywordLookups ?? 0)) || 0);
  let officialUsed = 0;
  let officialOk = 0;
  let officialHits = 0;
  if (officialLimit > 0) {
    const queue = sourceUnavailable
      ? targets.slice(0, officialLimit)
      : targets.filter((c) => Number(c.patentScreen?.total) > 0).slice(0, officialLimit);
    for (const c of queue) {
      if (!c.patentScreen) {
        c.patentScreen = {
          ok: false,
          source: 'unavailable',
          keyword: c.mainKeyword,
          total: null,
          riskLevel: null,
          items: [],
          note: '免费源不可用，改走官方源兜底',
          checkedAt: new Date().toISOString(),
        };
      }
      try {
        const official = await searchOfficial(c.mainKeyword);
        c.patentScreen.official = official;
        officialUsed += 1;
        if (official?.ok) {
          officialOk += 1;
          if (Number(official.total) > 0) officialHits += 1;
        }
      } catch (err) {
        c.patentScreen.official = {ok: false, note: `官方源没查成：${String(err?.message ?? err).slice(0, 120)}`};
      }
    }
  }
  return {officialUsed, officialOk, officialHits};
}

function screenSummaryNote({
  rescuedByOfficial,
  sourceUnavailable,
  firstSourceFailure,
  officialOk,
  officialUsed,
  officialHits,
  failed,
  firstFailure,
  remaining,
}) {
  let note = null;
  if (rescuedByOfficial) {
    note = `免费专利源不可用（${firstSourceFailure?.note ?? '原因没记录'}），已改走官方专利接口兜底查了 ${officialOk}/${officialUsed} 个词（约 ${officialUsed * OFFICIAL_PATENT_CREDITS} 额度），命中 ${officialHits} 个`;
  } else if (sourceUnavailable) {
    note = `专利初筛源不可用：${firstSourceFailure?.note ?? '原因没记录'}${remaining > 0 ? `（已中止，剩 ${remaining} 个关键词没查）` : ''}；本轮不重试，没查不等于没问题`;
  } else if (failed > 0) {
    note = `${failed} 个关键词没查成（${firstFailure?.note ?? '原因没记录'}）；其余照常，没查成的不等于 0 命中`;
  }
  return note;
}

function logPatentScreenSummary({
  log,
  rescuedByOfficial,
  sourceUnavailable,
  firstSourceFailure,
  remaining,
  attempted,
  targets,
  unique,
  withHits,
  riskCounts,
  failed,
  note,
}) {
  if (typeof log === 'function') {
    if (rescuedByOfficial) {
      log(note);
    } else if (sourceUnavailable) {
      log(
        `专利初筛源不可用：${firstSourceFailure?.note ?? '原因没记录'}（${remaining > 0 ? `${remaining} 个关键词没查，` : ''}本轮不重试）`,
      );
    } else if (attempted > 0) {
      log(
        `专利初筛：${targets.length} 个候选 / ${unique.length} 个主词，命中 ${withHits} 个（medium ${riskCounts.medium}、low ${riskCounts.low}、none ${riskCounts.none}），` +
          `${failed ? `${failed} 个词没查成` : '全部查成'}`,
      );
    } else {
      log('专利初筛：没有可查的候选（候选没有主词，或这一轮没开深挖）');
    }
  }
}
