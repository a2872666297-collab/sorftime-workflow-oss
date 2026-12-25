// offline-env-isolation.test.mjs — 离线测试的环境隔离回归（离线、0 积分）。
//
// 钉住一件事：本机/CI 上配了视觉模型（VISION_* 或旧的 SORFTIME_VISION_*）也不能漏进离线测试。
// 起因（2026-12-23）：`_f009-cli.mjs` 的 offlineCliEnv 漏清 VISION_*，pre-push 钩子在本机必红，
// 而且同一条继承还可能让离线测试真的往外发请求。
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineCliEnv} from './_f009-cli.mjs';
import {stripVisionEnv} from './_vision-env.mjs';

const VISION_KEYS = [
  'VISION_API_URL',
  'VISION_MODEL',
  'VISION_API_KEY',
  'VISION_TIMEOUT_MS',
  'SORFTIME_VISION_MODEL',
  'SORFTIME_VISION_ENDPOINT',
  'SORFTIME_VISION_VERSION',
];
const VISION_RE = /VISION_/i;

/** 临时把视觉配置塞进 process.env，跑完原样还原（别污染同进程的其他测试）。 */
function withAmbientVision(fn) {
  const saved = new Map(VISION_KEYS.map((k) => [k, process.env[k]]));
  for (const k of VISION_KEYS) process.env[k] = `ambient-${k}`;
  try {
    return fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('stripVisionEnv：两族视觉配置都删，别的环境变量不动', () => {
  const env = {
    PATH: '/usr/bin',
    VISION_MODEL: 'vlm-1',
    VISION_API_URL: 'https://x',
    SORFTIME_VISION_MODEL: 'old',
    SORFTIME_VISION_ENDPOINT: 'https://old',
    SORFTIME_OFFLINE: '1',
  };
  const same = stripVisionEnv(env);
  assert.equal(same, env, '就地删，返回同一个对象');
  assert.deepEqual(Object.keys(env).sort(), ['PATH', 'SORFTIME_OFFLINE']);
});

test('离线子进程环境：本机配了视觉模型也要清掉，显式 envExtra 仍能覆盖', () => {
  withAmbientVision(() => {
    const env = offlineCliEnv();
    assert.equal(
      Object.keys(env).some((k) => VISION_RE.test(k)),
      false,
      '子进程环境里不许残留任何视觉模型配置',
    );
    // 系统必需变量不能被误删
    assert.ok(env.PATH !== undefined || env.Path !== undefined, 'PATH 要留着');
    // 要测"配了视觉模型"的路径，调用方显式给就该能覆盖
    const forced = offlineCliEnv({VISION_MODEL: 'vlm-1', SORFTIME_VISION_MODEL: 'old'});
    assert.equal(forced.VISION_MODEL, 'vlm-1');
    assert.equal(forced.SORFTIME_VISION_MODEL, 'old');
  });
});

test('进程内离线环境：offlineEnv() 把视觉配置从 process.env 清掉', async () => {
  await withAmbientVision(async () => {
    // 动态 import：本文件里第一次加载就会跑一次 offlineEnv()（_offline.mjs 的兜底隔离）
    await import('./_offline.mjs');
    assert.equal(process.env.VISION_MODEL, undefined, 'VISION_* 要清掉');
    assert.equal(process.env.SORFTIME_VISION_MODEL, undefined, '旧的 SORFTIME_VISION_* 也要清掉');
    assert.equal(process.env.SORFTIME_OFFLINE, '1', '离线标记本身要立住');
  });
});
