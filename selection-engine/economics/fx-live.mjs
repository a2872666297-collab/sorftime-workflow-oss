// fx-live.mjs — 实时汇率提供者（2026-12-11 用户要求"接上实时汇率"，同日扩成全链路）
//
// 定位：**汇率只有一个来源**。所有要折汇的地方（到岸成本 / 关税 / 头程 / 目标成本 /
// Temu 供货价账 / 首批现金 / 预算折算）都从这里取，不再各自写一个 7.2。
//
// 设计：
//   · 只取公开、免 key 的参考汇率（open.er-api.com，ECB/公开行情口径），**不是结汇价**；
//   · 结果带抓取日期，报告必须印出来；
//   · 有 6 小时缓存；网络失败用旧缓存并标 stale；没有缓存就返回 ok:false，
//     调用方回落到 config 里的固定假设（7.2），**绝不编一个数**；
//   · 进程内单例：一个程序跑一趟只打一次网络，各模块读同一份快照；
//   · 离线/测试不发请求：SORFTIME_OFFLINE=1、SORFTIME_FX=off、或在 node --test 里，
//     ensureFx() 直接不联网（要测联网行为请显式传 force + fetchImpl）。
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

export const FX_SOURCE = 'open.er-api.com（公开参考汇率，不是结汇价）';
export const FX_TTL_MS = 6 * 3600 * 1000;
/** 收进来的币种：config.fx.usdPer 里的全套 + 人民币 + 美元 */
export const FX_CURRENCIES = Object.freeze([
  'USD',
  'CNY',
  'GBP',
  'EUR',
  'SGD',
  'MYR',
  'THB',
  'VND',
  'IDR',
  'TWD',
  'PHP',
  'BRL',
  'JPY',
]);
/** 默认缓存位置（相对 cwd；程序里一般显式传 out/cache/fx/usd-latest.json） */
export const FX_CACHE_FILE = join('out', 'cache', 'fx', 'usd-latest.json');

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** 汇率日期统一成 2026-12-11 这种样子（接口给的是 RFC 格式，报告里印出来太吵） */
export function fxDateText(value) {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  if (!raw) return null;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return raw.slice(0, 40);
  return new Date(t).toISOString().slice(0, 10);
}

/** 进程内快照。null = 还没取过；{ok:false} = 取过但失败 */
const STATE = {fx: null, loading: null};

/** 现在该不该联网：离线环境、显式关掉、或跑测试时一律不联网 */
export function fxNetworkAllowed() {
  if (process.env.SORFTIME_OFFLINE === '1') return false;
  if (process.env.SORFTIME_FX === 'off') return false;
  // node --test 起子进程时带这个变量：测试默认不联网，要测联网行为显式 force
  if (process.env.NODE_TEST_CONTEXT) return false;
  return true;
}

/**
 * 取实时汇率（USD 基准）。
 * @param {{cacheFile?:string, fetchImpl?:Function, now?:number, ttlMs?:number, timeoutMs?:number}} opts
 * @returns {Promise<{ok:boolean, base:'USD', rates?:object, date?:string, source?:string, cached?:boolean, stale?:boolean, error?:string}>}
 */
export async function loadLiveFx(opts = {}) {
  const cacheFile = opts.cacheFile ?? FX_CACHE_FILE;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const now = Number(opts.now ?? Date.now());
  const ttlMs = Number(opts.ttlMs ?? FX_TTL_MS);
  const timeoutMs = Number(opts.timeoutMs ?? 6000);

  const readCache = () => {
    try {
      if (!existsSync(cacheFile)) return null;
      const j = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (!j?.rates || num(j.rates.CNY) === null) return null;
      return j;
    } catch {
      return null;
    }
  };

  const cached = readCache();
  if (cached && Number(cached.fetchedAtMs) > 0 && now - Number(cached.fetchedAtMs) < ttlMs) {
    return {
      ok: true,
      base: 'USD',
      rates: cached.rates,
      date: fxDateText(cached.date) ?? cached.date,
      dateRaw: cached.dateRaw ?? cached.date ?? null,
      source: cached.source ?? FX_SOURCE,
      cached: true,
    };
  }

  if (!fxNetworkAllowed() && !opts.force && typeof opts.fetchImpl !== 'function') {
    // 显式注入 fetchImpl = 调用方自己在模拟网络（测试都这么干），不算"偷偷联网"
    return cached
      ? {
          ok: true,
          base: 'USD',
          rates: cached.rates,
          date: fxDateText(cached.date) ?? cached.date,
          dateRaw: cached.dateRaw ?? cached.date ?? null,
          source: `${cached.source ?? FX_SOURCE}（旧缓存）`,
          cached: true,
          stale: true,
          error: '离线模式，没联网',
        }
      : {ok: false, base: 'USD', error: '离线模式，没联网取汇率'};
  }

  let res = null;
  let error = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs));
    try {
      const r = await fetchImpl('https://open.er-api.com/v6/latest/USD', {signal: ctrl.signal});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      res = await r.json();
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 120);
  }

  if (res?.result === 'success' && res?.rates) {
    const rates = {USD: 1};
    for (const cur of FX_CURRENCIES) {
      if (cur === 'USD') continue;
      const v = num(res.rates[cur]);
      if (v !== null) rates[cur] = v;
    }
    if (num(rates.CNY) === null) error = '实时汇率里没有 CNY';
    else {
      const dateRaw =
        String(res.time_last_update_utc ?? res.time_last_update_unix ?? '').slice(0, 40) ||
        new Date(now).toISOString().slice(0, 10);
      const date = fxDateText(dateRaw) ?? dateRaw;
      const payload = {fetchedAtMs: now, date, dateRaw, source: FX_SOURCE, rates};
      try {
        mkdirSync(dirname(cacheFile), {recursive: true});
        writeFileSync(cacheFile, `${JSON.stringify(payload, null, 1)}\n`);
      } catch {
        /* 缓存写不了不影响本次结果 */
      }
      return {ok: true, base: 'USD', rates, date, dateRaw, source: FX_SOURCE, cached: false};
    }
  }

  if (cached) {
    return {
      ok: true,
      base: 'USD',
      rates: cached.rates,
      date: cached.date,
      source: `${cached.source ?? FX_SOURCE}（旧缓存）`,
      cached: true,
      stale: true,
      error,
    };
  }
  return {ok: false, base: 'USD', error: error ?? '实时汇率没取到'};
}

/**
 * 进程内单例：跑一趟程序只打一次网络，各模块读同一份快照。
 * 离线 / 测试 / 已关掉时直接返回 null，不发请求也不报错。
 * @returns {Promise<object|null>} 成功或旧缓存的快照；没取到返回 null
 */
export async function ensureFx(opts = {}) {
  const {force = false, ...rest} = opts;
  if (!force && !fxNetworkAllowed() && typeof rest.fetchImpl !== 'function') return null;
  if (!force && STATE.fx?.ok) return STATE.fx;
  if (STATE.loading) return STATE.loading;
  STATE.loading = (async () => {
    try {
      const fx = await loadLiveFx(rest);
      STATE.fx = fx;
      return fx?.ok ? fx : null;
    } catch {
      STATE.fx = {ok: false, error: '取汇率时抛错'};
      return null;
    } finally {
      STATE.loading = null;
    }
  })();
  return STATE.loading;
}

/** 直接塞一份快照（测试、或调用方自己已经有汇率了） */
export function setFxSnapshot(fx) {
  STATE.fx = fx ?? null;
  return STATE.fx;
}

/** 当前快照（没取过 = null；取过但失败 = {ok:false}） */
export function currentFx() {
  return STATE.fx;
}

/** 清掉快照（测试用，避免互相污染） */
export function clearFxSnapshot() {
  STATE.fx = null;
  STATE.loading = null;
}

/**
 * 1 单位币种 = 多少人民币。
 * @param {object} fx loadLiveFx / ensureFx 的返回
 * @param {'USD'|'GBP'|'EUR'|'CNY'} currency
 * @returns {number|null}
 */
export function cnyPerCurrency(fx, currency) {
  const cur = String(currency ?? '').toUpperCase();
  if (!fx?.ok || !fx.rates) return null;
  if (cur === 'CNY') return 1;
  if (cur === 'USD') return num(fx.rates.CNY);
  if (cur === 'GBP')
    return num(fx.rates.CNY) !== null && num(fx.rates.GBP) !== null ? num(fx.rates.CNY) / num(fx.rates.GBP) : null;
  if (cur === 'EUR')
    return num(fx.rates.CNY) !== null && num(fx.rates.EUR) !== null ? num(fx.rates.CNY) / num(fx.rates.EUR) : null;
  return null;
}

/**
 * 1 单位币种 = 多少美元（汇率表是 USD 基准，直接取倒数）。
 * @returns {number|null} 没有这个币种 / 快照不可用 → null（不拿 1:1 顶替）
 */
export function liveUsdPer(fx, currency) {
  const cur = String(currency ?? '').toUpperCase();
  if (!cur) return null;
  if (cur === 'USD') return 1;
  if (!fx?.ok || !fx.rates) return null;
  const rate = num(fx.rates[cur]);
  return rate === null ? null : 1 / rate;
}

/** 快照里有没有这个币种（判断"实时汇率覆盖到了没有"） */
export function liveHasCurrency(fx, currency) {
  return liveUsdPer(fx, currency) !== null;
}

/** 报告/日志用的一行，带日期和来源。 */
export function fxLine(fx, currency = 'USD') {
  if (!fx?.ok) return `汇率：没取到（${fx?.error ?? '实时接口失败'}），不折算`;
  const rate = cnyPerCurrency(fx, currency);
  return rate === null
    ? `汇率：${currency}→CNY 没有，未折算`
    : `汇率：1 ${currency} = ${Math.round(rate * 10000) / 10000} CNY（${fx.date}，${fx.source}${fx.stale ? '，旧缓存' : ''}）`;
}

/** 美元→人民币这笔换算的口径一句话（给报告正文用） */
export function fxBasisLine(fx) {
  const rate = cnyPerCurrency(fx, 'USD');
  if (rate === null) return '汇率：没取到实时汇率，按 config 的固定假设折算';
  return `汇率：1 USD = ${Math.round(rate * 10000) / 10000} CNY（${fx.date}，${fx.source}${fx.stale ? '，旧缓存' : ''}）`;
}

// 命令行：node selection-engine/economics/fx-live.mjs [--cache=<路径>] [--no-cache]
if (process.argv[1] && /fx-live\.mjs$/.test(String(process.argv[1]))) {
  const arg = (n) => {
    const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
    return hit ? hit.split('=').slice(1).join('=') : null;
  };
  const useCache = !process.argv.includes('--no-cache');
  const ttls = process.argv.includes('--refresh') ? 0 : FX_TTL_MS;
  const fx = await loadLiveFx({cacheFile: arg('cache') ?? FX_CACHE_FILE, ttlMs: ttls, force: true}).catch((e) => ({
    ok: false,
    error: String(e?.message ?? e),
  }));
  console.log(fxBasisLine(fx));
  if (fx?.ok) {
    const show = (v) => (v === null ? '—' : v >= 0.01 ? String(Math.round(v * 10000) / 10000) : v.toExponential(3));
    console.log(
      `  站点币种→美元：${FX_CURRENCIES.filter((c) => c !== 'USD')
        .map((c) => `${c} ${show(liveUsdPer(fx, c))}`)
        .join('  ')}`,
    );
    if (useCache) console.log(`  缓存：${arg('cache') ?? FX_CACHE_FILE}`);
  }
}
