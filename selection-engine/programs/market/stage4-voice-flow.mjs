// stage4-voice-flow.mjs — market 视角 voice（阶段 4 候选级评论/痛点/卖点/问答）取数编排
//
// 纪律：
//   · 评论/客户之声/卖点走现有 fetch 函数（内部全是 guardedCall，自动留痕+记账），MCP 串行逐个做余额差单价探测；
//   · 卖点按查询词去重共享（同词只调一次接口），但每个候选用自己的标题做覆盖对照；
//   · QA（AlexaQuestions）是异步采集任务（约 5–10 分钟/批），放到所有 MCP 取数完成后并发跑：
//     QA 窗口内无 MCP 扣费混入余额差（轮询接口单价 0，整批余额差即本批 QA 成本）；
//     超时的在途任务标 pending，重跑自动接在途任务不重复提交。
import {getAdapter} from '../../platforms/index.mjs';
import {callCapability} from '../../platforms/core/protocol.mjs';
import {guardedCall} from '../../platforms/core/budget.mjs';
import {
  cleanCustomersSay,
  analyzeReviewPainPoints,
  analyzeFeaturesCoverage,
  summarizeBuyerQuestions,
} from '../../analyzers/voice-pack.mjs';
import {intArg} from '../shared.mjs';
import {flagOn, readCreditBalance, probeUnitCall, summarizeProbes, loadFromRun} from './stage34-probe.mjs';

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/** 卖点查询词优先级：显式 --feature-terms（多词按候选顺序对应，不足回退第 1 个）→ 方向词/广告词 → 细分类目名 → 标题前 3 词 */
function featureTermFor(t, explicitTerms, index = 0) {
  if (explicitTerms && explicitTerms.length) return explicitTerms[index] ?? explicitTerms[0];
  const cand = String(t.direction ?? t.adKeyword ?? '').trim();
  if (cand) return cand;
  if (t.subCatName) return String(t.subCatName).trim();
  const titleWords = String(t.title ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');
  return titleWords || null;
}

/** 阶段 4：候选级评论/痛点/卖点/问答（market voice） */

function resolveVoiceTargets(a, runInfo, limit) {
  const runPickMap = new Map((runInfo?.picks ?? []).map((p) => [String(p.asin), p]));
  const orderedTargets = [];
  const seenAsin = new Set();
  const addTarget = (t) => {
    const asin = String(t?.asin ?? '').trim();
    if (!asin || seenAsin.has(asin)) return;
    seenAsin.add(asin);
    orderedTargets.push({...t, asin});
  };
  const explicitAsins = String(a.asins ?? '')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (explicitAsins.length) {
    for (const asin of explicitAsins) {
      const rp = runPickMap.get(asin) ?? {};
      addTarget({
        asin,
        title: rp.title ?? null,
        direction: rp.direction ?? null,
        adKeyword: rp.adKeyword ?? null,
        marketNodeId: rp.marketNodeId ?? null,
      });
    }
  } else {
    for (const p of runInfo?.picks ?? []) {
      addTarget({
        asin: p.asin,
        title: p.title ?? null,
        direction: p.direction ?? null,
        adKeyword: p.adKeyword ?? null,
        marketNodeId: p.marketNodeId ?? null,
      });
    }
  }
  if (!orderedTargets.length) {
    throw new Error(
      '视角 voice 需要 --asins=<ASIN,逗号分隔> 或 --from-run=<blueocean目录或json>（本次未发起任何接口调用）',
    );
  }
  const targets = orderedTargets.slice(0, limit);
  return {orderedTargets, targets};
}

function voiceSwitchNotes({doReviews, doCs, doFeatures, doQa}, orderedTargets, targets, limit) {
  const notes = [
    `开关：评论差评页=${doReviews ? '开(product_reviews 25积分/次/页实测口径)' : '关'}｜客户之声=${doCs ? '开' : '关'}｜卖点分布=${doFeatures ? '开(同词去重共享)' : '关'}｜买家问答QA=${doQa ? '开(异步采集约5–10分钟/批)' : '关（--qa 开启）'}。`,
    '痛点主题归类为英文关键词自定规则（非互斥、可复算）；客户之声矛盾行已剔除；卖点「标题未提及」不等于商品无此卖点；QA 答案是平台 AI 生成。',
  ];
  if (orderedTargets.length > targets.length)
    notes.push(`请求候选 ${orderedTargets.length} 个，受 --limit=${limit} 限制本次只跑前 ${targets.length} 个。`);
  return notes;
}

async function collectVoiceCards({
  targets,
  site,
  doReviews,
  doCs,
  explicitFeatureTerms,
  runMeasured,
  guard,
  log,
  ctx,
  fetchReviewsFn,
  fetchCsFn,
}) {
  const cards = [];
  for (const [ti, t] of targets.entries()) {
    log(`候选 ${t.asin}：开始取评论 / 客户之声 / 卖点词`);
    let title = t.title ?? null;
    let subCatName = null;
    if (!title) {
      const d = await runMeasured('product_detail', 'product_detail', () =>
        guard('product_detail', {asin: t.asin, amz_site: site}),
      );
      if (d.ok) {
        const obj = Array.isArray(d.res?.data) ? d.res.data[0] : d.res?.data;
        title = obj?.title ?? null;
        const sc = obj?.sub_category;
        subCatName = Array.isArray(sc?.[0]) ? sc[0][0] : typeof sc?.[0] === 'string' ? sc[0] : null;
      } else {
        ctx.errors?.push({step: `product_detail(${t.asin})`, error: d.reason});
      }
    }

    let pain;
    if (doReviews) {
      const r = await runMeasured('product_reviews', 'product_reviews', () =>
        fetchReviewsFn(t.asin, {site, reviewType: 'Negative', page: 1}),
      );
      pain = r.ok ? analyzeReviewPainPoints(r.res) : analyzeReviewPainPoints({reason: `差评页取数失败：${r.reason}`});
    } else {
      pain = analyzeReviewPainPoints({reason: '本次未开启评论查询（--reviews=0）'});
    }

    let customers;
    if (doCs) {
      const r = await runMeasured('product_customers_say', 'product_customers_say', () => fetchCsFn(t.asin, {site}));
      if (r.ok) customers = cleanCustomersSay(r.res);
      else if (r.code === 'NO_DATA')
        customers = cleanCustomersSay({reason: '评论太少，平台不给客户之声汇总（No relevant data.）——不是接口故障'});
      else customers = cleanCustomersSay({reason: `客户之声取数失败：${r.reason}`});
    } else {
      customers = cleanCustomersSay({reason: '本次未开启客户之声查询'});
    }

    cards.push({
      asin: t.asin,
      title: title ?? null,
      marketNodeId: t.marketNodeId !== null && t.marketNodeId !== undefined ? String(t.marketNodeId) : null,
      featureWord: featureTermFor({...t, title, subCatName}, explicitFeatureTerms, ti),
      pain,
      customers,
      features: null,
      qa: null,
    });
  }
  return cards;
}

async function attachVoiceFeatures(cards, {doFeatures, runMeasured, fetchFeatFn, site}) {
  const sharedQueries = [];
  const featByWord = new Map();
  if (doFeatures) {
    const uniqueWords = [];
    const wordSet = new Set();
    for (const c of cards) {
      const rawW = String(c.featureWord ?? '').trim();
      if (!rawW) continue;
      const key = rawW.toLowerCase();
      if (wordSet.has(key)) continue;
      wordSet.add(key);
      uniqueWords.push({key, raw: rawW});
    }
    for (const u of uniqueWords) {
      const r = await runMeasured(`similar_product_feature(${u.raw})`, 'similar_product_feature', () =>
        fetchFeatFn(u.raw, {site}),
      );
      const usedBy = cards
        .filter(
          (c) =>
            String(c.featureWord ?? '')
              .trim()
              .toLowerCase() === u.key,
        )
        .map((c) => c.asin);
      featByWord.set(u.key, r.ok ? {ok: true, res: r.res} : {ok: false, reason: r.reason});
      sharedQueries.push({term: u.raw, usedByCount: usedBy.length, usedBy, ok: r.ok, reason: r.ok ? null : r.reason});
    }
    for (const c of cards) {
      const key = String(c.featureWord ?? '')
        .trim()
        .toLowerCase();
      const entry = featByWord.get(key);
      const reason = !key
        ? '候选没有可用卖点查询词（缺 direction/adKeyword/标题）'
        : entry?.ok
          ? null
          : entry
            ? `卖点查询词「${c.featureWord}」取数失败：${entry.reason}`
            : `卖点查询词「${c.featureWord}」本次未查到`;
      c.features = reason
        ? analyzeFeaturesCoverage({reason}, {title: c.title ?? '', asin: c.asin})
        : analyzeFeaturesCoverage(entry.res, {title: c.title ?? '', asin: c.asin});
    }
  } else {
    for (const c of cards)
      c.features = analyzeFeaturesCoverage(
        {reason: '本次未开启卖点统计（--features=0）'},
        {title: c.title ?? '', asin: c.asin},
      );
  }
  return sharedQueries;
}

async function collectVoiceQa(cards, {doQa, log, probe, getBalance, fetchQaFn, site, qaPolls, qaPollMs, notes}) {
  let qaBatch = null;
  if (doQa) {
    log(
      `买家问答 QA：对 ${cards.length} 个候选并发提交/接续采集（每 1 轮 ${qaPollMs}ms，最多 ${qaPolls} 轮；在途任务不重复提交）`,
    );
    const bBefore = probe ? await getBalance() : null;
    const results = await Promise.all(
      cards.map(async (c) => {
        try {
          const r = await fetchQaFn({
            asin: c.asin,
            site,
            updateHours: 48,
            maxPolls: qaPolls,
            pollMs: qaPollMs,
            reuseExisting: true,
          });
          return {okCall: true, r};
        } catch (err) {
          const msg = String(err?.message ?? err);
          return {okCall: false, error: msg.slice(0, 220), pending: /还在采|in progress/i.test(msg)};
        }
      }),
    );
    const bAfter = probe ? await getBalance() : null;
    const batchDelta = bBefore !== null && bAfter !== null ? round1(bBefore - bAfter) : null;
    qaBatch = {
      concurrency: cards.length,
      maxPolls: qaPolls,
      pollMs: qaPollMs,
      balanceBefore: bBefore,
      balanceAfter: bAfter,
      batchCreditsDelta: batchDelta,
      reuseExisting: true,
      basis:
        '本批 QA 并发窗口内无其它 MCP 扣费调用（轮询 StatusQuery/ResultQuery 单价 0）；reuseExisting=true：优先复用时间窗内在途或已完成的采集任务，重跑不重复建任务。batchCreditsDelta 为本窗口余额总差（新建任务在后台抓取阶段扣费，实测约 5 积分/个；纯复用已有任务且只查状态/取结果应为 0，若非 0 照实披露差值）。',
    };
    results.forEach((item, i) => {
      cards[i].qa = item.okCall
        ? summarizeBuyerQuestions(item.r)
        : summarizeBuyerQuestions({error: item.error, pending: item.pending});
    });
    const pendingN = cards.filter((c) => c.qa?.state === 'pending').length;
    if (pendingN)
      notes.push(
        `${pendingN} 个候选的买家问答任务超时仍在采集：已标 pending，重跑同命令加 --qa 会自动接在途任务、不重复提交、不重复花建任务积分。`,
      );
  } else {
    for (const c of cards) c.qa = summarizeBuyerQuestions({reason: '本次未开启买家问答（加 --qa 开启）'});
  }
  return qaBatch;
}

export async function candidateVoiceReport(ctx, a = {}, deps = {}) {
  if ((ctx.platform ?? 'amazon') !== 'amazon') throw new Error('视角 voice 只支持 Amazon（--platform=amazon）');
  const site = String(a.site ?? ctx.site ?? 'US');
  const log = ctx.log ?? (() => {});
  const probe = flagOn(a.probe, true);
  const doReviews = flagOn(a.reviews, true);
  const doCs = a.customersSay !== undefined ? flagOn(a.customersSay, true) : !flagOn(a['no-customers-say'], false);
  const doFeatures = flagOn(a.features, true);
  const doQa = flagOn(a.qa, false);
  const qaPolls = Math.min(60, Math.max(1, intArg(a['qa-polls'], 20)));
  const qaPollMs = Math.min(120000, Math.max(1000, intArg(a['qa-poll-ms'], 30000)));
  const limit = Math.max(1, intArg(a.limit, 10));
  const runInfo = loadFromRun(a['from-run']);
  const getBalance = () => readCreditBalance(deps.guardedCall ?? guardedCall);
  const guard = deps.guardedCall ?? guardedCall;
  // 默认走平台注册表能力（getAdapter + callCapability），不在 programs/ 下新增静态直连平台模块
  let adapterRef = deps.adapter ?? null;
  const cap = async (name, ...args) => {
    if (!adapterRef) adapterRef = await getAdapter('amazon');
    return callCapability(adapterRef, name, ...args);
  };
  const fetchReviewsFn = deps.fetchProductReviews ?? ((asin, o) => cap('product.reviews', asin, o));
  const fetchCsFn = deps.fetchCustomersSay ?? ((asin, o) => cap('product.customersSay', asin, o));
  const fetchFeatFn = deps.fetchSimilarFeatures ?? ((w, o) => cap('product.similarFeatures', w, o));
  const fetchQaFn = deps.fetchBuyerQuestions ?? ((o) => cap('cli.buyerQuestions', o));
  const {orderedTargets, targets} = resolveVoiceTargets(a, runInfo, limit);
  const notes = voiceSwitchNotes({doReviews, doCs, doFeatures, doQa}, orderedTargets, targets, limit);

  const probes = [];
  const runMeasured = async (label, tool, fn) => {
    try {
      const {res, probeRow} = await probeUnitCall(label, tool, fn, {probe, getBalance, log});
      probes.push(probeRow);
      return {ok: true, res};
    } catch (err) {
      if (err?.probeRow) probes.push(err.probeRow);
      return {ok: false, reason: String(err?.message ?? err).slice(0, 180), code: err?.code ?? null};
    }
  };

  const explicitFeatureTerms = a['feature-terms']
    ? String(a['feature-terms'])
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const cards = await collectVoiceCards({
    targets,
    site,
    doReviews,
    doCs,
    explicitFeatureTerms,
    runMeasured,
    guard,
    log,
    ctx,
    fetchReviewsFn,
    fetchCsFn,
  });

  // 卖点按查询词去重共享
  const sharedQueries = await attachVoiceFeatures(cards, {doFeatures, runMeasured, fetchFeatFn, site});

  // QA 放到最后并发采集：QA 窗口内不跑任何 MCP 扣费调用，整批前后余额差即本批 QA 的真实成本
  const qaBatch = await collectVoiceQa(cards, {
    doQa,
    log,
    probe,
    getBalance,
    fetchQaFn,
    site,
    qaPolls,
    qaPollMs,
    notes,
  });

  return {
    view: 'voice',
    platform: 'amazon',
    site,
    asins: cards.map((c) => c.asin),
    term: cards.map((c) => c.asin).join(','),
    fromRun: runInfo ? {file: runInfo.file, generatedAt: runInfo.generatedAt} : null,
    switches: {reviews: doReviews, customersSay: doCs, features: doFeatures, qa: doQa, probed: probe},
    candidates: cards,
    sharedQueries,
    qaBatch,
    probes,
    unitPriceSummary: summarizeProbes(probes),
    notes,
  };
}
