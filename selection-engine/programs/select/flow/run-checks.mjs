// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：runPostAdmissionChecks
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {reconStage} from '../recon.mjs';
import {keywordDeep} from '../../../analyzers/keyword-deep.mjs';
import {checkCrossPlatform} from '../../../analyzers/cross-platform.mjs';
import {screenLegal} from '../../../compliance/patent-legal.mjs';
import {collectOffers, compareOffers, compareVerdict, pickRepresentative} from '../../../economics/supply-compare.mjs';
import {differentiationClues} from '../differentiation.mjs';
import {finalCheckTargets} from './call-budget.mjs';

async function runDeepChecks({adapter, finalists, settings, log}) {
  // 8.7 深挖复核（2026-12-01，默认只查最靠前的几个品）：关键词走势/长尾/广告结构、
  // 多平台是否也在卷、1688 多源报价离散度、专利命中逐条核法律状态。都是可选增强，失败只记 note。
  const deepChecks = Math.max(0, settings.deepChecks ?? (settings.spread ? 3 : 0));
  if (deepChecks > 0) {
    // keywordDeep 用的全是亚马逊口径的工具（keyword_detail / keyword_trend / keyword_extends / 广告结构）。
    // 2026-12-01：以前不分平台都调——Shopee VN 传 keyword_support_site=VN 直接报错，4 次调用白花，
    // 报告里还多出一串"没采到"，看着像接口坏了。只在亚马逊站跑。
    const amazonKeywords = adapter.platform === 'amazon';
    const targets = finalists
      .filter((c) => Number.isFinite(c.econ?.gapPt))
      .sort((a, b) => b.econ.gapPt - a.econ.gapPt)
      .slice(0, deepChecks);
    for (const c of targets) {
      try {
        if (amazonKeywords && c.mainKeyword)
          c.keywordDeep = await keywordDeep({keyword: c.mainKeyword, asin: c.id, site: adapter.site});
        c.crossPlatform = await checkCrossPlatform({title: c.title, asin: c.id});
        const offers = await collectOffers({title: c.title, qty: settings.qty ?? 150, limit: 3});
        if (offers?.offers?.length) {
          const cmp = compareOffers(offers.offers, {qty: settings.qty ?? 150});
          c.supplyCompare = {...cmp, verdict: compareVerdict(cmp), representative: pickRepresentative(cmp)};
        }
        if (c.patentScreen?.items?.length) {
          c.patentLegal = await screenLegal(c.patentScreen.items, {
            maxLookups: settings.patentLegalLookups ?? 3,
            totalHits: c.patentScreen.total,
          });
        }
      } catch (err) {
        if (err instanceof BudgetExceeded || err?.quota) {
          c.deepCheckError = '调用上限/额度';
          break;
        }
        c.deepCheckError = String(err?.message ?? err).slice(0, 80);
      }
    }
    log?.(`深挖复核：${targets.length} 个品（关键词/多平台/货源/专利）`);
  }
}

async function runReviewChecks({adapter, finalists, candidates, settings}) {
  // 8.6 差评主题（2026-11-30）：product_customers_say 一次 1 次调用，比专利图搜便宜得多，
  // 所以默认对深挖过的品都拉一遍（精铺 15 个 = 15 次），而不是等 finalChecks 才查。
  // 拉不到就记 note，不编"没有抱怨"；改款线索只从拉到的主题里归纳。
  const reviewChecks = Math.max(
    0,
    settings.reviewChecks ?? (settings.deep > 0 ? Math.min(finalists.length, settings.deep) : 0),
  );
  if (reviewChecks > 0 && typeof adapter.getReviews === 'function') {
    for (const c of finalists.slice(0, reviewChecks)) {
      if (c.reviews) continue;
      try {
        c.reviews = await adapter.getReviews(c.id);
      } catch (err) {
        if (!(err instanceof BudgetExceeded)) throw err;
        c.reviewCheckError = '调用上限';
        break;
      }
    }
  }
  for (const c of candidates) {
    c.differentiation = differentiationClues(c.reviews?.analysis ?? c.reviews ?? null);
  }
  return reviewChecks;
}

async function runFinalChecks({adapter, finalists, settings, log}) {
  // 9 入围复检（2026-11-30）：差评主题 / 变体族 / 外观专利图搜。
  // 这三样贵（图搜专利 450 额度一次），默认关闭；开了也只查最后 N 个，图搜再单独限次数。
  // 按层触发：测试层是刚上架的小步试款，不值得一次 450 额度；只有 secondary / core 做。
  // settings.finalChecks 仍是总上限（最多查几个品）。
  const finalChecks = settings.finalChecks ?? 0;
  const patentImageChecks = Math.max(0, settings.patentImageChecks ?? 1);
  const checkQueue = finalCheckTargets(finalists, {finalChecks});
  if (finalChecks > 0 && finalists.length && !checkQueue.length) {
    log?.(`入围复检：${finalists.length} 个入围品都还在测试层（或判不了层），跳过 reviews / variations / 专利图搜`);
  }
  if (checkQueue.length) {
    let patentUsed = 0;
    for (const c of checkQueue) {
      try {
        if (typeof adapter.getReviews === 'function' && !c.reviews) c.reviews = await adapter.getReviews(c.id);
        if (typeof adapter.getVariations === 'function') c.variations = await adapter.getVariations(c.id);
        if (
          patentUsed < patentImageChecks &&
          typeof adapter.checkPatentImage === 'function' &&
          typeof adapter.getMainImage === 'function'
        ) {
          const img = await adapter.getMainImage(c.id);
          if (img) {
            c.patentImage = await adapter.checkPatentImage(c.id, img);
            patentUsed += 1;
          } else {
            c.patentImage = {riskLevel: 'unknown', reason: '没有主图，图搜做不了'};
          }
        }
      } catch (err) {
        if (!(err instanceof BudgetExceeded)) throw err;
        c.finalCheckError = '调用上限';
        break;
      }
    }
  }
  return {finalChecks, patentImageChecks};
}

async function runContentEvidence({adapter, allMarkets, settings, log}) {
  // 9.4 内容侧证据（2026-12-01 收口）：预设名字承诺的"带货视频/达人清单"由流程自己采，
  // 不再只打一行"请用 dive 命令"。只对前 N 个入选品做（默认 3 个 = 最多 6 次调用）。
  if (settings.contentEvidence === true && typeof adapter.signals === 'function') {
    const limit = Math.max(1, Number(settings.contentEvidenceLimit) || 3);
    const targets = [];
    for (const m of allMarkets) {
      if (targets.length >= limit) break;
      for (const p of m.picks ?? []) {
        if (targets.length >= limit) break;
        if (p?.row && (p.verdict === '可做' || p.verdict === '待核'))
          targets.push({row: p.row, mainKeyword: m.verify?.main ?? null});
      }
    }
    let got = 0;
    for (const {row, mainKeyword} of targets) {
      if (row.signals) continue; // 深挖阶段已经采过就不重复花钱
      try {
        const sg = await adapter.signals({id: row.id, keyword: mainKeyword, sellerName: row.sellerName ?? null});
        if (sg) {
          row.signals = sg;
          if (sg.content) got += 1;
        }
      } catch (err) {
        if (err instanceof BudgetExceeded || err?.quota) break;
        row.signals = {error: String(err?.message ?? err).slice(0, 80)};
      }
    }
    log?.(`带货证据：入选品 ${got}/${targets.length} 个采到达人/视频数据（每品 2 次调用）`);
  }
}

async function runRecon({adapter, allMarkets, candidates, settings, log}) {
  // 9.5 侦察（2026-12-01）：SERP 前两页 / 低价商城类目带。
  // 这两个接口以前在选品流程里**一次都没调用过**；亚马逊一次 5–8 积分，所以默认关闭，
  // --recon=N 才跑，且只查前 N 个入围品与前 N 个类目。只采事实，不做裁决（见 recon.mjs）。
  const reconLimit = Math.max(0, settings.recon ?? 0);
  if (reconLimit > 0) {
    // 2026-12-01 实跑第一次暴露的两个 bug：
    //   ① 这里写的是 markets，作用域里根本没有这个变量 → ReferenceError，整轮崩（之前从没真跑过 --recon）；
    //   ② 目标只传 candidates，可没开深挖时（大多数平台预设）candidates 是空的，侦察等于什么都没查。
    // 现在：有候选行就查候选行，没有就查入围行；类目传 market 记录（它才有 name，低价榜按名字匹配）。
    const marketRecords = allMarkets.map((m) => m.market ?? m.rec).filter(Boolean);
    let reconTargets = candidates;
    if (!reconTargets.length) {
      reconTargets = [];
      for (const m of allMarkets) {
        for (const p of m.picks ?? []) {
          if (!p?.row) continue;
          // keyword_search_results 必须带词；入围行本身没存主词，从类目验证结果里补
          if (!p.row.mainKeyword) p.row.mainKeyword = m.verify?.main ?? null;
          reconTargets.push(p.row);
        }
      }
    }
    await reconStage({adapter, candidates: reconTargets, markets: marketRecords, limit: reconLimit, log});
    // 侦察管线写的是"入围行"；方案卡读的是候选对象（deep>0 时两者不是同一个对象）。
    // 不镜像的话，采到的店铺画像/搜索位次只活在行上 → 卡片读不到（2026-12-01 第二次踩同一个坑）。
    if (candidates.length) {
      const rowById = new Map();
      for (const m of allMarkets)
        for (const p of m.picks ?? []) if (p?.row?.id) rowById.set(String(p.row.id).toUpperCase(), p.row);
      for (const c of candidates) {
        const row = rowById.get(String(c.id).toUpperCase());
        if (!row) continue;
        if (!c.serpSlots && row.serpSlots) c.serpSlots = row.serpSlots;
        if (!c.shopProfile && row.shopProfile) c.shopProfile = row.shopProfile;
      }
    }
  }
}

export async function runPostAdmissionChecks(ctx) {
  const {adapter, allMarkets, candidates, finalists, log, settings} = ctx;
  await runDeepChecks({adapter, finalists, settings, log});
  const reviewChecks = await runReviewChecks({adapter, finalists, candidates, settings});
  const {finalChecks, patentImageChecks} = await runFinalChecks({adapter, finalists, settings, log});
  await runContentEvidence({adapter, allMarkets, settings, log});
  await runRecon({adapter, allMarkets, candidates, settings, log});
  return {finalChecks, patentImageChecks, reviewChecks};
}
