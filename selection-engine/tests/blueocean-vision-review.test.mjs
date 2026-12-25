// tests/blueocean-vision-review.test.mjs — 用户自带视觉模型的接入层（离线，0 积分）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  visionAvailability,
  visionConfigFromEnv,
  localVisionConfig,
  probeLocalVision,
  normalizeVisionMode,
  resolveVisionProvider,
  buildVisionPrompt,
  parseVisionVerdict,
  applyVisionResults,
  callVision,
} from '../programs/blueocean/vision-review.mjs';

test('没有配置视觉模型：明确报 no_vision_model，不假装看过图', () => {
  assert.equal(visionConfigFromEnv({}), null);
  const av = visionAvailability({});
  assert.equal(av.available, false);
  assert.equal(av.reason, 'no_vision_model');
  assert.match(av.message, /没有配置视觉模型/);
});

test('配置了视觉模型：识别 URL / KEY / MODEL', () => {
  const cfg = visionConfigFromEnv({
    VISION_API_URL: 'https://x/v1/chat/completions',
    VISION_API_KEY: 'k',
    VISION_MODEL: 'vlm-1',
  });
  assert.equal(cfg.model, 'vlm-1');
  assert.equal(cfg.key, 'k');
  assert.equal(cfg.reasoningEffort, null);
  assert.equal(cfg.maxTokens, 2000);
  const ds = visionConfigFromEnv({
    VISION_API_URL: 'https://api.deepseek.com/chat/completions',
    VISION_API_KEY: 'k',
    VISION_MODEL: 'deepseek-flash',
    VISION_REASONING_EFFORT: 'low',
    VISION_MAX_TOKENS: '2000',
  });
  assert.equal(ds.reasoningEffort, 'low');
  assert.equal(ds.maxTokens, 2000);
  assert.equal(visionAvailability({VISION_API_URL: 'https://x', VISION_MODEL: 'vlm-1'}).available, true);
});

test('提示词要求只按图片判、输出 A/B/C JSON', () => {
  const p = buildVisionPrompt({productTitle: 'Glass tray'});
  assert.match(p, /只根据图片判断/);
  assert.match(p, /"verdict":"A\|B\|C\|unknown"/);
  assert.match(p, /两张图都能看清外观.*必须给 A\/B\/C 中最接近的一档/);
  assert.match(p, /只有图片缺失、无法辨认或看不到外观时才 verdict=unknown/);
  assert.match(p, /不要依赖标题/);
});

test('解析模型回复：能从夹带文字里抠出 JSON；非法判定返回 null', () => {
  const r = parseVisionVerdict(
    '结果如下：{"verdict":"C","confidence":0.82,"reason":"轮廓不同","same_article":false,"different_features":["不是同一个物品"]} 完毕',
  );
  assert.equal(r.verdict, 'C');
  assert.equal(r.reason, '轮廓不同');
  assert.equal(r.confidence, 0.82);
  assert.equal(parseVisionVerdict('{"verdict":"Z"}'), null);
  assert.equal(parseVisionVerdict('没有 JSON'), null);
});

test('合并：只有 C 且置信度够、且原来没分级才写入；不覆盖已有分级', () => {
  const r = applyVisionResults({
    results: [
      {no: 'USD1', verdict: 'C', confidence: 0.9},
      {no: 'USD2', verdict: 'C', confidence: 0.4},
      {no: 'USD3', verdict: 'B', confidence: 0.9},
      {no: 'USD4', verdict: 'C', confidence: 0.9},
      {no: 'USD5', verdict: 'C', confidence: null},
      {no: 'USD6', verdict: 'C', confidence: true},
    ],
    review: {USD4: 'B'},
    confirmed: [],
    minConfidence: 0.6,
  });
  assert.deepEqual(r.applied, ['USD1']);
  assert.equal(r.review.USD1, 'C');
  assert.equal(r.review.USD4, 'B');
  assert.equal(r.review.USD5, undefined, '缺置信度不写入 C');
  assert.equal(r.review.USD6, undefined, '布尔值不能冒充置信度');
  assert.equal(r.skipped.length, 5);
});

test('调用视觉接口：图片按 image_url 传给用户自己的模型（假 fetch，不发网络）', async () => {
  let captured = null;
  const fakeFetch = async (url, opts) => {
    captured = {url, body: JSON.parse(opts.body)};
    return {
      ok: true,
      json: async () => ({
        choices: [{message: {content: '{"verdict":"C","confidence":0.7}'}}],
        usage: {total_tokens: 42},
      }),
    };
  };
  const r = await callVision({
    config: {
      url: 'https://x/v1/chat/completions',
      model: 'vlm-1',
      key: 'k',
      timeoutMs: 1000,
      reasoningEffort: 'low',
      maxTokens: 2000,
    },
    productImage: 'https://img/product.jpg',
    patentImage: 'https://img/patent.png',
    fetchImpl: fakeFetch,
  });
  assert.equal(r.verdict.verdict, 'C');
  assert.equal(captured.body.max_tokens, 2000);
  assert.equal(captured.body.reasoning_effort, 'low');
  const content = captured.body.messages[0].content;
  assert.equal(content.filter((x) => x.type === 'image_url').length, 2);
  assert.equal(content[1].image_url.url, 'https://img/product.jpg');
  assert.equal(content[2].image_url.url, 'https://img/patent.png');
});

const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

test('本地 qwen4 配置：默认 127.0.0.1:8081 + qwen4，盲测参数与超时', () => {
  const cfg = localVisionConfig({});
  assert.equal(cfg.kind, 'local');
  assert.equal(cfg.url, 'http://127.0.0.1:8081/v1/chat/completions');
  assert.equal(cfg.model, 'qwen4');
  assert.equal(cfg.temperature, 0.7);
  assert.equal(cfg.topP, 0.8);
  assert.equal(cfg.maxTokens, 500);
  assert.equal(cfg.timeoutMs, 180000);
  const custom = localVisionConfig({
    SORFTIME_LOCAL_URL: 'http://127.0.0.1:9999/',
    SORFTIME_LOCAL_MODEL: 'qwen4-other',
    SORFTIME_VISION_LOCAL_TIMEOUT_MS: '60000',
    SORFTIME_VISION_LOCAL_MAX_TOKENS: '300',
  });
  assert.equal(custom.url, 'http://127.0.0.1:9999/v1/chat/completions');
  assert.equal(custom.model, 'qwen4-other');
  assert.equal(custom.timeoutMs, 60000);
  assert.equal(custom.maxTokens, 300);
});

test('探测本地 qwen4：/v1/models 返回 qwen4 才算可用；离线环境不探端口', async () => {
  const ok = await probeLocalVision({
    env: {SORFTIME_LOCAL_URL: 'http://127.0.0.1:8081'},
    fetchImpl: async (url) => {
      assert.equal(url, 'http://127.0.0.1:8081/v1/models');
      return jsonRes({object: 'list', data: [{id: 'qwen4'}]});
    },
  });
  assert.equal(ok.available, true);
  assert.equal(ok.modelInstalled, true);
  assert.deepEqual(ok.models, ['qwen4']);
  const noModel = await probeLocalVision({
    env: {},
    fetchImpl: async () => jsonRes({object: 'list', data: [{id: 'other'}]}),
  });
  assert.equal(noModel.available, true);
  assert.equal(noModel.modelInstalled, false);
  let called = 0;
  const disabled = await probeLocalVision({
    env: {SORFTIME_LOCAL_DISABLED: '1'},
    fetchImpl: async () => {
      called += 1;
      return jsonRes({});
    },
  });
  assert.equal(disabled.available, false);
  assert.match(disabled.reason, /离线模式/);
  assert.match(disabled.reason, /SORFTIME_LOCAL_DISABLED=1/);
  assert.equal(called, 0);
  const offline = await probeLocalVision({
    env: {SORFTIME_OFFLINE: '1'},
    fetchImpl: async () => {
      called += 1;
      return jsonRes({});
    },
  });
  assert.equal(offline.available, false);
  assert.match(offline.reason, /SORFTIME_OFFLINE=1/);
  assert.equal(called, 0);
  const down = await probeLocalVision({
    env: {},
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(down.available, false);
  assert.match(down.reason, /ECONNREFUSED/);
});

test('通道选择：auto 本地优先 → VISION_* → harness 桥接；显式选了不可用不偷偷换', async () => {
  const localOk = async () => jsonRes({object: 'list', data: [{id: 'qwen4'}]});
  const localDown = async () => {
    throw new Error('ECONNREFUSED');
  };
  const envLocal = {SORFTIME_LOCAL_URL: 'http://127.0.0.1:8081'};
  const envApi = {
    SORFTIME_LOCAL_URL: 'http://127.0.0.1:8081',
    VISION_API_URL: 'https://api.example/v1/chat/completions',
    VISION_MODEL: 'vlm-1',
  };
  assert.equal(normalizeVisionMode('qwen4'), 'local');
  assert.equal(normalizeVisionMode('harness'), 'bridge');
  assert.equal(normalizeVisionMode('bogus'), null);
  await assert.rejects(
    resolveVisionProvider({mode: 'bogus', env: {}, fetchImpl: localDown}),
    /不认识的 --vision-review/,
  );

  const autoLocal = await resolveVisionProvider({mode: 'auto', env: envLocal, fetchImpl: localOk});
  assert.equal(autoLocal.provider, 'local');
  assert.equal(autoLocal.bridge, false);
  assert.equal(autoLocal.config.kind, 'local');
  assert.equal(autoLocal.mode, 'auto');

  // 头号语义：auto 下本地 qwen4 可用时优先于 VISION_*（即使 VISION_* 已配置）
  const autoLocalBeatsApi = await resolveVisionProvider({mode: 'auto', env: envApi, fetchImpl: localOk});
  assert.equal(autoLocalBeatsApi.provider, 'local');
  assert.equal(autoLocalBeatsApi.config.kind, 'local');

  const autoApi = await resolveVisionProvider({mode: 'auto', env: envApi, fetchImpl: localDown});
  assert.equal(autoApi.provider, 'api');
  assert.equal(autoApi.config.model, 'vlm-1');
  assert.equal(autoApi.bridge, false);

  const autoBridge = await resolveVisionProvider({mode: 'auto', env: envLocal, fetchImpl: localDown});
  assert.equal(autoBridge.provider, 'bridge');
  assert.equal(autoBridge.bridge, true);
  assert.equal(autoBridge.config, null);

  const forcedLocalDown = await resolveVisionProvider({mode: 'local', env: envApi, fetchImpl: localDown});
  assert.equal(forcedLocalDown.provider, null);
  assert.equal(forcedLocalDown.config, null);
  assert.equal(forcedLocalDown.bridge, false, '显式 local 不可用时不回退 VISION_* 或桥接');
  assert.equal(forcedLocalDown.reason, 'local_unavailable');
  assert.match(forcedLocalDown.message, /本地 qwen4 不可用/);

  const forcedApiMissing = await resolveVisionProvider({mode: 'api', env: envLocal, fetchImpl: localOk});
  assert.equal(forcedApiMissing.provider, null);
  assert.equal(forcedApiMissing.reason, 'no_vision_model');

  const harness = await resolveVisionProvider({mode: 'harness', env: {}, fetchImpl: localDown});
  assert.equal(harness.mode, 'bridge');
  assert.equal(harness.provider, 'bridge');
  assert.equal(harness.bridge, true);
  assert.match(harness.message, /harness/);

  const harnessCli = await resolveVisionProvider({
    mode: 'harness',
    env: {},
    fetchImpl: localDown,
    allowBridge: false,
  });
  assert.equal(harnessCli.provider, null);
  assert.equal(harnessCli.reason, 'bridge_not_supported');

  const off = await resolveVisionProvider({mode: 'off', env: {}, fetchImpl: localDown});
  assert.equal(off.provider, null);
  assert.equal(off.bridge, false);
  assert.equal(off.reason, 'vision_off');

  const cliNoBridge = await resolveVisionProvider({
    mode: 'auto',
    env: envLocal,
    fetchImpl: localDown,
    allowBridge: false,
  });
  assert.equal(cliNoBridge.provider, null);
  assert.equal(cliNoBridge.reason, 'no_vision_model');
  assert.match(cliNoBridge.message, /没有配置视觉模型/);
});

test('本地 qwen4 调视觉：图片下载成 data URL、商品图缓存复用、用盲测参数发文', async () => {
  const cfg = localVisionConfig({});
  let productFetch = 0;
  let captured = null;
  const fakeFetch = async (url, opts = {}) => {
    if (url === 'https://img/product.jpg') {
      productFetch += 1;
      return new Response(new Uint8Array([1, 2, 3]), {status: 200, headers: {'content-type': 'image/jpeg'}});
    }
    if (url === 'https://img/patent.png') {
      return new Response(new Uint8Array([4, 5, 6]), {status: 200, headers: {'content-type': 'image/png'}});
    }
    if (url === cfg.url) {
      captured = JSON.parse(opts.body);
      return jsonRes({
        choices: [{message: {content: '{"verdict":"C","confidence":0.8}'}}],
        usage: {total_tokens: 30},
      });
    }
    throw new Error(`测试没有准备这个地址：${url}`);
  };
  const r1 = await callVision({
    config: cfg,
    productImage: 'https://img/product.jpg',
    patentImage: 'https://img/patent.png',
    fetchImpl: fakeFetch,
  });
  assert.equal(r1.verdict.verdict, 'C');
  assert.equal(r1.verdict.confidence, 0.8);
  const r2 = await callVision({
    config: cfg,
    productImage: 'https://img/product.jpg',
    patentImage: 'https://img/patent.png',
    fetchImpl: fakeFetch,
  });
  assert.equal(r2.verdict.verdict, 'C');
  assert.equal(productFetch, 1, '同一张商品图第二次用缓存，不重复下载');
  assert.equal(captured.model, 'qwen4');
  assert.equal(captured.temperature, 0.7);
  assert.equal(captured.top_p, 0.8);
  assert.equal(captured.max_tokens, 500);
  const content = captured.messages[0].content;
  assert.match(content[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.match(content[2].image_url.url, /^data:image\/png;base64,/);
});

test('本地 qwen4 下载图片：遇到网络抖动重试，4xx 直接失败', async () => {
  const cfg = localVisionConfig({});
  let attempts = 0;
  const fakeFetch = async (url) => {
    if (url === 'https://img/product.jpg') {
      attempts += 1;
      if (attempts < 3) throw new Error('ECONNRESET');
      return new Response(new Uint8Array([1, 2]), {status: 200, headers: {'content-type': 'image/jpeg'}});
    }
    if (url === cfg.url) {
      return jsonRes({choices: [{message: {content: '{"verdict":"C","confidence":0.9}'}}]});
    }
    throw new Error(`unexpected ${url}`);
  };
  const r = await callVision({
    config: cfg,
    productImage: 'https://img/product.jpg',
    patentImage: 'data:image/png;base64,AAA',
    fetchImpl: fakeFetch,
  });
  assert.equal(r.verdict.verdict, 'C');
  assert.equal(attempts, 3, '前两次 ECONNRESET 后第三次成功');
  let fourXX = 0;
  await assert.rejects(
    callVision({
      config: localVisionConfig({}),
      productImage: 'https://img/missing.jpg',
      patentImage: 'data:image/png;base64,AAA',
      fetchImpl: async () => {
        fourXX += 1;
        return new Response('no', {status: 404});
      },
    }),
    /image http 404/,
  );
  assert.equal(fourXX, 1, '4xx 不重试');
});

test('视觉端点返回非 2xx：错误消息保留响应正文（看得到根因）', async () => {
  await assert.rejects(
    callVision({
      config: {url: 'http://127.0.0.1:8081/v1/chat/completions', model: 'qwen4', timeoutMs: 1000},
      productImage: 'data:image/png;base64,AAA',
      patentImage: 'data:image/png;base64,BBB',
      fetchImpl: async () =>
        new Response('{"error":{"message":"exceed_context_size"}}', {
          status: 400,
          headers: {'content-type': 'application/json'},
        }),
    }),
    /vision http 400: .*exceed_context_size/,
  );
});
