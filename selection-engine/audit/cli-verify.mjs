// audit/cli-verify.mjs — 把 CLI 端点用真参数跑一遍，核对"有没有数据、是不是业务错误"。
// 为什么要有它：2026-11-27 那轮覆盖验证里，有几个端点当时给的是占位参数（或订阅数据还没落地），
// 回的是空；之后没再验过，就等于"这个接口到底能不能出数"一直没人知道。
//
// 用法（仓库根）：
//   node selection-engine/audit/cli-verify.mjs                     跑"从没在留痕里出现过 + 当时回空"的端点
//   node selection-engine/audit/cli-verify.mjs --endpoints=A,B      只跑点名的
//   node selection-engine/audit/cli-verify.mjs --dry                只列计划
// 参数以 docs/cli-coverage.json 的 coverage 计划（programs/coverage/cli-plan.json）为底稿；
// 当时给占位参数的，在 OVERRIDES 里换成真参数（写清为什么）。
// 花额度：每个端点 1 次 CLI 调用，走 cliCall（额度守卫 + 台账 + 留痕）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BudgetExceeded, startRun, stats as budgetStats} from '../platforms/core/budget.mjs';
import {cliCall, cliAvailable} from '../platforms/core/cli.mjs';
import {shanghaiDay} from '../programs/shared.mjs';
import {readRawLinesSync} from './raw-log-store.mjs';

const here = fileURLToPath(new URL('../../', import.meta.url));
const PLAN = path.join(here, 'selection-engine', 'programs', 'coverage', 'cli-plan.json');
const RAW = path.join(here, 'demo_raw.jsonl');
const OUT = path.join(here, 'out', 'audit', 'cli-verify.json');

// 原始留痕（铁律 6）2026-12-09 起由 cliCall 在出口上统一写（tool 记成 cli:<端点>，业务码不是 0 也写），这个脚本不再自己补一遍

const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n) => argv.includes(`--${n}`);
const day = shanghaiDay(new Date());
const yesterday = shanghaiDay(new Date(Date.now() - 86400000));

/**
 * 当时给占位参数、回空的端点：换成真参数再验。
 * 每条都写明为什么换 —— 不许为了"跑通"把参数改成能回数的样子而不说。
 */
const OVERRIDES = {
  // 当时 asin 用的是覆盖验证里的样例；换成今天在卖的真品
  ASINKeywordRanking: {keyword: 'jump rope', ASIN: 'B0FVFS8YGL'},
  // 当时订阅数据还没开始采集（11-27 才上线，note 里写着"等首批数据落地"）
  BestSellerListDataCollect: {nodeid: '3744031', BestSellerListType: 5, queryDate: `${yesterday} 12`},
  // 订阅/任务类：当时空是"没有任务"，不是接口坏了；照原样再验一次，空的就写空
  ASINSubscriptionCollection: {asins: 'B0FVFS8YGL,B0GZPGJBSQ'},
  // 当时参数名写成 ProductId、也没给日期区间（工具文档要 productId + queryDate + queryEndDate）→ 回空
  ProductSalesVolume: {productId: '864680004', queryDate: '2026-06-01', queryEndDate: '2026-07-01'},
};

/** 留痕里出现过、且最近回空/回业务错误的 CLI 端点 */
function endpointsToRun() {
  const wanted = flag('endpoints')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
  if (wanted) {
    const extra = flag('params') ? JSON.parse(flag('params')) : {};
    return plan
      .filter((p) => wanted.includes(p.endpoint))
      .map((p) => ({...p, params: {...p.params, ...(OVERRIDES[p.endpoint] ?? {}), ...extra}}));
  }
  const latest = new Map();
  // 留痕已按日 / 按 run 切成多份：走统一入口（同步版，本函数是同步的），只看遗留文件会漏掉新记录
  for (const line of readRawLinesSync({rawPath: RAW})) {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o?.tool?.startsWith('cli:')) continue;
    const ep = o.tool.slice(4);
    const code = o.response?.Code ?? null;
    const data = o.response?.Data ?? null;
    const hasData =
      code === 0 &&
      data != null &&
      !(Array.isArray(data) && data.length === 0) &&
      !(typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0);
    // 只看最近一次：早先空、后来有数的端点不用再跑
    latest.set(ep, hasData);
  }
  return (
    plan
      .filter((p) => latest.get(p.endpoint) !== true || OVERRIDES[p.endpoint])
      // 任务/订阅/计费类默认不重跑：它们会改账号状态（建任务、建订阅），覆盖验证里已经跑过并清理，
      // 要重跑必须显式 --include-writes，跑完自己负责收尾。
      .filter((p) => has('include-writes') || !['task', 'billing', 'write'].includes(p.kind))
      .map((p) => ({
        ...p,
        params: {...p.params, ...(OVERRIDES[p.endpoint] ?? {}), ...(flag('params') ? JSON.parse(flag('params')) : {})},
      }))
  );
}

const todo = endpointsToRun();
console.log(`CLI 端点核对：${todo.length} 个${has('dry') ? '（只列计划）' : ''}`);
for (const p of todo) console.log(`  ${p.endpoint}（domain ${p.domain}，${p.kind}）：${JSON.stringify(p.params)}`);
if (has('dry')) process.exit(0);
if (!todo.length) process.exit(0);
if (!cliAvailable()) {
  console.log('本机没装 sorftime-cli，跑不了（npm i -g sorftime-cli）');
  process.exit(1);
}

startRun({label: 'audit:cli-verify', maxCalls: todo.length + 2});
const results = [];
for (const p of todo) {
  const row = {at: new Date().toISOString(), endpoint: p.endpoint, domain: p.domain, kind: p.kind, params: p.params};
  try {
    const res = await cliCall(p.endpoint, p.params, {domain: p.domain});
    const code = res?.Code ?? null;
    const data = res?.Data ?? null;
    // 99 = 任务已受理、正在采集（异步）：不是失败，也不是空
    const pending = code === 99;
    const hasData =
      !pending &&
      code === 0 &&
      data != null &&
      !(Array.isArray(data) && data.length === 0) &&
      !(typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0);
    Object.assign(row, {
      code,
      message: res?.Message ?? null,
      pending,
      hasData,
      sample: JSON.stringify(data ?? null).slice(0, 160),
    });
  } catch (err) {
    const message = String(err?.message ?? err);
    // cliCall 在业务错误时抛错：留痕它在抛之前已经写了，这里只把错误码和原话记进核对结果
    const m = /code=(\d+)/i.exec(message);
    const code = m ? Number(m[1]) : null;
    // 11 = 这批参数没有数据（没订阅 / 没任务），99 = 任务在采；都不算失败
    const pending = code === 99;
    const noData = code === 11;
    Object.assign(row, {
      code,
      pending,
      hasData: false,
      ...(pending || noData ? {message} : {error: err instanceof BudgetExceeded ? '调用上限' : message.slice(0, 120)}),
    });
    if (err instanceof BudgetExceeded) {
      results.push(row);
      break;
    }
  }
  results.push(row);
  console.log(
    `  ${row.endpoint}：${row.error ? `失败 ${row.error}` : row.pending ? '任务已受理（采集在跑）' : row.hasData ? '有数据' : `空（Code ${row.code ?? '?'} ${row.message ?? ''}）`}`,
  );
}
const s = budgetStats();
fs.mkdirSync(path.dirname(OUT), {recursive: true});
fs.writeFileSync(
  OUT,
  `${JSON.stringify({day, generatedAt: new Date().toISOString(), calls: s.calls ?? null, results}, null, 1)}\n`,
);
const ok = results.filter((r) => r.hasData).length;
console.log(
  `完成 ${results.length} 个：有数据 ${ok}、任务在采 ${results.filter((r) => r.pending).length}、空 ${results.filter((r) => !r.error && !r.pending && !r.hasData).length}、失败 ${results.filter((r) => r.error).length} → ${OUT}`,
);
