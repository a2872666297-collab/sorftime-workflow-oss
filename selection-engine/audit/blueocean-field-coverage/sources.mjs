// sources.mjs — 只读扫描本地离线证据：原始留痕、series 快照、工具清单/CLI 文档、调用台账、蓝海调用点与源码字段索引
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readRawLines, rawLogSources} from '../raw-log-store.mjs';
import {CLI_DOMAINS} from '../../platforms/core/cli.mjs';
import {parseCliDocs} from './cli-docs.mjs';
import {cliDomainInfo} from './identity.mjs';
import {attributeCliLedger} from './cli-call-evidence.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const posix = (p) => String(p).replace(/\\/g, '/');

export function walkFiles(dir, filter = () => true, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, filter, out);
    else if (entry.isFile() && filter(full)) out.push(full);
  }
  return out;
}

function readJsonFile(file) {
  try {
    return {ok: true, value: JSON.parse(readFileSync(file, 'utf8'))};
  } catch (err) {
    return {ok: false, error: String(err?.message ?? err)};
  }
}

function resolveRawRef(ref, root) {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const base = resolve(root);
  const abs = resolve(base, ref);
  if (abs !== base && !abs.startsWith(base + sep)) return null;
  return existsSync(abs) ? abs : null;
}

// 按统一留痕读取器扫描（兼容遗留单文件尾部 + 切分文件）；rawRef 大回包在内存里展开，不改原文件。
export async function scanRawLogs({root = REPO_ROOT, onRecord, stats = {}}) {
  stats.files = 0;
  stats.records = 0;
  stats.parseErrors = 0;
  stats.rawRefsExpanded = 0;
  stats.rawRefsMissing = 0;
  const sources = rawLogSources({rawPath: join(root, 'demo_raw.jsonl'), splitDir: join(root, 'demo_raw')});
  stats.files = sources.length;
  for (const source of sources) {
    for await (const line of readRawLines({sources: [source]})) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        stats.parseErrors += 1;
        continue;
      }
      stats.records += 1;
      let response = rec?.response;
      const ref = response && typeof response === 'object' && !Array.isArray(response) ? response.rawRef : null;
      if (typeof ref === 'string') {
        const abs = resolveRawRef(ref, root);
        if (abs) {
          const parsed = readJsonFile(abs);
          if (parsed.ok) {
            response = parsed.value;
            stats.rawRefsExpanded += 1;
          } else stats.rawRefsMissing += 1;
        } else stats.rawRefsMissing += 1;
      }
      await onRecord({
        tool: String(rec?.tool ?? ''),
        args: rec?.args && typeof rec.args === 'object' ? rec.args : {},
        domain: rec?.domain ?? null,
        response,
        collectedAt: rec?.collectedAt ?? null,
        origin: posix(relative(root, source.file)),
        fromSeries: false,
      });
    }
  }
  return stats;
}

function parseSeriesName(base, platform, mcpNames) {
  if (base.startsWith('cli-')) {
    const m = base.match(/^cli-([A-Za-z][A-Za-z0-9_]*?)(?:-(\d+))?\.json$/);
    if (!m) return null;
    const endpoint = m[1];
    let domain = m[2] ? Number(m[2]) : null;
    if (domain === null) {
      const table = CLI_DOMAINS[platform] ?? {};
      domain = table.US ?? table.CN ?? null;
    }
    return {tool: `cli:${endpoint}`, domain, args: platform === 'amazon' ? {site: 'US'} : {}, channel: 'cli'};
  }
  const sorted = [...mcpNames].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (base === `${name}.json` || base.startsWith(`${name}-`) || base.startsWith(`${name}.`)) {
      return {tool: name, domain: null, args: {}, channel: 'mcp'};
    }
  }
  return null;
}

// 扫描 series 下 data/raw 的 JSON 快照（只补字段样本，不等同于调用台账）。
export function scanSeriesFiles({root = REPO_ROOT, mcpNames = [], onRecord, stats = {}}) {
  stats.files = 0;
  stats.records = 0;
  stats.skipped = 0;
  stats.parseErrors = 0;
  const seriesDir = join(root, 'series');
  const files = walkFiles(seriesDir, (f) => f.endsWith('.json') && posix(f).includes('/data/raw/'));
  for (const file of files) {
    stats.files += 1;
    const rel = posix(relative(root, file));
    const platform = rel.split('/')[1] ?? '';
    const parsedName = parseSeriesName(rel.split('/').at(-1), platform, mcpNames);
    if (!parsedName) {
      stats.skipped += 1;
      continue;
    }
    const parsed = readJsonFile(file);
    if (!parsed.ok) {
      stats.parseErrors += 1;
      continue;
    }
    stats.records += 1;
    onRecord({
      tool: parsedName.tool,
      args: parsedName.args,
      domain: parsedName.domain,
      response: parsed.value,
      collectedAt:
        rel
          .split('/')
          .slice(3, 7)
          .find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) ?? null,
      origin: rel,
      fromSeries: true,
    });
  }
  return stats;
}

function parseEndpointRows(md) {
  const rows = [];
  for (const m of String(md).matchAll(/\| \[([^\]]+)\]\([^)]+\) \| `([^`]+)` \| (\d+) \|/g)) {
    rows.push({
      file: m[1].replace(/\.md$/, ''),
      names: m[2].split(',').map((s) => s.trim()),
      count: Number(m[3]),
    });
  }
  return rows;
}

/** 读取离线 MCP 工具清单、CLI 端点索引与本地 CLI API 文档（不联网）。 */
export function loadToolUniverse({root = REPO_ROOT, cliResourcesDir = null} = {}) {
  const auditDir = join(root, 'out/audit');
  const snaps = existsSync(auditDir)
    ? readdirSync(auditDir)
        .filter((f) => /^tool-counts-\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
    : [];
  const snapshotFile = snaps.length ? posix(relative(root, join(auditDir, snaps.at(-1)))) : null;
  let mcpNames = [];
  let cliRows = [];
  if (snapshotFile) {
    const snap = readJsonFile(join(root, snapshotFile));
    if (snap.ok) {
      mcpNames = Array.isArray(snap.value?.mcp?.names) ? snap.value.mcp.names.slice() : [];
      cliRows = Array.isArray(snap.value?.cli?.rows) ? snap.value.cli.rows.slice() : [];
    }
  }
  const resources =
    cliResourcesDir ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.agents/skills/sorftime-cli/resources');
  const resourcesFound = existsSync(resources);
  let freshRows = [];
  const markdowns = [];
  if (resourcesFound) {
    const indexFile = join(resources, '_endpoints-index.md');
    if (existsSync(indexFile)) freshRows = parseEndpointRows(readFileSync(indexFile, 'utf8'));
    const skip = new Set(['_endpoints-index.md', '_common.md', '_field_aliases.md', 'use-cases.md']);
    for (const name of readdirSync(resources).sort()) {
      if (!name.endsWith('.md') || skip.has(name) || name.includes('data-types')) continue;
      markdowns.push({file: name, text: readFileSync(join(resources, name), 'utf8')});
    }
  }
  if (freshRows.length) cliRows = freshRows;
  const cliDocs = parseCliDocs(markdowns, {knownEndpoints: new Set(cliRows.flatMap((r) => r.names ?? []))});
  return {
    mcpNames: [...new Set(mcpNames)].sort(),
    cliRows,
    cliDocs,
    snapshotFile,
    resourcesFound,
    resourcesLabel: resourcesFound
      ? '本机 sorftime-cli resources 文档（离线读取）'
      : '未找到 CLI resources，仅用离线工具快照',
  };
}

function listBlueoceanRunJsons(root) {
  const dir = join(root, 'out/blueocean');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const file = join(dir, entry.name, 'blueocean.json');
    if (!existsSync(file)) continue;
    const parsed = readJsonFile(file);
    if (!parsed.ok || typeof parsed.value !== 'object') continue;
    const generatedAt = parsed.value.generatedAt ?? null;
    if (!generatedAt || Number.isNaN(Date.parse(generatedAt))) continue;
    out.push({
      file: posix(relative(root, file)),
      outDir: `out/blueocean/${entry.name}`,
      generatedAt,
      site: parsed.value.site ?? parsed.value.inputs?.site ?? null,
    });
  }
  return out.sort((a, b) => Date.parse(a.generatedAt) - Date.parse(b.generatedAt));
}

/** 读蓝海尝试台账、最近一次真实 US 轮与调用台账，得到“本轮实际调用”和“历史蓝海实际调用”。 */
export function loadCallEvidence({root = REPO_ROOT, runId = null, cliEndpointPlatforms = new Map()} = {}) {
  const attemptsFile = join(root, 'out/audit/blueocean-attempts.jsonl');
  const attempts = [];
  if (existsSync(attemptsFile)) {
    for (const line of readFileSync(attemptsFile, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        attempts.push(JSON.parse(line));
      } catch {
        /* 跳过坏行，不阻止离线核查 */
      }
    }
  }
  const usAttempts = attempts.filter((a) => a?.runId && String(a.site ?? 'US').toUpperCase() === 'US');
  const usRunIds = new Set(usAttempts.map((a) => a.runId));
  const runs = listBlueoceanRunJsons(root).filter((r) => !r.site || String(r.site).toUpperCase() === 'US');
  const latestRun = runs.at(-1) ?? null;
  let latestRunId = runId;
  if (!latestRunId && latestRun) {
    const match = usAttempts.find(
      (a) =>
        a.at === latestRun.generatedAt ||
        a.finishedAt === latestRun.generatedAt ||
        a.generatedAt === latestRun.generatedAt,
    );
    if (match) latestRunId = match.runId;
    else {
      const ts = Date.parse(latestRun.generatedAt);
      const near = usAttempts.find(
        (a) => Number.isFinite(ts - Date.parse(a.at)) && Math.abs(ts - Date.parse(a.at)) <= 5000,
      );
      if (near) latestRunId = near.runId;
    }
  }
  if (!latestRunId) {
    const last = usAttempts.filter((a) => typeof a.qualified === 'number').at(-1) ?? usAttempts.at(-1);
    latestRunId = last?.runId ?? null;
  }
  if (latestRunId) usRunIds.add(latestRunId);
  const latest = {};
  const historical = {};
  const historicalRunIds = new Set();
  let latestRows = 0;
  let historicalRows = 0;
  let ledgerFound = false;
  const ledgerFile = join(root, 'out/audit/call-ledger.jsonl');
  const cliLedgerRows = [];
  if (existsSync(ledgerFile)) {
    ledgerFound = true;
    for (const line of readFileSync(ledgerFile, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const isCli = String(row.tool ?? '').startsWith('cli:') || (row.transport === 'cli' && Boolean(row.endpoint));
      if (isCli) cliLedgerRows.push(row);
      if (row.runId === latestRunId) latestRows += 1;
      if (usRunIds.has(row.runId)) {
        historicalRows += 1;
        historicalRunIds.add(row.runId);
      }
      const tool = isCli ? null : (row.tool ?? (row.endpoint ? `cli:${row.endpoint}` : null));
      if (!tool || !row.runId) continue;
      if (row.runId === latestRunId) latest[tool] = (latest[tool] ?? 0) + 1;
      if (usRunIds.has(row.runId)) historical[tool] = (historical[tool] ?? 0) + 1;
    }
  }
  const cliAttr = attributeCliLedger(cliLedgerRows, {usRunIds, latestRunId, cliEndpointPlatforms});
  const warnings = [...cliAttr.warnings];
  if (latestRunId && latestRows === 0)
    warnings.push(`调用台账没有 runId=${latestRunId} 的记录，最近一轮实际调用列留空`);
  return {
    ledgerFound,
    latestRunId,
    latestRun,
    latest,
    latestRows,
    historical,
    historicalRows,
    latestCli: cliAttr.latestCli,
    historicalCli: cliAttr.historicalCli,
    cliStats: cliAttr.cliStats,
    historicalRuns: historicalRunIds.size,
    usAttempts: usAttempts.length,
    warnings,
  };
}

const CAP_NATIVE = Object.freeze({
  'market.seeds': ['category_search_from_product_name'],
  'market.categoryReport': ['category_report'],
  'market.categoryTopProducts': ['category_products'],
  'product.trend': ['product_trend'],
  'product.trafficTerms': ['product_traffic_terms'],
  'product.variations': ['product_variations'],
  'product.variationSalesTrend': ['variation_sales_trend'],
  'product.customersSay': ['product_customers_say'],
  'product.reviews': ['product_reviews'],
  'product.similarFeatures': ['similar_product_feature'],
  'keyword.detail': ['keyword_detail'],
  'cli.realtimeSerp': [
    'cli:KeywordSearchRealtimeRequest',
    'cli:KeywordSearchRealtimeRequestStatusQuery',
    'cli:KeywordSearchRealtimeRequestCollection',
  ],
  'cli.imageSimilar': [
    'cli:SimilarProductRealtimeRequest',
    'cli:SimilarProductRealtimeRequestStatusQuery',
    'cli:SimilarProductRealtimeRequestCollection',
  ],
  'cli.buyerQuestions': [
    'cli:AlexaQuestionsCollection',
    'cli:AlexaQuestionsCollectionStatusQuery',
    'cli:AlexaQuestionsCollectionResultQuery',
  ],
});

/** 蓝海源码中显式 guardedCall / cliCall / callCapability 调用点（只用于“条件可达”佐证，不冒充全静态调用图）。 */
export function scanBlueoceanCallSites({root = REPO_ROOT} = {}) {
  const files = [
    ...(existsSync(join(root, 'selection-engine/programs/blueocean.mjs'))
      ? [join(root, 'selection-engine/programs/blueocean.mjs')]
      : []),
    ...walkFiles(
      join(root, 'selection-engine/programs/blueocean'),
      (f) => f.endsWith('.mjs') && !f.includes('data-dictionary'),
    ),
  ];
  const sites = new Map();
  const unknownCaps = new Set();
  const add = (tool, file, line, via, platformHint = null) => {
    const rel = posix(relative(root, file));
    if (!sites.has(tool)) sites.set(tool, []);
    const list = sites.get(tool);
    if (!list.some((x) => x.file === rel && x.line === line && x.via === via))
      list.push({file: rel, line, via, ...(platformHint ? {platformHint} : {})});
  };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const lineAt = (idx) => text.slice(0, idx).split('\n').length;
    for (const m of text.matchAll(/guardedCall\(\s*['"]([a-z][a-z0-9_]+)['"]/g))
      add(m[1], file, lineAt(m.index), 'guardedCall');
    for (const m of text.matchAll(/cliCall\(\s*['"]([A-Za-z][A-Za-z0-9_]*)['"]/g)) {
      const tail = text.slice(m.index, m.index + 220);
      const domHint = tail.match(/domain\s*:\s*(\d+)/)?.[1];
      const platHint = tail.match(/platform\s*:\s*['"]([A-Za-z0-9_]+)['"]/)?.[1];
      const platformHint = platHint && CLI_DOMAINS[platHint] ? platHint : (cliDomainInfo(domHint)?.platform ?? null);
      add(`cli:${m[1]}`, file, lineAt(m.index), 'cliCall', platformHint);
    }
    for (const m of text.matchAll(/callCapability\([^,]+,\s*['"]([^'"]+)['"]/g)) {
      const natives = CAP_NATIVE[m[1]];
      if (!natives) {
        unknownCaps.add(m[1]);
        continue;
      }
      for (const native of natives) add(native, file, lineAt(m.index), `callCapability:${m[1]}`);
    }
  }
  return {sites, unknownCaps: [...unknownCaps].sort()};
}
