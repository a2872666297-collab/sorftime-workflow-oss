// local.mjs — 本地模型通道（llama.cpp llama-server 上的 qwen4），与 mcp.mjs、cli.mjs 并列的第三个通道
//
// 分工见 AGENTS.md「云端/本地分工原则」：本地只做"量大但机械"的加工，算账、阈值校验、对账归程序
//（铁律「模型不算账」）。所以这个通道有三条硬约束：
//   1. 任务必须自带校验器；输出过不了校验的条目单独丢弃并列出来，不往下游传；
//   2. 每次调用记本地台账（out/audit/local-ledger.jsonl），token 按 llama-server 实报的
//      usage.prompt_tokens + completion_tokens 记，不估算；
//   3. 本机服务没起或没装模型，如实返回 available=false，由调用方决定怎么办，不假装用了本地模型。
// 调用方不要直接用本文件，走 local/tasks.mjs 的 runTask（那里有任务白名单）。

import {join, relative} from 'node:path';
import {repoRoot} from './mcp.mjs';
import {stats as budgetStats} from './budget.mjs';
import {createHash} from 'node:crypto';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, renameSync} from 'node:fs';
import {recordEvent} from '../../runtime/trace.mjs';
import {WORKBUDDY_DEFAULT_CLOUD_WAIT_MS, isWorkBuddyEnv} from './workbuddy-env.mjs';
import {askCloudApi, cloudAiConfig, cloudApiStats} from './cloud-ai.mjs';
import {runBoundedLoop} from '../../runtime/bounded-loop.mjs';

// 本地模型服务：llama.cpp 的 llama-server（OpenAI 兼容接口 /v1/models、/v1/chat/completions，默认 127.0.0.1:8081）
export const LOCAL_DEFAULT_ENDPOINT = 'http://127.0.0.1:8081';
export const LOCAL_DEFAULT_MODEL = 'qwen4';
export const LOCAL_ENDPOINT = (process.env.SORFTIME_LOCAL_URL ?? LOCAL_DEFAULT_ENDPOINT).replace(/\/+$/, '');
export const LOCAL_MODEL = process.env.SORFTIME_LOCAL_MODEL ?? LOCAL_DEFAULT_MODEL;
export const LOCAL_LEDGER = process.env.SORFTIME_LOCAL_LEDGER ?? join(repoRoot, 'out/audit/local-ledger.jsonl');
export const LOCAL_CACHE_DIR = process.env.SORFTIME_LOCAL_CACHE_DIR ?? join(repoRoot, 'out/local-cache');
// ── 云端补做（2026-12-09）──────────────────────────────────────────────────
// 客户在 harness 里跑这个项目，云端模型就是跑项目的那个 AI：不需要另外的 key。
// 本机没装本地模型时，程序不跳过这些任务，而是把"任务名 + 输入 + 提示词 + 答案格式"写进
// out/cloud-tasks/<日期>/*.req.json，停在那里等 harness 里的 AI 写回同名 .ans.json，
// 校验器过了才往下走（校验器和本地模型共用一套）。等不到就退回原来的"跳过"，不假装做过了。
export const cloudTaskDir = () => process.env.SORFTIME_CLOUD_TASK_DIR ?? join(repoRoot, 'out/cloud-tasks');
export const cloudFallbackOff = () => String(process.env.SORFTIME_CLOUD_FALLBACK ?? 'on').toLowerCase() === 'off';
/** 探测窗口（毫秒）：没有人服务时，最多只为一个任务等这么久，不是每个任务都干等 2 分钟 */
export const CLOUD_PROBE_MS = 30000;
/**
 * 这个任务该等多久（2026-12-09 二改：纯命令行不许干等）。
 *
 * 顺序：
 *   1. 显式设了 SORFTIME_CLOUD_WAIT_MS 就照它（0 = 立即跳过，120000 = 强等）；
 *   2. 有终端（人手在敲命令）：0，直接跳过，并提示怎么开；
 *   3. 没终端（AI harness / 后台任务）：第一个任务只等 CLOUD_PROBE_MS 探一下有没有人服务，
 *      有人答过一次之后，后面的任务才按 2 分钟等。
 * 纯函数，测试直接喂参数。
 */
export function cloudWaitPlan({
  env = process.env.SORFTIME_CLOUD_WAIT_MS,
  isTTY = Boolean(process.stdout.isTTY),
  answeredOnce = false,
  isWorkBuddy = isWorkBuddyEnv(process.env),
} = {}) {
  if (env !== undefined && env !== null && String(env).trim() !== '') {
    const n = Number(env);
    return {ms: Number.isFinite(n) ? Math.max(0, n) : 120000, why: 'env'};
  }
  // WorkBuddy（2026-12-24）：AI 只在工具调用返回后才拿到回合，Bash 非 TTY 会误判成 harness 只探 30 秒就整轮放弃，
  // 带 PTY 的终端又会被误判成纯命令行 0 秒跳过。这里按环境标记识别：默认给 15 分钟窗口让 AI 伴跑作答；
  // 无人伴跑想立即跳过可显式设 SORFTIME_CLOUD_WAIT_MS=0。
  if (isWorkBuddy) return {ms: WORKBUDDY_DEFAULT_CLOUD_WAIT_MS, why: 'workbuddy-harness'};
  if (isTTY) return {ms: 0, why: 'tty'};
  return answeredOnce ? {ms: 120000, why: 'after-first'} : {ms: CLOUD_PROBE_MS, why: 'probe'};
}
/** 这条兜底路能不能走：显式关掉、离线测试、演练模式都不走 */
export function cloudFallbackEnabled() {
  if (cloudFallbackOff()) return false;
  if (process.env.SORFTIME_LOCAL_DISABLED === '1' || process.env.SORFTIME_OFFLINE === '1') return false;
  return true;
}
export let cloudTally = {startedAt: null, requests: 0, answered: 0, rejected: 0, declined: 0, timeouts: 0};
export function cloudAccount(field) {
  const startedAt = budgetStats().startedAt;
  if (cloudTally.startedAt !== startedAt)
    cloudTally = {startedAt, requests: 0, answered: 0, rejected: 0, declined: 0, timeouts: 0};
  cloudTally[field] += 1;
}
export const reasonOf = (err, timeoutMs) =>
  err?.name === 'AbortError' ? `${timeoutMs}ms 内没有响应` : String(err?.message ?? err).slice(0, 200);
export const errorBodyOf = (err) => {
  const body = String(err?.responseBody ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
  return body || null;
};
export async function requestJson(fetchImpl, url, init, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {...init, signal: ctrl.signal});
    if (!res.ok) {
      // 错误正文常常就是根因（例如本地模型服务的显存不足/解析失败）；以前只留 HTTP 状态码会丢证据。
      let body = '';
      try {
        body = await res.text();
      } catch {
        /* 读不了响应体就只保留状态码 */
      }
      const clipped = String(body).replace(/\s+/g, ' ').trim().slice(0, 500);
      const err = new Error(`HTTP ${res.status}${clipped ? `: ${clipped}` : ''}`);
      err.httpStatus = res.status;
      err.responseBody = clipped;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}
export async function probeLocal(fetchImpl, timeoutMs) {
  const base = {endpoint: LOCAL_ENDPOINT, model: LOCAL_MODEL};
  try {
    // llama-server 的 OpenAI 兼容模型列表：{object:'list', data:[{id:'qwen4', ...}]}
    const body = await requestJson(fetchImpl, `${LOCAL_ENDPOINT}/v1/models`, {method: 'GET'}, timeoutMs);
    const models = Array.isArray(body?.data) ? body.data.map((m) => String(m?.id ?? '')) : [];
    return {...base, available: true, modelInstalled: models.includes(LOCAL_MODEL), models};
  } catch (err) {
    return {...base, available: false, modelInstalled: false, models: [], reason: reasonOf(err, timeoutMs)};
  }
}
export let statusCache = null;
/** 本机本地模型能不能用：服务在不在、模型装没装。结果缓存，refetch=true 强制重查 */
export async function localAvailable({timeoutMs = 2000, refetch = false} = {}) {
  if (!statusCache || refetch) statusCache = await probeLocal(fetch, timeoutMs);
  return statusCache;
}
// 贪心解码偶尔会陷入重复循环。旧 Ollama 网关（0.34.1+ 重复守卫）会把这种循环变成 HTTP 500
// 「prediction aborted, token repeat limit reached」并丢弃全部输出；同一输入下 temperature 0 会稳定复现，
// 改用很小的非零温度重发一次就能跳出循环。llama-server 目前不返回这条错误，保留它是为了兼容代理/旧网关。
export const REPEAT_ABORT_RE = /token repeat limit/i;
export const REPEAT_RECOVERY_TEMPERATURE = 0.2;
export const isRepeatAbort = (err) =>
  Number(err?.httpStatus) === 500 && REPEAT_ABORT_RE.test(String(err?.responseBody ?? err?.message ?? ''));
export async function chat(fetchImpl, task, messages, timeoutMs) {
  // 机械加工不需要思考模式；qwen4 由 llama-server 以 --reasoning off 启动。
  // 要求 JSON 输出（response_format json_object），解析与校验仍由程序做。
  // 注意：上下文窗口是服务端 --ctx-size 决定的（要能覆盖最长任务，如 hts-pick 的 numCtx 24576）；
  // OpenAI 兼容请求里没有 Ollama 那种 per-request num_ctx 字段，task.numCtx 不随请求发送。
  const ask = (temperature) => {
    const body = {
      model: LOCAL_MODEL,
      messages,
      stream: false,
      temperature,
      seed: 1,
      response_format: {type: 'json_object'},
    };
    return requestJson(
      fetchImpl,
      `${LOCAL_ENDPOINT}/v1/chat/completions`,
      {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)},
      timeoutMs,
    );
  };
  const pack = (data, repeatRecovered) => {
    const choice = data?.choices?.[0];
    const usage = data?.usage ?? {};
    return {
      text: String(choice?.message?.content ?? ''),
      promptTokens: Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : null,
      evalTokens: Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : null,
      doneReason: choice?.finish_reason ?? null,
      ...(repeatRecovered ? {repeatRecovered: true} : {}),
    };
  };
  try {
    return pack(await ask(0), false);
  } catch (err) {
    let failure = err;
    if (isRepeatAbort(failure)) {
      try {
        return pack(await ask(REPEAT_RECOVERY_TEMPERATURE), true);
      } catch (again) {
        failure = again;
      }
    }
    return {
      transportError: `本地模型调用失败：${reasonOf(failure, timeoutMs)}`,
      httpStatus: Number.isInteger(failure?.httpStatus) ? failure.httpStatus : null,
      responseBody: errorBodyOf(failure),
    };
  }
}
export const cacheKey = (task, input) =>
  createHash('sha256')
    .update(`${LOCAL_MODEL}|${task.name}@${task.version ?? 0}|${JSON.stringify(input)}`)
    .digest('hex')
    .slice(0, 32);
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function writeJson(file, data) {
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, JSON.stringify(data) + '\n');
}
export let tally = {
  startedAt: null,
  calls: 0,
  ok: 0,
  cached: 0,
  failed: 0,
  unavailable: 0,
  promptTokens: 0,
  evalTokens: 0,
  byTask: {},
};
export function account(res) {
  if (tally.startedAt !== budgetStats().startedAt) {
    tally = {
      startedAt: budgetStats().startedAt,
      calls: 0,
      ok: 0,
      cached: 0,
      failed: 0,
      unavailable: 0,
      promptTokens: 0,
      evalTokens: 0,
      byTask: {},
    };
  }
  const add = (t) => {
    t.calls += 1;
    if (res.ok) t.ok += 1;
    if (res.cached) t.cached += 1;
    if (!res.ok) t.failed += 1;
    if (res.available === false) t.unavailable += 1;
    t.promptTokens += res.promptTokens ?? 0;
    t.evalTokens += res.evalTokens ?? 0;
  };
  add(tally);
  add(
    (tally.byTask[res.task] ??= {
      calls: 0,
      ok: 0,
      cached: 0,
      failed: 0,
      unavailable: 0,
      promptTokens: 0,
      evalTokens: 0,
    }),
  );
}
/** 记账并写台账。台账只记用量与结果状态，不存 value（结果在缓存文件里） */
export function finish(ledger, label, res) {
  // 云端补做的不进本地 token 台账口径：本地一次都没跑，混进去会让"本地实测 token"看起来有数
  if (res.transport !== 'cloud-bridge' && res.transport !== 'cloud-api') account(res);
  const rest = {...res};
  delete rest.value;
  const b = budgetStats();
  recordEvent('model_called', {
    task: res.task,
    taskVersion: res.taskVersion ?? null,
    model: res.model,
    transport: res.transport ?? 'local',
    ok: res.ok,
    cached: Boolean(res.cached),
    attempts: res.attempts ?? 0,
    promptTokens: res.promptTokens ?? 0,
    evalTokens: res.evalTokens ?? 0,
    ms: res.ms ?? 0,
    available: res.available ?? null,
    stopReason: res.stopReason ?? null,
  });
  try {
    mkdirSync(join(ledger, '..'), {recursive: true});
    appendFileSync(
      ledger,
      JSON.stringify({
        at: new Date().toISOString(),
        runId: b.runId,
        traceId: b.traceId,
        label,
        transport: res.transport ?? 'local',
        ...rest,
      }) + '\n',
    );
  } catch (err) {
    console.error('[local] 本地台账写入失败', res.task, String(err?.message ?? err));
  }
  return res;
}

export let cloudDown = null;
// {runId, reason}：本轮等超时过一次，后面的任务不再干等
export let cloudAnsweredRunId = null;
// 纯命令行没接入 AI 的提示，一轮只说一次

export const cloudAnsweredThisRun = () => cloudAnsweredRunId === budgetStats().runId;
/** 本次运行由云端补做了多少任务（token 没法实报，只报条数） */
export function cloudStats() {
  return {...cloudTally, down: cloudDown?.reason ?? null};
}
export const cloudDownReason = () => (cloudDown && cloudDown.runId === budgetStats().runId ? cloudDown.reason : null);
/**
 * 云端补做：把任务写成"待作答"文件，等 harness 里的 AI 写回答案，再用同一个校验器过一遍（2026-12-09）。
 *
 * 为什么这么接：客户是在某个 AI harness 里跑这个项目，云端模型就是跑项目的那个 AI，没有单独的 key。
 * 程序不能直接调它，就用文件当信箱：程序写 req、停在这里等；AI 读 req 写 ans；程序校验通过后继续。
 * 这样数据调用不重跑、积分不重复扣，机械判断照样有人做。
 *
 * 返回任务结果；等不到或放弃时返回 {__fail}，调用方退回原来的"没这一层"，不假装做过了。
 */
export async function askCloud(task, input, {why, ledger, label, base, cacheDir}) {
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const dir = join(cloudTaskDir(), day);
  const key = createHash('sha256')
    .update(`cloud|${task.name}@${task.version ?? 0}|${JSON.stringify(input)}`)
    .digest('hex')
    .slice(0, 32);
  const stem = `${task.name}.${key}`;
  const reqFile = join(dir, `${stem}.req.json`);
  const ansFile = join(dir, `${stem}.ans.json`);
  const cacheFile = join(cacheDir, `${task.name}.cloud-${key}.json`);

  // 上一轮已经补做过：直接读缓存，不再等
  if (existsSync(cacheFile)) {
    try {
      const hit = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (hit?.ok) return finish(ledger, label, {...hit, cached: true, transport: 'cloud-bridge'});
    } catch {
      // 坏缓存当没有
    }
  }

  // 纯命令行（有终端、没人作答）：不等，直接跳过，工作流接着往下跑
  const plan = cloudWaitPlan({answeredOnce: cloudAnsweredThisRun()});
  if (plan.ms <= 0) {
    return {
      __fail: {
        available: false,
        reason: `本机本地模型不可用（llama-server / ${LOCAL_MODEL}），当前是纯命令行（没有人作答），这个任务跳过，工作流照常往下跑：要补齐就起本机 llama-server（SORFTIME_LOCAL_URL 可改地址）；要手动作答就设 SORFTIME_CLOUD_WAIT_MS=120000`,
      },
    };
  }
  const waitMs = plan.ms;

  const accept = (body) => {
    const value = body?.value ?? body?.output;
    const verdict = task.validate(value, input) ?? {ok: false, errors: ['校验器没有返回结果']};
    if (!verdict.ok) return {bad: (verdict.errors ?? ['校验没通过']).slice(0, 5).join('；')};
    return {ok: true, value: 'value' in verdict ? verdict.value : value, dropped: verdict.dropped ?? []};
  };

  const rejectionNote = (reason) => {
    let body;
    try {
      body = JSON.parse(readFileSync(reqFile, 'utf8'));
    } catch {
      body = {task: task.name, input};
    }
    writeJson(reqFile, {...body, lastRejection: {at: new Date().toISOString(), reason}});
  };

  mkdirSync(dir, {recursive: true});
  if (!existsSync(reqFile)) {
    try {
      writeJson(reqFile, {
        task: task.name,
        taskVersion: task.version ?? null,
        createdAt: new Date().toISOString(),
        runId: budgetStats().runId,
        why,
        input,
        messages: task.build(input),
        answerFile: `${stem}.ans.json`,
        answerFormat: '{"value": <按 messages 要求的 JSON>}；答不了写 {"decline": true, "reason": "..."}',
      });
    } catch (err) {
      return {
        __fail: {available: false, reason: `云端补做：任务文件写不进去（${String(err?.message ?? err).slice(0, 80)}）`},
      };
    }
  }
  cloudAccount('requests');
  console.error(
    `[cloud-bridge] 本地模型不可用，等云端作答：${relative(repoRoot, reqFile)}（${task.name}，${base.items ?? '?'} 条）`,
  );

  const t0 = Date.now();
  let rejections = 0;
  while (Date.now() - t0 <= waitMs) {
    if (existsSync(ansFile)) {
      let body = null;
      let bad = null;
      try {
        body = JSON.parse(readFileSync(ansFile, 'utf8'));
      } catch (err) {
        bad = `答案不是合法 JSON：${String(err?.message ?? err).slice(0, 80)}`;
      }
      if (body?.decline) {
        cloudAccount('declined');
        return {
          __fail: {available: false, reason: `云端模型放弃作答：${String(body.reason ?? '没说原因').slice(0, 120)}`},
        };
      }
      const got = bad ? {bad} : accept(body);
      if (got.ok) {
        const out = {
          ...base,
          ok: true,
          value: got.value,
          dropped: got.dropped,
          errors: [],
          cached: false,
          attempts: 0,
          promptTokens: 0,
          evalTokens: 0,
          ms: Date.now() - t0,
          available: true,
          transport: 'cloud-bridge',
        };
        try {
          writeJson(cacheFile, out);
        } catch {
          // 缓存写不进去不影响这一轮
        }
        try {
          renameSync(ansFile, join(dir, `${stem}.done.json`));
        } catch {
          // 收不走也不影响
        }
        cloudAnsweredRunId = budgetStats().runId;
        cloudAccount('answered');
        return finish(ledger, label, out);
      }
      rejections += 1;
      cloudAccount('rejected');
      try {
        renameSync(ansFile, join(dir, `${stem}.rej-${rejections}.json`));
      } catch {
        // 重命名失败就让它下次再读
      }
      rejectionNote(got.bad);
      if (rejections >= 3)
        return {__fail: {available: true, reason: `云端作答连续 ${rejections} 次没过校验：${got.bad}`}};
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  cloudDown = {runId: budgetStats().runId, reason: `等云端作答超时（${Math.round(waitMs / 1000)} 秒）`};
  cloudAccount('timeouts');
  try {
    renameSync(reqFile, join(dir, `${stem}.expired.json`));
  } catch {
    // 重命名失败也无妨
  }
  return {
    __fail: {
      available: false,
      reason: `等云端作答超时（${Math.round(waitMs / 1000)} 秒）：${task.name}，后面的任务这轮不再等`,
    },
  };
}

// 本轮已经有人答过一次：探测过了，后面的任务按正常时长等
export let cliHinted = false;
/** 本次运行（自最近一次 startRun 起）本地模型的实测用量，给结论最后一行的 token 报告用 */
export function localStats() {
  return {...tally, tokens: tally.promptTokens + tally.evalTokens, cloud: cloudStats(), cloudApi: cloudApiStats()};
}
/**
 * 跑一个本地任务。
 * task  = {name, version, count?(input), build(input) → messages, validate(output, input) → {ok, value?, errors?, dropped?}}
 *         （任务的 numCtx 不随请求发送；上下文窗口由服务端 llama-server 的 --ctx-size 决定）
 * 返回   = {ok, value, errors, dropped, cached, attempts, promptTokens, evalTokens, ms, model, task, items, available?}
 * 校验不过会带着错误清单重试，最多 retries 次；重试完仍不过就 ok=false，value 为 null。
 */
export async function askLocal(task, input, opts = {}) {
  if (!task?.name || typeof task.build !== 'function' || typeof task.validate !== 'function') {
    throw new Error('askLocal: 任务必须带 name / build / validate');
  }
  const {
    retries = 2,
    timeoutMs = 180000,
    useCache = true,
    fetchImpl = fetch,
    ledger = LOCAL_LEDGER,
    cacheDir = LOCAL_CACHE_DIR,
    label = budgetStats().label,
    maxTokens = budgetStats().maxLocalTokens ?? null,
    maxRepeatedErrors = null,
  } = opts;
  const base = {
    task: task.name,
    taskVersion: task.version ?? null,
    model: LOCAL_MODEL,
    items: typeof task.count === 'function' ? task.count(input) : null,
  };
  const fail = (extra) =>
    finish(ledger, label, {
      ...base,
      ok: false,
      value: null,
      errors: [],
      cached: false,
      attempts: 0,
      promptTokens: 0,
      evalTokens: 0,
      ms: 0,
      ...extra,
    });

  if (budgetStats().dryRun) return fail({dryRun: true, errors: ['演练模式：没有调用本地模型']});

  // 本轮本地 token 预算护栏（配置了 maxLocalTokens / maxTokens 时生效，防止本地推理失控）
  const usedSoFar = tally.startedAt === budgetStats().startedAt ? tally.promptTokens + tally.evalTokens : 0;
  if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 && usedSoFar >= Number(maxTokens)) {
    return fail({
      available: true,
      stopReason: 'max_tokens',
      errors: [`本地模型 token 已达本轮上限 ${maxTokens}（已用 ${usedSoFar}），已停止推理`],
    });
  }

  // 离线闸（2026-11-27）：测试把 SORFTIME_LOCAL_DISABLED 设上，这里直接判不可用，
  // **不去探 localhost**。起因：dive 也开始用本地模型后，本机若恰好开着本地模型服务，
  // 离线测试就会真推理、真写台账，违反"测试一律离线"这条铁律。
  // 只有调用方自己注入 fetchImpl（= 测试自带假本地模型服务）才放行。
  if (process.env.SORFTIME_LOCAL_DISABLED === '1' && opts.fetchImpl === undefined) {
    return fail({available: false, reason: '离线模式（SORFTIME_LOCAL_DISABLED=1）：没有调用本地模型'});
  }

  // 第二遍沿用第一遍的结果：同样的模型、任务版本、输入，直接读缓存，不再推理
  const cacheFile = join(cacheDir, `${task.name}.${cacheKey(task, input)}.json`);
  if (useCache && existsSync(cacheFile)) {
    const hit = readJson(cacheFile);
    if (hit?.ok) return finish(ledger, label, {...hit, cached: true});
  }

  const status = await probeLocal(fetchImpl, 2000);
  if (!status.available || !status.modelInstalled) {
    let why = status.available
      ? `本地模型服务（llama-server）里没有 ${LOCAL_MODEL}`
      : `本机本地模型不可用：${status.reason}`;
    // ① 配了云端 AI：直接调（纯命令行也不用等人，2026-12-09）
    const ai = cloudAiConfig();
    if (ai.configured && cloudFallbackEnabled()) {
      const api = await askCloudApi(task, input, {fetchImpl});
      if (api.ok) return finish(ledger, label, {...base, ...api, available: true});
      why += `；云端 AI 没成：${api.reason ?? api.errors?.[0] ?? '未知'}`;
    }
    // ② 纯命令行又没配 AI：明说要求接入，别让人以为"跑完了就是全的"
    if (!ai.configured && process.stdout.isTTY && !isWorkBuddyEnv() && !cliHinted) {
      cliHinted = true;
      console.error(
        '[cloud] 纯命令行本地模型不可用：起本机 llama-server（默认 http://127.0.0.1:8081，模型 qwen4），或配云端 AI（SORFTIME_AI_BASE_URL / SORFTIME_AI_KEY / SORFTIME_AI_MODEL，或 ~/.sorftime/ai.json），否则这些任务会跳过。',
      );
    }
    // ③ harness 里还有文件桥：不等人就没必要走，等超时过一次也不再等
    if (cloudFallbackEnabled() && !cloudDownReason()) {
      const bridged = await askCloud(task, input, {why, ledger, label, base, cacheDir, fail});
      if (!bridged?.__fail) return bridged;
      return fail(bridged.__fail);
    }
    return fail({available: false, reason: why});
  }

  const messages = task.build(input).slice();
  let promptTokens = 0;
  let evalTokens = 0;
  const t0 = Date.now();
  const maxAttempts = retries + 1;
  const remainingTokens =
    Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
      ? Math.max(1, Number(maxTokens) - usedSoFar)
      : undefined;
  /** @type {any} */
  let lastEvaluation = null;
  // 生产主流程的迭代重试就走有界循环引擎：轮次 / 总时长 / token / 动作白名单 / 外部校验一样不少。
  const loop = await runBoundedLoop({
    task: {id: 'askLocal', name: task.name, version: task.version ?? null},
    budget: {
      maxIterations: maxAttempts,
      maxDurationMs: timeoutMs * maxAttempts + 1000,
      maxTokens: remainingTokens,
      maxCost: null,
      maxRepeatedFailures:
        Number.isInteger(maxRepeatedErrors) && maxRepeatedErrors > 0 ? maxRepeatedErrors : maxAttempts + 1,
    },
    actionAllowlist: ['local_chat'],
    initialState: {messages},
    propose: async () => ({action: {name: 'local_chat'}}),
    execute: async (_action, {state, attempt}) => {
      const res = await chat(fetchImpl, task, state.messages, timeoutMs);
      const prompt = Number(res.promptTokens) || 0;
      const evalToken = Number(res.evalTokens) || 0;
      promptTokens += prompt;
      evalTokens += evalToken;
      if (res.transportError)
        return {
          ok: false,
          error: res.transportError,
          tokens: prompt + evalToken,
          httpStatus: res.httpStatus ?? null,
          responseBody: res.responseBody ?? null,
          attempt,
        };
      return {ok: true, text: res.text, doneReason: res.doneReason, tokens: prompt + evalToken};
    },
    evaluator: async ({observation, attempt}) => {
      let evaluation;
      if (observation?.error) {
        evaluation = {passed: false, reasons: [observation.error], failureSig: observation.error};
      } else {
        let output = null;
        try {
          output = JSON.parse(observation.text);
        } catch {
          const err = observation.doneReason === 'length' ? '输出被截断，不是完整的 JSON' : '输出不是合法 JSON';
          evaluation = {passed: false, reasons: [err], failureSig: err};
        }
        if (output !== null) {
          const verdict = task.validate(output, input) ?? {ok: false, errors: ['校验器没有返回结果']};
          if (verdict.ok) {
            evaluation = {
              passed: true,
              reasons: [],
              value: 'value' in verdict ? verdict.value : output,
              dropped: verdict.dropped ?? [],
            };
          } else {
            const errors = verdict.errors ?? ['输出没有通过校验'];
            evaluation = {passed: false, reasons: errors, failureSig: errors.join('|')};
          }
        }
      }
      lastEvaluation = evaluation;
      if (!evaluation.passed) {
        const failSig = String(evaluation.failureSig ?? evaluation.reasons?.[0] ?? 'unknown_failure').slice(0, 300);
        recordEvent('model_retry', {
          task: task.name,
          taskVersion: task.version ?? null,
          attempt: attempt ?? observation?.attempt ?? null,
          maxAttempts,
          httpStatus: observation?.httpStatus ?? null,
          responseBody: observation?.responseBody ?? null,
          error: observation?.error ?? null,
          reason: failSig,
        });
      }
      return evaluation;
    },
    reduceState: (prev, step) => {
      if (step.evaluation?.passed) return prev;
      const errors = step.evaluation?.reasons ?? ['没有拿到本地模型的输出'];
      const feedback = `上一次的输出没有通过校验：\n${errors.map((e) => `- ${e}`).join('\n')}\n请只输出修正后的 JSON，不要解释。`;
      return {...prev, messages: [...prev.messages, {role: 'user', content: feedback}]};
    },
  });
  if (loop.passed) {
    const out = {
      ...base,
      ok: true,
      value: lastEvaluation?.value ?? null,
      errors: [],
      dropped: lastEvaluation?.dropped ?? [],
      cached: false,
      attempts: loop.attempts,
      promptTokens,
      evalTokens,
      ms: Date.now() - t0,
      available: true,
    };
    if (useCache) writeJson(cacheFile, out);
    return finish(ledger, label, out);
  }
  const stopReason = loop.stopReason === 'max_iterations' ? 'max_retries' : loop.stopReason;
  return finish(ledger, label, {
    ...base,
    ok: false,
    value: null,
    errors: lastEvaluation?.reasons ?? ['没有拿到本地模型的输出'],
    stopReason,
    cached: false,
    attempts: loop.attempts,
    promptTokens,
    evalTokens,
    ms: Date.now() - t0,
    available: true,
  });
}
