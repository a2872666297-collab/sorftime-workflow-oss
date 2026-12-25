// cloud-ai.mjs — 纯命令行接云端 AI（OpenAI 兼容的 /chat/completions）（2026-12-09）
//
// 为什么要这条：客户在纯命令行跑、又没装本地模型时，机械任务得有人做。
// 前两条是"本地模型"和"harness 里的 AI"；这一条是客户自己的 AI 接口：
// 给地址、key、模型名，程序直接调，不需要人守着，也不需要 harness。
//
// 配置优先级：环境变量 > ~/.sorftime/ai.json
//   SORFTIME_AI_BASE_URL   例：https://api.deepseek.com/v1
//   SORFTIME_AI_KEY        你的 key（只读来发请求，绝不打印、不写日志、不进报告）
//   SORFTIME_AI_MODEL      例：deepseek-chat
//   SORFTIME_AI_MODE=off   关掉这条通道
// 文件格式：{"base_url": "...", "api_key": "...", "model": "..."}
//
// 校验器、任务提示词和本地模型共用一套（selection-engine/local/tasks.mjs）：
// 云端模型只能在输入给过的东西里选，编出来的条目会被丢掉。
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {stats as budgetStats} from './budget.mjs';

const configPath = () =>
  process.env.SORFTIME_AI_CONFIG ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.sorftime', 'ai.json');

/** 读配置（不打印 key）。环境变量优先，其次 ~/.sorftime/ai.json */
export function cloudAiConfig({env = process.env, file = configPath()} = {}) {
  let body = {};
  if (file && existsSync(file)) {
    try {
      body = JSON.parse(readFileSync(file, 'utf8')) ?? {};
    } catch {
      body = {};
    }
  }
  const pick = (a, b) => String(a ?? b ?? '').trim();
  const off = String(env.SORFTIME_AI_MODE ?? '').toLowerCase() === 'off';
  const baseUrl = pick(env.SORFTIME_AI_BASE_URL, body.base_url).replace(/\/+$/, '');
  const apiKey = pick(env.SORFTIME_AI_KEY, body.api_key);
  const model = pick(env.SORFTIME_AI_MODEL, body.model);
  return {
    baseUrl,
    apiKey,
    model,
    off,
    configured: !off && Boolean(baseUrl && apiKey && model),
    source: env.SORFTIME_AI_KEY ? 'env' : body.api_key ? 'file' : null,
  };
}

let tally = {startedAt: null, calls: 0, ok: 0, failed: 0, promptTokens: 0, evalTokens: 0};

function bump(field, n = 1) {
  const startedAt = budgetStats().startedAt;
  if (tally.startedAt !== startedAt) tally = {startedAt, calls: 0, ok: 0, failed: 0, promptTokens: 0, evalTokens: 0};
  tally[field] += n;
}

/** 本次运行云端 AI 的用量（token 是接口回包里 usage 的实报数；没回就是 0，不估） */
export function cloudApiStats() {
  return {...tally, tokens: tally.promptTokens + tally.evalTokens};
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 模型输出可能是纯 JSON，也可能裹一层 ```json：两种都认 */
export function parseModelJson(text) {
  const raw = String(text ?? '').trim();
  const stripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    return null;
  }
}

async function callOnce(cfg, messages, {fetchImpl, timeoutMs}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}`},
      body: JSON.stringify({model: cfg.model, messages, temperature: 0, stream: false}),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? '（key 或权限不对）'
          : res.status === 429
            ? '（被限流或余额不足）'
            : res.status >= 500
              ? '（服务端错误，可重试）'
              : '';
      return {httpError: `HTTP ${res.status}${hint}`, status: res.status};
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return {transportError: '接口返回不是 JSON'};
    }
    return {
      content: body?.choices?.[0]?.message?.content ?? '',
      promptTokens: Number.isFinite(body?.usage?.prompt_tokens) ? body.usage.prompt_tokens : null,
      evalTokens: Number.isFinite(body?.usage?.completion_tokens) ? body.usage.completion_tokens : null,
    };
  } catch (err) {
    const why = err?.name === 'AbortError' ? `${timeoutMs}ms 内没有响应` : String(err?.message ?? err).slice(0, 200);
    return {transportError: why};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调一次云端 AI 做完一个任务。返回形状和 askLocal 一致（ok / value / errors / dropped / tokens / transport）。
 * 失败不留半截结果：errors 里写原因（key 不会出现在里面）。
 */
export async function askCloudApi(
  task,
  input,
  {fetchImpl = fetch, timeoutMs = 120000, retries = 2, config = null} = {},
) {
  const cfg = config ?? cloudAiConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      available: false,
      transport: 'cloud-api',
      errors: [cfg.off ? '云端 AI 已关（SORFTIME_AI_MODE=off）' : '没有配置云端 AI：缺 base_url / api_key / model'],
      value: null,
      attempts: 0,
      promptTokens: 0,
      evalTokens: 0,
    };
  }
  const messages = task.build(input).slice();
  const t0 = Date.now();
  let attempts = 0;
  let promptTokens = 0;
  let evalTokens = 0;
  let errors;
  for (;;) {
    attempts += 1;
    bump('calls');
    const res = await callOnce(cfg, messages, {fetchImpl, timeoutMs});
    if (Number.isFinite(res.promptTokens) && res.promptTokens) {
      promptTokens += res.promptTokens;
      bump('promptTokens', res.promptTokens);
    }
    if (Number.isFinite(res.evalTokens) && res.evalTokens) {
      evalTokens += res.evalTokens;
      bump('evalTokens', res.evalTokens);
    }
    if (res.transportError) {
      errors = [res.transportError];
      if (attempts <= retries) {
        await sleep(1000 * attempts);
        continue;
      }
      break;
    }
    if (res.httpError) {
      errors = [res.httpError];
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempts <= retries) {
        await sleep(1500 * attempts);
        continue;
      }
      break;
    }
    const output = parseModelJson(res.content);
    if (output === null) {
      errors = ['输出不是合法 JSON'];
    } else {
      const verdict = task.validate(output, input) ?? {ok: false, errors: ['校验器没有返回结果']};
      if (verdict.ok) {
        bump('ok');
        return {
          ok: true,
          value: 'value' in verdict ? verdict.value : output,
          errors: [],
          dropped: verdict.dropped ?? [],
          attempts,
          promptTokens,
          evalTokens,
          ms: Date.now() - t0,
          available: true,
          transport: 'cloud-api',
          model: cfg.model,
        };
      }
      errors = verdict.errors ?? ['输出没有通过校验'];
    }
    if (attempts > retries) break;
    messages.push({
      role: 'user',
      content: `上一次的输出没有通过校验：\n${errors.map((e) => `- ${e}`).join('\n')}\n请只输出修正后的 JSON，不要解释。`,
    });
  }
  bump('failed');
  return {
    ok: false,
    available: true,
    transport: 'cloud-api',
    value: null,
    errors,
    reason: errors[0] ?? '云端 AI 没有给出结果',
    attempts,
    promptTokens,
    evalTokens,
    ms: Date.now() - t0,
    model: cfg.model,
  };
}
