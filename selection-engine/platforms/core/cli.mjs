// cli.mjs — Sorftime Data CLI 客户端（与 MCP 并行的第二条取数通道）
//
// 为什么还要 CLI：MCP 工具和 CLI 端点共用同一套数据，但**不是完全重合**。
// CLI 独有（MCP 拿不到）的能力：
//   - KeywordSearchRealtimeRequest  实时 SERP 快照（真实搜索结果页，MCP 没有）
//   - AsinSalesVolume               ASIN 级日销历史（MCP 的 product_trend 只有月销）
//   - 批量 ProductRequest           一次最多 10 个 ASIN（省调用次数）
// 所以 CLI 不是"重复接线"，而是补 MCP 的缺口。
//
// 凭证：CLI 用 Account-SK（在 ~/.sorftime/config.json，profile=myaccount），
// 与 MCP 的 Bearer 是两个不同凭证。**本模块绝不读取、不打印 SK**，只调用已配置好的 profile。
//
// 实现要点：
//   - 不用 shell，直接 `node <entry> api ... <json>` 传参数数组 —— PowerShell/bash 会把带引号的 JSON 拆坏
//   - CLI 的进度横幅走 stderr，stdout 是干净 JSON，可以直接 JSON.parse
//   - 成功状态字段是 `Code`（大写），失败是 `code`（小写），两者都要判
//   - 大响应（CategoryTree 约 280KB）要放大 maxBuffer
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {repoRoot} from './mcp.mjs';
import {chargeCli, recordCliConsumed, isDryRun, recordCliFailure} from './budget.mjs';
import {appendRawLine, resolveWriteTarget} from '../../audit/raw-log-store.mjs';

/** 平台 → site → domain 编号（来自 sorftime-cli 1.8.7 的 _common.md Domain 表） */
export const CLI_DOMAINS = Object.freeze({
  amazon: {US: 1, CA: 2, MX: 3, GB: 4, DE: 5, FR: 6, IT: 7, ES: 8, JP: 9, IN: 10, AU: 11, BR: 12, AE: 13, SA: 14},
  // 1.8.7 表：201 是越南不是新加坡（旧映射把 SG 当 201，实际查到了 VN 站）
  shopee: {VN: 201, ID: 202, SG: 203, TH: 204, MY: 205, TW: 206, PH: 207, BR: 208},
  walmart: {US: 21},
  temu: {US: 701, EU: 705},
  ali1688: {CN: 601},
  // 1.8.7 表只有这 8 个站：301 US、303 MY、304 PH、305 VN、306 TH、307 ID、309 GB、312 JP
  tiktok: {US: 301, MY: 303, PH: 304, VN: 305, TH: 306, ID: 307, GB: 309, JP: 312},
  social: {reddit: 801, quora: 802},
});

export const DEFAULT_PROFILE = process.env.SORFTIME_CLI_PROFILE || 'myaccount';

/** 取 domain；不支持就抛错（省略或传错会直接 401/404，不能默认成 1） */
export function domainFor(platform, site) {
  const table = CLI_DOMAINS[platform];
  if (!table) throw new Error(`CLI 不支持的平台: ${platform}`);
  const key = site ?? (platform === 'social' ? null : 'US');
  const n = key === null ? null : table[key];
  if (n === undefined || n === null) {
    throw new Error(`${platform} 不支持 site=${site}（可选 ${Object.keys(table).join('/')}）`);
  }
  return n;
}

/** CLI 入口：优先环境变量，其次 npm 全局目录，最后常见默认路径 */
export function resolveCliEntry() {
  if (process.env.SORFTIME_CLI_ENTRY) return process.env.SORFTIME_CLI_ENTRY;
  const candidates = [
    join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'sorftime-cli', 'dist', 'index.js'),
    join(
      process.env.USERPROFILE ?? '',
      'AppData',
      'Roaming',
      'npm',
      'node_modules',
      'sorftime-cli',
      'dist',
      'index.js',
    ),
    '/usr/local/lib/node_modules/sorftime-cli/dist/index.js',
    '/usr/lib/node_modules/sorftime-cli/dist/index.js',
  ];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

export function cliAvailable() {
  const entry = resolveCliEntry();
  return Boolean(entry && existsSync(entry));
}

/** 读取当前 CLI profile 名（不读 SK） */
export function currentProfile() {
  const p = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.sorftime', 'config.json');
  if (!existsSync(p)) return null;
  try {
    const cfg = JSON.parse(readFileSync(p, 'utf8'));
    return cfg.currentProfile ?? 'myaccount';
  } catch {
    return null;
  }
}

const LEDGER = process.env.SORFTIME_CLI_LEDGER ?? join(repoRoot, 'out/audit/call-ledger.jsonl');

function log(entry) {
  try {
    mkdirSync(dirname(LEDGER), {recursive: true});
    appendFileSync(LEDGER, JSON.stringify({at: new Date().toISOString(), transport: 'cli', ...entry}) + '\n');
  } catch {
    console.error('[cli] 记账写入失败', entry.endpoint);
  }
}

/**
 * 原始留痕（铁律 6，2026-12-09 补在出口上）。以前这里只记台账、留痕"由调用方补"——结果程序里直接走命令行的调用
 * （深挖的日销序列、市场体检的实时搜索结果页）一条留痕都没写过，只有当初的全量覆盖脚本和监控探针自己补过。
 * 现在和主通道写同一个文件、同一种行（tool 记成 cli:<端点>）；超过 2MB 的大回包写单独文件、留痕里放引用，
 * 和覆盖脚本同一套口径（留痕文件被指到别处时——离线测试——大文件跟着放到它旁边，不落进仓库的数据目录）。
 * 标了 log:false 的（查余额）不写，和台账一个规矩。写不进去不拖垮取数：台账里还有这一笔。
 */
function appendRaw(endpoint, params, body, domain) {
  try {
    const text = JSON.stringify(body ?? null);
    // 落点与主通道一致（2026-12-14）：设了 SORFTIME_RAW_LOG 写那一个文件，否则按日 / 按 run 写进 demo_raw/；
    // rawRef 仍相对 base（默认落点 = 仓库根，与以前 relative(dirname(file), …) 完全一样）。
    const target = resolveWriteTarget();
    const entry = {collectedAt: new Date().toISOString(), tool: `cli:${endpoint}`, args: params, domain};
    if (text.length > 2_000_000) {
      const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      const dir = process.env.SORFTIME_RAW_LOG
        ? join(dirname(target.file), 'cli-raw', day)
        : join(repoRoot, 'series', '_cli', 'data', 'raw', day);
      mkdirSync(dir, {recursive: true});
      const big = join(dir, `${endpoint}-${Date.now()}.json`);
      writeFileSync(big, text);
      appendRawLine(
        `${JSON.stringify({...entry, response: {rawRef: relative(target.base, big), bytes: text.length}})}\n`,
      );
      return;
    }
    appendRawLine(`${JSON.stringify({...entry, response: body})}\n`);
  } catch {
    // 留痕写不进去不该把取数拖垮：台账里还有这一笔
  }
}
/**
 * 调一个 CLI 端点。
 * @param {string} endpoint CLI 端点名（PascalCase，如 'ProductRequest'）
 * @param {object} params
 * @param {{platform?:string, domain?:number, profile?:string, timeoutMs?:number, log?:boolean}} [opts]
 * @returns {any} 解析后的响应体
 * @throws 当 CLI 不可用 / 进程失败 / 业务错误码非 0
 */
export function cliCall(endpoint, params = {}, opts = {}) {
  // 离线测试里绝不许起真的 CLI（2026-12-08）。这里是一个进程对外发请求的唯一出口（MCP 挂了会落到这里兜底），
  // 一条漏登记回包的测试就能把真调用发到线上。要测 CLI 本身：测试显式清掉这个标记、把入口指到桩程序。
  if (process.env.SORFTIME_OFFLINE === '1') {
    throw new Error(
      `离线测试不许调用真实 CLI（${endpoint}）：要测 CLI 就把入口指到桩程序（SORFTIME_CLI_ENTRY）并清掉 SORFTIME_OFFLINE，或直接注入 call`,
    );
  }
  const entryFile = resolveCliEntry();
  const domain = opts.domain ?? (opts.platform ? domainFor(opts.platform, opts.site) : null);
  if (domain === null) throw new Error('必须给 domain 或 platform');

  // 演练模式（2026-12-09 补）：和 guardedCall 一个规矩——记账只记 planned，绝不发请求。
  // 以前这里不认 dryRun：账面上 calls=0、进程却真起来了（MCP 那边是直接返回假包）。
  if (isDryRun()) {
    chargeCli(endpoint);
    if (opts.log !== false) log({endpoint, params, domain, ms: 0, dryRun: true, ok: true, code: null, bytes: 0});
    return {__dryRun: true, endpoint, Code: 0, Data: null};
  }
  if (!entryFile) throw new Error('找不到 sorftime-cli 入口，先 npm i -g sorftime-cli');

  const args = [entryFile, 'api', endpoint, JSON.stringify(params), '--domain', String(domain)];
  if (opts.profile) args.push('--profile', opts.profile);

  // 额度守卫：CLI 与 MCP 共用同一本账（2026-11-30）。超上限直接抛 BudgetExceeded，不偷偷多跑。
  const t0 = chargeCli(endpoint);
  let stdout;
  try {
    stdout = execFileSync(process.execPath, args, {
      encoding: 'utf8',
      timeout: opts.timeoutMs ?? 120000,
      maxBuffer: 64 * 1024 * 1024, // CategoryTree 这类大响应约 280KB，留足余量
      windowsHide: true,
    });
  } catch (err) {
    // 进程级失败也进熔断（2026-12-09 补）：以前只写台账，连续失败熔断看不见命令行通道
    recordCliFailure(endpoint, {ms: Date.now() - t0, error: String(err.message ?? err)});
    if (opts.log !== false)
      log({endpoint, params, domain, ms: Date.now() - t0, ok: false, error: String(err.message ?? err).slice(0, 300)});
    throw new Error(`CLI 调用失败 ${endpoint}(domain=${domain}): ${String(err.message ?? err).slice(0, 300)}`, {
      cause: err,
    });
  }

  let body;
  try {
    body = JSON.parse(stdout);
  } catch {
    recordCliFailure(endpoint, {ms: Date.now() - t0, error: 'stdout 不是 JSON'});
    if (opts.log !== false) log({endpoint, params, domain, ms: Date.now() - t0, ok: false, error: 'stdout 不是 JSON'});
    throw new Error(`CLI 返回不是 JSON（前 200 字）: ${String(stdout).slice(0, 200)}`);
  }

  // 原始留痕（铁律 6）：回包一拿到就写，业务码是不是 0 都写
  if (opts.log !== false) appendRaw(endpoint, params, body, domain);

  // 状态码实测有两种形态，还有第三种：**根本不返回状态码**。
  //   Code（大写）= 成功；code（小写）= 失败；CoinQuery 这类只有 RequestLeft/RequestConsumed
  //   所以不能要求 code 必须存在，否则 CoinQuery 会被误判成业务错误。
  const code = body?.Code ?? body?.code;
  const hasCode = code !== undefined && code !== null;
  const ok = hasCode && (code === 0 || code === '0');
  // 99 是异步任务的"采集中"：对调用方是业务错误（下面照抛，取数封装会接住接着等），对台账不是失败——
  // 不这样记，等一轮买家问答就"失败十几次"（2026-12-09 真跑实测）
  const inProgress = hasCode && Number(code) === 99;
  const accounted = hasCode ? ok || inProgress : true;
  // 对账：CLI 回包里带 RequestConsumed（实际消耗额度），记进同一本台账
  recordCliConsumed(endpoint, body?.RequestConsumed, {ms: Date.now() - t0, ok: accounted});
  if (opts.log !== false) {
    log({endpoint, params, domain, ms: Date.now() - t0, ok: accounted, code: code ?? null, bytes: stdout.length});
  }
  if (hasCode && !ok) {
    const msg = body?.Message ?? body?.message ?? body?.Info ?? '(无错误信息)';
    // 把业务码和回包挂到错误上（2026-12-09）：异步任务"采集中"的 code=99 回包里带着任务号，调用方接得住就不必再查一遍状态
    const err = new Error(`CLI 业务错误 ${endpoint}: code=${code} message=${msg}`);
    err.code = code;
    err.body = body;
    // 额度用尽是"账号级停机"，和 MCP 那边一个语义（2026-12-09 补）：不标出来会被下游读成"这个品没数据"。
    // 命令行这边额度不足走的是业务码 + 文案（实测文案 "Insufficient request quota"），不是固定码，只认文案。
    if (/insufficient\s+(request\s+)?quota|次数已达到上限|请升级您的套餐|积分不足|余额不足/i.test(String(msg))) {
      err.name = 'QuotaExceeded';
      err.quota = true;
    }
    throw err;
  }
  if (!hasCode) {
    // 没有状态码时不许盲信：响应里至少要能找到数据，否则按异常处理
    const looksLikeData =
      body !== null &&
      typeof body === 'object' &&
      (body.Data !== undefined || body.data !== undefined || body.RequestLeft !== undefined);
    if (!looksLikeData) throw new Error(`CLI 响应既无 Code 也无数据 ${endpoint}: ${String(stdout).slice(0, 160)}`);
  }
  return body;
}

/**
 * 便捷：批量取 ASIN 基础信息（CLI 一次最多 10 个，比 MCP 逐个省次数）
 * @param {string[]} asins
 */
export function cliProducts(asins, {site = 'US', chunk = 10} = {}) {
  const out = [];
  for (let i = 0; i < asins.length; i += chunk) {
    const body = cliCall('ProductRequest', {asin: asins.slice(i, i + chunk).join(',')}, {platform: 'amazon', site});
    const items = body?.Data ?? body?.data ?? [];
    out.push(...(Array.isArray(items) ? items : [items]));
  }
  return out;
}

/** 余额查询（免费，不耗额度） */
export function cliBalance() {
  const body = cliCall('CoinQuery', {}, {platform: 'amazon', site: 'US', log: false});
  return {
    left: body?.RequestLeft ?? null,
    consumed: body?.RequestConsumed ?? null,
  };
}
