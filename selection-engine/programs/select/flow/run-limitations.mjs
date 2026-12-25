// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：buildFlowLimitations
import {sourceLabelOf} from '../adapter.mjs';
import {AD_HEAVY_HINT, EARLY_GUARDRAILS, FEE_HEAVY_HINT, isMissing, PREMIUM_HINT} from '../rules.mjs';
import {usdOf} from '../../../economics/config.mjs';
import {temuAccountNotes} from '../../../economics/temu-supply-account.mjs';
import {stageDetails} from './market-boards.mjs';
import {applyWeightTopup} from './stage-economics.mjs';

function countFlowLimitations({candidates, allMarkets}) {
  const reviewGot = candidates.filter((c) => c.reviews?.analysis?.ok === true).length;
  const fitCounts = candidates.reduce((acc, c) => {
    const v = c.supplyFit?.verdict ?? 'unknown';
    acc[v] = (acc[v] ?? 0) + 1;
    return acc;
  }, {});
  // 月销哨兵提醒（2026-12-08）：本轮榜单里"月销为空而累计销量有数"的行数 > 0 时出现（口径与限制段），
  // 说清"没采到"和"月销低于下限"是两回事——12-08 日常跑 140 个品全被判"月销低于下限"就是这么误出来的
  const sentinelRows = allMarkets.reduce(
    (n, m) => n + (m.dropped?.indexNoSalesSentinel ?? 0) + (m.dropped?.salesNoSalesSentinel ?? 0),
    0,
  );
  const sentinelRefilled = allMarkets.reduce((n, m) => {
    // 只数有哨兵行的类目。详情只并到候选行上（m.flagged[].row），m.rows 那份是榜上的原始行、永远不带"查过详情"——
    // 2026-12-08 Temu 真跑补回了 2 行月销，照原始行数出来是 0，报告写成"没有补到月销的"
    if (!((m.dropped?.indexNoSalesSentinel ?? 0) + (m.dropped?.salesNoSalesSentinel ?? 0) > 0)) return n;
    // 榜上原始行月销是空的、查了详情以后有了数 = 详情把月销补回来了
    const origMissing = new Set((m.rows ?? []).filter((r) => isMissing(r.salesMonthly)).map((r) => String(r.id)));
    return (
      n +
      (m.flagged ?? []).filter(
        (x) => x?.row?.detailLookedUp === true && !isMissing(x.row.salesMonthly) && origMissing.has(String(x.row.id)),
      ).length
    );
  }, 0);
  return {reviewGot, fitCounts, sentinelRows, sentinelRefilled};
}

function flowScopeLimitations({
  adapter,
  caps,
  settings,
  productNarrow,
  sentinelRows,
  sentinelRefilled,
  salesRefillOn,
  seed,
}) {
  return [
    adapter.boardNote,
    caps.opportunityBoard
      ? `每张词榜只看前 ${settings.pagesPerName} 页；词榜总页数几十到一百多页不等，没看完的标"未取完"。`
      : '这个平台没有机会榜（按词的榜单）：取品只看类目畅销榜，主词只用于报告与专利检索。',
    sentinelRows > 0
      ? `数据哨兵：${adapter.platform} 畅销榜接口这一轮把 ${sentinelRows} 行商品的月销回成了 0，同一行累计销量有数（12 月初之前这个字段有数）——月销当"没采到"处理，**月销线判不了**，不是"这些品月销低于下限"。${
          salesRefillOn
            ? `能补的已按单品详情补查${sentinelRefilled > 0 ? `（${sentinelRefilled} 行补到了月销）` : '（这轮没有补到月销的）'}；详情也没带回月销的，照实留在待核、不出可做。`
            : '这个平台的详情带不回月销，没法补。'
        }`
      : null,
    settings.source === 'index' || !caps.bestSellers
      ? '本轮只从一张榜取品：榜内就是本轮的全部池子。'
      : `畅销榜拉 ${settings.salesPages ?? 0} 页；起页由 seed 与类目总页数决定（知道总页数后在整个带内轮换，最多到第 24 页起）；带外的品不会出现在这一路里——它们本来就已判"不做"。`,
    `品级判定的硬线是：共识否决、月销低于 ${productNarrow.salesMin}、售价出 ${productNarrow.priceMin}–${productNarrow.priceMax}、评论超 ${productNarrow.reviewMax}、评分低于 ${productNarrow.starMin}` +
      '；其余（老品、配件、多件装、数据缺）标"待核"提醒风险，不直接判死，也不删行。',
    caps.adData
      ? `主词广告费占售价超过 ${Math.round(settings.adShareMax * 100)}%（自定线）不压待核、照常查详情判可做，只在报告里贴提醒"${AD_HEAVY_HINT}"：主词广告费是"每单都靠大词广告带来"的保守估算，不代表本品的长尾词，也不算自然流出的单。下单前按本品自己的词核广告费。`
      : null,
    isMissing(productNarrow.fulfillmentShareMax)
      ? null
      : `履约费占售价超过 ${Math.round(productNarrow.fulfillmentShareMax * 100)}%（自定线）不判死、不压待核，只贴提醒"${FEE_HEAVY_HINT}"：小件的配送费有地板价，这条该进"算账"（扣完成本还剩多少，以深挖的整账为准），不在初筛拦路。`,
    `卖得比类目正常价贵一截（≥ ${EARLY_GUARDRAILS.premiumPriceRatio} 倍，自定线）的品同样只贴提醒"${PREMIUM_HINT}"：白牌可能卖不到这个价。白牌退路（按类目正常价扣佣金、履约费、主词广告后还剩多少）照样算出来写在提醒里，下单前先把整账算清。`,
    '类目归属是靠名字猜的品（没在类目节点里实名对上）只提醒、照常查详情，不再压成待核。',
    `往轮已选按 ${settings.ledgerFile ? settings.ledgerFile : '（本轮关闭）'} 去重，只在排序时往后放，不删行；种子 ${seed} 决定这轮用哪批方向词。`,
    '选市场只到细分类目：大类目汇总没意义，蓝海在细分类目里。',
    '判据只打标不否决：除禁区（食品/儿童/带电等）外，没有哪一条能把市场一票否决；结论里逐条列满足/不满足/缺数据。',
    '蓝海分只决定"先验证哪几个类目"（预算有限总得排个序），不是结论也不是名次；类目之间的名次见方案卡「先看类目」，按容量/集中度/走势/进入余量逐维度给。',
    !caps.adData
      ? '这个平台没有 CPC 与购买转化率数据：广告费占售价比判不了，所有品的"广告可投性"都是未知，要靠上架后实测。'
      : null,
    !caps.supplyQuote ? '这个平台没有接货源报价：深挖不算到岸成本与毛利。' : null,
    !caps.subCategoryRank ? '这个平台不给子类目名次：「低评高销」只按评论数判，"未进 Top100"这一半判不了。' : null,
    !caps.launchDate ? '这个平台不给上架日期：新品/老品判不了（趋势类预设里按上架月数筛的线全部记"没采到"）。' : null,
    !caps.seasonFlag ? '这个平台不给类目旺季月份：季节品/全年款两个角度判不了。' : null,
  ];
}

function flowAccountingLimitations({
  adapter,
  caps,
  settings,
  finalChecks,
  finalists,
  reviewChecks,
  patentScreen,
  benchmarkReturnUsed,
  benchmarkReturnLabels,
  assumedWeightUsed,
  fitCounts,
  reviewGot,
}) {
  return [
    adapter.currency !== 'USD'
      ? (() => {
          const conv = usdOf(1, adapter.currency);
          return conv.ok
            ? `站点币种是 ${adapter.currency}：售价与到岸成本已按${conv.live ? '实时汇率' : '当日汇率'}（1 ${adapter.currency} = $${conv.rate}，${conv.asOf ?? '日期未知'}）折成美元再算账，毛利/首单/回本都是美元口径；**是公开参考汇率、不是成交价**，结算时会有差。售价线、月销售额线按非美元站点处理（不设）。`
            : `站点币种是 ${adapter.currency}，但没取到它的实时汇率：利润算不出（要联网重跑）。`;
        })()
      : null,
    settings.deep > 0
      ? '促销冲榜要价格走势才判得全，这里只看了销量走势；专利只用关键词查，无命中只代表没查到。'
      : '这一轮没有开深挖：走势、1688 算账、专利都没查。候选只是"值得细看"，不是"可以做"的结论。',
    finalChecks > 0
      ? `入围复检只查 secondary / core 层、最多 ${settings.finalChecks} 个品；测试层跳过（试款不值得一次 450 额度的图搜）；外观专利图搜 ${settings.patentImageChecks ?? 1} 次。没查不等于没有。`
      : null,
    // 专利全量初筛（2026-11-30）：没跑 / 没得查都要在报告里说明，别让"没查"被读成"没问题"。
    // 当 candidates 为空时，patentScreen 会在下面 picklist 建好后再跑并补进 limitations。
    settings.patentScreenSkipReason ?? null,
    settings.patentScreen === true && patentScreen && patentScreen.attempted === 0
      ? '专利初筛：本轮没有可查的候选（没开深挖，或候选没有主词），没查不等于没问题。'
      : null,
    settings.patentScreen === true && patentScreen && patentScreen.attempted > 0
      ? '专利初筛只查美国外观设计的关键词命中：命中不证明侵权，0 命中不证明安全；外观图搜只对入围品做（一次 450 额度）。'
      : null,
    settings.patentScreen === true &&
    patentScreen &&
    patentScreen.attempted > 0 &&
    String(adapter.site ?? '').toUpperCase() !== 'US'
      ? `本轮站点是 ${adapter.site ?? '未知'}：免费专利初筛只覆盖美国外观设计，其他国家的专利没查。`
      : null,
    '运营循环：分层 / 清退 / 加注规则来自 knowledge/lifecycle-rules.mjs（每条带 source 与 confidence）；退出线缺数据的品降级为观察，不砍——宁可漏砍，不可误砍。',
    settings.deep > 0
      ? `差评主题：深挖的 ${Math.min(finalists.length, reviewChecks)} 个品里拉到 ${reviewGot} 个的评论主题（product_customers_say，每品 1 次调用）；改款线索只是"用户抱怨主题 + 映射方向"，不是改款方案，也不是这个品的全部差评。`
      : null,
    settings.hts ? null : '关税：本轮没给 --hts，算账的毛利是税前（关税未计，不等于免税）。',
    // 退货率（2026-12-01 立、2026-12-08 改）：亚马逊有类目退货率，另外四个平台没有。
    // 现在三档：卖家给的（--return-rate）> 平台实测 > 行业基准估的。哪一档都要说清——
    // 否则读者会把"毛利缺"读成"这个品不行"，或者把"估的"读成"实测的"。
    settings.returnRate !== undefined && settings.returnRate !== null
      ? `退货率：本轮用 ${settings.returnRate}% 是**人工给的**（--return-rate），不是平台实测；毛利、gapPt、首单占用都随这个假设变，换一个数结论就会变。`
      : benchmarkReturnUsed > 0
        ? `退货率：有 ${benchmarkReturnUsed} 个类目平台不回退货率，按行业基准共识带的上沿估了（${[...benchmarkReturnLabels].join('、')}；行业口径，不是平台实测）。毛利、广告余量、首单占用都随这个假设变：知道自己类目退货率的用 --return-rate 给一个；不想估的加 --no-return-benchmark（那样毛利算不出）。亚马逊照旧用类目报告里的实测值。`
        : '退货率：本轮没有公给退货率，也没有按行业基准估。亚马逊用类目报告里的实测值；沃尔玛/Temu/TikTok/Shopee 接口没有退货率、类目又对不上行业基准的 → 净收入与毛利算不出（这不是"没有好品"）。卖家知道自己类目的退货率可以用 --return-rate 给一个。',
    assumedWeightUsed > 0
      ? `重量：有 ${assumedWeightUsed} 个品平台不回重量，头程和履约费按你给的 --assume-weight-kg ${settings.assumeWeightKg}kg 算；这个假设偏了，成本就跟着偏。`
      : null,
    settings.assumeFulfillmentUsd
      ? `履约费：平台没有核实过的履约费率（Shopee 尾程、Temu），按你给的 --assume-fulfillment-usd $${settings.assumeFulfillmentUsd}/单 算；这是人工假设，不是平台费率。`
      : null,
    settings.assumeAdShare
      ? `广告费：平台不给点击价 / 转化率的品，按你给的 --assume-ad-share 估（每单广告费 = 售价 × ${settings.assumeAdShare}%，假设每一单都靠广告带来）；这是人工假设，广告余量与回本周期都随它变，上架后要拿实测 ACOS 重算。`
      : !caps.keywordCpc
        ? '广告：这个平台的接口不给点击价 / 转化率，账里没扣广告费，"广告余量"判不了（没拦，只提醒）；想先估一个，加 --assume-ad-share 给个占比。'
        : null,
    // 2026-12-01：跨平台横比的口径没有统一过，以前报告不说，读者会把两边的月销/评论数直接比大小。
    '口径差异：月销与评论数各平台接口字段不同（本仓库只把空值归一成 null，没做口径换算，评论数是否含变体汇总也未核实），跨平台只能看"量级"，不能直接比绝对数；价格按各自站点币种原样展示。',
    fitCounts.fits || fitCounts.negotiate || fitCounts.bulkOnly || fitCounts['bulk-only']
      ? `起订量：可小单 ${fitCounts.fits ?? 0} 个、需谈 ${fitCounts.negotiate ?? 0} 个、只能整批 ${fitCounts['bulk-only'] ?? 0} 个、没拿到起订量 ${fitCounts.unknown ?? 0} 个。起订量来自 1688 报价；采购量低于起订量时算账拿不到价，这类品会直接标"待核"。`
      : '起订量：本轮没有拿到任何报价的起订量，能不能接小单全部"待核"（别当默认一件起订）。',
    `资金占用：到岸成本是**整包价**（itemsPerPackage 件一包），首单占用 = 整包价 × 整包数；整包数 = floor(--qty ${settings.qty ?? 150} ÷ 每包件数)，与到岸成本同单位。回本周期 = 首单占用 ÷ 月净利，单件净利 = 毛利 − 按主词 CPC ÷ 购买转化率推的每单广告费（不是本品实测 ACOS）；月销取榜上竞品的平台月销估算，不是自身预测。广告测试预算未计；缺数就算不出，报告写"待核"，不拿毛利顶净利。`,
    '本地模型只出标签（品型、配件、多件装、关键词分组），过不了校验的条目已丢弃并记在本地台账；所有数字由程序算。',
  ];
}

function appendDeepTemuLimitations(limitations, settings, adapter) {
  if (settings.deep > 0) limitations.push('利润是条件式模型估算，不等于实际到账。');
  // Temu 的账（2026-12-09 重做，联网核实后定的口径）：全托管走供货价账——收入是供货价、不是零售价，平台扣点按
  // (零售价 − 平台运费) × 后台扣点率算，再扣拿货价、国内段运费；半托管走跨境模板 + 卖家按后台填的类目佣金。
  // 平台没有公开的统一费率表，四个数全由卖家给；缺哪个就照实写缺什么（文案在 temu-supply-account.mjs 的 temuAccountNotes）。
  if (settings.deep > 0 && String(adapter.platform ?? '').toLowerCase() === 'temu') {
    limitations.push(
      ...temuAccountNotes({
        mode: settings.temuMode ?? 'full',
        supplyPriceCny: settings.temuSupplyPriceCny ?? null,
        commissionPct: settings.temuCommissionPct ?? null,
        shippingFeeUsd: settings.temuShippingFeeUsd ?? null,
        domesticFreightPerKgCny: settings.temuDomesticFreightCny ?? null,
        site: settings.site ?? null,
      }),
    );
  }
}

function appendPriorSkippedLimitation(limitations, allMarkets) {
  // 先验因为额度紧没查的类目（见 priorBudgetOk）：季节 / 退潮线没判，局限段照实写。
  // 没查先验、随后拉榜又撞上限的那个类目不算（它没"直接拉了榜"，报告里另有"调用上限"那句话）
  const priorSkippedN = allMarkets.filter((m) => m?.priorSkippedForBudget && !m.stoppedBy).length;
  if (priorSkippedN > 0) {
    limitations.push(
      `有 ${priorSkippedN} 个类目因为额度不够，没查先验（占比 / 类目走势）就直接拉了榜：这些类目的季节 / 退潮线没判，以深挖结论为准。`,
    );
  }
}

async function appendWeightTopupLimitations(limitations, {allMarkets, settings, adapter, log}) {
  // 初筛补重量（2026-12-09 用户定调）：可做品里缺重量的，末尾批量补一次详情，再用重量重判。
  // 由来：隐赚榜回包 25 个字段里没有重量，详情只花在"判不准"的品上——一轮 42 个可做里 34 个没重量，
  // "只找轻小件"这个画像前提等于没验证。补一次详情比加重量硬闸省：硬闸会把 42 个压到 8 个。
  // 只在显式开时跑（select.mjs 默认开；测试直接调 runFlow 时 undefined，不跑）。
  const weightTopup = {requested: 0, filled: 0, downgraded: 0, calls: 0, skipped: null};
  if (settings.weightTopup === true) {
    const targets = [];
    for (const m of allMarkets) {
      for (const x of m.picks ?? []) {
        if (String(x?.verdict) !== '可做') continue;
        const w = x?.row?.weightKg;
        if (w === null || w === undefined) targets.push(x);
      }
    }
    weightTopup.requested = targets.length;
    const maxN = Math.max(0, Math.floor(Number(settings.weightTopupMax ?? 60) || 0));
    const todo = targets.slice(0, maxN);
    if (todo.length < targets.length) {
      weightTopup.skipped = `补重量只补了前 ${todo.length} 个（--weight-topup-max=${maxN}），其余 ${targets.length - todo.length} 个重量照旧缺`;
    }
    if (todo.length) {
      log?.(`补重量：${todo.length} 个可做品缺重量，末尾批量查详情`);
      const ids = [...new Set(todo.map((x) => String(x.row.id)))];
      const detail = await stageDetails({adapter, ids, log});
      weightTopup.calls = detail.calls ?? ids.length;
      const applied = applyWeightTopup(todo, detail.found, {
        feeShareMax: Number(settings.weightTopupFeeShare ?? 0.25),
        weightKgMax: Number(settings.weightTopupWeightMax ?? 2),
      });
      weightTopup.filled = applied.filled;
      weightTopup.downgraded = applied.downgraded;
      // picks 与 flagged 是同一批对象引用，改一个就是改两个；这里只重算计数
      for (const m of allMarkets) {
        if (!m.counts) continue;
        m.counts = {
          可做: (m.flagged ?? []).filter((x) => x.verdict === '可做').length,
          待核: (m.flagged ?? []).filter((x) => x.verdict === '待核').length,
          不做: (m.flagged ?? []).filter((x) => x.verdict === '不做').length,
        };
      }
      log?.(
        `补重量：拿到 ${weightTopup.filled}/${todo.length} 个重量，改判 ${weightTopup.downgraded} 个（运费占售价超线 / 单件超 2kg / 重量过轻 降待核）`,
      );
      limitations.push(
        `补重量：可做品里 ${weightTopup.requested} 个缺重量，末尾补查 ${weightTopup.calls} 次详情，补到 ${weightTopup.filled} 个` +
          `${weightTopup.downgraded ? `，其中 ${weightTopup.downgraded} 个因运费占售价超线 / 单件超 2kg / 重量过轻改判待核` : ''}` +
          `${weightTopup.skipped ? `；${weightTopup.skipped}` : ''}。这是初筛末尾的一次性补采，不是重量线。`,
      );
      if (weightTopup.filled < todo.length) {
        limitations.push(
          `补重量：${todo.length} 个可做品里只拿到 ${weightTopup.filled} 个的重量，其余 ${todo.length - weightTopup.filled} 个详情没返回重量——到岸成本仍算不出，行上标"重量缺"。`,
        );
      }
    }
  }
}

export async function buildFlowLimitations(ctx) {
  const {
    adapter,
    allMarkets,
    assumedWeightUsed,
    benchmarkReturnLabels,
    benchmarkReturnUsed,
    candidates,
    caps,
    finalChecks,
    finalists,
    log,
    patentScreen,
    productNarrow,
    reviewChecks,
    salesRefillOn,
    seed,
    settings,
  } = ctx;

  const sourceLabel = sourceLabelOf(adapter, settings.source); // 2026-11-30：差评主题与起订量的覆盖情况要写进口径，读者才能判断"没看到"是因为没有还是没查。
  const {reviewGot, fitCounts, sentinelRows, sentinelRefilled} = countFlowLimitations({candidates, allMarkets});
  const limitations = [
    ...flowScopeLimitations({
      adapter,
      caps,
      settings,
      productNarrow,
      sentinelRows,
      sentinelRefilled,
      salesRefillOn,
      seed,
    }),
    ...flowAccountingLimitations({
      adapter,
      caps,
      settings,
      finalChecks,
      finalists,
      reviewChecks,
      patentScreen,
      benchmarkReturnUsed,
      benchmarkReturnLabels,
      assumedWeightUsed,
      fitCounts,
      reviewGot,
    }),
  ].filter(Boolean);
  appendDeepTemuLimitations(limitations, settings, adapter);
  appendPriorSkippedLimitation(limitations, allMarkets);
  await appendWeightTopupLimitations(limitations, {allMarkets, settings, adapter, log});
  return {limitations, sourceLabel};
}
