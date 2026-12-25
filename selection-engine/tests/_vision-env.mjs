// _vision-env.mjs — 离线测试的视觉模型环境隔离（不是测试文件，node --test 不会跑它）。
//
// 为什么单独抽一个：`_offline.mjs`（进程内）和 `_f009-cli.mjs`（起子进程）两条离线通道都要做同一件事，
// 各写一遍就会漂——2026-12-23 push 被挡就是因为只有一处没清。
// 视觉配置有两族：新的 VISION_*（api_url / model / reasoning_effort…）和旧的 SORFTIME_VISION_*
// （endpoint / model / version，programs/blueocean/vision.mjs 在加载时读），两族都要清。
const VISION_ENV_RE = /^(SORFTIME_)?VISION_/i;

/**
 * 从给定环境对象里删掉所有视觉模型配置键（就地删，返回同一个对象）。
 * @template {Record<string, unknown>} T
 * @param {T} env
 * @returns {T}
 */
export function stripVisionEnv(env) {
  for (const key of Object.keys(env)) if (VISION_ENV_RE.test(key)) delete env[key];
  return env;
}
