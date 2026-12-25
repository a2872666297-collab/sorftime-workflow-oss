// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：market-discovery.mjs
import {BudgetExceeded, stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {
  blockedCategories,
  categoryInput,
  categoryScreenInput,
  relatedCategoryNames,
  runTask,
} from '../../../local/tasks.mjs';
import {excludeCategory, marketScore, nameRelevance} from '../rules.mjs';
import {preFilterCategory} from './market-rules.mjs';
import {SCAN_CALLS_PER_MARKET} from './call-budget.mjs';

/** 第 1 步 选市场：逐个方向词取候选细分类目，按共识黑名单剔，按蓝海分排序 */
/** 发现层补抽/补扫共用的 stageMarkets 基础入参（发现门禁一律打开） */
export function stageOptionsBase({
  adapter,
  marketNarrow,
  productNarrow,
  policy,
  now,
  log,
  useLocal,
  settings,
  allowReg,
}) {
  return {
    adapter,
    marketNarrow,
    productNarrow,
    applyDiscoveryGates: true,
    strictChinaSeller: policy.strictChinaSeller === true,
    today: now,
    log,
    useLocal,
    excludeWords: settings.excludeWords ?? [],
    allowRegulated: allowReg,
  };
}

export async function stageMarkets({
  adapter,
  directions,
  moreDirections = [],
  needMarkets = 0,
  topUpCap = 0,
  stopWhenEnough = false,
  applyDiscoveryGates = false,
  strictChinaSeller = false,
  today = new Date(),
  marketNarrow,
  productNarrow = null,
  log,
  useLocal = false,
  excludeWords = [],
  allowRegulated = false,
}) {
  const seen = new Map();
  const skipped = [];
  // 平台模糊匹配带出来、和方向词不沾边的类目：不进流程，但要留在报告里
  const loose = [];
  // 单个方向词取数失败（网络、平台报错）：记下来接着跑下一个词，不拖垮整轮
  const failed = [];
  const preEnv = {marketNarrow, productNarrow, excludeWords, allowRegulated, strictChinaSeller, today};
  let stoppedBy = null;
  // 补抽（2026-12-02）：可用类目不够时从剩下的词池里多抽了几个词；进报告，调用花在哪要能查
  let toppedUp = 0;
  /** 按一个方向词找类目。返回 false = 额度用完，别再抽了 */
  const takeWord = async (word) => {
    let hits;
    try {
      hits = await adapter.findMarkets({word});
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        stoppedBy = '调用上限';
        return false;
      }
      failed.push({direction: word, error: String(err.message ?? err).slice(0, 160)});
      log?.(`方向「${word}」取类目出错：${failed.at(-1).error}`);
      return true;
    }
    const names = [];
    const rated = (hits ?? []).map((c) => ({...c, relevance: nameRelevance(word, c.name)}));
    // 类目名搜索是模糊匹配（TikTok 实测："desk organizer" 带出 Statues & Figurines、Wrenches）：
    // 只有跟方向词有共同核心名词的才算命中；全都沾不上边就原样留着，不悄悄丢
    const anyHit = rated.some((c) => c.relevance.shared > 0);
    for (const c of rated) {
      const id = String(c.id);
      names.push(c.name);
      if (seen.has(id)) continue;
      if (applyDiscoveryGates) {
        const pre = preFilterCategory(c, preEnv);
        if (!pre.pass) {
          skipped.push({name: c.name, direction: word, reasons: pre.reasons});
          continue;
        }
        if (anyHit && c.relevance.shared === 0) {
          loose.push({
            name: c.name,
            direction: word,
            reasons: ['类目名与方向词没有共同核心名词（平台模糊匹配带出来的）'],
            rec: c,
          });
          continue;
        }
        seen.set(id, {...c, direction: word, ...(pre.warnings?.length ? {complianceWarnings: pre.warnings} : {})});
      } else {
        const ex = excludeCategory(c, excludeWords, {allowRegulated});
        if (ex.reasons.length) {
          skipped.push({name: c.name, direction: word, reasons: ex.reasons});
          continue;
        }
        if (anyHit && c.relevance.shared === 0) {
          // rec 留着：本地模型可能把它捞回来（见下面的 rescued），捞回来要用完整的类目记录
          loose.push({
            name: c.name,
            direction: word,
            reasons: ['类目名与方向词没有共同核心名词（平台模糊匹配带出来的）'],
            rec: c,
          });
          continue;
        }
        seen.set(id, {...c, direction: word, ...(ex.warnings?.length ? {complianceWarnings: ex.warnings} : {})});
      }
    }
    log?.(`方向「${word}」→ ${names.join('、') || '没命中'}`);
    return true;
  };
  const need = Math.max(0, Number(needMarkets) || 0);
  for (const word of directions) {
    if (!(await takeWord(word))) break;
    // 盲扫补位时够用即停，不再傻跑完剩下 20 个方向词白烧调用（2026-12-03）
    if (stopWhenEnough && need > 0 && seen.size >= need) break;
  }
  // 补抽（2026-12-02）：新手规则下约一半方向词会落到带电 / 化工 / 大件类目上（2026-12-02 实测：10 个词剔除 4–5 个），
  // 只抽固定个数就凑不够要看的类目。不够就从剩下的词池里接着抽——一个词 1 次调用，比一个类目的十几次便宜。
  const cap = Math.max(0, Number(topUpCap) || 0);
  // 开了深挖算账（额度守卫上有分段线）：抽到"再抽一个词就不够扫一个类目"就停，额度留给扫类目和算账
  const discoveryRoomLeft = () => {
    const bs = budgetStats();
    if (bs.stageCeiling === null || bs.stageCeiling === undefined) return true;
    return bs.calls + 1 + SCAN_CALLS_PER_MARKET <= bs.stageCeiling;
  };
  while (!stoppedBy && seen.size < need && toppedUp < cap && toppedUp < moreDirections.length && discoveryRoomLeft()) {
    if (!(await takeWord(moreDirections[toppedUp]))) break;
    toppedUp += 1;
  }
  if (toppedUp) log?.(`方向词补抽 ${toppedUp} 个：可用细分类目 ${seen.size} 个（目标 ≥${need}）`);
  // 正则判"不沾边"的类目，本地模型再判一次（2026-11-27）：
  // 正则只能挡字面（TikTok 带出 Wrenches 那类挡得住），挡不住"词面不同但确实是同一个品"的类目。
  // 捞回来的单列 rescued 并在报告里标出来——别让人以为这些类目本来就进了流程。
  const rescued = [];
  if (useLocal && loose.length) {
    const byWord = new Map();
    for (const item of loose) {
      if (!byWord.has(item.direction)) byWord.set(item.direction, []);
      byWord.get(item.direction).push(item);
    }
    for (const [word, items] of byWord) {
      const input = categoryInput(
        word,
        items.map((x) => x.name),
      );
      if (!input.categories.length) continue;
      const res = await runTask('category-relevance', input);
      if (!res.ok) {
        log?.(
          `类目相关性：🟢 本地模型没判成「${word}」（${res.errors?.[0] ?? '未知'}），这 ${items.length} 个照旧不进流程`,
        );
        continue;
      }
      const keep = relatedCategoryNames(res, input);
      const whyOf = new Map((res.value.items ?? []).map((x) => [String(x.id), x.reason ?? '']));
      const idOf = new Map(input.categories.map((c) => [c.name, String(c.id)]));
      for (const item of items) {
        // 类目名在输入里被 squeeze 过，比对前要按同一口径归一，否则捞回来了也匹配不上
        const name = String(item.name ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!keep.has(name)) continue;
        const id = String(item.rec.id);
        if (seen.has(id)) continue;
        seen.set(id, {...item.rec, direction: word});
        rescued.push({name: item.name, direction: word, reason: whyOf.get(idOf.get(name) ?? '') ?? ''});
      }
      if (keep.size)
        log?.(`类目相关性：🟢 本地模型从「${word}」的不沾边里捞回 ${keep.size} 个：${[...keep].join('、')}`);
    }
  }
  const list = [...seen.values()]
    .map((rec) => ({rec, score: marketScore(rec, marketNarrow)}))
    // 先看类目名与方向词沾边的程度，再看蓝海分：亚马逊以外的平台，种子只有 id 和名字（没有大盘数据），
    // 蓝海分在选市场这一步全是 0——不按沾边程度排，模糊匹配带出来的无关类目就会排在正主前面
    .sort(
      (a, b) =>
        b.rec.relevance.shared + b.rec.relevance.phrase - (a.rec.relevance.shared + a.rec.relevance.phrase) ||
        (b.score.total ?? -1) - (a.score.total ?? -1),
    );
  return {total: list.length, skipped, loose, rescued, failed, stoppedBy, toppedUp, list};
}

/**
 * 用本机模型自动审查新手盲扫类目是否属禁区（带电/服装/医疗/食品接触餐具/儿童/大件），替代人工反复补黑名单词表。
 * 2026-12-03 升级：批量缩至 10 条防上下文互相干扰翻供，同时把所属行业/方向词作为 context 传入（如宠物日用），避免误杀。
 * 没开本地模型或已放开合规类目（allowRegulated=true）时原样返回，由规则词表兜底。
 */
export async function screenCategoriesLocally(
  items,
  {useLocal = false, allowRegulated = false, run = runTask, log = null, keepIf = null} = {},
) {
  if (!useLocal || allowRegulated || !Array.isArray(items) || !items.length) return {kept: items ?? [], blocked: []};
  const blockedMap = new Map();
  const chunkSize = 10;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const input = categoryScreenInput(
      chunk.map((x) => {
        const name = x?.name ?? x?.rec?.name ?? '';
        const dir = x?.direction ?? x?.rec?.direction ?? '';
        const context = dir && dir !== '全站蓝海直筛' && dir !== '盲扫' ? dir : '';
        return context ? {name, context} : name;
      }),
    );
    if (!input.categories.length) continue;
    const res = await run('category-screen', input);
    if (!res?.ok) {
      log?.(`类目禁区审查：🟢 本地模型没跑成（${res?.errors?.[0] ?? res?.reason ?? '不可用'}），沿用规则词表`);
      break;
    }
    for (const [k, why] of blockedCategories(res, input)) blockedMap.set(k, why);
  }
  if (!blockedMap.size) return {kept: items, blocked: []};
  const kept = [];
  const blocked = [];
  const doubted = [];
  for (const item of items) {
    const rawName = String(item?.name ?? item?.rec?.name ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const why = blockedMap.get(rawName);
    if (why) {
      // 往轮在这套预设下出过可做的类目，本地模型说它是禁区也不丢（2026-12-04）：本地模型每次审得不完全一样，
      // 冷启动回放里把握力器、腕托这种连出三轮货的类目拦掉了。保留并记下它的疑虑，品级的禁区规则照旧逐品把关
      if (typeof keepIf === 'function' && keepIf(item)) {
        item.localScreenDoubt = why;
        doubted.push(rawName);
        kept.push(item);
      } else {
        blocked.push({
          name: item?.name ?? item?.rec?.name ?? rawName,
          direction: item?.direction ?? item?.rec?.direction ?? '盲扫',
          reasons: [`🟢 本地模型判禁区：${why}`],
        });
      }
    } else {
      kept.push(item);
    }
  }
  if (blocked.length)
    log?.(`类目禁区审查：🟢 本地模型拦掉 ${blocked.length} 个词表漏网禁区（${blocked.map((b) => b.name).join('、')}）`);
  if (doubted.length)
    log?.(
      `类目禁区审查：🟢 本地模型觉得像禁区、但往轮在这套预设下出过可做的 ${doubted.length} 个保留（${doubted.join('、')}），品级的禁区规则照旧逐品把关`,
    );
  return {kept, blocked};
}
