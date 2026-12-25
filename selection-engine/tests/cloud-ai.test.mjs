// cloud-ai.test.mjs — 纯命令行接云端 AI（OpenAI 兼容）：配置读取、成功、重试、鉴权失败不泄 key
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.SORFTIME_AI_BASE_URL = 'https://ai.example.test/v1';
process.env.SORFTIME_AI_KEY = 'sk-test-secret-do-not-leak';
process.env.SORFTIME_AI_MODEL = 'test-model';
delete process.env.SORFTIME_AI_MODE;

const {cloudAiConfig, askCloudApi, parseModelJson} = await import('../platforms/core/cloud-ai.mjs');

const task = {
  name: 'cloud-demo',
  version: 1,
  build: () => [{role: 'user', content: 'give me json'}],
  validate: (out) => (out?.ok ? {ok: true, value: out} : {ok: false, errors: ['缺 ok']}),
};
const chat = (content, usage = {prompt_tokens: 100, completion_tokens: 20}) => ({
  choices: [{message: {content}}],
  usage,
});
const fake = (...answers) => {
  let i = 0;
  return async () => {
    const a = answers[Math.min(i, answers.length - 1)];
    i += 1;
    if (a instanceof Error) throw a;
    if (a.status && a.status !== 200) return new Response(JSON.stringify({error: 'nope'}), {status: a.status});
    return new Response(JSON.stringify(a.body), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
};

test('配置：环境变量优先；缺一项就不算配好；文件兜底', () => {
  const env = {SORFTIME_AI_BASE_URL: 'https://x.test/v1', SORFTIME_AI_KEY: 'k', SORFTIME_AI_MODEL: 'm'};
  assert.equal(cloudAiConfig({env, file: 'nope.json'}).configured, true);
  assert.equal(cloudAiConfig({env: {SORFTIME_AI_BASE_URL: 'https://x.test/v1'}, file: 'nope.json'}).configured, false);
  const dir = mkdtempSync(join(tmpdir(), 'cloud-ai-'));
  const file = join(dir, 'ai.json');
  writeFileSync(file, JSON.stringify({base_url: 'https://y.test/v1', api_key: 'fk', model: 'fm'}));
  const fromFile = cloudAiConfig({env: {}, file});
  assert.equal(fromFile.configured, true);
  assert.equal(fromFile.model, 'fm');
  assert.equal(fromFile.source, 'file');
});

test('模型输出裹了 ```json 也要能解析', () => {
  assert.deepEqual(parseModelJson('```json\n{"ok":true}\n```'), {ok: true});
  assert.equal(parseModelJson('不是 json'), null);
});

test('调通：提示词发出去、输出过校验、token 按接口实报数记', async () => {
  const fetchImpl = fake({body: chat('{"ok":true}')});
  const res = await askCloudApi(task, {x: 1}, {fetchImpl});
  assert.equal(res.ok, true);
  assert.equal(res.transport, 'cloud-api');
  assert.equal(res.attempts, 1);
  assert.equal(res.promptTokens, 100);
  assert.equal(res.evalTokens, 20);
  assert.equal(res.value.ok, true);
});

test('输出不合规：把校验错误带回去重试，第二次过了就收', async () => {
  const fetchImpl = fake({body: chat('不是 json')}, {body: chat('{"ok":true}')});
  const res = await askCloudApi(task, {x: 1}, {fetchImpl});
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
});

test('key 不对：说清是鉴权问题，但不把 key 写进错误里', async () => {
  const res = await askCloudApi(task, {x: 1}, {fetchImpl: fake({status: 401})});
  assert.equal(res.ok, false);
  assert.match(String(res.reason), /HTTP 401/);
  assert.doesNotMatch(JSON.stringify(res), /sk-test-secret-do-not-leak/);
});

test('没配置：明确说缺什么，不去发请求', async () => {
  let called = 0;
  const res = await askCloudApi(
    task,
    {x: 1},
    {
      fetchImpl: async () => {
        called += 1;
      },
      config: {configured: false, off: false},
    },
  );
  assert.equal(res.ok, false);
  assert.equal(called, 0);
  assert.match(String(res.errors?.[0]), /没有配置云端 AI/);
});

test('限流 429 会重试一次', async () => {
  const res = await askCloudApi(
    task,
    {x: 1},
    {fetchImpl: fake({status: 429}, {body: chat('{"ok":true}')}), retries: 1},
  );
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
});
