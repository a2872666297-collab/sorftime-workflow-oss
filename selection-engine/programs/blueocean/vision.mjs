// vision.mjs — 真正接收图像的多模态比对接口（2026-12-11 第十五阶段 PR-B）
//
// 本地模型通道不承担外观视觉复核（蓝海外观专利视觉复核走 VISION_* / 桥接，见 docs/视觉复核接入.md）。这里只定义"真视觉"的入口：
// 配了 SORFTIME_VISION_ENDPOINT + SORFTIME_VISION_MODEL 才可用；否则返回 available:false，
// 调用方必须把 evidence 记为 partial、ai 记为 uncertain，不允许用标题/相似度冒充视觉结论。
export const VISION_MODEL = process.env.SORFTIME_VISION_MODEL ?? null;
export const VISION_ENDPOINT = process.env.SORFTIME_VISION_ENDPOINT ?? null;
export const VISION_VERSION = process.env.SORFTIME_VISION_VERSION ?? null;

export function visionAvailable({endpoint = VISION_ENDPOINT, model = VISION_MODEL} = {}) {
  return Boolean(model && endpoint);
}

/**
 * 比对商品图与专利附图。
 * 期望端点返回：{similarity:0-100, sharedFeatures:[], differences:[], confidence:0-1, costUsd?}
 * adversarial=true 时用反方提示词（主动找差异、找误配），用于独立复核。
 * @returns {Promise<{available:true, similarity:number, sharedFeatures:string[], differences:string[], confidence:number, model:string, version:string|null, costUsd:number|null, mode:string}|{available:false, reason:string}>}
 */
export async function visionCompare({
  productImage,
  patentFigure,
  productTitle = '',
  patentTitle = '',
  adversarial = false,
  fetchImpl = globalThis.fetch,
  endpoint = VISION_ENDPOINT,
  model = VISION_MODEL,
  version = VISION_VERSION,
} = {}) {
  if (!visionAvailable({endpoint, model}))
    return {available: false, reason: '没有视觉模型（未配置 SORFTIME_VISION_ENDPOINT / SORFTIME_VISION_MODEL）'};
  if (!productImage || !patentFigure) return {available: false, reason: '缺商品图或专利附图'};
  const prompt = adversarial
    ? [
        'You are an adversarial reviewer. Try to find reasons the product is NOT the same design as the patent drawing.',
        'Check: is the similarity only generic design? does the drawing match the product body? which structural differences are ignored?',
        'Return JSON: {similarity:0-100, sharedFeatures:[], differences:[], confidence:0-1}.',
        'Judge visible design only; do not use function or title similarity.',
        `Product: ${productTitle}`,
        `Patent: ${patentTitle}`,
      ].join('\n')
    : [
        'Compare the product photo with the patent drawing for design similarity.',
        'Return JSON: {similarity:0-100, sharedFeatures:[], differences:[], confidence:0-1}.',
        'Only judge visible design; do not use function or title similarity.',
        `Product: ${productTitle}`,
        `Patent: ${patentTitle}`,
      ].join('\n');
  // 注意：这个可选的外部端点请求体是旧 Ollama 形状（prompt/images/format，读 body.response）；
  // 要接本地 llama-server（OpenAI 兼容 /v1/chat/completions，image_url）得改请求/响应形状并走独立评审。
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({model, prompt, images: [productImage, patentFigure], format: 'json'}),
  });
  if (!res.ok) return {available: false, reason: `视觉端点 HTTP ${res.status}`};
  const body = await res.json();
  const parsed = typeof body?.response === 'string' ? JSON.parse(body.response) : (body?.result ?? body);
  return {
    available: true,
    similarity: Number(parsed?.similarity) || 0,
    sharedFeatures: Array.isArray(parsed?.sharedFeatures) ? parsed.sharedFeatures.map(String) : [],
    differences: Array.isArray(parsed?.differences) ? parsed.differences.map(String) : [],
    confidence: Number(parsed?.confidence) || 0,
    model: model ?? 'unknown',
    version: version ?? null,
    costUsd: Number.isFinite(Number(parsed?.costUsd)) ? Number(parsed.costUsd) : null,
    mode: adversarial ? 'adversarial' : 'primary',
  };
}
