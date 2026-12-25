// proxy.mjs — 自动读取系统代理（Windows WinINET / 环境变量）并发请求（2026-12-15）
//
// 背景：Node fetch 不认 Windows 系统代理；用户系统里配了 127.0.0.1:7897，
// 但环境变量为空，于是直连 Google 超时。这里统一解析：环境变量优先，其次 Windows 注册表。
// 仅用于"需要走代理的网页/接口"；测试注入的 fetchImpl 不会走这里。
import {execFileSync} from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {isWorkBuddyEnv, proxyEnvValue} from './workbuddy-env.mjs';
export {proxyFailureHint} from './workbuddy-env.mjs';

export let cachedWinProxy = undefined;

/** 解析 Windows 的 ProxyServer 字符串（如 127.0.0.1:7897 或 http=...;https=...） */
export function parseProxySetting(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let picked = s;
  if (s.includes('=')) {
    const map = {};
    for (const part of s.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) map[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
    }
    picked = map.https || map.http || '';
  }
  if (!picked) return null;
  if (/^socks/i.test(picked)) return null; // 只走 HTTP CONNECT 隧道
  const withProto = /^https?:\/\//i.test(picked) ? picked : `http://${picked}`;
  try {
    const u = new URL(withProto);
    return u.hostname && u.port ? u.toString() : null;
  } catch {
    return null;
  }
}

/** 当前进程适用的 HTTP 代理 URL：环境变量优先，其次 Windows 系统代理；没配返回 null */
export function resolveProxyUrl({env = process.env, platform = process.platform, queryWinReg = null} = {}) {
  const fromEnv = proxyEnvValue(env);
  const parsedEnv = parseProxySetting(fromEnv);
  if (parsedEnv) return parsedEnv;
  if (platform !== 'win32') return null;
  if (queryWinReg) return parseProxySetting(queryWinReg());
  // WorkBuddy 沙箱把 reg.exe 列入程序黑名单：不主动撞黑名单，只走上面的环境变量代理（提示见 proxyFailureHint）。
  if (isWorkBuddyEnv(env)) return null;
  if (cachedWinProxy !== undefined) return cachedWinProxy;
  cachedWinProxy = null;
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      {
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
      },
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out);
    const match = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
    if (enabled && match) cachedWinProxy = parseProxySetting(match[1]);
  } catch {
    cachedWinProxy = null;
  }
  return cachedWinProxy;
}

/** 经 HTTP CONNECT 隧道发一次 HTTPS 请求，返回和 fetch 兼容的薄响应对象（支持 GET/POST，文本） */
export function fetchHttpsViaProxy(
  urlStr,
  {proxyUrl, headers = {}, timeoutMs = 20000, method = 'GET', body = null} = {},
) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr);
    const proxy = new URL(proxyUrl);
    const targetPort = Number(target.port) || 443;
    const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
    let settled = false;
    let tlsSocket = null;
    let req = null;
    let connectReq = null;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try {
        connectReq?.destroy();
        req?.destroy();
        tlsSocket?.destroy();
      } catch {
        /* ignore */
      }
      const err = new Error(`请求超时（${timeoutMs}ms）`);
      err.name = 'TimeoutError';
      done(reject, err);
    }, timeoutMs);

    connectReq = http.request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      headers: {Host: `${target.hostname}:${targetPort}`},
    });
    connectReq.on('error', (err) => done(reject, err));
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return done(reject, new Error(`代理 CONNECT 返回 HTTP ${res.statusCode}`));
      }
      tlsSocket = tls.connect({socket, servername: target.hostname});
      tlsSocket.on('error', (err) => done(reject, err));
      const payload = body !== null && body !== undefined ? Buffer.from(String(body), 'utf8') : null;
      const reqHeaders = {
        ...headers,
        Host: target.host,
        'Accept-Encoding': 'identity',
        Connection: 'close',
        ...(payload ? {'Content-Length': payload.length} : {}),
      };
      req = https.request(
        {
          host: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers: reqHeaders,
          createConnection: () => tlsSocket,
        },
        (httpRes) => {
          const chunks = [];
          httpRes.on('data', (c) => chunks.push(c));
          httpRes.on('error', (err) => done(reject, err));
          httpRes.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const hdrs = httpRes.headers ?? {};
            done(resolve, {
              ok: (httpRes.statusCode ?? 0) >= 200 && (httpRes.statusCode ?? 0) < 300,
              status: httpRes.statusCode ?? 0,
              headers: {get: (k) => hdrs[String(k).toLowerCase()] ?? null},
              text: async () => text,
            });
          });
        },
      );
      req.on('error', (err) => done(reject, err));
      if (payload) req.write(payload);
      req.end();
    });
    connectReq.end();
  });
}

export const isNativeFetch = (fn) =>
  fn === globalThis.fetch &&
  typeof fn === 'function' &&
  /undici|\[native code\]/.test(Function.prototype.toString.call(fn));

/**
 * 文本请求：原生 fetch 时自动走系统代理；测试注入 fetchImpl 时按原样调用。
 * 代理连不上时退回直连一次（不让旧代理设置把能直连的环境卡死）。
 */
export async function fetchTextWithProxy(
  urlStr,
  {headers = {}, timeoutMs = 20000, method = 'GET', body = null, fetchImpl = globalThis.fetch} = {},
) {
  if (isNativeFetch(fetchImpl)) {
    const proxyUrl = resolveProxyUrl();
    if (proxyUrl) {
      try {
        return await fetchHttpsViaProxy(urlStr, {proxyUrl, headers, timeoutMs, method, body});
      } catch {
        /* 退回直连 */
      }
    }
  }
  const res = await fetchImpl(urlStr, {
    method,
    headers,
    ...(body !== null && body !== undefined ? {body} : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}
