// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：prepareFlowRun
import {reserveCallsForLater, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {EARLY_GUARDRAILS, NARROW, rotateDirections, STRICT_MARKET_GATES} from '../rules.mjs';
import {directionWords, filterHotWords, loadNonAmazonWordBank} from '../direction-words.mjs';
import {latestByProduct, ledgerIndex, readLedger} from '../selected-ledger.mjs';
import {loadPhysicalPrior, physicalPriorKey} from '../physical-prior.mjs';
import {shanghaiDay} from '../../shared.mjs';
import {selectionPolicyOf} from '../../seller-profile.mjs';
import {runPortfolio} from './portfolio.mjs';
import {deepReserveCalls, deepWordCap} from './call-budget.mjs';
import {safeJson} from './answer.mjs';

export async function prepareFlowRun(ctx) {
  const {adapter, log, meta, now, outDir, platformName, sampledDirections, seed, settings} = ctx;
  let {directions, spareDirections} = ctx;

  // 组合视图是另一条路（2026-11-30）：读台账 + 现取走势，不选品。
  // 放在最前面，别让它碰到选品逻辑——组合视图一分开跑，就不该花选品的额度。
  if (settings.portfolio)
    return {done: true, result: runPortfolio(outDir, {now, log, settings, adapter, platformName, meta})};
  const caps = adapter.caps ?? {};
  // Temu 供货价账的参数只对 Temu 有效（2026-12-09）：别的平台带着它跑多半是抄错了命令，直接拒，别悄悄忽略
  if (
    adapter.platform !== 'temu' &&
    ((settings.temuMode ?? 'full') !== 'full' ||
      ['temuSupplyPriceCny', 'temuCommissionPct', 'temuShippingFeeUsd', 'temuDomesticFreightCny'].some(
        (k) => settings[k] !== null && settings[k] !== undefined,
      ))
  ) {
    throw new Error(
      `Temu 供货价账的参数（--temu-mode / --temu-supply-price / --temu-commission-pct / --temu-shipping-fee / --temu-domestic-freight）只对 Temu 的选品有效，这一轮是 ${platformName}。什么都没跑、没花积分。`,
    );
  }
  // 给深挖算账留额度（2026-12-08）：开了深挖，就在额度守卫上卡一条分段线——扫描那一段用到（总上限 − 预留）就停，
  // 调用是从适配器里发出去的，靠流程各处自己判断"用了多少"拦不住（沃尔玛真跑：扫描 40/40、算账 0 次）。算账开工前还回去。
  const deepReserve = deepReserveCalls({
    deep: settings.deep,
    deepBuffer: settings.deepBuffer,
    maxCalls: budgetStats().maxCalls,
  });
  const stageCeiling = reserveCallsForLater(deepReserve);
  if (stageCeiling !== null) {
    log?.(
      `开了深挖算账：给算账预留 ${deepReserve} 次调用，扫描等前面的步骤最多用到第 ${stageCeiling} 次（整轮上限 ${budgetStats().maxCalls}）`,
    );
  }
  const symbol = adapter.labels?.currency ?? '$';
  const productNarrow = {...NARROW.product, symbol, ...(settings.product ?? {})};
  const marketNarrow = {...NARROW.market, symbol, ...(settings.market ?? {})};
  const day = shanghaiDay(now);
  // 类目硬线：严格档（2026-12-03）只给需要的跑法用——环节 1 隐赚路线默认开，别的预设保持原样
  const gateSet = settings.strictMarketGates ? {...EARLY_GUARDRAILS, ...STRICT_MARKET_GATES} : EARLY_GUARDRAILS;

  // 画像 → 分层 → 选品思路（2026-12-02）。每次选品一开始先定"这是谁在选"，规则跟着画像走：
  //   新手 / 小卖家（没工厂没品牌）：带电、儿童、食品、服装、大件、日抛整个不进，只找无认证轻小件；
  //   卖家点名了品类 / 中卖家以上：这些品看得见，但只算"待核"，不算可做；
  //   有工厂 / 自有品牌 / 授权：可以进推荐，要办的认证随品列出。
  // 热词榜、Reddit 挖出来的词是系统挑的，不算卖家点名——照样按新手规则拦。
  const directed = settings.directionsProvided === true;
  const policy =
    settings.policy ??
    selectionPolicyOf(settings.profile ?? {}, {typed: directed, allowRegulated: settings.allowRegulated === true});
  const categoryMode = policy.categoryMode;
  // 类目层：'block' 才整类剔除；'pending' / 'note' 都保留类目，区别在品级算不算可做
  const allowReg = categoryMode !== 'block';
  const strictTrend = settings.trendGate === 'strict';
  // 热词榜当方向词（平台有热词榜时）：买家正在搜什么 → 直接拿来做选市场入口。
  // 2026-12-08 加预筛（0 调用）：热词是"买家在搜什么"，多半是品牌 / 影视 IP / 强季节词——沃尔玛榜上出现过的
  // 26 个词逐词盘过，没有一个是通款方向词，14 个搜了回 0 类目、10 个搜回来全被共识黑名单剔掉。
  // 所以先按词面 + 留痕黑名单滤掉再翻（规则见 direction-words.mjs 的热词预筛段）；滤完一个不剩就退回站点词表，
  // 这轮照常能出货，报告照实写。这条预设（75）点名要热词榜，所以不掺词库词——词库优先是日常入口的规矩。
  if (settings.directionsFrom === 'hotKeywords' && typeof adapter.listHotKeywords === 'function') {
    const hot = [
      ...new Set((await adapter.listHotKeywords()).map((k) => String(k).toLowerCase().trim()).filter(Boolean)),
    ];
    const hotBank =
      settings.nonAmazonWordBankFile && settings.nonAmazonWordBankFile !== 'off'
        ? loadNonAmazonWordBank(settings.nonAmazonWordBankFile)
        : null;
    const filtered = filterHotWords(hot, {deny: hotBank?.denyWords ?? [], log});
    settings.hotWords = {total: filtered.total, kept: filtered.keep.length, dropped: filtered.dropped};
    if (!filtered.keep.length) {
      log?.('热词全被预筛滤掉（品牌 / 影视 IP / 强季节词搜了也白搜）：这轮方向词退回站点词表');
      directions = rotateDirections(directionWords({platform: settings.platform, site: settings.site}), {seed});
      spareDirections = [];
    } else {
      directions = filtered.keep.slice(0, settings.directionsPerRun ?? 12);
      spareDirections = filtered.keep.slice(settings.directionsPerRun ?? 12);
    }
    // 报告口径段写"几个方向词"：meta.directions 要跟实际翻的对上（上面截过、滤过）
    settings.directions = directions;
  }
  // 开了深挖算账、方向词又是系统挑的（热词榜 / 静态词表；卖家自己点的词、验证词库抽的词不截）：预算紧就少翻几个。
  // 每个方向词要花 1 次类目搜索，热词又多半是品牌 / 影视 / 成人词——实测 20 个词只捞出 1 个能用的类目，
  // 却先吃掉一半额度。截下来的词不丢，进"补抽"的词池（补抽另有刹车，见 stageMarkets）。
  // 日常入口的热词是在进流程之前取好的（seedWordsFor），不走上面那个分支，所以这段要放在两个分支之后。
  // 非亚马逊的验证词库词也归这条管（2026-12-08 TikTok 真跑）：那边的方向词只带回类目名、不直接带回品
  //（亚马逊翻一页隐赚榜就带回一页品），每个词照样花 1 次类目搜索。12 个词库词 + 8 个类目的先验把扫描额度吃光，
  // 榜一次没拉、0 个品。亚马逊的验证词库照旧不截。
  const wordCapApplies =
    settings.directionsProvided !== true &&
    (!sampledDirections || String(settings.platform ?? '').toLowerCase() !== 'amazon');
  if (wordCapApplies) {
    const bsNow = budgetStats();
    const wordCap = deepWordCap({
      deep: settings.deep,
      deepBuffer: settings.deepBuffer ?? 1,
      maxCalls: bsNow.maxCalls,
      used: bsNow.calls,
    });
    if (wordCap !== null && directions.length > wordCap) {
      const cut = directions.length - wordCap;
      spareDirections = [...directions.slice(wordCap), ...spareDirections];
      directions = directions.slice(0, wordCap);
      // 报告口径段写"几个方向词"：要写这轮先翻的，不是词表里全部的
      settings.directions = directions;
      log?.(
        `这轮额度紧（上限 ${bsNow.maxCalls} 次、要给深挖算账留着）：方向词先翻 ${wordCap} 个，剩下的 ${cut} 个进补抽词池`,
      );
    }
  }
  // 台账读一次就够：ledger 管"往轮选过"的排序标，latestLedger 管"这个品现在什么阶段"（追加写，后写的覆盖）。
  const ledgerRead = settings.ledgerFile ? readLedger(settings.ledgerFile) : {entries: [], bad: 0};
  const ledger = ledgerIndex(ledgerRead.entries);
  const latestLedger = latestByProduct(ledgerRead.entries);
  const history = settings.historyFile ? safeJson(settings.historyFile, {}) : {};
  // 实测形态先验（2026-12-03 夜）：只在有重量上限或履约费线时用；表不存在 / 这个站点没数据 → 各处照老行为走。
  // 只影响先后（类目分层、方向词分带、详情候选同档内排序），不改任何判定
  const physLinesOn =
    (productNarrow.weightKgMax !== null && productNarrow.weightKgMax !== undefined) ||
    (productNarrow.fulfillmentShareMax !== null && productNarrow.fulfillmentShareMax !== undefined);
  const physKey = physicalPriorKey({platform: settings.platform, site: settings.site});
  const physPrior = physLinesOn && settings.physicalPriorFile ? loadPhysicalPrior(settings.physicalPriorFile) : null;
  const pageStartOverride = settings.salesPageStart ?? null;
  return {
    directions,
    spareDirections,
    allowReg,
    caps,
    categoryMode,
    day,
    directed,
    gateSet,
    history,
    latestLedger,
    ledger,
    marketNarrow,
    pageStartOverride,
    physKey,
    physLinesOn,
    physPrior,
    policy,
    productNarrow,
    stageCeiling,
    strictTrend,
    symbol,
  };
}
