// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：rankMarketPool
import {
  exclusionFormSig,
  exclusionSig,
  inCategory,
  isRecentFlop,
  PRODUCT_RULES_VERSION,
  rankMarkets,
} from '../rules.mjs';
import {pickVertical} from '../vertical.mjs';
import {categoryFormTier, indexPriceTier} from '../physical-prior.mjs';
import {DEFAULT_TARGET_MARKETS, interleaveByDirectionThenTier, interleaveByTierThenDirection} from './market-rules.mjs';
import {cheapJudgeable} from './market-boards.mjs';

export async function rankMarketPool(ctx) {
  const {
    adapter,
    canIndexDiscover,
    categoryMode,
    cats,
    day,
    directed,
    freshFirst,
    history,
    log,
    marketNarrow,
    physKey,
    physLinesOn,
    physPrior,
    policy,
    productNarrow,
    settings,
    wantMarkets,
  } = ctx;

  // 自动选题（2026-11-30）：老运营不会"跨类目各抓一个"，而是一个垂类里做宽。
  // 这里不问用户选哪个垂类：程序按需求量级、集中度、自营占比、评论余量、价格带、
  // 全年款、退货率打分，挑最高的一族，然后在族内排货。
  // 要几个（--want）：要得越多，候选类目池子得越大；没给就沿用老口径（markets×3）
  const wantN = Number.isFinite(Number(settings.want)) && Number(settings.want) > 0 ? Number(settings.want) : null;
  // 扫到多少个股类目就停（防跑飞）：有目标时按目标放大，上限 80 个
  // 要的出货类目越多，候选类目池子得越大（按"每个类目至少两成能出货"估，上限 80 个）
  const scanCap = wantN
    ? Math.min(
        Math.max(settings.markets * 3, settings.markets * (1 + Math.ceil(wantN / Math.max(1, settings.markets)))),
        80,
      )
    : // 显式给了 --categories 或走默认目标（2026-12-04）：默认目标放到 10 以后，老口径 markets×3 = 24 个类目，扫完只覆盖到 8/10 就被上限拦了
      // 按目标的 5 倍放大、最多 80 个；真正的花费仍由调用上限和额度线兜底
      Math.min(80, Math.max(settings.markets * 3, (wantMarkets ?? DEFAULT_TARGET_MARKETS) * 5));
  // 规则指纹（2026-12-02）：往轮的"排除"只在同一套规则下才压住类目；规则或参数变了，旧排除不算数，重新看
  const ruleParts = {
    guardVer: 8, // 2026-12-03 再升版：严格类目硬线校准到 25%/55%/2500 + 重量与履约费哨兵，解锁旧规则误排除记录
    tier: policy.tier?.id,
    categoryMode,
    strictReturnRate: policy.strictReturnRate,
    strictChinaSeller: policy.strictChinaSeller,
    market: marketNarrow,
    maxReturnRate: settings.maxReturnRate,
    adShareMax: settings.adShareMax,
    adShareSoft: settings.adShareSoft,
    trendGate: settings.trendGate,
    excludeWords: settings.excludeWords ?? [],
    platform: settings.platform,
  };
  const ruleSig = exclusionSig(ruleParts);
  // "刚扫过又没出货"另记一份指纹（2026-12-04 晚）：在上面那份之外再带品级规则版本。
  // "0 可做"是品级规则下的结论，改了哪条线当硬线、哪条只提醒就得重新看；类目排除那套指纹不动，自营垄断 / 红海这些不该跟着失忆
  const scanSig = exclusionSig({...ruleParts, productRules: PRODUCT_RULES_VERSION});
  // 形态类排除另记一份指纹（2026-12-03 夜）：只跟"超重 / 履约费超线"这两条线挂钩。
  // 整批超重是实物形态的事实，调退货率线、广告闸这类规则不该让它失忆——当晚规则指纹变了 9 次，
  // 同一批超重类目被重复扫了 92 次（260 次详情调用）。重量线或履约费线动了，formSig 才变，才重新看
  const formSig = exclusionFormSig({
    weightKgMax: productNarrow.weightKgMax,
    fulfillmentShareMax: productNarrow.fulfillmentShareMax,
    platform: settings.platform,
  });
  // 分层排序（2026-12-03）：安全行业直筛来的类目带 everydayForm / lightTier（核心名词是不是轻小日用品形态、是哪一层），
  // 有重量上限（轻小件预设）时按三层排：垫/衬/托盘 → 其他收纳件 → 看不出形态的；没有重量上限时仍是两层（日用品形态在前）。
  // 同一层里仍按蓝海分 + 往轮战绩排；别的发现通道（方向词 / 全站直筛）没有这个标记，不分层，老行为不变
  const weightCapped = productNarrow.weightKgMax !== null && productNarrow.weightKgMax !== undefined;
  // 往轮空手而归的类目在本行业里退一层（2026-12-03）：抽屉收纳查了七轮 0 可做，还排在同行业没查过的类目前面就是白烧
  const flopDemote = (rec, base) => {
    const h = history[String(rec?.id ?? '')];
    const ageDays = h?.day && day ? (Date.parse(day) - Date.parse(h.day)) / 86400000 : null;
    const flop = ageDays !== null && ageDays >= 0 && ageDays <= 14 && (h.viable ?? 0) === 0 && (h.picked ?? 0) >= 4;
    return flop ? Math.min(2, base + 1) : base;
  };
  // 隐赚反推来的类目（indexOnly 路线）以前不分层（tierOfRec 为 null，全在第 0 层，只按命中数和往轮战绩排）——
  // 收纳盒 / 架子 / 箱子这类实测几乎全超重的类目照样排在前面。现在两条线决定沉不沉底（都是只排先后，不删不改判定）：
  //   ① 实测形态表（physical-prior.mjs）：核心名词实测出货少的沉底。自己查过 ≥5 个详情的用自己的通过率，
  //      没查过的借同名核心名词的经验；实测好的和没数的都按正常排（留一验证里两者没差别）。没有表时这条不生效
  //   ② 发现层售价构成（indexPriceTier）：榜里便宜品占比低的类目多半是大件，沉底。发现层一回来就看得见，
  //      不花任何调用；只在美国站、开了重量或履约费线时用
  const formTierOf =
    canIndexDiscover && physPrior
      ? (rec) => Math.min(2, flopDemote(rec, categoryFormTier(physPrior, physKey, rec)))
      : null;
  const indexRowsOf = new Map(
    cats.list.map((x) => [String((x?.rec ?? x)?.id ?? ''), Array.isArray(x?.indexRows) ? x.indexRows : null]),
  );
  const priceTierOf =
    canIndexDiscover && physLinesOn && String(settings.site ?? '').toUpperCase() === 'US'
      ? (rec) =>
          Math.min(
            2,
            flopDemote(
              rec,
              indexPriceTier(indexRowsOf.get(String(rec?.id ?? '')), {
                site: settings.site,
                currency: adapter.currency,
                enabled: true,
              }),
            ),
          )
      : null;
  // 出过可做的类目整批排在最前面（2026-12-04 第二次调：原来和"形态没毛病的新类目"同在第 1 层，按行业轮询时
  // 被摊到第 1、第 10、第 19 位——回锅来的老出货类目排在十几个没查过的后面。现在出过货的全在第 0 层，先扫完再扫别的）
  const provenBefore = (rec) => (history[String(rec?.id ?? '')]?.viable ?? 0) > 0;
  const indexTierOf =
    formTierOf || priceTierOf
      ? (rec) =>
          provenBefore(rec) ? 0 : Math.max(formTierOf ? formTierOf(rec) : 1, priceTierOf ? priceTierOf(rec) : 1)
      : null;
  const tierOfRec = cats.topNodesUsed?.length
    ? weightCapped
      ? (rec) => Math.min(2, flopDemote(rec, Number(rec?.lightTier ?? 2) + (rec?.lowPrice ? 1 : 0)))
      : (rec) => Math.min(2, flopDemote(rec, (rec?.everydayForm ? 0 : 1) + (rec?.lowPrice ? 1 : 0)))
    : indexTierOf;
  // 同一层里，手里"光凭榜上数字就能判"的货多的类目排前面（2026-12-04）：一个词只翻第 1 页时，有的类目手里十几条、有的只有一两条，
  // 货多的类目两三个详情就出货，货少的翻几页也常常白翻。每个类目最多加 30 分，只排先后。
  // 出过可做的类目不加（它们的货这轮还没翻，加了反而把回锅的老类目挤到后面）
  const indexJudgeableBoost = (x) => {
    const id = String(x?.rec?.id ?? '');
    if ((history[id]?.viable ?? 0) > 0) return 0;
    const rows = Array.isArray(x?.indexRows) ? x.indexRows : [];
    return Math.min(
      30,
      rows.filter((r) => inCategory(r, {id, name: x?.rec?.name}).in && cheapJudgeable(r, productNarrow)).length * 3,
    );
  };
  let ranked = rankMarkets(cats.list, {
    take: Math.max(scanCap, settings.markets),
    history,
    day,
    ruleSig,
    scanSig,
    formSig,
    tierOf: tierOfRec,
    boostOf: canIndexDiscover ? indexJudgeableBoost : null,
    // 新类目优先（显式 --fresh-first）：出过可做的老类目排到没出过的后面，只排先后
    freshFirst,
    // 刚扫过又没出货的类目，--flop-skip 天内不重复扫（默认 2；0 = 关）
    flopSkipDays: Math.max(0, Math.trunc(Number(settings.flopSkipDays ?? 2)) || 0),
    preset: settings.preset ?? null,
    // 老规则记下的"广告费过高"排除：默认这条线只贴提醒，不再压着类目；显式硬卡（adShareSoft: false）才照旧跳过
    adExcludeHard: settings.adShareSoft === false,
  }).map((x) => ({
    // 容错：list 里混进裸 rec 也不能让整轮崩（形状不一致就是这么炸的）
    rec: x.rec ?? x,
    score: x.score ?? null,
    tier: x.tier ?? 0,
    weight: x.weight ?? 0,
    // --fresh-first 的排位（0 没扫过 / 1 扫过没出货 / 2 出过可做）：后面交错排布、补抽合池都要按它把没扫过的放前面
    seenRank: x.seenRank ?? 0,
    // 发现层捞到的品要跟着类目走下去（2026-12-03 夜修）：以前这一步把它弄丢了，"直接用捞到的品判"那条快路
    // 一次都没走通，每个类目都在按词重搜——白花调用，搜回来的行还有一大半是别的类目的
    indexRows: Array.isArray(x.indexRows) ? x.indexRows : undefined,
    indexTerms: Array.isArray(x.indexTerms) ? x.indexTerms : undefined,
  }));
  // 刚扫过又没出货、这一轮跳过的类目（rankMarkets 按 --flop-skip 过滤掉的）：日志和报告都要说清是跳过了，不是没看见
  const flopDays = Math.max(0, Math.trunc(Number(settings.flopSkipDays ?? 2)) || 0);
  const flopSkipped = (cats.list ?? [])
    .filter((x) =>
      isRecentFlop(history[String((x?.rec ?? x)?.id ?? '')], {
        day,
        days: flopDays,
        preset: settings.preset ?? null,
        ruleSig: scanSig,
      }),
    )
    .map((x) => (x?.rec ?? x)?.name);
  if (flopSkipped.length) {
    log?.(
      `刚扫过又没出货、${flopDays} 天内不重复扫的类目 ${flopSkipped.length} 个：${flopSkipped.slice(0, 8).join('、')}${flopSkipped.length > 8 ? '…' : ''}`,
    );
  }
  // 跨方向/行业交错排布（非指定单垂类时），避免同一个方向词的几个相近细类占满前排。
  // 安全行业直筛的盲扫改成行业轮询优先（2026-12-03 第三轮复盘）：垫类优先会让出货类目全落在宠物——
  // 薄小形态几乎只剩宠物有；卖家要"有得挑"，每个行业最像轻小件的类目得先各出一个
  if (!directed && settings.vertical !== 'cluster' && settings.vertical !== 'auto') {
    const interleave = cats.topNodesUsed?.length ? interleaveByDirectionThenTier : interleaveByTierThenDirection;
    // 新类目优先（--fresh-first）：没扫过的先按老规矩交错排，扫过的整体接在后面。不分开交错的话，
    // 老类目只要在自己行业里是独苗，轮询第一圈就又被捞回前排（2026-12-04 真跑：开关开了，前 3 个扫的还是老类目）
    ranked =
      settings.freshFirst === true
        ? [0, 1, 2].flatMap((r) => interleave(ranked.filter((x) => (x.seenRank ?? 0) === r)))
        : interleave(ranked);
  }
  // 补抽 / 换词捞到的类目并进池子：默认接在尾部；--fresh-first 时没扫过的要排到已扫过的前面
  const mergeRanked = (a, b) => {
    const all = [...a, ...b];
    if (settings.freshFirst !== true) return all;
    return all.filter((x) => (x.seenRank ?? 0) === 0).concat(all.filter((x) => (x.seenRank ?? 0) > 0));
  };
  let vertical = null;
  if (settings.vertical === 'cluster' && ranked.length) {
    const picked = pickVertical(
      ranked.map((x) => x.rec),
      {minCategories: settings.verticalMinCategories ?? 6},
    );
    vertical = picked.ok ? picked : {ok: false, ranked: picked.ranked ?? [], note: picked.note, best: null};
    if (picked.ok) {
      const ids = new Set(picked.best.ids);
      const inside = ranked.filter((x) => ids.has(String(x.rec.id)));
      if (inside.length) ranked = inside;
      log?.(
        `自动选题：${picked.best.key}（${inside.length} 个细分类目，分数 ${picked.best.score}）——${picked.best.reasons.join('；')}`,
      );
    } else {
      log?.(`自动选题：${picked.note}，这一轮退回跨类目取品`);
    }
  }
  return {
    flopDays,
    flopSkipped,
    formSig,
    mergeRanked,
    priceTierOf,
    ranked,
    ruleSig,
    scanCap,
    scanSig,
    tierOfRec,
    vertical,
    wantN,
  };
}
