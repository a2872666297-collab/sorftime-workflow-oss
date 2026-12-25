// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：call-budget.mjs
/** 深挖算账每个品大约要几次调用（1688 搜 + 1688 详情 + 专利 + 对手信号 ×2）。只用来给算账留额度，不是账单 */
export const DEEP_CALLS_PER_PICK = 5;
/** 扫一个细分类目大约要几次调用（类目报告 + 关键词 + 详情与事实 + 日销样本）。只用来判断"还够不够再扫一个类目" */
export const SCAN_CALLS_PER_MARKET = 14;
/** 扫描段至少要留这么多调用（找类目 2–3 次 + 扫一个类目最多十几次），少了就扫不出品——那就先不预留，先保证扫出品 */
export const MIN_SCAN_STAGE_CALLS = 20;
/** 先验里要花钱的两步：补占比 1 次 + 类目走势 1 次。查完这个类目可能当场跳过、一次榜都不拉 */
export const PRIOR_PAID_CALLS_PER_MARKET = 2;
/** 拉一次榜最少要几次调用：主词 1 次 + 榜单 1 次（2026-12-08 TikTok 真跑后定的"先验要给它留的后手"） */
export const BOARD_PULL_CALLS = 2;

/**
 * 这轮要给深挖算账留多少次调用；返回 null = 不留。
 * 不留的三种情况：没开深挖、没有上限、上限太小（留完之后扫描段装不下"找类目 + 扫一个类目"）。
 * 预留最多占上限的一半（上限小的时候不能让前面的步骤一步都迈不出去）。
 */
export function deepReserveCalls({deep = 0, deepBuffer = 1, maxCalls = null} = {}) {
  const target = Number(deep) > 0 ? Math.max(Number(deep), Math.ceil(Number(deep) * (Number(deepBuffer) || 1))) : 0;
  if (!(target > 0) || !(Number(maxCalls) > 0)) return null;
  const reserve = Math.min(target * DEEP_CALLS_PER_PICK, Math.floor(Number(maxCalls) / 2));
  // 上限本来就装不下"扫描 + 算账"：宁可先把品扫出来（账没算成会在报告里照实写），也别为了留额度一个品都扫不出
  return Number(maxCalls) - reserve >= MIN_SCAN_STAGE_CALLS ? reserve : null;
}

/**
 * 这轮最多翻几个热词（2026-12-08）。热词当方向词时每个词要花 1 次类目搜索，而热词多半是品牌 / 影视 / 成人词
 * （实测 26 个热词逐词盘过：14 个搜了回 0 类目、10 个搜回来全被共识剔，只有 2 个带出过可用类目——
 * 见 direction-words.mjs 的热词预筛段）。开了深挖算账、预算紧的时候少翻几个，把额度留给扫类目和算账。
 * 没开深挖、或者没有上限 → null（照旧全翻）。
 */
export function deepWordCap({deep = 0, deepBuffer = 1, maxCalls = null, used = 0} = {}) {
  const reserve = deepReserveCalls({deep, deepBuffer, maxCalls});
  if (reserve === null) return null;
  // 每个词 1 次搜索；再留出一个类目的扫描量
  const left = Number(maxCalls) - reserve - Number(used) - SCAN_CALLS_PER_MARKET;
  return Math.max(3, Math.floor(left / 2));
}

/** summary.ops：本周动作计数 + 所有品里最早的结论有效期（不同品保质期不同，取最早） */
export function summarizeOps(rows) {
  const count = (kind) => (rows ?? []).filter((r) => r?.action?.kind === kind).length;
  const dates = (rows ?? [])
    .map((r) => r?.validUntil)
    .filter((d) => typeof d === 'string' && d)
    .sort();
  return {
    newCount: count('new'),
    scaleCount: count('scale'),
    cutCount: count('cut'),
    watchCount: count('watch'),
    validUntil: dates[0] ?? null,
  };
}

/** 入围复检按层触发：只有 secondary / core 做（一次图搜专利 450 额度，不花在试款上） */
export const FINAL_CHECK_LAYERS = Object.freeze(['secondary', 'core']);

export function finalCheckTargets(finalists, {finalChecks = 0, layers = FINAL_CHECK_LAYERS} = {}) {
  if (!(Number(finalChecks) > 0)) return [];
  return (finalists ?? []).filter((c) => layers.includes(c?.layer)).slice(0, Number(finalChecks));
}

/**
 * 深挖名额按轮次分到各个类目：每个类目先出第 1 个，再出第 2 个……
 * 2026-11-30 修：原来按类目顺序填满（15 个名额被前 3 个类目吃掉），
 * 精铺要的是跨类目各试一个，不是在一个类目里死磕。
 * @param {Array<{picks: object[]}>} markets
 * @param {number} deep
 * @returns {Array<{market: object, pick: object}>}
 */
export function deepQueue(markets, deep) {
  const limit = Math.max(0, Number(deep) || 0);
  const lists = (markets ?? [])
    .map((market) => ({market, picks: [...(market.picks ?? [])]}))
    .filter((x) => x.picks.length);
  const queue = [];
  for (let turn = 0; queue.length < limit; turn += 1) {
    let added = false;
    for (const x of lists) {
      if (queue.length >= limit) break;
      const pick = x.picks[turn];
      if (!pick) continue;
      queue.push({market: x.market, pick});
      added = true;
    }
    // 所有类目都取完了还凑不满，就停（不拿同一类目的重复品硬凑）
    if (!added) break;
  }
  return queue;
}
