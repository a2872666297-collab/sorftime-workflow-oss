// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：scan-decisions.mjs
import {detailUnfixable} from '../rules.mjs';

/**
 * 详情名额分配（2026-12-03）：隐赚通道进来的品必须占几个名额。
 * 由来：把品来源改成"隐赚榜 + 月销榜"双通道后，隐赚进来的品排在有形态线索的月销品后面，
 * 4 个详情名额全给了月销榜，隐赚品永远停在"重量没采到"→待核，等于白捞一批还多花调用。
 * 现在双通道时先给隐赚品最多 2 个名额，剩下的按原排序。
 */
export function pickDetailTargets(ordered = [], {limit = 4, source = 'sales', indexQuota = 2} = {}) {
  const n = Math.max(1, Math.floor(Number(limit) || 1));
  const dual = source === 'both' || source === 'index';
  // 隐赚通道的名额只在"详情救得了的"行里先占（2026-12-04）：ordered 已按救得了的在前排好，
  // 以前隐赚名额不看这个，把隐赚通道里"专车专用"这种救不了的行提到了最前面
  const fixableFirst = ordered.filter((x) => !detailUnfixable(x));
  const fromIndex = dual
    ? fixableFirst.filter((x) => (x?.row?.sources ?? []).includes('index')).slice(0, Math.min(indexQuota, n))
    : [];
  // 先去重再截名额（2026-12-04 修）：以前是先拼接、再截名额、最后才去重。品只从隐赚榜来时，隐赚名额那两条和 ordered 的头两条
  // 是同一批行，截出来的 4 个里有 2 个重复，去重后只剩 2 个——每个类目永远只查 2 个详情，第三个才出货的类目全被漏掉。
  // 混着按节点搜品的行时这个毛病被盖住了，所以之前没暴露
  return [...new Set([...fromIndex, ...ordered])].slice(0, n).map((x) => x.row.id);
}

/**
 * 连续多少个已扫类目没出货（零出货硬止损的计数，2026-12-03 夜）。
 * 从最后往前数，遇到第一个出了可做品的类目就停；baseline 之前的不算（换词后重新计数）。
 * @param {object[]} markets 已扫类目（按扫描顺序）
 * @param {{baseline?:number, isYielding:(m:object)=>boolean}} p
 */
export function zeroStreakOf(markets, {baseline = 0, isYielding} = {}) {
  let n = 0;
  for (let i = (markets?.length ?? 0) - 1; i >= Math.max(0, Number(baseline) || 0); i--) {
    if (typeof isYielding === 'function' && isYielding(markets[i])) break;
    n++;
  }
  return n;
}

export function scanDecision({
  want = null,
  deliverable = 0,
  scanned = 0,
  cap = Infinity,
  hitCeiling = false,
  distinctMarkets = null,
  minDistinctMarkets = null,
  distinctIndustries = null,
  minIndustries = 1,
} = {}) {
  if (hitCeiling) return {stop: true, reason: '调用上限到了'};
  if (want === null) {
    if (minDistinctMarkets !== null && distinctMarkets !== null && distinctMarkets < minDistinctMarkets) {
      if (scanned >= cap)
        return {
          stop: true,
          reason: `扫到上限 ${cap} 个类目（已覆盖 ${distinctMarkets}/${minDistinctMarkets} 个出货类目）`,
        };
      return {stop: false, reason: `仅覆盖 ${distinctMarkets}/${minDistinctMarkets} 个出货类目，继续跨类目补扫`};
    }
    // 类目数够了但行业不够（2026-12-03）：换个行业接着扫，不许挤在同一个行业里凑数
    if (
      minDistinctMarkets !== null &&
      minIndustries > 1 &&
      distinctIndustries !== null &&
      distinctIndustries < minIndustries
    ) {
      if (scanned >= cap)
        return {
          stop: true,
          reason: `扫到上限 ${cap} 个类目（出货类目 ${distinctMarkets} 个，只覆盖 ${distinctIndustries}/${minIndustries} 个行业）`,
        };
      return {
        stop: false,
        reason: `出货类目够 ${distinctMarkets} 个，但只覆盖 ${distinctIndustries}/${minIndustries} 个行业，换行业补扫`,
      };
    }
    return deliverable > 0 ? {stop: true, reason: '已出到品'} : {stop: false, reason: '这批没出，继续补'};
  }
  if (deliverable >= want) return {stop: true, reason: `凑够 ${deliverable}/${want}`};
  if (scanned >= cap) return {stop: true, reason: `扫到上限 ${cap} 个类目，还差 ${want - deliverable} 个`};
  return {stop: false, reason: `可测 ${deliverable}/${want}，继续补`};
}
