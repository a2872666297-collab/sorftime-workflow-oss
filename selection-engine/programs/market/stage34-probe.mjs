// stage34-probe.mjs — market 阶段 3/4 视角共用的单价探测、免费余额查询、参数工具（不发真实业务请求）
//
// 纪律：
//   · 免费余额查询走 guardedCall('common_usage_query', {})（CREDIT_PER_TOOL 登记 0 积分）；
//   · 单价探测顺序：先查余额 → 记调用序号 c0 → 真调用 fn() → 记调用序号 c1 → 再查余额；
//     只有 c1-c0>0（真发了实时请求）才用余额差算单价——缓存命中（c1-c0=0）绝不误填「0 积分单价」。
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve as resolvePath} from 'node:path';
import {guardedCall, stats as budgetStats} from '../../platforms/core/budget.mjs';
import {intArg} from '../shared.mjs';

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);

/** 解析 parseArgs 的布尔参数（--x → true；--x=0/false → false；缺省用 defaultVal） */
export function flagOn(v, defaultVal = false) {
  if (v === undefined) return defaultVal;
  if (v === true || v === '1' || v === 'true') return true;
  if (v === false || v === '0' || v === 'false') return false;
  return Boolean(v);
}

/** 免费查积分余额（common_usage_query，单价表登记 0 积分）；查不到返回 null 不补 0 */
export async function readCreditBalance(guard = guardedCall) {
  try {
    const r = await guard('common_usage_query', {});
    const n = Number(r?.data?.credit_left ?? r?.credit_left);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** 包一次接口调用的前后余额差探测（依赖注入便于离线单测） */
export async function probeUnitCall(
  label,
  tool,
  fn,
  {probe = true, getBalance, getCalls = () => budgetStats().calls, log = () => {}} = {},
) {
  const b0 = probe ? await getBalance() : null;
  const c0 = getCalls();
  let res = null;
  let err = null;
  const t0 = Date.now();
  try {
    res = await fn();
  } catch (e) {
    err = e;
  }
  const c1 = getCalls();
  const b1 = probe ? await getBalance() : null;
  const liveCalls = Math.max(0, c1 - c0);
  const creditsDelta = probe && liveCalls > 0 && b0 !== null && b1 !== null ? round1(b0 - b1) : null;
  const probeRow = {
    label,
    tool,
    ok: !err,
    liveCalls,
    creditsDelta,
    avgPerCall: liveCalls > 0 && creditsDelta !== null ? round1(creditsDelta / liveCalls) : null,
    ms: Date.now() - t0,
    note: liveCalls === 0 ? '未发生实时接口调用（缓存命中或跳过），不计入单价统计' : null,
    ...(err ? {error: String(err?.message ?? err).slice(0, 160)} : {}),
  };
  log(`  [调用实测] ${label}：实时调用 ${liveCalls} 次，余额差 ${creditsDelta ?? '缺/未测'} 积分`);
  if (err) {
    err.probeRow = probeRow;
    throw err;
  }
  return {res, probeRow};
}

export function summarizeProbes(probes = []) {
  const byTool = new Map();
  for (const p of probes) {
    if (!p || !(p.liveCalls > 0) || p.creditsDelta === null || p.creditsDelta === undefined) continue;
    const cur = byTool.get(p.tool) ?? {tool: p.tool, measuredCalls: 0, creditsSum: 0, probesCount: 0};
    cur.measuredCalls += p.liveCalls;
    cur.creditsSum += p.creditsDelta;
    cur.probesCount += 1;
    byTool.set(p.tool, cur);
  }
  return [...byTool.values()].map((x) => ({
    tool: x.tool,
    measuredCalls: x.measuredCalls,
    creditsSum: round1(x.creditsSum),
    avgPerCall: x.measuredCalls ? round1((x.creditsSum / x.measuredCalls) * 100) / 100 : null,
    probesCount: x.probesCount,
  }));
}

/** 从 --from-run 目录或 blueocean.json 读候选（只读本地文件，0 积分） */
export function loadFromRun(fromRun) {
  if (!fromRun) return null;
  const p = resolvePath(String(fromRun));
  const file = existsSync(p) && p.endsWith('.json') ? p : join(p, 'blueocean.json');
  if (!existsSync(file)) throw new Error(`--from-run 找不到 blueocean.json：${file}`);
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const picks = Array.isArray(j.picks) ? j.picks : [];
  return {file, runDay: j.day ?? null, generatedAt: j.generatedAt ?? null, picks};
}

/** 各视角默认调用上限（用户显式给了 --max 一律听用户的；QA 并发轮询每次 2 次 CLI 也计入调用上限） */
export function viewDefaultMaxCalls(view, a = {}, baseMaxCalls, prefCount = 0) {
  if (a.max !== undefined) return baseMaxCalls;
  if (view === 'preference') return Math.min(400, Math.max(80, prefCount * 24 + 20));
  if (view === 'structure') return Math.min(300, Math.max(80, intArg(a.limit, 5) * 8 + 30));
  if (view === 'voice') {
    const n = intArg(a.limit, 10);
    const qaExtra = flagOn(a.qa, false) ? n * (Math.min(60, intArg(a['qa-polls'], 20)) * 2 + 6) : 0;
    return Math.min(800, Math.max(200, n * 20 + qaExtra));
  }
  return baseMaxCalls;
}
