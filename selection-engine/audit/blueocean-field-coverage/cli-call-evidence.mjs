// cli-call-evidence.mjs — CLI 调用台账按“平台×端点”归属（配对去重原生行与守卫行，不跨平台串 support）
import {cliDomainInfo} from './identity.mjs';

// 自定对齐窗口：cliCall 内守卫记账与原生出口记账紧邻执行（本机实测差值约 1ms），配对时 ms 差需 <=50ms
const PAIR_WINDOW_MS = 2000;
const MS_TOLERANCE_MS = 50;

const normDomain = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function msCompatible(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (a !== null && a !== undefined && b !== null && b !== undefined && Number.isFinite(na) && Number.isFinite(nb)) {
    return Math.abs(na - nb) <= MS_TOLERANCE_MS;
  }
  return null;
}

/**
 * 把 CLI 台账行归属为 {runId, endpoint, platform} 事件并去重计数。
 * - 原生行（transport='cli'、有 endpoint/domain、无 tool/runId）与守卫行（tool='cli:X'、有 runId、无 domain）
 *   在 PAIR_WINDOW_MS 内按同端点 + ms 接近 1-to-1 配对，合并出 runId+domain，避免一笔调用记两次或漏掉 domain；
 * - 无 runId 的行不计入蓝海 latest/historical；同名端点无法确定平台的行单列 platformUnknown，绝不摊给所有平台。
 */
export function attributeCliLedger(
  rows,
  {usRunIds = new Set(), latestRunId = null, cliEndpointPlatforms = new Map()} = {},
) {
  const natives = [];
  const guarded = [];
  for (const row of rows ?? []) {
    if (!row || row.dryRun === true) continue;
    const time = Date.parse(row.at);
    if (!Number.isFinite(time)) continue;
    const domain = normDomain(row.domain ?? row.args?.domain);
    if (row.endpoint && !row.tool) {
      natives.push({row, endpoint: String(row.endpoint), time, domain});
    } else if (row.tool && String(row.tool).startsWith('cli:')) {
      guarded.push({row, endpoint: String(row.tool).slice(4), time, domain, used: false});
    }
  }
  natives.sort((a, b) => a.time - b.time);
  const byEndpoint = new Map();
  for (const g of guarded) {
    if (!byEndpoint.has(g.endpoint)) byEndpoint.set(g.endpoint, []);
    byEndpoint.get(g.endpoint).push(g);
  }

  const events = [];
  let pairedRows = 0;
  for (const n of natives) {
    let best = null;
    let bestDiff = Infinity;
    for (const g of byEndpoint.get(n.endpoint) ?? []) {
      if (g.used) continue;
      const diff = Math.abs(g.time - n.time);
      if (diff > PAIR_WINDOW_MS || diff >= bestDiff) continue;
      const msOk = msCompatible(n.row.ms, g.row.ms);
      if (msOk === false || (msOk === null && diff > MS_TOLERANCE_MS * 10)) continue;
      best = g;
      bestDiff = diff;
    }
    if (best) {
      best.used = true;
      pairedRows += 1;
      events.push({
        endpoint: n.endpoint,
        domain: n.domain ?? best.domain,
        runId: best.row.runId ?? n.row.runId ?? null,
      });
    } else {
      events.push({endpoint: n.endpoint, domain: n.domain, runId: n.row.runId ?? null});
    }
  }
  for (const g of guarded) {
    if (!g.used) events.push({endpoint: g.endpoint, domain: g.domain, runId: g.row.runId ?? null});
  }

  const platformOf = (endpoint, domain) => {
    const cand = cliEndpointPlatforms.get(endpoint);
    if (cand && cand.size === 1 && [...cand][0] === 'account') return 'account';
    const info = cliDomainInfo(domain);
    if (info) return info.platform;
    if (cand && cand.size === 1) return [...cand][0];
    return null;
  };

  const endpointKeyOf = (endpoint, platform, domain) => {
    if (platform === 'account') return `cli:account:${endpoint}`;
    if (platform === 'ali1688') return `cli:ali1688:${endpoint}`;
    if (platform === 'amazon') {
      const info = cliDomainInfo(domain);
      const site = info?.site ?? (domain === null || domain === undefined ? 'US' : null);
      return site === 'US' || site === null ? `cli:amazon:${endpoint}` : `cli:amazon@${site}:${endpoint}`;
    }
    return `cli:${platform}:${endpoint}`;
  };

  const latestCli = {};
  const historicalCli = {};
  const cliStats = {
    nativeRows: natives.length,
    guardedRows: guarded.length,
    pairedRows,
    noRunIdRows: 0,
    platformUnknownLatest: 0,
    platformUnknownHistorical: 0,
  };
  for (const ev of events) {
    if (!ev.runId) {
      cliStats.noRunIdRows += 1;
      continue;
    }
    const isLatest = latestRunId !== null && ev.runId === latestRunId;
    const isHistorical = usRunIds.has(ev.runId);
    if (!isLatest && !isHistorical) continue;
    const platform = platformOf(ev.endpoint, ev.domain);
    if (!platform || platform === 'unknown') {
      if (isLatest) cliStats.platformUnknownLatest += 1;
      if (isHistorical) cliStats.platformUnknownHistorical += 1;
      continue;
    }
    const pkey = endpointKeyOf(ev.endpoint, platform, ev.domain);
    if (isLatest) latestCli[pkey] = (latestCli[pkey] ?? 0) + 1;
    if (isHistorical) historicalCli[pkey] = (historicalCli[pkey] ?? 0) + 1;
  }

  const warnings = [];
  const unknownInScope = cliStats.platformUnknownLatest + cliStats.platformUnknownHistorical;
  if (unknownInScope > 0) {
    warnings.push(
      `最近轮/历史 US 蓝海轮内有 ${unknownInScope} 笔同名 CLI 台账记录无法唯一确定平台（缺 domain 且跨平台共用端点名），已单列未摊给任何平台`,
    );
  }
  return {latestCli, historicalCli, cliStats, warnings};
}
