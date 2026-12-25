// local-hard-recheck.mjs — 跨轮继承直通与续跑快捷复用前的现行本地硬门复核（纯函数，防旧超重/抛货/超龄品溜回）
import {entryWeightGate} from './entry-weight-gate.mjs';
import {resumeEntryReject} from './resume-entry-gate.mjs';
import {ageMonthsOf} from './rules.mjs';
import {MARKET_SIGNAL_LINES} from './signals.mjs';

/**
 * 本地现行硬门复核（用于跨轮继承直通与续跑快捷复用前，防旧放宽期超重/抛货/超龄品绕过现行门溜回）。
 * @param {object} p 候选对象
 * @param {object} runtime 本轮运行时参数（POLICY / P_* / PROFILE.constraints.maxWeightKg / SITE / NEW_FACE_*）
 * @param {{strictMissing?:boolean}} [opts] strictMissing=true（继承直通）时，缺重量/三围等关键证据也不放行直通
 * @returns {string|null} 不通过原因；null = 本地复核通过
 */
export function localHardRecheck(p = {}, runtime = {}, {strictMissing = false} = {}) {
  const modes = runtime.POLICY?.entryGateModes ?? {};
  const ageMax = runtime.P_AGE_MAX_MONTHS ?? runtime.POLICY?.ageMaxMonths ?? null;
  if (modes.ageMaxMonths !== 'soft' && ageMax !== null && ageMax !== undefined) {
    const age =
      p.ageMonths !== null && p.ageMonths !== undefined && p.ageMonths !== ''
        ? Number(p.ageMonths)
        : ageMonthsOf(p.onlineDate);
    if (Number.isFinite(age)) {
      if (age > Number(ageMax)) return `上架 ${age} 个月超过当前上限 ${ageMax} 个月`;
    } else if (strictMissing) return '上架月数缺失，继承直通须明确过月数硬门';
  }

  const maxWeight = runtime.PROFILE?.constraints?.maxWeightKg ?? null;
  if (maxWeight !== null && maxWeight !== undefined && Number.isFinite(Number(maxWeight))) {
    const w = entryWeightGate({
      weightKg: p.weightKg ?? p.weightGate?.actualWeightKg ?? null,
      dimsCm: p.dimsCm ?? p.weightGate?.dimsCm ?? null,
      maxWeightKg: Number(maxWeight),
    });
    if (w.status === 'over')
      return `重量门不过：实重 ${w.actualWeightKg ?? '缺'}kg / 体积重 ${w.dimWeightKg ?? '缺'}kg 超当前上限 ${maxWeight}kg`;
    if (strictMissing && w.status !== 'pass')
      return `重量/三围不全（${w.status}），无法证明符合当前 ${maxWeight}kg 重量门`;
  }

  const price = p.price !== null && p.price !== undefined && p.price !== '' ? Number(p.price) : null;
  if (modes.priceBand !== 'soft') {
    const lo = runtime.P_PRICE_MIN ?? null,
      hi = runtime.P_PRICE_MAX ?? null;
    if (price !== null && Number.isFinite(price)) {
      if (lo !== null && price < Number(lo)) return `售价 $${price} 低于当前硬门 $${lo}`;
      if (hi !== null && price > Number(hi)) return `售价 $${price} 高于当前硬门 $${hi}`;
    } else if (strictMissing) return '售价缺失，继承直通须明确过售价硬门';
  }

  const sales = p.sales !== null && p.sales !== undefined && p.sales !== '' ? Number(p.sales) : null;
  if (modes.salesBand !== 'soft') {
    const minS = runtime.P_SALES_MIN ?? null,
      maxS = runtime.P_SALES_MAX ?? null;
    if (sales !== null && Number.isFinite(sales)) {
      if (minS !== null && sales < Number(minS)) return `月销 ${sales} 低于当前硬门 ${minS}`;
      if (maxS !== null && sales > Number(maxS)) return `月销 ${sales} 高于当前硬门 ${maxS}`;
    } else if (strictMissing) return '月销缺失，继承直通须明确过月销硬门';
  }

  const entryReject = resumeEntryReject({
    p,
    market: {name: p.market, marketSignals: p.marketSignals ?? null},
    site: runtime.SITE ?? 'US',
    newFaceGate: runtime.NEW_FACE_GATE,
    newFaceMonths: runtime.NEW_FACE_MONTHS,
    lines: runtime.MARKET_LINES ?? MARKET_SIGNAL_LINES,
  });
  if (entryReject?.kind === 'reject') return entryReject.reason;
  if (strictMissing && entryReject?.kind === 'pending') return entryReject.reason;
  return null;
}

/** 找同站点最近一次非 smoke 的蓝海轮次目录与 blueocean.json（只读本地，找不到返回 null） */
