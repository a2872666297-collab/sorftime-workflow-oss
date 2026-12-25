// matrix-helpers.mjs — 回包清洗/端点懒建/参数辅助（只读离线）
import {isPlainObject} from './paths.mjs';
import {cliIdentityForRecord, makeMcpIdentity, recordEndpointKey} from './identity.mjs';

export function siteOfArgs(args = {}) {
  for (const key of ['amz_site', 'amz_seller_site', 'keyword_support_site', 'site']) {
    const v = args?.[key];
    if (v !== null && v !== undefined && String(v).trim()) return String(v).trim().toUpperCase();
  }
  return null;
}

export function normalizeResponseForChannel(response, channel) {
  if (channel === 'cli') {
    if (Array.isArray(response)) return {Data: response};
    return response;
  }
  if (Array.isArray(response) || !isPlainObject(response)) return {data: response};
  return response;
}

export function isNonDataResponse(response) {
  if (typeof response === 'string') {
    const s = response.trim();
    if (!s) return true;
    if (
      /^(no (relevant )?data\b|an error occurred\b|error\b|积分不足|insufficient|quota|请求失败|采集失败|暂无相关数据)/i.test(
        s,
      )
    )
      return true;
    return s.length <= 160 && /(no data|no relevant data|积分不足|insufficient|error|failed|失败)/i.test(s);
  }
  if (isPlainObject(response) && response.isError === true) return true;
  if (isPlainObject(response) && !('data' in response) && !('Data' in response)) {
    if (typeof response.error === 'string' && response.error) return true;
    const code = response.code ?? response.Code;
    if (code !== undefined && code !== null && Number(code) !== 0) return true;
  }
  return false;
}

export function dropContainerRows(rawFields) {
  return rawFields.filter(
    (f) => !rawFields.some((o) => o !== f && (o.path.startsWith(`${f.path}.`) || o.path.startsWith(`${f.path}[]`))),
  );
}

export function ensureEndpoint(endpoints, endpointPlatformMap, cliDocs, rec) {
  const tool = String(rec.tool ?? '');
  let key = recordEndpointKey(rec, endpointPlatformMap, endpoints);
  if (endpoints.has(key)) return {ep: endpoints.get(key), key};
  let identity;
  if (tool.startsWith('cli:')) {
    identity = cliIdentityForRecord(rec, endpointPlatformMap, cliDocs, endpoints);
    key = identity.key;
  } else {
    const base = tool.startsWith('cli-fallback:') ? tool.slice('cli-fallback:'.length) : tool;
    identity = makeMcpIdentity(base);
    key = identity.key;
  }
  if (!endpoints.has(key)) endpoints.set(key, identity);
  return {ep: endpoints.get(key), key};
}

/**
 * 构建字段覆盖矩阵。只读本地文件，不调用任何网络接口。
 * @param {{root?:string, runId?:string|null, cliResourcesDir?:string|null, includeSeries?:boolean, strictEvidence?:boolean}} opts
 */
