// _offline.mjs — 离线测试环境（不是测试文件，node --test 不会跑它）
//
// 作用：把"原始留痕 / 调用台账 / 本地模型缓存"三个落点指到临时目录，再用假的 fetch 顶上 MCP 端点。
// 这样测试既不发真实请求、不花额度，也不会把假回包写进 demo_raw.jsonl 和 call-ledger.jsonl
// （那两份是"某结论用没用某接口"的凭据，混进测试数据就不能当证据了）。
import {readFileSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tempDir} from './_tmpdir.mjs';
// 汇率快照统一放在 _fx.mjs：离线测试一律钉一份确定的数（2026-12-11 汇率必须联网之后）
import {setFxSnapshot, TEST_FX} from './_fx.mjs';
// 视觉模型配置（VISION_* / 旧 SORFTIME_VISION_*）在离线测试里一律清掉：不清的话，开发机或 harness
// 上配的模型会改变"视觉模型是否可用"这条分支，e2e 结果就依赖本机环境（2026-12-23 与 _f009-cli 一起收口）。
import {stripVisionEnv} from './_vision-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export {TEST_FX};

/**
 * 必须在 import 任何 platforms/core/* 模块**之前**调用（落点是模块加载时读环境变量定的），之后用动态 import。
 * 临时目录跑成功（退出码 0）时自己清掉，跑失败的留着方便查（见 _tmpdir.mjs）。
 * @returns {string} 临时目录
 */
export function offlineEnv() {
  const dir = tempDir('sorftime-test-');
  stripVisionEnv(process.env);
  // 2026-12-23：harness/agent 环境可能带 TRACEPARENT，会被 trace 当成父 span 继承，让 otel-export 的
  // “根 span 没有 parentSpanId”断言随宿主机环境漂移；离线测试一律清掉（要测继承由用例自己设）。
  delete process.env.TRACEPARENT;
  process.env.SORFTIME_MCP_AUTH = 'offline-test';
  process.env.SORFTIME_RAW_LOG = join(dir, 'demo_raw.jsonl');
  process.env.SORFTIME_CALL_LEDGER = join(dir, 'call-ledger.jsonl');
  process.env.SORFTIME_CLI_LEDGER = join(dir, 'cli-ledger.jsonl');
  process.env.SORFTIME_LOCAL_LEDGER = join(dir, 'local-ledger.jsonl');
  process.env.SORFTIME_LOCAL_CACHE_DIR = join(dir, 'local-cache');
  process.env.SORFTIME_TRACE_DIR = join(dir, 'traces');
  process.env.SORFTIME_STATE_DIR = join(dir, 'state');
  // 2026-12-09：本地模型没装时的"云端补做"在测试里一律关掉——它会等 harness 里的 AI 写答案，
  // 离线测试没有那个 AI，开着就干等。要测这条路，见 tests/cloud-bridge.test.mjs（自己把闸打开）。
  process.env.SORFTIME_CLOUD_FALLBACK = 'off';
  // 2026-12-08：离线测试里绝不许起真的 sorftime-cli。起因：一条漏登记回包的测试走了"MCP 报错 → CLI 兜底"，
  // 3 次真调用发到了线上、花了额度。cliCall 一看到这个标记就拒绝；要测 CLI 本身的测试显式清掉它、并把入口指到桩程序。
  process.env.SORFTIME_OFFLINE = '1';
  // 2026-11-27：连本地模型端口（默认 127.0.0.1:8081）都不许探。本机恰好开着 llama-server 时，
  // 光隔离台账挡不住"真推理"——离线测试会变成真调用。自己注入 fetchImpl 的测试不受影响。
  process.env.SORFTIME_LOCAL_DISABLED = '1';
  // 2026-12-02：关税联网核实（USITC 官方税表）在离线测试里也不许发请求，一律走本地快照那条路；自己注入 fetchImpl 的测试不受影响
  process.env.SORFTIME_WEB_DISABLED = '1';
  // 2026-12-01：500 积分硬线（startRun 会拦大 maxCalls）。离线测试本来就不花钱，
  // 这里统一视为"已批准"，否则所有大上限的流程测试都会被预算闸拦下。
  process.env.SORFTIME_APPROVE_CREDITS = '1';
  // 2026-12-04：验证词库是跟着仓库走的数据文件（会随重算变），离线测试默认关掉——要测它就显式传 --word-bank=<临时文件>
  process.env.SORFTIME_WORD_BANK = 'off';
  // 2026-12-06：中国卖家常识闸的判定台账，离线测试一律写到临时目录
  process.env.SORFTIME_SELLER_LEDGER = join(dir, 'seller-lens-ledger.jsonl');
  // 2026-12-11：汇率必须联网之后，离线测试统一钉一份固定快照（测试没有网络）。
  // 要测"没汇率 → 算不出"的路径，自己 clearFxSnapshot()。
  setFxSnapshot(TEST_FX);
  return dir;
}

// 兜底：只要 import 了本文件，就先做一次隔离。
// 以前有的测试只 import 了 fixture / fakeMcp、忘了调 offlineEnv()，假回包就写进了真实的
// demo_raw.jsonl 和 call-ledger.jsonl（2026-12-07 对账时发现 146 条测试用的假 product_detail 混在证据里）。
// 显式调 offlineEnv() 的测试照旧——会再建一个临时目录，自己的临时文件仍按返回值走。
export const autoOfflineDir = offlineEnv();

/** 夹具的原始响应：platforms/<前缀>/fixtures/<名字>.json（patent.* 在 compliance/fixtures） */
export const fixture = (name) => {
  const prefix = String(name).split('.')[0];
  const dir =
    prefix === 'patent'
      ? resolve(here, '..', 'compliance', 'fixtures')
      : resolve(here, '..', 'platforms', prefix, 'fixtures');
  return JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8'));
};

/**
 * 用假的 MCP 顶上网络。responder(tool, args) → 回包（对象或字符串）；
 * 没登记的工具直接抛错——测试里不许出现"意外调了别的工具"。
 * @returns {{tool:string, args:object}[]} 调用记录，供断言"调了哪些工具、几次"
 */
export function fakeMcp(responder) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const req = JSON.parse(init.body);
    if (req.method !== 'tools/call') throw new Error(`离线测试不允许 ${req.method}`);
    const {name, arguments: args} = req.params;
    calls.push({tool: name, args});
    const hit = await responder(name, args, calls.length);
    if (hit === undefined) throw new Error(`离线测试没有给工具 ${name} 准备回包`);
    const text = typeof hit === 'string' ? hit : JSON.stringify(hit);
    return new Response(
      `data: ${JSON.stringify({jsonrpc: '2.0', id: req.id, result: {content: [{type: 'text', text}]}})}\n\n`,
      {status: 200},
    );
  };
  return calls;
}
