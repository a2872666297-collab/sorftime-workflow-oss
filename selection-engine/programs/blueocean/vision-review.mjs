// vision-review.mjs — 外观专利的视觉复核接入层（2026-12-12；2026-12-24 起支持本地 qwen4）
//
// 为什么单独一层：blueocean 是离线 Node 程序，不能替用户决定用哪个视觉模型。
// 用户可自己选（--vision-review=auto|local|api|harness|off）：
//   · local / qwen4 ：本机 llama-server 上的 qwen4（OpenAI 兼容接口，默认 http://127.0.0.1:8081），当场看图；
//   · api / VISION_* ：用户自己的 OpenAI 兼容视觉接口（VISION_API_URL/VISION_API_KEY/VISION_MODEL），当场看图；
//   · harness / bridge：harness 里的 AI 原生看图，通过 out/vision-bridge 的看图包/结果文件走（不用 key）；
//   · auto（默认）：本地 qwen4 可用先用它 → VISION_* 已配 → harness 桥接；
//   · off：关闭，外观专利保持待核。
// 没有可用视觉模型时：脚本明确报 no_vision_model / 写缺口，看图缺口写进等级继续，
// 绝不用标题/相似度/文本模型冒充视觉判断。
//
// 本文件负责配置识别、provider 选择、提示词、解析、合并；网络请求由 CLI/调用方传入 fetch。

import {readFileSync} from 'node:fs';
import {LOCAL_DEFAULT_ENDPOINT, LOCAL_DEFAULT_MODEL} from '../../platforms/core/local.mjs';

const VERDICTS = new Set(['A', 'B', 'C', 'unknown']);

/** 从环境变量识别用户配置的视觉模型；没有就返回 null */
export function visionConfigFromEnv(env = process.env) {
  const url = String(env.VISION_API_URL ?? '').trim();
  const model = String(env.VISION_MODEL ?? '').trim();
  if (!url || !model) return null;
  const maxTokens = Number(env.VISION_MAX_TOKENS ?? 2000);
  return {
    kind: 'api',
    url,
    model,
    key: String(env.VISION_API_KEY ?? '').trim() || null,
    timeoutMs: Number(env.VISION_TIMEOUT_MS ?? 60000),
    reasoningEffort: String(env.VISION_REASONING_EFFORT ?? '').trim() || null,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 2000,
  };
}

/** 本地 qwen4 视觉配置（llama-server 的 OpenAI 兼容接口；图片会先下载成 data URL 再送） */
export function localVisionConfig(env = process.env) {
  const endpoint = (String(env.SORFTIME_LOCAL_URL ?? '').trim() || LOCAL_DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const model = String(env.SORFTIME_LOCAL_MODEL ?? '').trim() || LOCAL_DEFAULT_MODEL;
  const maxTokens = Number(env.SORFTIME_VISION_LOCAL_MAX_TOKENS ?? 500);
  const timeoutMs = Number(env.SORFTIME_VISION_LOCAL_TIMEOUT_MS ?? 180000);
  return {
    kind: 'local',
    url: `${endpoint}/v1/chat/completions`,
    model,
    key: null,
    // 2026-12-24 实测盲测参数：13 件 A/B/C JSON 都能解析（max_tokens 500 够用）
    temperature: 0.7,
    topP: 0.8,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 180000,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 500,
    imageCache: new Map(),
  };
}

/** 探测本地视觉模型服务（GET /v1/models），离线环境直接判不可用、不碰端口 */
export async function probeLocalVision({env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 2000} = {}) {
  const endpoint = (String(env.SORFTIME_LOCAL_URL ?? '').trim() || LOCAL_DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const model = String(env.SORFTIME_LOCAL_MODEL ?? '').trim() || LOCAL_DEFAULT_MODEL;
  const base = {endpoint, model};
  if (env.SORFTIME_LOCAL_DISABLED === '1' || env.SORFTIME_OFFLINE === '1') {
    const why = env.SORFTIME_LOCAL_DISABLED === '1' ? 'SORFTIME_LOCAL_DISABLED=1' : 'SORFTIME_OFFLINE=1';
    return {
      ...base,
      available: false,
      modelInstalled: false,
      models: [],
      reason: `离线模式（${why}）`,
    };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${endpoint}/v1/models`, {method: 'GET', signal: ctrl.signal});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const models = Array.isArray(body?.data) ? body.data.map((m) => String(m?.id ?? '')) : [];
    return {...base, available: true, modelInstalled: models.includes(model), models};
  } catch (err) {
    const why = err?.name === 'AbortError' ? `${timeoutMs}ms 内没有响应` : String(err?.message ?? err).slice(0, 200);
    return {...base, available: false, modelInstalled: false, models: [], reason: why};
  } finally {
    clearTimeout(timer);
  }
}

/** 统一 --vision-review 取值：auto|local(qwen4)|api|harness|bridge|off；非法返回 null */
export function normalizeVisionMode(mode) {
  const raw = String(mode ?? 'auto')
    .trim()
    .toLowerCase();
  if (['auto', 'local', 'api', 'bridge', 'off'].includes(raw)) return raw;
  if (raw === 'qwen4') return 'local';
  if (raw === 'harness') return 'bridge';
  return null;
}

/**
 * 选视觉复核通道。三种用户可选：local（本地 qwen4）/ api（VISION_*）/ bridge（harness 的 AI 看图）。
 * auto：本地 qwen4 可用 → VISION_* → harness 桥接。显式选了 local/api 但不可用就返回空配置（不偷偷换通道）。
 * allowBridge=false 给独立 CLI（audit/vision-review.mjs）用：没有本机服务时不再回退桥接。
 */
export async function resolveVisionProvider({
  mode = 'auto',
  env = process.env,
  fetchImpl = globalThis.fetch,
  allowBridge = true,
} = {}) {
  const canonical = normalizeVisionMode(mode);
  if (!canonical) {
    throw new Error(`不认识的 --vision-review 值：${String(mode)}（可选 auto|local|api|harness|off）`);
  }
  const make = (provider, config, extra = {}) => ({
    mode: canonical,
    provider,
    config,
    bridge: provider === 'bridge',
    reason: null,
    message: '',
    ...extra,
  });
  if (canonical === 'off')
    return make(null, null, {reason: 'vision_off', message: '已关闭视觉复核（--vision-review=off）'});
  if (canonical === 'bridge') {
    if (!allowBridge) {
      return make(null, null, {
        reason: 'bridge_not_supported',
        message: 'harness 的 AI 看图只在蓝海主流程（--vision-review=harness）里用；本命令请配本地 qwen4 或 VISION_*',
      });
    }
    return make('bridge', null, {message: 'harness 的 AI 看图（桥接：读写 out/vision-bridge/<ASIN>.result.json）'});
  }
  const tryLocal = async () => {
    const st = await probeLocalVision({env, fetchImpl});
    if (st.available && st.modelInstalled) {
      return {ok: true, cfg: localVisionConfig(env), message: `本地视觉模型 ${st.model}（${st.endpoint}）可用`};
    }
    const why = st.available ? `本地模型服务里没有 ${st.model}` : `本地模型服务不可用（${st.reason}）`;
    return {ok: false, message: why};
  };
  const apiCfg = visionConfigFromEnv(env);
  if (canonical === 'local') {
    const r = await tryLocal();
    return r.ok
      ? make('local', r.cfg, {message: r.message})
      : make(null, null, {reason: 'local_unavailable', message: `本地 qwen4 不可用：${r.message}`});
  }
  if (canonical === 'api') {
    return apiCfg
      ? make('api', apiCfg, {message: `VISION_* 视觉模型 ${apiCfg.model} 已配置`})
      : make(null, null, {
          reason: 'no_vision_model',
          message: '没有配置视觉模型：VISION_API_URL / VISION_MODEL 没配',
        });
  }
  // auto：本地 qwen4 → VISION_* API → harness 桥接
  const r = await tryLocal();
  if (r.ok) return make('local', r.cfg, {message: r.message});
  if (apiCfg) return make('api', apiCfg, {message: `VISION_* 视觉模型 ${apiCfg.model} 已配置`});
  if (allowBridge) {
    return make('bridge', null, {
      message: `本地 qwen4 不可用（${r.message}），也没配 VISION_*；用 harness 的 AI 看图（桥接）`,
    });
  }
  return make(null, null, {
    reason: 'no_vision_model',
    message: `没有配置视觉模型：本地 qwen4 不可用（${r.message}），也没有 VISION_API_URL / VISION_MODEL`,
  });
}

/** 给调用方/报告用的一句话状态 */
export function visionAvailability(env = process.env) {
  const cfg = visionConfigFromEnv(env);
  if (!cfg) {
    return {
      available: false,
      reason: 'no_vision_model',
      message: '没有配置视觉模型：外观专利用看图证据缺口继续；不要用标题/相似度/文本模型代替看图。',
    };
  }
  return {available: true, model: cfg.model, message: `视觉模型 ${cfg.model} 已配置，可看图核验。`};
}

export function buildVisionPrompt({productTitle = ''} = {}) {
  return [
    '你是专利外观比对员。只根据图片判断，不要依赖标题、品牌或相似度分数。',
    '第一张图是商品主图；第二张图是某件外观设计专利的附图。',
    '只回答一个 JSON，不要解释：',
    '{"verdict":"A|B|C|unknown","confidence":0到1的小数,"reason":"20字内理由","same_article":true|false,"similar_features":["..."],"different_features":["..."]}',
    '判定标准：A=整体外观高度相似，关键设计部位基本对应；B=轮廓/关键部位有相近之处，但存在实质差异；C=不是同一个外观（场景图、功能相邻、通用形状、附件/首饰本体等错配）。',
    '只要两张图都能看清外观，就必须给 A/B/C 中最接近的一档和置信度，不要因为材质、颜色、背景或没有品牌而弃权；只有图片缺失、无法辨认或看不到外观时才 verdict=unknown，并写清 reason。',
    `商品标题（仅供参考，不作为判定依据）：${String(productTitle ?? '').slice(0, 120)}`,
  ].join('\n');
}

/** 从模型回复里抠出 JSON 判定；失败返回 null */
export function parseVisionVerdict(text) {
  if (!text) return null;
  const raw = String(text);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const verdict = String(obj.verdict ?? '')
    .trim()
    .toUpperCase();
  if (!VERDICTS.has(verdict)) return null;
  const confidence = Number(obj.confidence);
  return {
    verdict,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null,
    reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 120) : null,
    sameArticle: obj.same_article === true,
    similarFeatures: Array.isArray(obj.similar_features) ? obj.similar_features.slice(0, 5) : [],
    differentFeatures: Array.isArray(obj.different_features) ? obj.different_features.slice(0, 5) : [],
  };
}

/**
 * 把视觉判定合并进复盘文件（纯函数）。
 * 只有 C、且置信度 ≥ minConfidence、且该公告号原本没有分级时，才写入 C；
 * 已有分级的不覆盖（人工/别的模型看过的结论不被悄悄替换）。
 */
export function applyVisionResults({results = [], review = {}, confirmed = [], minConfidence = 0.6} = {}) {
  const nextReview = {...review};
  const nextConfirmed = new Set(Array.isArray(confirmed) ? confirmed : []);
  const applied = [];
  const skipped = [];
  for (const r of results) {
    const no = String(r.no ?? '').trim();
    if (!no) continue;
    if (r.verdict !== 'C') {
      skipped.push({no, why: `verdict=${r.verdict}`});
      continue;
    }
    const rawConf = r.confidence;
    const numericConf =
      typeof rawConf === 'number' || (typeof rawConf === 'string' && /^\d+(\.\d+)?$/.test(rawConf.trim()));
    const conf = numericConf ? Number(rawConf) : NaN;
    if (!Number.isFinite(conf) || conf < minConfidence) {
      skipped.push({no, why: `confidence ${String(rawConf)} 不是 ≥ ${minConfidence} 的有效数值`});
      continue;
    }
    if (nextReview[no]) {
      skipped.push({no, why: `已有分级 ${nextReview[no]}，不覆盖`});
      continue;
    }
    nextReview[no] = 'C';
    nextConfirmed.add(no);
    applied.push(no);
  }
  return {review: nextReview, confirmed: [...nextConfirmed].sort(), applied, skipped};
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** 下载远程图片：网络抖动/5xx 重试 3 次（Amazon 图片偶发 ECONNRESET）；4xx/超限立即失败 */
async function fetchImageBuffer(url, {fetchImpl, timeoutMs = 30000}) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const r = await fetchImpl(url, {signal: AbortSignal.timeout(timeoutMs)});
      if (!r.ok) {
        const err = new Error(`image http ${r.status}`);
        err.status = r.status;
        throw err;
      }
      const declared = Number(r.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
        const err = new Error(`image too large (${declared} bytes > ${MAX_IMAGE_BYTES})`);
        err.fatal = true;
        throw err;
      }
      const mime = String(r.headers?.get?.('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) {
        const err = new Error(`image too large (${buf.length} bytes > ${MAX_IMAGE_BYTES})`);
        err.fatal = true;
        throw err;
      }
      return {buf, mime};
    } catch (err) {
      lastErr = err;
      if (err?.fatal || (err?.status && err.status < 500 && err.status !== 429)) break;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
    }
  }
  throw lastErr;
}

/** 本地模式：把图片引用（远程 URL / 本地文件 / data URL）统一成 data URL 再送 llama-server */
async function localImageRef(image, {fetchImpl, cache, timeoutMs = 30000}) {
  if (typeof image !== 'string' || image.startsWith('data:')) return image;
  const hit = cache?.get(image);
  if (hit) return hit;
  let buf;
  let mime;
  if (/^https?:\/\//i.test(image)) {
    ({buf, mime} = await fetchImageBuffer(image, {fetchImpl, timeoutMs}));
  } else {
    buf = readFileSync(image);
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${buf.length} bytes > ${MAX_IMAGE_BYTES})`);
    const ext = image.toLowerCase().split('.').pop();
    mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  }
  if (!/^image\//i.test(mime)) mime = 'image/jpeg';
  const out = `data:${mime};base64,${buf.toString('base64')}`;
  cache?.set(image, out);
  return out;
}

/** 调一个 OpenAI 兼容的视觉接口（本地 qwen4 与 VISION_* API 共用）；网络可注入，便于离线测试 */
export async function callVision({
  config,
  productImage,
  patentImage,
  productTitle = '',
  asin = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!config) throw new Error('no_vision_model');
  const isLocal = config.kind === 'local';
  // 只缓存商品图（同一候选多张专利图共用）；专利附图每张用一次，不占内存
  const productRef = isLocal ? await localImageRef(productImage, {fetchImpl, cache: config.imageCache}) : productImage;
  const patentRef = isLocal ? await localImageRef(patentImage, {fetchImpl}) : patentImage;
  const messages = [
    {
      role: 'user',
      content: [
        {type: 'text', text: buildVisionPrompt({productTitle, asin})},
        {type: 'image_url', image_url: {url: productRef}},
        {type: 'image_url', image_url: {url: patentRef}},
      ],
    },
  ];
  const res = await fetchImpl(config.url, {
    method: 'POST',
    headers: {'content-type': 'application/json', ...(config.key ? {authorization: `Bearer ${config.key}`} : {})},
    body: JSON.stringify({
      model: config.model,
      messages,
      temperature: config.temperature ?? 0,
      max_tokens: config.maxTokens ?? 400,
      ...(config.topP ? {top_p: config.topP} : {}),
      ...(config.reasoningEffort ? {reasoning_effort: config.reasoningEffort} : {}),
    }),
    signal: AbortSignal.timeout(config.timeoutMs ?? 60000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = String(await res.text())
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
    } catch {
      /* 读不了响应体就只保留状态码 */
    }
    throw new Error(`vision http ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const body = await res.json();
  const text = body?.choices?.[0]?.message?.content ?? body?.output_text ?? '';
  const parsed = parseVisionVerdict(typeof text === 'string' ? text : JSON.stringify(text));
  return {model: config.model, verdict: parsed, usage: body?.usage ?? null};
}
