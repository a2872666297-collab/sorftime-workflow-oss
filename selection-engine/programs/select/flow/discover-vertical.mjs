// 从 flow.mjs 的 runFlow 拆出的阶段子模块（F-008 文件规模治理）：discoverVerticalMarkets
import {BudgetExceeded} from '../../../platforms/core/budget.mjs';
import {excludeCategory} from '../rules.mjs';
import {chooseSeed, pickDepartments, pickVerticalAttempts, scoreCluster, VERTICAL_SEEDS} from '../vertical.mjs';
import {productVetoReasons} from '../product-rules.mjs';
import {numOrNull} from './capital.mjs';

async function examineDepartmentPlan({adapter, deptPlan, settings, seasonalCat, bulkyCat}) {
  const examined = [];
  for (const {department, v} of deptPlan) {
    let kids = [];
    try {
      kids = await adapter.categoryChildren(v.id);
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err;
    }
    const usableAll = kids.filter((k) => !excludeCategory({name: k.name}, settings.excludeWords ?? []).reasons.length);
    // 类目只降权、不封杀（2026-12-01 用户指正）：Bedding 里也有床单扣、被褥压缩袋这种轻小件，
    // 整类砍掉等于把机会一起砍。真正拦品靠单品级的重量上限和标题判据。
    const seasonal = usableAll.filter((k) => seasonalCat.test(String(k.name ?? ''))).length;
    const bulky = usableAll.filter((k) => bulkyCat.test(String(k.name ?? ''))).length;
    examined.push({
      v,
      department: department.name,
      usable: usableAll,
      seasonalSkipped: seasonal,
      bulkySkipped: bulky,
    });
  }
  return examined;
}

async function scoreTreeCandidates({adapter, candidatesV}) {
  for (const x of candidatesV) {
    try {
      const market = await adapter.getMarket({id: x.v.id, name: x.v.name});
      const sc = scoreCluster({markets: [{rec: market}]}, {minCategories: 1});
      // 宽度按"通用类目"打折：节日/派对 ×0.6、抛货/大件 ×0.8，不直接剔除
      const general = x.usable.length - x.seasonalSkipped - x.bulkySkipped;
      const width = Math.min(1, general / 6);
      const penalty =
        (x.seasonalSkipped > x.usable.length / 2 ? 0.6 : 1) * (x.bulkySkipped > x.usable.length / 2 ? 0.8 : 1);
      x.score = Number((sc.score * width * penalty).toFixed(3));
      x.reasons = [
        ...(sc.reasons ?? []),
        ...(x.seasonalSkipped || x.bulkySkipped
          ? [`宽度只算通用类目：节日/派对 ${x.seasonalSkipped} 个、抛货/大件 ${x.bulkySkipped} 个已降权不剔除`]
          : []),
      ];
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err;
      x.score = 0;
      x.reasons = ['类目数据没取到'];
    }
  }
}

async function sampleTreeCleanRates({adapter, candidatesV, productNarrow}) {
  for (const x of candidatesV.slice(0, 3)) {
    try {
      const sampleCats = x.usable.slice(0, 2);
      let seenRows = 0;
      let cleanRows = 0;
      for (const cat of sampleCats) {
        const res = await adapter.listBestSellers({nodeId: String(cat.id), page: 1});
        for (const p of res?.products ?? []) {
          if (!p?.title) continue;
          seenRows += 1;
          if (productVetoReasons(p.title).length) continue;
          const px = numOrNull(p.price);
          const priceOk = productNarrow.priceMin === null || (px !== null && px >= productNarrow.priceMin);
          const priceOk2 = productNarrow.priceMax === null || (px !== null && px <= productNarrow.priceMax);
          if (!priceOk || !priceOk2) continue;
          cleanRows += 1;
        }
      }
      x.clean = {rows: seenRows, clean: cleanRows, rate: seenRows ? cleanRows / seenRows : null};
      // 干净率当主因子：一个垂类里全是品牌/季节品，类目再多也不值得去
      if (x.clean.rate !== null) x.score = Number((x.score * (0.3 + 0.7 * x.clean.rate)).toFixed(3));
      x.reasons = [
        ...(x.reasons ?? []),
        `取样 ${seenRows} 个品，干净的 ${cleanRows} 个（${Math.round((x.clean.rate ?? 0) * 100)}%）`,
      ];
    } catch (err) {
      if (err instanceof BudgetExceeded) throw err;
      x.clean = {rows: 0, clean: 0, rate: null};
      x.reasons = [...(x.reasons ?? []), '干净率取样失败（不因此排除，分数不变）'];
    }
  }
}

function buildTreeVerticalResult({rankedV, attempts, examined, flat, log}) {
  const best = attempts[0];
  if (!best) {
    log?.('垂类展开（类目树）：看过的几个大类里没有哪个二级类目下面有 4 个以上可用细分类目，退回种子词');
    return null;
  }
  const verticalTree = {
    vertical: best.v.name,
    categories: best.usable.length,
    score: best.score ?? null,
    reasons: best.reasons ?? [],
    departments: [...new Set(examined.map((x) => x.department))],
    attempts: attempts.map((x) => ({
      name: x.v.name,
      department: x.department,
      categories: x.usable.length,
      score: x.score,
    })),
    alternates: rankedV
      .filter((x) => !attempts.includes(x))
      .slice(0, 3)
      .map((x) => ({seed: x.v.name, categories: x.usable.length, score: x.score})),
  };
  const cats = {
    // rankMarkets 吃的是 {rec, score} 这种行（不是裸 rec），这里按同一形状包一层；
    // 类目树只给 name/id，需求与竞争数据在后面 getMarket 拉。
    list: flat.map((k) => ({
      rec: {
        id: k.id,
        name: k.name,
        direction: k.vertical,
        vertical: k.vertical,
        demand: {},
        competition: {},
        quality: {},
      },
      score: {total: 0},
    })),
    total: flat.length,
    skipped: [],
    loose: [],
    rescued: [],
    failed: [],
    stoppedBy: null,
  };
  return {verticalTree, cats};
}

async function discoverVerticalFromTree(ctx) {
  const {adapter, directed, log, productNarrow, seed, settings} = ctx;
  // 第一优先：类目树展开（2026-11-30）。大类 → 二级垂类 → 再往下取某一个垂类的细分类目。这条路不靠方向词碰运气。
  // 2026-12-02：以前写死只从 Home & Kitchen 往下找，盲扫永远困在家居收纳。现在按种子轮换跨多个大类找，
  // 且最终试的垂类优先来自不同大类。卖家已点名方向（给了词）时不走这条路——他要什么就看什么。
  if (settings.vertical !== 'auto' || directed || typeof adapter.topCategories !== 'function') return null;
  let built = null;
  try {
    const tops = await adapter.topCategories();
    // 2026-12-01 换思路的第二刀：只按"子类目多"选垂类会选到节日/派对这种垃圾大户——
    // 实跑三轮都落在 Event & Party Supplies（11 类，分最高），拆开全是 Party Headwear / 蛋糕装饰 /
    // 拍照道具这种季节+IP 重灾区；真正"通用件多"的 Home Storage 有 14 类却因为分数低排最后。
    // 所以宽度只数**通用类目**：节日/派对/礼品类不计入宽度，只在报告里说明剔了几个。
    const SEASONAL_CAT =
      /\b(party|parties|event|events|holiday|holidays|seasonal|christmas|halloween|birthday|wedding|costume|novelty|cake|invitation|invitations|gift wrap|gift bag|favou?rs)\b/i;
    // 第二类不许进垂类的：抛货/大件（床品、被褥、地毯、窗帘、家具）。它们的到岸成本要包装尺寸，
    // 1688 报价几乎不给，毛利永远算不出——2026-12-01 连跑两轮都自动落到 Bedding，白烧调用。
    const BULKY_CAT =
      /\b(bedding|bedspreads?|coverlets?|comforters?|duvets?|quilts?|sheets?|pillowcases?|pillows?|mattress|toppers?|blankets?|throws?|rugs?|doormats?|curtains?|drapes?|furniture|shelving|bookcases?|wardrobes?|dressers?|mattress pads?)\b/i;
    // 跨大类取样（2026-12-02）：大类顺序与每个大类里看哪几个垂类都由种子轮换决定，
    // 总调用数与旧版相同（大类数 × 每大类垂类数 = 旧版的 12 个垂类），只是不再全挤在一个大类里。
    const deptPlan = pickDepartments(tops, {
      seed,
      count: settings.departments ?? 4,
      perDepartment: settings.verticalsPerDepartment ?? 3,
    });
    if (!deptPlan.length) return null;
    const examined = await examineDepartmentPlan({
      adapter,
      deptPlan,
      settings,
      seasonalCat: SEASONAL_CAT,
      bulkyCat: BULKY_CAT,
    });
    // 2026-11-30 补：只按"子类目多"选垂类会选到一堆大件/季节品（Home Storage 就是），
    // 老运营会先看这个垂类赚不赚得动。这里对够宽的候选逐个拉类目数据（缓存命中率高），
    // 用需求量级/集中度/自营/评论余量/价格带/退货率打分，再乘宽度，选最高分。
    const candidatesV = examined.filter((x) => x.usable.length >= 4);
    await scoreTreeCandidates({adapter, candidatesV});
    // 2026-12-01：垂类不能只看"类目多不多、大盘大不大"——要问"这个垂类里到底有多少**干净的品**"。
    // 做法：每个候选取前 2 个细分类目拉一页畅销榜（每类目 1 次），按标题否决+价格/评论/销量过一遍，
    // 算干净率。这一步只花 2-6 次调用，却能避免整轮落在"全是品牌/季节/抛货"的类目里。
    await sampleTreeCleanRates({adapter, candidatesV, productNarrow});
    const rankedV = candidatesV.sort((a, b) => b.score - a.score);
    // 2026-12-01 接：一个垂类常常凑不满 15 个（大部分品打不正），老运营会换下一个垂类接着试。
    // 这里一次带 2 个垂类（可用 --vertical-attempts 改）：类目按垂类顺序排，先挖第一垂类，
    // 名额没占满再轮到第二垂类；报告按"试了哪几个垂类"写清楚。
    // 2026-12-02：第二个垂类优先换一个大类（同样分数下），避免两个垂类都在家居收纳里。
    const attempts = pickVerticalAttempts(rankedV, Math.max(1, settings.verticalAttempts ?? 2));
    const flat = [];
    for (const x of attempts) for (const k of x.usable) flat.push({...k, vertical: x.v.name});
    built = buildTreeVerticalResult({rankedV, attempts, examined, flat, log});
    if (built) {
      log?.(
        `垂类展开（类目树）：看了 ${[...new Set(examined.map((x) => x.department))].join('、')}，试 ${attempts.map((x) => `${x.department} / ${x.v.name}(${x.usable.length})`).join(' → ')}，共 ${flat.length} 个细分类目`,
      );
    }
    return built;
  } catch (err) {
    if (err instanceof BudgetExceeded) throw err;
    log?.(`垂类展开（类目树）失败：${String(err?.message ?? err).slice(0, 80)}，退回种子词`);
    return built;
  }
}

async function discoverVerticalFromSeedSearch(ctx) {
  const {adapter, allowReg, log, settings} = ctx;
  const results = [];
  for (const seedWord of settings.verticalSeeds ?? VERTICAL_SEEDS) {
    try {
      const hits = await adapter.findMarkets({word: seedWord});
      const rows = (hits ?? [])
        .filter((c) => !excludeCategory(c, settings.excludeWords ?? [], {allowRegulated: allowReg}).reasons.length)
        .map((c) => ({...c, direction: seedWord}));
      results.push({seed: seedWord, rows});
    } catch (err) {
      if (err?.quota) throw err;
      if (err instanceof BudgetExceeded) break;
      results.push({seed: seedWord, rows: []});
    }
  }
  const chosen = chooseSeed(results);
  const verticalSeed = chosen.ok
    ? {
        seed: chosen.best.seed,
        categories: chosen.best.categories,
        alternates: chosen.ranked.slice(1).map((x) => ({seed: x.seed, categories: x.categories})),
        note: null,
      }
    : {seed: null, categories: 0, alternates: chosen.ranked ?? [], note: chosen.note};
  if (!chosen.ok) {
    log?.(`垂类展开：${chosen.note}，退回方向词选市场`);
    return {cats: undefined, verticalSeed};
  }
  // 形状必须和别处一致：rankMarkets 吃 {rec, score} 行（2026-12-01 修 —— 这里以前直接塞裸 rec，
  // 后面 `({rec, score}) => ({rec, score})` 就把 rec 拆成 undefined，批量日志那一行直接崩。
  // 亚马逊/Shopee 走类目树分支不经过这里，所以只有 TikTok/Temu/Walmart 的 --spread 会炸。
  const cats = {
    list: chosen.best.rows.map((c) => ({rec: c, score: {total: 0}})),
    total: chosen.best.rows.length,
    skipped: [],
    loose: [],
    rescued: [],
    failed: [],
    stoppedBy: null,
  };
  log?.(
    `垂类展开：${chosen.best.seed}（${chosen.best.categories} 个细分类目）${chosen.ranked[1] ? `；备选 ${chosen.ranked[1].seed}（${chosen.ranked[1].categories}）` : ''}`,
  );
  return {cats, verticalSeed};
}

export async function discoverVerticalMarkets(ctx) {
  const {adapter, settings} = ctx;

  // 0 选市场
  // 垂类展开（2026-11-30 补）：方向词碰运气凑不出垂类，改成用"垂类说法"去查——
  // 一个说法能带回同一垂类下的多个细分类目（storage organizer → Storage Cabinets / Pantries / …）。
  // 程序比较几个候选垂类哪个铺得开，再在它内部取品，不把选择权丢给用户。
  let cats;
  let verticalSeed = null;
  let verticalTree = null;
  const tree = await discoverVerticalFromTree(ctx);
  if (tree) {
    verticalTree = tree.verticalTree;
    cats = tree.cats;
  }
  if (!cats && settings.vertical === 'auto' && typeof adapter.findMarkets === 'function') {
    const seedResult = await discoverVerticalFromSeedSearch(ctx);
    verticalSeed = seedResult.verticalSeed;
    cats = seedResult.cats;
  }
  return {cats, verticalSeed, verticalTree};
}
