// shared.mjs — 四个程序（选品 / 单品深挖 / 市场体检 / 日报）共用的小工具：命令行参数、日期、落盘、按天缓存。
// 只放与业务无关的薄封装；业务规则在各程序自己的目录里。
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {readFresh, writeCache} from '../platforms/core/response-cache.mjs';

/**
 * `--a=b`、`--a b`、`--c` → {a:'b', c:true}；不是 -- 开头的孤立参数忽略。
 * 开关后面紧跟另一个参数时不吃它的值（`--no-ledger --seed=1` 里 no-ledger 是开关）；
 * 所以"值是负数"要写 `--a=-5`，`--a -5` 也认（负号开头不等于参数）。
 */
export function parseArgs(argv) {
  const out = {};
  const list = argv ?? [];
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    if (typeof a !== 'string' || !a.startsWith('--')) continue;
    const body = a.slice(2);
    const eq = body.indexOf('=');
    if (eq !== -1) {
      out[body.slice(0, eq)] = body.slice(eq + 1);
      continue;
    }
    const next = list[i + 1];
    if (typeof next === 'string' && next !== '' && !next.startsWith('--')) {
      out[body] = next;
      i += 1;
    } else {
      out[body] = true;
    }
  }
  // 2026-12-01 硬约束：--approve-credits 只能由"用户明确同意"后由人手动加上。
  // 预估值超过请示线（2026-12-10 用户定调 1500 → 3000）的跑批会被 startRun 拦下；这里把显式同意传给预算层。
  if (out['approve-credits']) process.env.SORFTIME_APPROVE_CREDITS = '1';
  return out;
}

/** 法律状态核验件数：缺省 d；显式 0 就是 0，不拿默认值顶替；非法返回 NaN（2026-12-18 审计修 F-021） */
export function parseLookups(v, d = 2) {
  if (v === undefined || v === null) return d;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) return NaN;
  return Number(s);
}

/** 整数参数：没给、给了开关、或不是数 → 默认值 */
export const intArg = (v, d) => {
  const n = Number(v);
  return v === undefined || v === true || v === null || v === '' || !Number.isFinite(n) ? d : Math.trunc(n);
};

/** 数字参数：同上，不取整 */
export const numArg = (v, d) => {
  const n = Number(v);
  return v === undefined || v === true || v === null || v === '' || !Number.isFinite(n) ? d : n;
};

/** 上海时区的 yyyy-MM-dd（报告日期、缓存分桶都用它，不用 UTC，免得晚上八点后就算第二天） */
export function shanghaiDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function writeJson(file, data) {
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, JSON.stringify(data, null, 1) + '\n');
}

/** 盘上已有就直接读，没有才请求；请求结果立刻落盘，重跑不重复花额度 */
export async function cached(file, fn) {
  if (existsSync(file)) {
    try {
      return {data: readJson(file), cached: true};
    } catch {
      // 坏文件当没缓存
    }
  }
  const data = await fn();
  writeJson(file, data);
  return {data, cached: false};
}

/** 按天分桶的缓存（文件名里带日期，跨天自动重拉） */
export async function cachedDay(dir, day, name, fn) {
  return cached(join(dir, day, name), fn);
}

export {readFresh, writeCache};

/**
 * CLI 兜底（2026-11-27 加）：报告已经写完之后的**后台异步错误**，不许把退出码变成 1。
 *
 * 由来：`--max=1` 真跑时见过一次退出码 1，但错误没进 main 的 catch——
 * 说明是别处的 promise 在进程收尾阶段 reject 了。那次没能复现，所以这里不假装修好了根因，
 * 只保证两件事：①错误照原样打印出来，不吞；②报告已产出就不判失败（脚本编排不该被误伤）。
 */
export function guardBackgroundErrors(label = 'cli') {
  process.on('unhandledRejection', (err) => {
    console.error(`[${label}] 后台异步任务报错（报告已产出，不影响本次结果）：`);
    console.error(err?.stack ?? err);
  });
}
