// workbuddy-env.mjs — WorkBuddy 运行环境识别与专用常量（2026-12-24）
//
// 为什么单独建模块：mcp / proxy / local / setup 都在 platforms 底层，不能互相静态环依赖。
// 这里只读环境变量，不碰文件、不发网络请求、不读任何宿主内部 token（如 WORKBUDDY_VLM_AUTH_TOKEN 一律不碰）。

/** WorkBuddy 下 harness 文件信箱的默认等待窗口（自定线 15 分钟，可用 SORFTIME_CLOUD_WAIT_MS 覆盖；设 0 立即跳过）。 */
export const WORKBUDDY_DEFAULT_CLOUD_WAIT_MS = 15 * 60 * 1000;

/** 是否运行在 WorkBuddy（含 WorkBuddy 的 Git Bash / PowerShell ConPTY 子进程）里。 */
export function isWorkBuddyEnv(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  return Boolean(
    env.WORKBUDDY_APP_NAME || env.WORKBUDDY_CONFIG_DIR || env.CODEBUDDY_SESSION_ID || env.WORKBUDDY_SESSION_ID,
  );
}

/** 代理环境变量优先级：仓库专用 SORFTIME_PROXY_URL 最前，其次是常规 HTTPS_PROXY / ALL_PROXY 等。 */
export function proxyEnvValue(env = process.env) {
  if (!env || typeof env !== 'object') return '';
  return (
    env.SORFTIME_PROXY_URL ||
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.ALL_PROXY ||
    env.all_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    ''
  );
}

/**
 * 外网网页兜底（Google Patents / USPTO 等）直连失败时的提示后缀。
 * WorkBuddy 沙箱把 reg.exe 拉进程序黑名单、也禁止从 Bash 调 PowerShell，读不到 WinINET 系统代理。
 */
export function proxyFailureHint(env = process.env) {
  if (!env || env.SORFTIME_OFFLINE === '1') return '';
  if (proxyEnvValue(env)) return '';
  if (isWorkBuddyEnv(env)) {
    return '（当前在 WorkBuddy 中运行，沙箱拦截 reg.exe 读系统代理：外网源直连不通时请设 SORFTIME_PROXY_URL=http://127.0.0.1:端口 或 HTTPS_PROXY 后重试）';
  }
  return '（如需代理访问该外网源，请设环境变量 HTTPS_PROXY 或 SORFTIME_PROXY_URL）';
}
