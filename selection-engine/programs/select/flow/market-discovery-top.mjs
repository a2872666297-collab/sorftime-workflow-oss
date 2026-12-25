// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：market-discovery-top.mjs
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {runTask} from '../../../local/tasks.mjs';
import {EARLY_GUARDRAILS, marketScore, seedNumber} from '../rules.mjs';
import {everydayLightForm, everydayLightFormTier} from '../category-rules.mjs';
import {interleaveMarketsByDirection, preFilterCategory} from './market-rules.mjs';
import {screenCategoriesLocally} from './market-discovery.mjs';

/**
 * 8 大日常轻小件安全行业轮转直筛（2026-12-03，依赖 adapter.discoverTopNodeMarkets → category_search_from_top_node）：
 * 替代 search_categories_broadly 全站盲筛（后者 56% 撞禁区/0 产出），按种子轮转安全日常顶级大类，
 * 每行业 1 次调用拿 20 个细分类目，过 0 积分 7 道硬门禁 + 本地审查，再按行业交错，确保每个行业先出 1 个最干净类目。
 */
// 有重量上限的盲扫：池里薄小形态类目少于这个数，就给最对口的行业再取第 2 页（自定线，不是平台规则）
export const MIN_THIN_FORMS = 6;
// 最多补几页（每页 1 次调用，缓存 7 天）：把家居 / 办公 / 宠物 / 手工这 4 个最对口行业的第 2 页都取齐
export const TOP_UP_PAGES = 4;
export async function stageTopNodeMarkets({
  adapter,
  marketNarrow,
  productNarrow,
  needMarkets = 8,
  maxIndustries = 6,
  deepPages = 1,
  seed = 1,
  excludeWords = [],
  allowRegulated = false,
  strictChinaSeller = false,
  today = new Date(),
  useLocal = false,
  runLocal = runTask,
  log,
}) {
  const nodes = Array.isArray(adapter.safeTopNodes) ? [...adapter.safeTopNodes] : [];
  if (!nodes.length)
    return {
      total: 0,
      skipped: [],
      loose: [],
      rescued: [],
      failed: [],
      stoppedBy: null,
      toppedUp: 0,
      topNodesUsed: [],
      localScreened: true,
      list: [],
    };
  // 行业顺序（2026-12-03 改）：按固定优先级分层——最对口的日常轻小件行业（家居/办公/宠物/手工收纳）先扫，
  // 园艺庭院/运动户外这类前排全是灯具节日与服装的行业垫底；同一层内按种子轮换起手，换种子仍有新面孔。
  // 之前是 8 个行业整体按种子轮转，结果最对口的「家居收纳」被随机轮掉，5 次调用全打在运动户外和园艺上。
  const tierOfNode = (n) => Number(n?.tier ?? 1) || 1;
  const tierKeys = [...new Set(nodes.map(tierOfNode))].sort((a, b) => a - b);
  const ordered = tierKeys.flatMap((t) => {
    const arr = nodes.filter((n) => tierOfNode(n) === t);
    const offset = seedNumber(`topnodes:${seed}:${t}`) % arr.length;
    return [...arr.slice(offset), ...arr.slice(0, offset)];
  });
  const query = {
    minMonthlySales: Math.max(3000, marketNarrow?.monthlySalesMin ?? 3000),
    priceMin: marketNarrow?.priceMin ?? productNarrow?.priceMin ?? 18,
    priceMax: marketNarrow?.priceMax ?? productNarrow?.priceMax ?? 55,
    maxTop3Share: Math.min(45, Math.max(40, marketNarrow?.top3ProductMax ?? 45)),
    maxAmazonOwned: 20,
    // 2026-12-03 实证校准：美站干净日常类目 Top100 平均评论中位数 2785、P75 4238，近 3 月新品占比中位数 0.67%。
    // 之前传 maxAvgReviews=1500 + minNewProductShare=5 把 92% 正经日常类目过滤光，只剩圣诞脉冲与服装。
    // 现在服务端放宽到 avgReviews≤4500 且不传 minNewProductShare，靠 0 积分 7 道硬门禁 + 数据库低评捞品筛出真蓝海。
    maxAvgReviews: EARLY_GUARDRAILS.redOceanAvgReviews,
    minNewProductShare: null,
  };
  const seen = new Map();
  const skipped = [];
  const failed = [];
  const topNodesUsed = [];
  let stoppedBy = null;
  const firstWave = Math.min(ordered.length, Math.max(maxIndustries, 4));
  const perBucket = new Map();

  // 扫一个行业的某一页：发现层门禁 → 本地审查 → 进桶。调用上限抛 BudgetExceeded，由外层记"提前停止"
  const scanIndustry = async (node, page, queryOverride = {}) => {
    const tag = node.label ?? node.slug;
    const hits = await adapter.discoverTopNodeMarkets({
      ...query,
      ...queryOverride,
      topNode: node.slug,
      label: tag,
      page,
    });
    if (page === 1 && !Object.keys(queryOverride).length) topNodesUsed.push(tag);
    const list = Array.isArray(hits) ? hits : [];
    const industryPass = [];
    for (const c of list) {
      const id = String(c?.id ?? '');
      if (!id || seen.has(id)) continue;
      const pre = preFilterCategory(c, {
        marketNarrow,
        productNarrow,
        excludeWords,
        allowRegulated,
        strictChinaSeller,
        today,
      });
      if (!pre.pass) {
        skipped.push({name: c.name, direction: tag, reasons: pre.reasons});
        continue;
      }
      industryPass.push({
        ...c,
        direction: c.direction ?? tag,
        topNode: c.topNode ?? node.slug,
        relevance: {shared: 1, phrase: 0},
        // 轻小日用品形态（收纳/挂钩/垫/托盘…）：盲扫排序时排在"看不出卖什么"的类目前面（只影响顺序，不删类目）
        everydayForm: everydayLightForm(c.name),
        // 形态分层（0 薄软小件 / 1 其他日用品 / 2 看不出）：有重量上限的盲扫按它分层，垫类先于板类和收纳架
        lightTier: everydayLightFormTier(c.name),
        // 类目均价低于售价下限（来自低均价补页）：带里的多件装 / 高配款才是目标，出货更不确定，排在同层后面
        lowPrice: Number(c?.demand?.avgPrice) > 0 && Number(c.demand.avgPrice) < Number(productNarrow?.priceMin ?? 0),
        ...(pre.warnings?.length ? {complianceWarnings: pre.warnings} : {}),
      });
    }
    const {kept, blocked} = await screenCategoriesLocally(industryPass, {useLocal, allowRegulated, run: runLocal, log});
    skipped.push(...blocked);
    const bucket = [];
    for (const c of kept) {
      seen.set(String(c.id), c);
      bucket.push({
        rec: {
          ...c,
          everydayForm: c.everydayForm ?? everydayLightForm(c.name),
          lightTier: c.lightTier ?? everydayLightFormTier(c.name),
        },
        score: marketScore(c, marketNarrow),
      });
    }
    // 行业内先排日用品形态类目，再按蓝海分（2026-12-03）：以前纯按蓝海分，Garden Sculptures / Modeling Compounds 这种
    // 新品占比失真的小众大类压着 Drawer Organizers / Scratching Pads 排，首轮 9 个类目只有 1 个正经日用品
    bucket.sort(
      (a, b) =>
        (b.rec.everydayForm ? 1 : 0) - (a.rec.everydayForm ? 1 : 0) ||
        (a.rec.lightTier ?? 2) - (b.rec.lightTier ?? 2) ||
        (b.score.total ?? -1) - (a.score.total ?? -1),
    );
    if (bucket.length) perBucket.set(tag, [...(perBucket.get(tag) ?? []), ...bucket]);
    log?.(
      `安全行业直筛「${tag}」第 ${page} 页：返回 ${list.length} 个细分类目，过 7 道门禁+本地审查留 ${kept.length} 个（累计 ${seen.size} 个 / ${perBucket.size} 行业）`,
    );
  };

  for (let i = 0; i < ordered.length; i += 1) {
    // 先扫完首批不同行业（保证跨行业覆盖）；凑够 4+ 个不同行业且池子够深就停，把预算留给先验体检与单品详情。
    // 宽扫（deepPages > 1）不走这条见好就收：每个行业至少要把第 1 页看了，否则厨卫这种日常行业整个缺席
    if (deepPages <= 1 && i >= firstWave && seen.size >= needMarkets && perBucket.size >= Math.min(4, ordered.length))
      break;
    try {
      // 发现层深度（2026-12-03 第三轮复盘）：接口按销量降序，前两页被最大的几个类目占满、再被门禁筛掉大半，可用池太浅。
      // 对口的行业（tier ≤ 2：家居 / 办公 / 宠物 / 手工 / 厨卫 / 五金）按 deepPages 逐页往深处取（每页 1 次调用、缓存 7 天）：越往后体量越小，但日常轻小件越多；
      // 园艺庭院 / 运动户外这种前排全是灯具服装的只看第 1 页
      const pages = deepPages > 1 && tierOfNode(ordered[i]) <= 2 ? deepPages : 1;
      for (let page = 1; page <= pages; page += 1) await scanIndustry(ordered[i], page);
      // 低均价补页（2026-12-03 第四轮复盘）：发现层按"类目均价落在售价带"过滤，把杯垫、理线器、挂钩这类均价不到售价下限的
      // 轻小件类目整个滤掉了——可类目里售价带内的多件装 / 高配款照样能做。宽扫时另按"均价 = 售价下限的 55% 到 100%"
      // 浅浅补几页（每页 1 次调用），这类类目标 lowPrice、排在同层后面；判定时售价带一条不变
      if (deepPages > 1 && tierOfNode(ordered[i]) <= 2 && Number(productNarrow?.priceMin) > 0) {
        const lowQuery = {
          priceMin: Math.max(1, Math.round(Number(productNarrow.priceMin) * 0.55)),
          priceMax: Math.max(1, Number(productNarrow.priceMin) - 0.01),
        };
        const lowPages = Math.max(1, Math.floor(deepPages / 2));
        for (let page = 1; page <= lowPages; page += 1) await scanIndustry(ordered[i], page, lowQuery);
      }
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        stoppedBy = '调用上限';
        break;
      }
      failed.push({direction: ordered[i].label ?? ordered[i].slug, error: String(err.message ?? err).slice(0, 160)});
      log?.(`安全行业直筛「${failed.at(-1).direction}」出错：${failed.at(-1).error}`);
    }
  }

  // 第 2 页补深（2026-12-03 实证）：发现接口按销量降序，第 1 页几乎被最大的几个类目占满，薄小形态（垫/衬/托盘）
  // 只剩几个且集中在宠物；而公告板、收纳架这类"名字像日用品、实物超重"的类目白花了整批详情。
  // 有重量上限且薄小形态不足时，给最对口的几个行业再取 1 页（每页 1 次调用、缓存 7 天），把垫/衬类补进池子；
  // 按种子轮换行业，换种子补的是不同行业。只影响池子深浅，不改任何判定
  const weightCapped = productNarrow?.weightKgMax !== null && productNarrow?.weightKgMax !== undefined;
  if (weightCapped && !stoppedBy && deepPages <= 1) {
    const thinCount = () => [...seen.values()].filter((c) => Number(c.lightTier ?? 2) === 0).length;
    if (thinCount() < MIN_THIN_FORMS) {
      const primary = ordered.filter((n) => tierOfNode(n) <= 1);
      const off = primary.length ? seedNumber(`topnodes2:${seed}`) % primary.length : 0;
      const extra = [...primary.slice(off), ...primary.slice(0, off)].slice(0, TOP_UP_PAGES);
      for (const node of extra) {
        try {
          await scanIndustry(node, 2);
        } catch (err) {
          if (err instanceof BudgetExceeded) {
            stoppedBy = '调用上限';
            break;
          }
          failed.push({direction: node.label ?? node.slug, page: 2, error: String(err.message ?? err).slice(0, 160)});
          log?.(`安全行业直筛「${node.label ?? node.slug}」第 2 页出错：${failed.at(-1).error}`);
        }
      }
    }
  }

  // 跨行业硬配额：每个安全行业先出排第 1 的最干净类目，轮完一圈再拿各行业第 2 个
  const flatByIndustry = [...perBucket.values()].flat();
  const interleaved = interleaveMarketsByDirection(flatByIndustry);
  return {
    total: interleaved.length,
    skipped,
    loose: [],
    rescued: [],
    failed,
    stoppedBy,
    toppedUp: 0,
    topNodesUsed,
    broadPages: 0,
    localScreened: true,
    list: interleaved,
  };
}

/**
 * 服务端全站蓝海细分类目直筛（2026-12-02，依赖 adapter.discoverMarkets → search_categories_broadly）。
 * 1 次调用拿 20 个已过月销、均价、亚马逊自营上限、Top3 上限、平均评论上限、新品占比过滤的细分类目，
 * 再过共识黑名单 + 本地模型自动审禁区（新手踢掉带电/食品/服装/医疗/大件/日抛）——替代“随机抽 10 个词碰运气”。
 */
export async function stageBroadMarkets({
  adapter,
  marketNarrow,
  productNarrow,
  needMarkets = 8,
  maxPages = 3,
  seed = 1,
  excludeWords = [],
  allowRegulated = false,
  strictChinaSeller = false,
  today = new Date(),
  useLocal = false,
  runLocal = runTask,
  log,
}) {
  const seen = new Map();
  const skipped = [];
  const failed = [];
  let stoppedBy = null;
  // 按种子在 1–3 页轮换起页，保证重跑能换新一批蓝海类目，又停在前排高质量区
  const startPage = 1 + (seedNumber(`broad:${seed}`) % 3);
  // 2026-12-03 校准发现层参数：此前把 top3ProductMax=30 与 minMonthlySales=5000 一起锁死，
  // 全美站只吐出 27 个偏门类目。发现层放宽到 top3≤40%、月销≥3000 先看全貌，真正收紧仍在 narrowMarket 判据里执行。
  const query = {
    minMonthlySales: Math.max(3000, marketNarrow?.monthlySalesMin ?? 3000),
    priceMin: marketNarrow?.priceMin ?? productNarrow?.priceMin ?? 18,
    priceMax: marketNarrow?.priceMax ?? productNarrow?.priceMax ?? 55,
    maxTop3Share: Math.min(45, Math.max(40, marketNarrow?.top3ProductMax ?? 45)),
    maxAmazonOwned: 20,
    maxAvgReviews: 1500,
    minNewProductShare: 5,
  };
  let pagesFetched = 0;
  const triedPages = new Set();
  const pageQueue = Array.from({length: maxPages}, (_, i) => startPage + i);
  for (let qi = 0; qi < pageQueue.length; qi += 1) {
    const page = pageQueue[qi];
    if (triedPages.has(page)) continue;
    triedPages.add(page);
    let hits;
    try {
      hits = await adapter.discoverMarkets({...query, page});
      pagesFetched += 1;
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        stoppedBy = '调用上限';
        break;
      }
      failed.push({direction: `全站蓝海直筛 p${page}`, error: String(err.message ?? err).slice(0, 160)});
      log?.(`全站蓝海直筛第 ${page} 页出错：${failed.at(-1).error}`);
      break;
    }
    const list = Array.isArray(hits) ? hits : [];
    const pagePass = [];
    for (const c of list) {
      const id = String(c?.id ?? '');
      if (!id || seen.has(id)) continue;
      const pre = preFilterCategory(c, {
        marketNarrow,
        productNarrow,
        excludeWords,
        allowRegulated,
        strictChinaSeller,
        today,
      });
      if (!pre.pass) {
        skipped.push({name: c.name, direction: c.direction ?? '全站蓝海直筛', reasons: pre.reasons});
        continue;
      }
      pagePass.push({
        ...c,
        direction: c.direction ?? '全站蓝海直筛',
        relevance: {shared: 1, phrase: 0},
        ...(pre.warnings?.length ? {complianceWarnings: pre.warnings} : {}),
      });
    }
    // 规则词表放过的类目，再用本机模型过一遍禁区（词表漏网的冷门电子/服装/医疗在这里当场拦住，不占名额）
    const {kept, blocked} = await screenCategoriesLocally(pagePass, {useLocal, allowRegulated, run: runLocal, log});
    skipped.push(...blocked);
    for (const c of kept) seen.set(String(c.id), c);
    log?.(
      `全站蓝海直筛第 ${page} 页：返回 ${list.length} 个类目，过黑名单+本地审查留 ${kept.length} 个（累计可用 ${seen.size} 个）`,
    );
    if (seen.size >= needMarkets) break;
    // 起页随到第 2/3 页且已经翻到底（list.length < 20）还不够数时，不再继续翻后面必空的页，立刻绕回第 1 页补齐
    if (list.length < 20) {
      if (startPage > 1 && !triedPages.has(1) && pagesFetched < maxPages) {
        const wrap = [1];
        if (startPage > 2 && !triedPages.has(2) && pagesFetched + 1 < maxPages) wrap.push(2);
        pageQueue.splice(qi + 1, pageQueue.length, ...wrap);
      } else {
        break;
      }
    }
  }
  const list = [...seen.values()]
    .map((rec) => ({rec, score: marketScore(rec, marketNarrow)}))
    .sort((a, b) => (b.score.total ?? -1) - (a.score.total ?? -1));
  return {
    total: list.length,
    skipped,
    loose: [],
    rescued: [],
    failed,
    stoppedBy,
    toppedUp: 0,
    broadPages: pagesFetched,
    localScreened: true,
    list,
  };
}
