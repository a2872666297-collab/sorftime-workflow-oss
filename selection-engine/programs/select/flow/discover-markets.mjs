// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：discoverMarketPool
import {runTask} from '../../../local/tasks.mjs';
import {historySeededMarkets} from '../rules.mjs';
import {stageBroadMarkets, stageTopNodeMarkets} from './market-discovery-top.mjs';
import {screenCategoriesLocally, stageMarkets, stageOptionsBase} from './market-discovery.mjs';

export async function discoverMarketPool(ctx) {
  const {
    adapter,
    allowReg,
    day,
    directed,
    directions,
    history,
    keepOrder,
    log,
    marketNarrow,
    now,
    physKey,
    physPrior,
    policy,
    productNarrow,
    seed,
    settings,
    spareDirections,
    stageIndexMarkets,
    useLocal,
  } = ctx;
  let {cats} = ctx;

  // 2026-12-03 发现层升级：
  // 1) 新手/日常默认盲扫且适配器提供 8 大安全顶级行业（category_search_from_top_node）：按行业轮转直筛，
  //    每行业 1 次调用拿 20 个细分类目，过 7 道硬门禁+本地审查并跨行业交错，替代 0 产出矿坑 search_categories_broadly；
  // 2) 全品类放开（--allow-regulated）或只实现 discoverMarkets 的适配器：走全站蓝海直筛（同样配 7 道硬门禁）；
  // 3) 不够目标数再用干净跨行业词池补足。
  const canTopNodeDiscover =
    !cats &&
    // 安全行业直筛的节点表是**美国站节点号**（SAFE_AMAZON_TOP_NODES）；别的站点拿去查会空手而归，
    // 所以只在美国站用，其余站点走"方向词 → category_search_from_product_name → 类目"（2026-12-03）
    String(adapter.site ?? 'US').toUpperCase() === 'US' &&
    settings.usingDefaultDirections === true &&
    !directed &&
    !settings.directionsFrom &&
    !allowReg &&
    typeof adapter.discoverTopNodeMarkets === 'function' &&
    Array.isArray(adapter.safeTopNodes) &&
    adapter.safeTopNodes.length > 0;
  const canBroadDiscover =
    !cats &&
    !canTopNodeDiscover &&
    settings.usingDefaultDirections === true &&
    !directed &&
    !settings.directionsFrom &&
    typeof adapter.discoverMarkets === 'function';
  const runLocal = typeof settings.runLocal === 'function' ? settings.runLocal : runTask;
  const usedDirections = new Set();
  const broadTarget = Math.max(settings.markets * 3, 12);
  // 要几个出货类目（--categories，2026-12-03 第三轮复盘：默认 3 个类目太少、还挤在一个行业，卖家没得挑）
  const wantMarkets =
    Number.isFinite(Number(settings.categories)) && Number(settings.categories) > 0
      ? Number(settings.categories)
      : null;
  // 2026-12-03 用户定调：品只从隐赚榜来 → 类目也由隐赚榜反推（榜上没品的类目自然不进名单）
  const canIndexDiscover =
    !cats &&
    settings.indexOnly === true &&
    String(settings.source) === 'index' &&
    typeof adapter.listBoard === 'function' &&
    Array.isArray(directions) &&
    directions.length > 0;
  // 隐赚发现层的参数收在一处：初跑和"出货率低了换词"用的是同一套，只换 seed 轮换到别的词
  const indexDiscoverParams = {
    adapter,
    keywords: directions,
    // 验证词库的词按抽出来的顺序翻（不再按形态分带重排；分带已在抽样时算进权重）
    keepOrder,
    marketNarrow,
    // 2026-12-03：以前只放 max(24, 目标 ×2) 个类目进验证，20 个类目才出 5 个可做；
    // 隐赚反推出来的类目池有上百个，放得太少等于自己卡脖子。放到 目标 ×8（上限 80，与 scanCap 对齐），
    // 因为当天第二轮会被上一轮的"排除"挡掉一部分，进验证的必须多于想扫的。
    needMarkets: wantMarkets ? Math.min(80, Math.max(broadTarget * 3, wantMarkets * 8)) : broadTarget * 2,
    maxKeywords: Math.max(1, Number(settings.indexSeedCount) || 10),
    pagesPerSeed: Math.max(1, Number(settings.indexPages) || 1),
    wordPrior: physPrior,
    priorKey: physKey,
    priceMin: productNarrow.priceMin ?? null,
    priceMax: productNarrow.priceMax ?? null,
    salesMin: settings.salesFloor ?? productNarrow.salesMin ?? null,
    salesMax: settings.salesCeiling ?? productNarrow.salesMax ?? null,
    excludeWords: settings.excludeWords ?? [],
    allowRegulated: allowReg,
    strictChinaSeller: policy.strictChinaSeller === true,
    today: now,
    log,
  };
  // 这一轮已经捞过的方向词：换词那一次要跳过它们（换一批 = 换没捞过的）
  const indexWordsUsed = new Set();
  // maxKeywords 不传 = 整批宽度（--seeds）；池子空了 / 换词时传一个小的，只补几个没捞过的词
  const discoverIndex = async (seedValue, {maxKeywords = null} = {}) => {
    const out = await stageIndexMarkets({
      ...indexDiscoverParams,
      ...(Number(maxKeywords) > 0 ? {maxKeywords: Math.max(1, Math.trunc(Number(maxKeywords)))} : {}),
      seed: seedValue,
      skipWords: [...indexWordsUsed],
    });
    for (const w of out.keywordsUsed ?? []) indexWordsUsed.add(String(w).trim().toLowerCase());
    return out;
  };
  if (canIndexDiscover) {
    cats = await discoverIndex(seed);
  } else if (canTopNodeDiscover) {
    cats = await stageTopNodeMarkets({
      adapter,
      marketNarrow,
      productNarrow,
      // 要的出货类目越多，发现层越不能见好就收（否则凑够两打可用类目就不再扫剩余行业）
      needMarkets: wantMarkets ? Math.max(broadTarget, wantMarkets * 4) : broadTarget,
      // 先扫 5 个不同日常安全行业（5 次调用 ≈ 100 个细分类目），把其余调用留给先验与单品详情；不够会自动继续扫剩余行业
      maxIndustries: Math.min(adapter.safeTopNodes.length, 5),
      // 最对口的行业往深处翻几页（--top-pages，默认 1 = 只看第 1 页）
      deepPages: Math.max(1, Math.trunc(Number(settings.topPages)) || 1),
      seed,
      excludeWords: settings.excludeWords ?? [],
      allowRegulated: allowReg,
      strictChinaSeller: policy.strictChinaSeller === true,
      today: now,
      useLocal,
      runLocal,
      log,
    });
  } else if (canBroadDiscover) {
    cats = await stageBroadMarkets({
      adapter,
      marketNarrow,
      productNarrow,
      needMarkets: broadTarget,
      maxPages: 3,
      seed,
      excludeWords: settings.excludeWords ?? [],
      allowRegulated: allowReg,
      strictChinaSeller: policy.strictChinaSeller === true,
      today: now,
      useLocal,
      runLocal,
      log,
    });
  }
  // 往轮在**这套预设**下出过可做的类目（2026-12-04）：本地模型的禁区审查拦它也不丢（见 screenCategoriesLocally 的 keepIf）。
  // 只认带了本预设标记的战绩（本轮管线写的）：没带标记的老记录是别的规则下出的货，本地模型说它是禁区照旧拦——
  // 冷启动回放里几个餐具类目（本地模型每轮都拦）就是靠老记录混进来的
  const provenForRun = (item) => {
    const rec = item?.rec ?? item;
    const h = history[String(rec?.id ?? '')];
    return Boolean(settings.preset) && Boolean(h) && h.preset === settings.preset && (h.viable ?? 0) > 0;
  };
  // 老出货类目回锅（2026-12-04，--from-history=N）：战绩里最近出过可做的类目直接进池子，和发现层找回来的一起交给 rankMarkets 排。
  // 回锅的类目不需要方向词发现，货从隐赚榜来（按它的榜词翻页，见下面 indexOnly 那一段）。只在美国站开：战绩表不分站点，别的站点的节点号混进来会白验。
  // 按最近扫描日期排、只认同一预设出的货（rules.mjs 的 historySeededMarkets）：战绩表里混着旧管线留下的部门级大类，按可做数排会把它们全放到前面
  const historySeeded =
    canIndexDiscover && String(adapter.site ?? '').toUpperCase() === 'US'
      ? historySeededMarkets(history, {
          day,
          count: Number(settings.fromHistory ?? 0),
          exclude: (cats?.list ?? []).map((x) => String(x.rec?.id ?? x?.id ?? '')),
          preset: settings.preset ?? null,
          platform: adapter.platform ?? null,
          site: adapter.site ?? null,
        })
      : [];
  if (historySeeded.length) {
    cats = {...(cats ?? {}), list: [...(cats?.list ?? []), ...historySeeded]};
    log?.(
      `老出货类目回锅：${historySeeded.length} 个往轮出过可做的类目直接进池子（${historySeeded
        .slice(0, 6)
        .map((x) => x.rec.name)
        .join('、')}${historySeeded.length > 6 ? '…' : ''}），货照样从隐赚榜来（按它的榜词翻页）`,
    );
  }
  // 隐赚路线不走这段（2026-12-04 修）：类目是隐赚榜反推出来的时候，不够数只能"再翻没捞过的方向词"（循环里的补抽），
  // 不能拿"按类目名搜"的老路凑——那条路带回来的类目手里没有隐赚行，和"品只从隐赚榜来"冲突。
  // 以前只要适配器有安全行业直筛的能力（真亚马逊适配器都有），发现层一薄就会漏到这里（入口空跑时撞见）
  if (cats && !canIndexDiscover && (canTopNodeDiscover || canBroadDiscover)) {
    // 开局至少凑够 settings.markets 个候选才进循环；如果进循环后先验市场拦截过多导致池子见底，
    // 循环内还会按需动态跨行业补抽，既不提前白烧调用，也不因池子浅中途憋屈停工。
    if (cats.total < settings.markets && !cats.stoppedBy && typeof adapter.findMarkets === 'function') {
      const wantExtra = Math.max(settings.markets * 2 - cats.total, settings.markets);
      const seedBatch = directions.slice(0, Math.max(settings.markets, 6));
      for (const w of seedBatch) usedDirections.add(w);
      log?.(
        `${canTopNodeDiscover ? '安全行业直筛' : '全站蓝海直筛'}只命中 ${cats.total} 个可用类目（目标 ≥${settings.markets}），用跨行业方向词池补足`,
      );
      const extra = await stageMarkets({
        ...stageOptionsBase({adapter, marketNarrow, productNarrow, policy, now, log, useLocal, settings, allowReg}),
        directions: seedBatch,
        moreDirections: directions.slice(seedBatch.length).concat(spareDirections),
        needMarkets: wantExtra,
        topUpCap: Math.max(settings.markets, 6),
        stopWhenEnough: true,
      });
      for (const w of directions.slice(seedBatch.length, seedBatch.length + (extra.toppedUp ?? 0)))
        usedDirections.add(w);
      const extraScreened = await screenCategoriesLocally(extra.list, {
        useLocal,
        allowRegulated: allowReg,
        run: runLocal,
        log,
        keepIf: provenForRun,
      });
      const seenIds = new Set(cats.list.map((x) => String(x.rec.id)));
      const merged = [...cats.list, ...extraScreened.kept.filter((x) => !seenIds.has(String(x.rec.id)))];
      cats = {
        ...cats,
        list: merged,
        total: merged.length,
        skipped: [...cats.skipped, ...extra.skipped, ...extraScreened.blocked],
        loose: extra.loose,
        rescued: extra.rescued,
        failed: [...cats.failed, ...extra.failed],
        stoppedBy: extra.stoppedBy ?? cats.stoppedBy,
        toppedUp: (extra.toppedUp ?? 0) + seedBatch.length,
        directionsUsed: [...usedDirections],
      };
    }
  }
  // 卖家点名了方向却没点名放开合规类目时（如只给了 --directions 没加 --allow-regulated），
  // 仍然不替卖家删行业：他给的词就是他要看的行业。盲扫才用共识黑名单。
  if (!cats) {
    cats = await stageMarkets({
      adapter,
      directions,
      marketNarrow,
      log,
      useLocal,
      excludeWords: settings.excludeWords ?? [],
      allowRegulated: allowReg,
      moreDirections: spareDirections,
      // 凑够 2 倍于本轮要看的类目数（一批不出品，补批也够用）；最多多抽 markets×2 个词
      needMarkets: settings.markets * 2,
      topUpCap: settings.markets * 2,
    });
    for (const w of directions) usedDirections.add(w);
    for (const w of spareDirections.slice(0, cats.toppedUp ?? 0)) usedDirections.add(w);
  }
  // 方向词池 / 垂类展开拿到的类目，未做过本地禁区审查且处于新手盲扫（!allowReg）时补审一遍
  if (!cats.localScreened && useLocal && !allowReg && cats.list?.length) {
    const screened = await screenCategoriesLocally(cats.list, {
      useLocal,
      allowRegulated: allowReg,
      run: runLocal,
      log,
      keepIf: provenForRun,
    });
    cats = {
      ...cats,
      list: screened.kept,
      total: screened.kept.length,
      skipped: [...(cats.skipped ?? []), ...screened.blocked],
      localScreened: true,
    };
  }
  log?.(
    cats.keywordsUsed?.length
      ? `选市场：隐赚反推 ${cats.keywordsUsed.length} 个方向词，${cats.list.length} 个类目进验证（发现层门禁剔除 ${cats.skipped.length} 个）`
      : cats.topNodesUsed?.length
        ? `选市场：日常安全行业直筛 ${cats.topNodesUsed.length} 个行业（${cats.topNodesUsed.join('、')}），命中可用细分类目 ${cats.total} 个，按共识与发现层门禁剔除 ${cats.skipped.length} 个${cats.stoppedBy ? `（提前停止：${cats.stoppedBy}）` : ''}`
        : cats.broadPages
          ? `选市场：全站蓝海直筛 ${cats.broadPages} 页，命中可用细分类目 ${cats.total} 个，按共识剔除 ${cats.skipped.length} 个${cats.stoppedBy ? `（提前停止：${cats.stoppedBy}）` : ''}`
          : `选市场：${directions.length} 个方向词，命中可用细分类目 ${cats.total} 个，按共识剔除 ${cats.skipped.length} 个，模糊带出不沾边 ${cats.loose.length} 个` +
            `${cats.toppedUp ? `（不够，补抽了 ${cats.toppedUp} 个方向词）` : ''}` +
            `${cats.rescued.length ? `（🟢 本地模型从里面捞回 ${cats.rescued.length} 个）` : ''}` +
            `${cats.stoppedBy ? `（提前停止：${cats.stoppedBy}）` : ''}`,
  );
  return {cats, canIndexDiscover, discoverIndex, historySeeded, provenForRun, runLocal, usedDirections, wantMarkets};
}
