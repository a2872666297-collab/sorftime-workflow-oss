// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：evaluateMarketCandidates
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {detailUnfixable, flagProduct, isMissing, orderViable, round, viabilityOf, viabilityScore} from '../rules.mjs';
import {allowedForm} from '../product-rules.mjs';
import {isKnownBrand} from '../../../knowledge/known-brands.mjs';
import {applySellerSense, SELLER_SENSE_LEDGER, sellerSenseSummary} from './seller-sense.mjs';
import {MONTHLY_PENDING_RE} from './market-rules.mjs';
import {rankCandidatesLocally} from './local-model.mjs';

export async function evaluateMarketCandidates(ctx) {
  const {
    adapter,
    caps,
    categoryMode,
    chosenEarly,
    cvr,
    kwRow,
    log,
    m,
    marketNarrow,
    productNarrow,
    rows,
    runLocal,
    salesRefillOn,
    sellerSenseGate,
    settings,
    useLocal,
  } = ctx;

  // 4.6 卖家画像（2026-12-01 / 2026-12-03 节流）：初筛判品不依赖卖家画像，只在开深挖或侦察时取，省 1 次/类目
  if (
    typeof adapter.sellerProfile === 'function' &&
    (settings.deep > 0 || settings.recon > 0) &&
    !String(m.market.status).startsWith('排除')
  ) {
    try {
      m.market.sellerProfile = await adapter.sellerProfile(m.rec.id);
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) throw err;
      m.market.sellerProfile = null;
    }
  }
  // 5 判品：先算这个市场的每单广告费（CPC ÷ 转化率）与市场基线，再逐品判"可做 / 待核 / 不做"
  const avgPrice = m.recFull?.demand?.avgPrice ?? null;
  const poolPrices = rows
    .map((r) => r.price)
    .filter((p) => !isMissing(p) && p > 0)
    .sort((a, b) => a - b);
  const marketMedianPrice = poolPrices.length ? poolPrices[Math.floor(poolPrices.length / 2)] : null;
  const marketAvgReviews = m.recFull?.competition?.avgReviewCount ?? null;
  const marketNewSharePct = m.recFull?.competition?.newProduct3mShare ?? null;
  const adCostPerOrder = !isMissing(kwRow.cpc) && !isMissing(cvr) && cvr > 0 ? round(kwRow.cpc / (cvr / 100), 2) : null;
  const adShareOf = (price) =>
    isMissing(kwRow.cpc) || isMissing(cvr) || cvr <= 0 || isMissing(price) || price <= 0
      ? null
      : kwRow.cpc / (cvr / 100) / price;
  // 已知大牌、又没确认授权 → 不许停在"可做"（准入四问·牌，admission.mjs 2026-12-02 的规矩）。
  // 2026-12-04 挪到判品这里：以前到报告阶段才降级，类目的可做数、战绩、停止条件还按"出了货"算——
  // 真跑里一个旅行大牌的收纳袋让类目在流程里算"出货"、白付了一次走势，报告里却被降成待核，战绩表记着"出过可做"，下一轮回锅又白扫一遍
  const knownBrandBlocked = (row) => {
    const brand = typeof row?.brand === 'string' ? row.brand.trim() : '';
    return (
      Boolean(brand) &&
      settings.ownBrand !== true &&
      settings.brandAuthorized !== true &&
      row.brandAuthorized !== true &&
      isKnownBrand(brand)
    );
  };
  const BRAND_PENDING = '品牌是已知大牌、又没确认授权：白牌不能直接碰（准入四问·牌）';
  const evaluate = (list) =>
    list
      .map((row, index) => {
        // 广告闸按"更贵的那个词"算（2026-12-10 用户定调：宁可错杀，不能错放）。
        // 本品自己的主词算一遍、类目代表词（验类目时那个大词）再算一遍，取大的那个当闸。
        // 由头：毛线收纳包用 "crochet bag organizer" 算 35%（过关）、用大词 "crochet bag" 算 65%（死），
        // 同一个品两个结论——挡人的应该是贵的那一边。
        const adShareOwn = caps.adData ? adShareOf(row.price) : null;
        const adShareWide =
          caps.adData && Number(adCostPerOrder) > 0 && Number(row.price) > 0
            ? Number(adCostPerOrder) / Number(row.price)
            : null;
        const adShareForGate =
          adShareOwn === null ? adShareWide : adShareWide === null ? adShareOwn : Math.max(adShareOwn, adShareWide);
        const v = viabilityOf(row, {
          adShare: adShareForGate,
          adShareMax: settings.adShareMax,
          adShareSoft: settings.adShareSoft !== false,
          regulated: categoryMode,
          narrow: productNarrow,
          requireAdShare: caps.adData === true && settings.adGate !== 'off',
          rankKnown: caps.subCategoryRank !== false,
          marketAvgPrice: avgPrice,
          marketMedianPrice,
          marketAvgReviews,
          marketNewSharePct,
          adCostPerOrder: caps.adData ? adCostPerOrder : null,
          siteCountry: adapter.site ?? null,
          mainKeyword: chosenEarly.main ?? null,
          marketSeasonality: m.market.categoryTrend?.seasonality ?? null,
          allowSeasonal: marketNarrow.seasonal === 'only',
        });
        // 类目归属靠"名字猜"上来的：只贴提醒、不压待核（2026-12-04 用户定调）。以前最多算待核，
        // 可待核的原因详情救不了，盲扫时这些品连详情都不查——验证轮里有一批品就这么被晾着
        const guessed = Boolean(row.categoryGuess);
        // 形态白名单（2026-12-02 校准）：只有靠名字猜进来（没对上细分类目节点）的品才因未命中白名单降成待核；
        // 已实名落在节点内的正主（如窗帘杆/压蒜器/洗衣篮）只记温和提示，不再把类目正主误压成待核。
        const form = allowedForm(row.title);
        const notAllowed = !form;
        const downgradeForm = guessed && notAllowed;
        const verdict = downgradeForm && v.verdict === '可做' ? '待核' : v.verdict;
        const extraPending = [...(downgradeForm ? ['标题里没有可做的形态（收纳/挂钩/夹/袋/垫/刷这一类）'] : [])];
        const extraNotes = [
          ...(guessed ? [`${row.categoryGuess}（只提醒，照常查详情）`] : []),
          ...(!guessed && notAllowed ? ['形态未命中常用轻小件词表（已在类目节点内，人工扫一眼形态即可）'] : []),
        ];
        const brandBlocked = verdict === '可做' && knownBrandBlocked(row);
        return {
          row,
          index,
          flags: flagProduct(row, {avgPrice, narrow: productNarrow}),
          verdict: brandBlocked ? '待核' : verdict,
          ...(brandBlocked ? {verdictBeforeAdmission: '可做'} : {}),
          hard: v.hard,
          veto: v.veto,
          form,
          pending: brandBlocked
            ? [...(v.pending ?? []), BRAND_PENDING]
            : extraPending.length
              ? [...(v.pending ?? []), ...extraPending]
              : v.pending,
          notes: extraNotes.length ? [...(v.notes ?? []), ...extraNotes] : v.notes,
          hidden: v.hidden,
          adShare: v.adShare,
          // 大词口径的广告占比（类目代表词 × 本品售价），报告里单列：两者差得多说明"单词便宜、大词贵"
          adShareWide,
          // 主词广告费占售价超线：只是提醒（2026-12-04 用户定调），不改判定；查详情的先后、同类目留哪个、报告标出都用它
          adHeavy: v.adHeavy === true,
          // 履约费占售价超线 / 卖得比同类贵：同样只是提醒（2026-12-04 用户定调），不改判定
          feeHeavy: v.feeHeavy === true,
          premium: v.premium === true,
          pricePremium: v.pricePremium ?? null,
          source: (row.sources ?? []).join('+'),
          score: viabilityScore(row, {
            adShare: v.adShare,
            narrow: productNarrow,
            rankKnown: caps.subCategoryRank !== false,
          }),
        };
      })
      .sort(orderViable);
  m.flagged = evaluate(rows);
  // 中国卖家常识闸（2026-12-06）：关键词黑名单是个开放集合，补不完的（枪套、电击器、水烟壶…）交给本地模型按标题判
  // "从 1688 进货、发 FBA、贴自己牌的中国卖家做不做"。veto / check 的降成待核（硬码的 veto 直接不做），
  // 这条原因详情救不了 → 不花详情；关键词已经拦下的不重复问。没开本地模型时这一层不存在，由关键词规则兜底
  const senseById = new Map();
  if (useLocal && typeof runLocal === 'function' && settings.sellerSense !== false) {
    const ask = m.flagged.filter((x) => x.verdict !== '不做' && !(x.veto ?? []).length);
    if (ask.length) {
      const gate = await sellerSenseGate(
        ask.map((x) => x.row),
        {
          category: m.rec.name,
          review: settings.senseReview === true,
          run: runLocal,
          log,
          ledger: SELLER_SENSE_LEDGER,
          note: 'gate',
        },
      );
      for (const [id, s] of gate.byId) senseById.set(id, s);
      m.sense = {...gate.stats, n: ask.length};
      const summary = sellerSenseSummary(gate.stats);
      if (summary && (gate.stats.veto || gate.stats.check))
        log?.(`细分类目 ${m.rec.name}：🟢 中国卖家常识闸${summary}`);
    }
  }
  const applySense = (flagged) => flagged.map((x) => applySellerSense(x, senseById, {regulated: categoryMode}));
  m.flagged = applySense(m.flagged);
  // 月销补查（2026-12-08）：这个类目里有没有"月销没采到"的待核（榜单哨兵），且详情真能带回月销。
  // 三个地方用它：本地排序候选池、详情能救/救不了的判断、要不要开下面这段详情
  const wantSalesRefill =
    salesRefillOn &&
    m.flagged.some((x) => x.verdict !== '不做' && (x.pending ?? []).some((p) => MONTHLY_PENDING_RE.test(String(p))));
  const unfixableHere = (x) => detailUnfixable(x, {salesRefill: wantSalesRefill});
  // 候选的先后先问本地模型（2026-12-04）：每个候选要花 1 次详情调用才知道重量和履约费，隐赚榜多翻几页就有几十个候选。
  // 让它按标题和榜上已有的数字把"像轻小白牌能做的"排前面，流程按这个顺序一个一个查、出一个可做就停。
  // 只决定先查谁，不改任何判定，不是推荐强度（排序层没验证过）；没开本地模型或没排成，照旧按规则线索排
  let localRank = null;
  if (useLocal && typeof runLocal === 'function') {
    const candPool = m.flagged.filter((x) => x.verdict !== '不做' && !unfixableHere(x));
    if (candPool.length >= 2) {
      const localOrder = await rankCandidatesLocally(candPool, {
        category: m.rec.name,
        narrow: productNarrow,
        run: runLocal,
      });
      m.localRank = {
        ...localOrder.stats,
        n: candPool.length,
        heavy: [...localOrder.notes.values()].filter((n) => n.weight === 'heavy').length,
      };
      if (localOrder.stats.ok) {
        localRank = new Map(localOrder.order.map((x, i) => [String(x.row.id), i]));
        const top = localOrder.order.slice(0, 3).map((x) => `「${String(x.row?.title ?? '').slice(0, 28)}」`);
        log?.(
          `细分类目 ${m.rec.name}：🟢 本地模型给 ${localOrder.order.length} 个候选排了先后，先查 ${top.join('、')}`,
        );
      } else {
        log?.(
          `细分类目 ${m.rec.name}：本地模型排序没跑成（${(localOrder.stats.errors[0] ?? '原因没记录').slice(0, 60)}），详情按规则线索排`,
        );
      }
    }
  }
  return {applySense, avgPrice, evaluate, localRank, unfixableHere, wantSalesRefill};
}
