// _patent-screen-helpers.mjs — 专利初筛测试共用的离线环境、夹具读取与响应桩（非测试文件）。
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {offlineEnv} from './_offline.mjs';

export const tmp = offlineEnv();
// 本文件任何人碰真实网络都直接炸：所有请求必须走注入的 fetchImpl。
globalThis.fetch = async () => {
  throw new Error('patent-screen 测试不许发真实请求');
};

const here = dirname(fileURLToPath(import.meta.url));
const fixtureJson = (name) => JSON.parse(readFileSync(join(here, '../compliance/fixtures', name), 'utf8'));
const fixtureText = (name) => readFileSync(join(here, '../compliance/fixtures', name), 'utf8');

export const showerCaddy = fixtureJson('google-patents.shower-caddy.json');
export const blocked503 = fixtureText('google-patents.error-503.html');

/** 构造一个 Response 形状的桩（Node 自带 Response：有 status/ok/headers/text） */
export const jsonResponse = (body, {status = 200, contentType = 'application/json'} = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {'content-type': contentType},
  });

/** 源返回 n 条命中、但 result 里给什么由 items 决定的最小响应 */
export const sourceResponse = (total, items = []) =>
  jsonResponse({results: {total_num_results: total, total_num_pages: 1, num_page: 0, cluster: [{result: items}]}});
