// mcp.mjs — 全平台唯一的 MCP 客户端（新代码一律走这里）
// 凭证从 ~/.codex/config.toml 读取；每次调用按铁律追加留痕到 demo_raw.jsonl。
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {appendRawLog} from '../../audit/raw-log-store.mjs';
import {fileURLToPath} from 'node:url';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
// 端点、凭证、留痕落点都可以用环境变量改写：只给离线测试用（假的 fetch + 临时文件顶上，不碰真实账号）；
// 不设就是正式端点与正式留痕文件。铁律不变：真实调用一律逐条追加 demo_raw.jsonl。
const ENDPOINT = process.env.SORFTIME_MCP_ENDPOINT ?? 'https://mcp.sorftime.com/';
// 2026-12-11 改成写的时候再取路径：以前在模块加载时就把 env 读成常量，
// 谁先加载 mcp.mjs（比如测试的某个静态 import）、谁就把路径钉死成仓库根——
// 清了留痕之后实测到 5 条假 product_detail 又落回仓库根（见过 pick-scoreboard.test.mjs 那一次）。
// 2026-12-14：落点交给 audit/raw-log-store.mjs——设了 SORFTIME_RAW_LOG 仍写那一个文件（行为不变），
// 没设就按日 / 按 run 写进 demo_raw/（行格式一个字没改）。

let cachedAuth = null;

// 凭证查找顺序（2026-12-18 补 ~/.sorftime/mcp.json）：环境变量 → ~/.codex/config.toml → ~/.sorftime/mcp.json。
// 新文件是给 setup.mjs 向导写的，格式 {"authorization": "..."}；三者都只读来发请求，不打印、不写日志。
export function mcpConfigPaths({env = process.env, home = process.env.USERPROFILE ?? process.env.HOME ?? ''} = {}) {
  return {
    codex: join(home, '.codex', 'config.toml'),
    file: env.SORFTIME_MCP_CONFIG || join(home, '.sorftime', 'mcp.json'),
  };
}

/** 找 MCP 凭证。只返回来源和值给调用方发请求；不要把 auth 打到任何输出里 */
export function readMcpAuth({env = process.env, home} = {}) {
  if (env.SORFTIME_MCP_AUTH) return {auth: env.SORFTIME_MCP_AUTH, source: 'env'};
  const paths = mcpConfigPaths({env, home});
  try {
    const toml = readFileSync(paths.codex, 'utf8');
    const m = toml.match(/\[mcp_servers\.sorftime\.http_headers\][^[]*Authorization\s*=\s*"([^"]+)"/);
    if (m) return {auth: m[1], source: 'codex'};
  } catch {
    /* 没有这个文件就继续找下一个来源 */
  }
  try {
    const body = JSON.parse(readFileSync(paths.file, 'utf8'));
    const value = String(body?.authorization ?? '').trim();
    if (value) return {auth: value, source: 'file'};
  } catch {
    /* 文件不存在或不是 JSON 就当作没配置 */
  }
  // WorkBuddy 来源（只读追加，不覆盖以上已有配置）：
  // ① 会话环境变量 CODEBUDDY_MCP_CONFIG（JSON 字符串）；② WORKBUDDY_CONFIG_DIR/mcp.json 或 ~/.workbuddy/mcp.json。
  // 只匹配 sorftime 名称或 mcp.sorftime.com 域名的条目，绝不读取 connector-proxy 等宿主多路代理的密钥。
  const wbSources = [];
  if (env.CODEBUDDY_MCP_CONFIG)
    wbSources.push({kind: 'json-text', text: env.CODEBUDDY_MCP_CONFIG, source: 'workbuddy-env'});
  const wbFile = env.WORKBUDDY_CONFIG_DIR
    ? join(env.WORKBUDDY_CONFIG_DIR, 'mcp.json')
    : join(home ?? (env.USERPROFILE || env.HOME || ''), '.workbuddy', 'mcp.json');
  wbSources.push({kind: 'file', file: wbFile, source: 'workbuddy-file'});
  for (const item of wbSources) {
    try {
      const body = item.kind === 'file' ? JSON.parse(readFileSync(item.file, 'utf8')) : JSON.parse(item.text);
      const foundAuth = authFromMcpServers(body?.mcpServers);
      if (foundAuth) return {auth: foundAuth, source: item.source};
    } catch {
      /* 不是 JSON / 文件不存在 / 非字符串都当作没有 */
    }
  }
  return {auth: null, source: null};
}

/** 从标准 mcpServers 结构里找 sorftime 条目的 headers.Authorization（不回显、不打印）。 */
function authFromMcpServers(servers) {
  if (!servers || typeof servers !== 'object') return null;
  for (const [name, cfg] of Object.entries(servers)) {
    const rawUrl = typeof cfg?.url === 'string' ? cfg.url.trim() : '';
    // 只按 cfg.url 判断凭证归属：WorkBuddy 本地代理条目的 headers 属于 cfg.url（本地端口），不属于 _upstreamUrl。
    // 只要 cfg.url 非空但不是 sorftime.com 域名（含 127.0.0.1），即使有 _upstreamUrl 也跳过。
    if (rawUrl) {
      let host;
      try {
        host = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
      } catch {
        host = '';
      }
      if (host !== 'sorftime.com' && !host.endsWith('.sorftime.com')) continue;
    } else if (String(name).trim().toLowerCase() !== 'sorftime') {
      // 无 url 时只认手写键名为 sorftime 的条目（不猜 _upstreamUrl 的 headers 归属）
      continue;
    }
    const value = cfg?.headers?.Authorization ?? cfg?.headers?.authorization;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** setup 向导用：把用户给的 MCP 凭证写到 ~/.sorftime/mcp.json（不打印值） */
export function writeMcpConfig({authorization, env = process.env, home} = {}) {
  const value = String(authorization ?? '').trim();
  if (!value) throw new Error('MCP 秘钥是空的，没写入');
  if (/[\r\n]/.test(value)) throw new Error('MCP 秘钥里不能有换行，没写入');
  const {file} = mcpConfigPaths({env, home});
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${JSON.stringify({authorization: value}, null, 2)}\n`, {encoding: 'utf8', mode: 0o600});
  return file;
}

function auth() {
  if (cachedAuth) return cachedAuth;
  const found = readMcpAuth();
  if (!found.auth) {
    throw new Error(
      '没找到 Sorftime MCP 凭证：先运行 node selection-engine/programs/setup.mjs 配置；支持环境变量 SORFTIME_MCP_AUTH、~/.sorftime/mcp.json、~/.codex/config.toml，以及 WorkBuddy 直连配置的 mcp.json（mcpServers.sorftime.headers.Authorization；若经 WorkBuddy connector-proxy 内部转发读不到上游密钥，请另写 ~/.sorftime/mcp.json）。',
    );
  }
  cachedAuth = found.auth;
  return cachedAuth;
}

/** MCP 单次请求超时（毫秒）：默认 60s，可用 SORFTIME_MCP_TIMEOUT_MS 调整（2026-12-18 审计修 F-004：fetch 没有显式超时） */
const DEFAULT_MCP_TIMEOUT_MS = 60000;
function rpcTimeoutMs() {
  const v = Number(process.env.SORFTIME_MCP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : DEFAULT_MCP_TIMEOUT_MS;
}

async function rpc(method, params, id) {
  const timeoutMs = rpcTimeoutMs();
  let res;
  let text;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: auth(),
      },
      body: JSON.stringify({jsonrpc: '2.0', id, method, params}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    // 响应体读取也在同一个超时信号内（SSE 可能响应头先到、body 卡住）
    text = await res.text();
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      const err = new Error(`MCP 请求超时（${timeoutMs}ms，method=${method}）`);
      err.name = 'McpTimeoutError';
      err.timeout = true;
      throw err;
    }
    throw e;
  }
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = JSON.parse(line.slice(6));
    if (payload.id === id) return payload;
  }
  throw new Error('响应里没有对应 id 的 data 行: ' + text.slice(0, 200));
}

/**
 * 调用一个 Sorftime MCP 工具。
 * @param {string} tool  工具名，如 'category_report'
 * @param {object} args  工具参数
 * @param {{log?:boolean, savePath?:string}} [opts] log=false 用于纯探测，不写留痕
 * @returns {Promise<any>} 已解析的响应（解析失败返回原文）
 */
export async function callTool(tool, args = {}, opts = {}) {
  const {log = true, savePath} = opts;
  let result;
  try {
    result = await rpc('tools/call', {name: tool, arguments: args}, Date.now() % 1e9);
    if (result.error) throw new Error(`MCP错误 ${tool}: ${JSON.stringify(result.error)}`);
  } catch (err) {
    // 超时不当成“接口不可用”去降级：原样抛给 guardedCall 按网络抖动重试（2026-12-18 审计修 F-004）
    if (err?.timeout === true) throw err;
    return fallbackOrThrow(tool, args, {log, savePath}, err);
  }
  const text = (result.result?.content ?? []).map((c) => c.text ?? '').join('\n');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  // 额度用尽是"账号级停机"，不是"这个类目没货"：必须炸出来让整轮停下，
  // 否则会被下游读成"机会榜 0 条"，最后得出一个看起来正常的空报告。
  if (typeof parsed === 'string' && /次数已达到上限|请升级您的套餐|quota/i.test(parsed)) {
    const err = new Error(
      `MCP 额度已用尽：${parsed.trim().slice(0, 80)}。请充值/升级后再跑；这一轮的结果不能当"没有货"。`,
    );
    err.name = 'QuotaExceeded';
    err.quota = true;
    if (log) appendRawLog({collectedAt: new Date().toISOString(), tool, args, response: parsed});
    throw err;
  }
  // 服务端有时把错误当正文返回（"An error occurred invoking ..."）：也算 MCP 不可用，走 CLI 兜底
  if (typeof parsed === 'string' && /^An error occurred/i.test(parsed.trim())) {
    try {
      return await fallbackOrThrow(tool, args, {log, savePath}, new Error(parsed.trim()));
    } catch {
      // 没有兜底或兜底也失败：把服务端原文返回给调用方（保持旧行为）
    }
  }
  if (log) appendRawLog({collectedAt: new Date().toISOString(), tool, args, response: parsed});
  if (savePath) {
    mkdirSync(dirname(savePath), {recursive: true});
    writeFileSync(savePath, JSON.stringify(parsed, null, 2) + '\n');
  }
  return parsed;
}

/**
 * MCP 失败时的统一出口：有 CLI 兜底就跑兜底（结果按 MCP 形状返回，并写一条 demo_raw 留痕），
 * 没有兜底或兜底也失败就抛原错误。
 */
async function fallbackOrThrow(tool, args, {log, savePath}, cause) {
  const {fallbackFor, runFallback} = await import('./fallback.mjs');
  if (!fallbackFor(tool)) throw cause;
  let fallback;
  try {
    fallback = await runFallback(tool, args);
  } catch (fallbackErr) {
    throw new Error(`${cause.message}；CLI 兜底也失败：${String(fallbackErr?.message ?? fallbackErr).slice(0, 200)}`, {
      cause: fallbackErr,
    });
  }
  if (log) {
    appendRawLog({
      collectedAt: new Date().toISOString(),
      tool: `cli-fallback:${tool}`,
      args,
      response: fallback,
      cause: String(cause.message).slice(0, 200),
    });
  }
  if (savePath) {
    mkdirSync(dirname(savePath), {recursive: true});
    writeFileSync(savePath, JSON.stringify(fallback, null, 2) + '\n');
  }
  return fallback;
}

/** 列出全部可用工具（tools/list），用于审计与能力发现 */
export async function listTools() {
  const payload = await rpc('tools/list', {}, 1);
  return payload.result?.tools ?? [];
}
