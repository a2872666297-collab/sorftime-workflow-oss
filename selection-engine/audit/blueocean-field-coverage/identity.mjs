// identity.mjs — 端点身份/范围/蓝海调用支持归类（MCP 工具、CLI 平台×站点×端点）
import {CLI_DOMAINS} from '../../platforms/core/cli.mjs';
import {cliPlatformOfFile, getCliDoc} from './cli-docs.mjs';

const OPERATIONAL_MCP_RE = /^(get_time|common_usage_query)$|favorite_keyword/;
const CLI_ACCOUNT_ENDPOINTS = new Set(['CoinQuery', 'CoinStreamMonth', 'CoinUsage']);
const CLI_OPERATIONAL_RE =
  /^(Coin|KeywordBatch|KeywordTasks|BestSellerList|ProductSellerSub|ProductSellerTask|ASINSubscription)|Subscription|FavoriteKeyword|GetFavoriteKeyword|ChangeFavoriteKeyword|TaskUpdate|TaskSchedule|TaskDetail|TaskList|Tasks$/;

// 与 cliCall 的 domainFor 同源：直接由 CLI_DOMAINS 反建 domain → {platform, site}，不写死残缺映射
const CLI_DOMAIN_INFO = Object.freeze(
  Object.fromEntries(
    Object.entries(CLI_DOMAINS).flatMap(([platform, table]) =>
      Object.entries(table).map(([site, domain]) => [domain, {platform, site: platform === 'social' ? null : site}]),
    ),
  ),
);

/** domain 数字 → {platform, site}（不在 CLI_DOMAINS 表内返回 null）。 */
export function cliDomainInfo(domain) {
  if (domain === null || domain === undefined || domain === '') return null;
  return CLI_DOMAIN_INFO[Number(domain)] ?? null;
}

export function familyOf(tool) {
  const m = String(tool ?? '').match(/^(tiktok|walmart|shopee|temu|ali1688|reddit|quora|patent|mercado)_/);
  if (m) return m[1];
  if (String(tool).startsWith('cli')) return 'cli';
  return 'amazon';
}

export function leafOf(path) {
  const parts = String(path).split('.');
  return (parts.at(-1) ?? '').replace(/\[\]/g, '');
}

function candidatePlatforms(endpoint, endpoints) {
  if (!endpoints) return [];
  return [
    ...new Set(
      [...endpoints.values()]
        .filter(
          (e) => e.channel === 'cli' && e.endpoint === endpoint && e.platform !== 'account' && e.platform !== 'unknown',
        )
        .map((e) => e.platform),
    ),
  ];
}

function cliPlatformOf(domain, endpoint, endpointPlatformMap, endpoints = null, originPlatform = null) {
  if (CLI_ACCOUNT_ENDPOINTS.has(endpoint)) return 'account';
  const info = cliDomainInfo(domain);
  if (info) return info.platform;
  if (domain !== null && domain !== undefined && domain !== '') return 'unknown';
  if (originPlatform && originPlatform !== '_cli' && originPlatform !== 'account') return originPlatform;
  const cands = candidatePlatforms(endpoint, endpoints);
  if (cands.length === 1) return cands[0];
  if (cands.length > 1) return 'unknown';
  return endpointPlatformMap.get(endpoint) ?? 'other';
}

function cliIdentity(endpoint, domain, endpointPlatformMap, cliDocs, endpoints = null, originPlatform = null) {
  const platform = cliPlatformOf(domain, endpoint, endpointPlatformMap, endpoints, originPlatform);
  const doc = getCliDoc(cliDocs, platform, endpoint);
  if (platform === 'account') {
    return {
      key: `cli:account:${endpoint}`,
      channel: 'cli',
      toolName: `cli:${endpoint}`,
      ledgerTool: `cli:${endpoint}`,
      endpoint,
      platform,
      site: null,
      siteScope: '账户/运维',
      scope: 'operational',
      scopeReason: '账户额度/运维端点，不是选品数据维度',
      doc,
    };
  }
  if (platform === 'amazon') {
    const info = cliDomainInfo(domain);
    const site = info?.site ?? (domain === null || domain === undefined ? 'US' : null);
    if (site === 'US') {
      return {
        key: `cli:amazon:${endpoint}`,
        channel: 'cli',
        toolName: `cli:${endpoint}`,
        ledgerTool: `cli:${endpoint}`,
        endpoint,
        platform,
        site: 'US',
        siteScope: 'US',
        scope: CLI_OPERATIONAL_RE.test(endpoint) ? 'operational' : 'in_scope',
        scopeReason: CLI_OPERATIONAL_RE.test(endpoint) ? '订阅/任务/额度运维端点' : 'Amazon US 数据接口',
        doc,
      };
    }
    const otherBoSite = site === 'GB' || site === 'DE';
    return {
      key: `cli:amazon@${site ?? domain}:${endpoint}`,
      channel: 'cli',
      toolName: `cli:${endpoint}`,
      ledgerTool: `cli:${endpoint}`,
      endpoint,
      platform,
      site,
      siteScope: site ? `Amazon ${site}` : `Amazon domain ${domain}`,
      scope: otherBoSite ? 'other_blueocean_site' : 'out_of_scope',
      scopeReason: otherBoSite ? '蓝海支持 GB/DE，但本次矩阵聚焦 US' : '非 US/GB/DE Amazon 站点',
      doc,
    };
  }
  if (platform === 'ali1688') {
    return {
      key: `cli:ali1688:${endpoint}`,
      channel: 'cli',
      toolName: `cli:${endpoint}`,
      ledgerTool: `cli:${endpoint}`,
      endpoint,
      platform,
      site: 'CN',
      siteScope: '1688 货源',
      scope: 'in_scope',
      scopeReason: '1688 货源/报价数据（服务 US 蓝海）',
      doc,
    };
  }
  if (platform === 'unknown') {
    return {
      key: `cli:unknown:${endpoint}`,
      channel: 'cli',
      toolName: `cli:${endpoint}`,
      ledgerTool: `cli:${endpoint}`,
      endpoint,
      platform,
      site: null,
      siteScope: '平台未定',
      scope: 'out_of_scope',
      scopeReason: 'domain 缺失或未知且为跨平台同名端点，不并入任一平台',
      doc: null,
    };
  }
  return {
    key: `cli:${platform}:${endpoint}`,
    channel: 'cli',
    toolName: `cli:${endpoint}`,
    ledgerTool: `cli:${endpoint}`,
    endpoint,
    platform,
    site: null,
    siteScope: platform,
    scope: 'out_of_scope',
    scopeReason: '非 Amazon US/1688 平台，不属 US 蓝海选品范围',
    doc,
  };
}

export function makeMcpIdentity(name) {
  const family = familyOf(name);
  let scope = 'in_scope';
  let scopeReason = 'Amazon/专利/1688 蓝海数据接口';
  if (family === 'patent') scopeReason = '专利检索/详情（蓝海 IP 风险）';
  else if (family === 'ali1688') scopeReason = '1688 货源/报价（蓝海成本）';
  else if (OPERATIONAL_MCP_RE.test(name)) {
    scope = 'operational';
    scopeReason = '余额/时间/收藏夹等运维或写操作，不是选品数据维度';
  } else if (name === 'global_consumer_preference_analysis') {
    scope = 'cross_platform';
    scopeReason = '跨站消费者偏好指令模板，不直接产出蓝海选品数字';
  } else if (!['amazon', 'patent', 'ali1688'].includes(family)) {
    scope = 'out_of_scope';
    scopeReason = '非 Amazon/1688 平台，不属 US 蓝海选品范围';
  }
  return {
    key: `mcp:${name}`,
    channel: 'mcp',
    toolName: name,
    ledgerTool: name,
    endpoint: name,
    platform:
      family === 'patent' ? 'patent' : family === 'ali1688' ? 'ali1688' : family === 'amazon' ? 'amazon' : family,
    family,
    site: 'US/多站',
    siteScope: family === 'ali1688' ? '1688 货源' : 'Amazon US/GB/DE',
    scope,
    scopeReason,
    doc: null,
  };
}

/** 用离线工具清单 + CLI 文档 + 原始记录建立全部端点身份（US/1688 相关 + 范围外摘要）。 */
export function buildEndpointUniverse({mcpNames = [], cliRows = [], cliDocs = new Map(), observedRecords = []}) {
  const endpoints = new Map();
  const endpointPlatformMap = new Map();
  for (const row of cliRows) {
    const platform = cliPlatformOfFile(row.file);
    for (const name of row.names ?? []) {
      if (platform !== 'account' && !endpointPlatformMap.has(name)) endpointPlatformMap.set(name, platform);
    }
  }
  // 观测到但不在旧快照/索引里的 CLI 端点：从目录/文档/领域反推平台
  for (const rec of observedRecords) {
    if (!String(rec.tool).startsWith('cli:')) continue;
    const name = rec.tool.slice(4);
    if (!endpointPlatformMap.has(name))
      endpointPlatformMap.set(name, cliPlatformOf(rec.domain, name, new Map()) ?? 'other');
  }
  const add = (identity) => {
    if (!endpoints.has(identity.key)) endpoints.set(identity.key, identity);
    return endpoints.get(identity.key);
  };
  for (const name of mcpNames) add(makeMcpIdentity(name));
  for (const row of cliRows) {
    const platform = cliPlatformOfFile(row.file);
    for (const name of row.names ?? []) {
      if (platform === 'account' || CLI_ACCOUNT_ENDPOINTS.has(name)) {
        add(cliIdentity(name, null, endpointPlatformMap, cliDocs, endpoints));
        continue;
      }
      if (platform === 'amazon') add(cliIdentity(name, 1, endpointPlatformMap, cliDocs));
      else if (platform === 'ali1688') add(cliIdentity(name, 601, endpointPlatformMap, cliDocs));
      else if (!endpoints.has(`cli:${platform}:${name}`)) {
        add({
          key: `cli:${platform}:${name}`,
          channel: 'cli',
          toolName: `cli:${name}`,
          ledgerTool: `cli:${name}`,
          endpoint: name,
          platform,
          site: null,
          siteScope: platform,
          scope: 'out_of_scope',
          scopeReason: '非 Amazon US/1688 平台，不属 US 蓝海选品范围',
          doc: getCliDoc(cliDocs, platform, name),
        });
      }
    }
  }
  // 只保留已观测到的 GB/DE/其它站点 CLI 域身份（未观测的其它站点不展开每个站点）
  for (const rec of observedRecords) {
    if (!String(rec.tool).startsWith('cli:')) continue;
    const endpoint = rec.tool.slice(4);
    add(cliIdentity(endpoint, rec.domain ?? null, endpointPlatformMap, cliDocs, endpoints, rec.originPlatform ?? null));
  }
  return {endpoints, endpointPlatformMap};
}

export function cliIdentityForRecord(rec, endpointPlatformMap, cliDocs = null, endpoints = null) {
  const endpoint = String(rec.tool ?? '').replace(/^cli:/, '');
  return cliIdentity(endpoint, rec.domain ?? null, endpointPlatformMap, cliDocs, endpoints, rec.originPlatform ?? null);
}

export function recordEndpointKey(rec, endpointPlatformMap, endpoints) {
  const tool = String(rec.tool ?? '');
  if (tool.startsWith('cli:')) {
    const endpoint = tool.slice(4);
    const id = cliIdentity(
      endpoint,
      rec.domain ?? null,
      endpointPlatformMap,
      null,
      endpoints,
      rec.originPlatform ?? null,
    );
    if (endpoints.has(id.key)) return id.key;
    // 显式给了 domain 的观测严格按 domain 归站/平台键（即使 endpoints 尚未建该键，也不并进现有唯一 US 键）
    if (rec.domain !== null && rec.domain !== undefined && rec.domain !== '') return id.key;
    // 无 domain 的观测：若同端点仅有一个候选键，归过去；否则单独建 unknown 键
    const same = [...endpoints.values()].filter((e) => e.channel === 'cli' && e.endpoint === endpoint);
    if (same.length === 1) return same[0].key;
    return id.key;
  }
  const base = tool.startsWith('cli-fallback:') ? tool.slice('cli-fallback:'.length) : tool;
  return `mcp:${base}`;
}
