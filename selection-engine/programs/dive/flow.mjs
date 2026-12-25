// dive/flow.mjs — 单品深挖流程（平台无关）：取商品 → 单品事实 → 算账 → 销量口径 → 盘同款 → 对手侧 → 需求证据 → 专利 → 带货证据 → 备货 → 拼档案。
//
// 这是 2026-11-26 洗衣篮那次人工深挖的固化版：逐项手算、每条去查源头。平台差异全部走选品适配器
// （programs/select/adapter.mjs 的契约），流程只认统一形状；适配器不给的就等于"没这块数据"，档案里如实写 unknown，不补 0。
// 每一步失败只让这一块标"没取到"，不拖垮整份档案；额度用完后的步骤直接跳过并记进 skipped。

import {BudgetExceeded} from '../../platforms/core/budget.mjs';
import {fromVariations as fromAliVariations} from '../../platforms/ali1688/product.mjs';
import {fanOutJoin} from '../../runtime/graph.mjs';
import {fetchAsinSalesHistory} from '../../platforms/amazon/cli.mjs';
import {fetchCustomersSay, fetchProductReviews, fetchProductVariations} from '../../platforms/amazon/product.mjs';
import {redditSearch} from '../../platforms/social/index.mjs';
import * as tiktok from '../../platforms/tiktok/index.mjs';
import {summarizeVideos} from '../../platforms/tiktok/content.mjs';
import {makeCache} from '../select/adapters/common.mjs';
import {summarizeVideoEvidenceWith} from './helpers.mjs';
import {collectCoreData} from './collect.mjs';
import {supplyPhase} from './supply-phase.mjs';
import {buildCoreEvidenceBranches} from './evidence-core.mjs';
import {buildExtraEvidenceBranches} from './evidence-extra.mjs';
import {analyzeEvidence} from './analyze.mjs';
import {finalizeDossier} from './finalize.mjs';

export {linesFromEconomics, assumedLines, manualCostLines, summarizeAuthors} from './helpers.mjs';
export {compareRivalMonthly} from './rival-monthly.mjs';
export {imageRivalOf, brandProfileOf} from './presenters.mjs';

/** 带货视频清单 → 判断要用的数（内容集中度：是不是单条爆款带动） */
export function summarizeVideoEvidence(videos = [], error = null) {
  return summarizeVideoEvidenceWith(videos, error, summarizeVideos);
}

// 平台取数函数只在入口静态 import（保持 platform-seams 冻结清单不变），这里统一注入子模块
const platformDeps = {
  fromAliVariations,
  fetchAsinSalesHistory,
  fetchCustomersSay,
  fetchProductReviews,
  fetchProductVariations,
  redditSearch,
  tiktok,
  summarizeVideos,
};

/**
 * 跑一次单品深挖。
 * @param {object} p
 * @param {string} [p.platform='amazon']
 * @param {string} p.id  ASIN / product_id
 * @param {object} p.adapter 选品适配器（programs/select/adapters）
 * @param {string} [p.nodeId] 盘同款、取类目大盘用的类目节点
 * @param {string} [p.keyword] 盘同款用的词 / 专利检索词 / Reddit 搜帖词
 * @param {string} [p.style] 同款标题关键词
 * @param {string} [p.hts] 税号（给了才按官方分层算关税）
 * @param {string} [p.origin='CN']
 * @param {number} [p.quantity=150] 1688 散件数（只决定阶梯价）
 * @param {number} [p.packages=150] 采购组数（零售单位，整票头程按它分摊）
 * @param {number} [p.maxOffers=2]
 * @param {number} [p.pages=3] 盘同款翻几页
 * @param {string|Date} [p.asOf]
 * @param {object|null} [p.manual] 手工给的实物参数 {dimsCm, weightKg, itemsPerPackage}
 * @param {object} [p.options] {noSupply, noSocial, socialKeyword, manualCost, videos, creators, budget, targetDailySales, onHand, inTransit, productionDays, logistics}
 * @param {Function} [p.log]
 */
export async function runDeepDive(p = {}) {
  const {
    platform = 'amazon',
    id,
    adapter,
    nodeId = null,
    keyword = null,
    style = null,
    hts = null,
    origin = 'CN',
    quantity = 150,
    packages = 150,
    maxOffers = 2,
    pages = 3,
    asOf = new Date(),
    manual = null,
    options = {},
    log = () => {},
    cli = null,
    dutyWeb = null,
  } = p;
  if (!id) throw new Error('runDeepDive 需要 id');
  if (!adapter) throw new Error('runDeepDive 需要 adapter（选品适配器）');
  // 本地模型开关：默认开，没装自动降级（askLocal 会返回 available=false），--no-local 强制关
  const useLocal = options.useLocal !== false;
  const caps = adapter.caps ?? {};
  const site = adapter.site;
  const day = adapter.day;
  const {deep} = makeCache(adapter.cacheRoot);
  const state = {
    platform,
    id,
    adapter,
    nodeId,
    keyword,
    style,
    hts,
    origin,
    quantity,
    packages,
    maxOffers,
    pages,
    asOf,
    manual,
    options,
    log,
    cli,
    dutyWeb,
    useLocal,
    caps,
    site,
    day,
    deep,
    errors: [],
    skipped: [],
    budgetStop: false,
  };
  const call = async (name, fn, fallback = null) => {
    if (state.budgetStop) {
      state.skipped.push(name);
      return fallback;
    }
    try {
      return await fn();
    } catch (err) {
      state.errors.push({step: name, error: String(err?.message ?? err)});
      state.log(`${name} 没取到：${state.errors.at(-1).error}`);
      if (err instanceof BudgetExceeded) state.budgetStop = true;
      return fallback;
    }
  };
  state.call = call;

  Object.assign(state, await collectCoreData(state, platformDeps));
  Object.assign(state, await supplyPhase(state, platformDeps));

  // 4–9 扇出/扇入组 B：销量走势 / 官方序列 / 盘同款 / 对手信号 / Reddit / 买家原声 / 专利 / 带货视频与达人
  // 这些证据读取互不依赖，走受控扇出并发取数；如果上游算账已触发 budgetStop，call() 会统一跳过并记录 skipped。
  state.socialKeyword = !options.noSocial ? (options.socialKeyword ?? keyword ?? null) : null;
  const evidenceBranches = {
    ...buildCoreEvidenceBranches(state, platformDeps),
    ...buildExtraEvidenceBranches(state, platformDeps),
  };
  const evJoined = await fanOutJoin(evidenceBranches, {concurrency: 4});
  const analysis = await analyzeEvidence(state, evJoined);
  finalizeDossier(state, analysis);

  return {
    dossier: analysis.dossier,
    product: state.product,
    facts: state.facts,
    supply: state.supply,
    demand: analysis.demand,
    officialSales: analysis.officialSales,
    imageSimilar: analysis.imageSimilar,
    buyerQuestions: analysis.buyerQuestions,
    brandProfile: analysis.brandProfile,
    aiReport: analysis.aiReport,
    realtimeRefresh: state.realtimeRefresh,
    variants: state.variants,
    listingContent: state.listingContent,
    competition: analysis.competition,
    signals: analysis.signalsAll,
    temu: state.temuLines?.account ?? null,
    demandEvidence: analysis.demandEvidence,
    buyerReviews: analysis.buyerReviews,
    patent: analysis.patent,
    content: analysis.content,
    errors: state.errors,
    skipped: state.skipped,
    callsNote: '每次 guardedCall 都已追加进 demo_raw.jsonl（本模块不直接发请求）',
  };
}
