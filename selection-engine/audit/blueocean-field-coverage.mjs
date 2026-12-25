#!/usr/bin/env node
// blueocean-field-coverage.mjs — 离线生成“MCP/CLI 回包字段 → 蓝海消费位置”覆盖矩阵（0 接口调用、0 积分）
// 用法：node selection-engine/audit/blueocean-field-coverage.mjs [--out-json=out/audit/blueocean-field-coverage.json]
//   [--out-md=docs/蓝海字段覆盖矩阵.md] [--run-id=<runId>] [--cli-resources=<dir>] [--no-series]
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';

import {
  REPO_ROOT,
  loadCallEvidence,
  loadToolUniverse,
  scanBlueoceanCallSites,
  scanRawLogs,
  scanSeriesFiles,
} from './blueocean-field-coverage/sources.mjs';
import {buildSourceIndex} from './blueocean-field-coverage/source-index.mjs';
import {
  collectResponseFields,
  createFieldAccumulator,
  finalizeFields,
  isPlainObject,
  mergeDocFields,
} from './blueocean-field-coverage/paths.mjs';
import {buildDictionaryRules, classifyField, CURATED_RULES} from './blueocean-field-coverage/rules.mjs';
import {buildEndpointUniverse} from './blueocean-field-coverage/identity.mjs';
import {
  dropContainerRows,
  ensureEndpoint,
  isNonDataResponse,
  normalizeResponseForChannel,
  siteOfArgs,
} from './blueocean-field-coverage/matrix-helpers.mjs';
import {POSITIONAL_LABELS} from './blueocean-field-coverage/rules-data.mjs';
import {renderCoverageMarkdown, summarizeMatrix} from './blueocean-field-coverage/report.mjs';
import {buildRecommendations} from './blueocean-field-coverage/recommendations.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

const DEFAULT_JSON = 'out/audit/blueocean-field-coverage.json';
const DEFAULT_MD = 'docs/蓝海字段覆盖矩阵.md';

export async function buildCoverageMatrix(opts = {}) {
  const root = opts.root ?? REPO_ROOT;
  const includeSeries = opts.includeSeries !== false;
  const strictEvidence = opts.strictEvidence !== false;
  const universe = loadToolUniverse({root, cliResourcesDir: opts.cliResourcesDir ?? null});
  const {endpoints, endpointPlatformMap} = buildEndpointUniverse(universe);
  const {stateOf, handleRecord} = createCoverageCollector(endpoints, endpointPlatformMap, universe);

  const rawStats = await scanRawLogs({root, onRecord: handleRecord, stats: {}});
  const seriesStats = includeSeries
    ? scanSeriesFiles({root, mcpNames: universe.mcpNames, onRecord: handleRecord, stats: {}})
    : {files: 0, records: 0, skipped: 0, parseErrors: 0, disabled: true};

  // CLI 本地文档字段：观察到的端点对齐到真实路径，未观察到的端点保留 docOnly 字段（valueCount=0）
  mergeCliDocFields(endpoints, stateOf);

  const cliEndpointPlatforms = buildCliEndpointPlatforms(endpoints);
  const calls = loadCallEvidence({root, runId: opts.runId ?? null, cliEndpointPlatforms});
  const staticCalls = scanBlueoceanCallSites({root});
  const dictRules = buildDictionaryRules();
  const sourceIndex = opts.sourceIndex ?? buildSourceIndex({root});
  if (strictEvidence && sourceIndex.files > 0) validateCuratedEvidence(sourceIndex);

  const {endpointSummaries, fields} = summarizeCoverageEndpoints({
    endpoints,
    stateOf,
    calls,
    staticCalls,
    cliEndpointPlatforms,
    dictRules,
    sourceIndex,
  });
  endpointSummaries.sort((a, b) => a.key.localeCompare(b.key));
  fields.sort((a, b) => a.endpointKey.localeCompare(b.endpointKey) || a.fieldPath.localeCompare(b.fieldPath));

  const summary = summarizeMatrix({
    endpoints: endpointSummaries,
    fields,
    calls,
    rawStats,
    seriesStats,
    universe,
    sourceIndex,
  });
  const matrix = {
    schema: 'blueocean-field-coverage/v1',
    generatedAt: new Date().toISOString(),
    inputs: {
      rootLabel: '.',
      toolSnapshot: universe.snapshotFile,
      cliResources: universe.resourcesLabel,
      latestRun: calls.latestRun,
      latestRunId: calls.latestRunId,
      latestRunLedgerRows: calls.latestRows,
      historicalUsRuns: calls.historicalRuns,
      historicalLedgerRows: calls.historicalRows,
      rawLogStats: rawStats,
      seriesStats,
      sourceFilesIndexed: sourceIndex.files,
      dictionaryEntries: dictRules.length,
      caveats: [
        '字段来自本机离线留痕 + series 快照 + 本地接口文档；未观测到回包的端点字段未展开，不能当作“0 个字段”。',
        '“参与判断”只覆盖已核字典/源码规则；静态回退只证明同端点范围内出现字段名，不冒充完整数据流。',
        '字段数占比是盘点口径，不代表字段价值、调用成本或利润贡献；未观测端点不在字段分母里。',
        '无表头位置数组保留 colN 位置名；未定义列义标“未标注”，不猜含义。',
        'CLI 本地文档按平台×端点解析；部分端点字段表在引用类型文档（data-types）或散文中，未展开叶子字段不等于无文档。',
        'CLI 台账按平台×端点配对归属；无 runId 可归属或同名缺 domain 定不了平台的调用不计入具体平台。domain 缺失/未知的跨平台同名记录归 cli:unknown，不混入任一平台。',
      ],
    },
    summary,
    endpoints: endpointSummaries,
    fields,
  };
  matrix.recommendations = buildRecommendations(matrix);
  return matrix;
}

function createCoverageCollector(endpoints, endpointPlatformMap, universe) {
  const states = new Map();
  const stateOf = (key) => {
    if (!states.has(key)) {
      states.set(key, {
        acc: createFieldAccumulator(),
        observedSamples: 0,
        rawSamples: 0,
        seriesSamples: 0,
        fallbackSamples: 0,
        nonUsSamples: 0,
        emptySamples: 0,
        envelopeKeys: new Set(),
        payloadShapes: new Set(),
      });
    }
    return states.get(key);
  };
  const handleRecord = (rec) => {
    if (!rec?.tool) return;
    const tool = String(rec.tool);
    const isFallback = tool.startsWith('cli-fallback:');
    const {ep, key} = ensureEndpoint(endpoints, endpointPlatformMap, universe.cliDocs, rec);
    const st = stateOf(key);
    const channel = ep.channel;
    if (ep.scope === 'in_scope' && channel === 'mcp' && !isFallback) {
      const site = siteOfArgs(rec.args);
      if (site && site !== 'US' && ep.platform === 'amazon') {
        st.nonUsSamples += 1;
        return;
      }
    }
    if (isNonDataResponse(rec.response)) {
      st.emptySamples += 1;
      if (rec.fromSeries) st.seriesSamples += 1;
      else st.rawSamples += 1;
      return;
    }
    const response = normalizeResponseForChannel(rec.response, channel);
    const result = collectResponseFields(st.acc, response, {channel});
    if (result.emptyResponse) {
      st.emptySamples += 1;
    } else {
      st.observedSamples += 1;
      st.payloadShapes.add(result.payloadShape);
    }
    if (rec.fromSeries) st.seriesSamples += 1;
    else st.rawSamples += 1;
    if (isFallback) {
      st.fallbackSamples += 1;
      ep.fallbackSamples = (ep.fallbackSamples ?? 0) + 1;
    }
    for (const k of result.envelopeKeys) st.envelopeKeys.add(k);
    if (channel === 'mcp' && isPlainObject(response) && isPlainObject(response.doc)) {
      mergeDocFields(st.acc, response.doc, {
        rootPath: result.rootPath || 'data',
        dataShape: result.payloadShape,
        envelopeKeys: result.envelopeKeys,
      });
    }
  };
  return {stateOf, handleRecord};
}

function mergeCliDocFields(endpoints, stateOf) {
  for (const [key, ep] of endpoints) {
    if (ep.channel !== 'cli' || !ep.doc?.fields?.size) continue;
    const st = stateOf(key);
    const shapes = [...st.payloadShapes];
    const dataShape = shapes.includes('array') ? 'array' : shapes.includes('object') ? 'object' : 'none';
    mergeDocFields(st.acc, ep.doc.fields, {rootPath: 'Data', dataShape, envelopeKeys: [...st.envelopeKeys]});
  }
}

function buildCliEndpointPlatforms(endpoints) {
  const cliEndpointPlatforms = new Map();
  for (const ep of endpoints.values()) {
    if (ep.channel !== 'cli' || ep.platform === 'unknown') continue;
    if (!cliEndpointPlatforms.has(ep.endpoint)) cliEndpointPlatforms.set(ep.endpoint, new Set());
    cliEndpointPlatforms.get(ep.endpoint).add(ep.platform);
  }
  return cliEndpointPlatforms;
}

function summarizeCoverageEndpoints({
  endpoints,
  stateOf,
  calls,
  staticCalls,
  cliEndpointPlatforms,
  dictRules,
  sourceIndex,
}) {
  const endpointSummaries = [];
  const fields = [];
  for (const [key, ep] of endpoints) {
    const st = stateOf(key);
    const {summary, classified} = summarizeCoverageEndpoint({
      key,
      ep,
      st,
      calls,
      staticCalls,
      cliEndpointPlatforms,
      dictRules,
      sourceIndex,
    });
    fields.push(...classified);
    endpointSummaries.push(summary);
  }
  return {endpointSummaries, fields};
}

function summarizeCoverageEndpoint({key, ep, st, calls, staticCalls, cliEndpointPlatforms, dictRules, sourceIndex}) {
  const scopedData = ep.scope === 'in_scope' || ep.scope === 'other_blueocean_site';
  const latestCalls = ep.channel === 'cli' ? (calls.latestCli?.[ep.key] ?? 0) : (calls.latest[ep.ledgerTool] ?? 0);
  const historicalCalls =
    ep.channel === 'cli' ? (calls.historicalCli?.[ep.key] ?? 0) : (calls.historical[ep.ledgerTool] ?? 0);
  const rawStatic = staticCalls.sites.get(ep.ledgerTool) ?? [];
  const staticSites =
    ep.channel === 'cli'
      ? rawStatic.filter((s) =>
          s.platformHint ? s.platformHint === ep.platform : (cliEndpointPlatforms.get(ep.endpoint)?.size ?? 0) <= 1,
        )
      : rawStatic;
  let support = 'not_applicable';
  if (scopedData) {
    if (latestCalls > 0) support = 'latest';
    else if (historicalCalls > 0) support = 'historical';
    else if (staticSites.length > 0) support = 'conditional';
    else support = 'none';
  }
  const supportLabel =
    support === 'latest'
      ? `最近一轮实际调用（台账 ${latestCalls} 次）`
      : support === 'historical'
        ? `历史蓝海轮调用过（台账 ${historicalCalls} 次，最近一轮未调）`
        : support === 'conditional'
          ? `代码条件可达，最近未调用（默认关/按需开关）`
          : support === 'none'
            ? '未见于蓝海实跑/调用台账或显式调用点'
            : ep.scopeReason;
  const epWithSupport = {...ep, support, supportLabel, latestCalls, historicalCalls, staticCallSites: staticSites};
  const rawFields = dropContainerRows(finalizeFields(st.acc));
  const labels = POSITIONAL_LABELS[ep.toolName] ?? null;
  const classified = rawFields.map((f) =>
    classifyCoverageField({key, f, labels, epWithSupport, support, supportLabel, dictRules, sourceIndex}),
  );
  const byRole = {};
  const byTag = {gate: 0, rank: 0, accounting: 0, patent: 0, demand: 0, report: 0, link: 0, meta: 0};
  let decisionFields = 0;
  for (const r of classified) {
    byRole[r.primaryRole] = (byRole[r.primaryRole] ?? 0) + 1;
    for (const t of Object.keys(byTag)) if (r.tags[t]) byTag[t] += 1;
    if (r.hasDecisionImpact) decisionFields += 1;
  }
  const endpointNote = endpointNoteOf(ep, st, classified);
  const summary = {
    key,
    channel: ep.channel,
    toolName: ep.toolName,
    displayName: ep.channel === 'mcp' ? ep.toolName : `cli:${ep.endpoint}`,
    endpoint: ep.endpoint,
    platform: ep.platform,
    siteScope: ep.siteScope,
    scope: ep.scope,
    scopeReason: ep.scopeReason,
    support,
    supportLabel,
    latestCalls,
    historicalCalls,
    staticCallSites: staticSites,
    observedSamples: st.observedSamples,
    rawSamples: st.rawSamples,
    seriesSamples: st.seriesSamples,
    fallbackSamples: st.fallbackSamples,
    nonUsSamples: st.nonUsSamples,
    emptySamples: st.emptySamples,
    envelopeKeys: [...st.envelopeKeys].sort(),
    creditsDocumented: ep.doc?.credits ?? null,
    docFiles: ep.doc?.files ?? [],
    hasDocSection: Boolean(ep.doc),
    fieldCount: classified.length,
    observedFieldCount: classified.filter((x) => x.observed).length,
    docOnlyFieldCount: classified.filter((x) => !x.observed).length,
    decisionFieldCount: decisionFields,
    byRole,
    byTag,
    note: endpointNote,
  };
  return {summary, classified};
}

function classifyCoverageField({key, f, labels, epWithSupport, support, supportLabel, dictRules, sourceIndex}) {
  const positionLabel = f.positional ? (labels?.[f.positionIndex] ?? '未标注（无表头位置列，蓝海未定义列义）') : null;
  const c = classifyField({endpoint: epWithSupport, field: f, dictRules, sourceIndex});
  return {
    id: `${key}::${f.path}`,
    ...c,
    endpointSupport: support,
    supportLabel,
    endpointScopeReason: epWithSupport.scopeReason,
    observed: !f.docOnly,
    valueCount: f.valueCount,
    nonNullCount: f.nonNullCount,
    nullCount: f.nullCount,
    zeroCount: f.zeroCount,
    sentinelCount: f.sentinelCount,
    emptyArrayCount: f.emptyArrayCount,
    types: f.types,
    samples: f.samples,
    description: f.description,
    descriptionSource: f.descriptionSource,
    positional: f.positional,
    positionIndex: f.positionIndex,
    positionLabel,
  };
}

function endpointNoteOf(ep, st, classified) {
  if (classified.length === 0) {
    const cliNote = ep.doc
      ? '本地有该端点文档章节（字段表在引用类型文档或仅声明根容器），未展开出叶子字段（不等于无文档或0字段）'
      : '本地未解析到该端点的文档章节，字段未展开（不等于没有字段）';
    return ep.channel === 'mcp'
      ? '本机离线留痕无有效回包，且离线快照无 MCP 字段 schema：字段未展开（不等于0字段）'
      : cliNote;
  }
  if (st.observedSamples === 0) {
    return '字段仅来自本地接口文档（docOnly，valueCount=0），本机没有有效回包可验证';
  }
  if (st.observedSamples > 0 && classified.some((x) => x.docOnly)) {
    return '含本地文档声明但本机回包未观测到的字段（docOnly，valueCount=0）';
  }
  return '';
}

function validateCuratedEvidence(sourceIndex) {
  const missing = [];
  for (const rule of CURATED_RULES) {
    if (!Object.values(rule.tags ?? {}).some(Boolean)) continue;
    const areas = rule.evidenceAreas ?? null;
    const tokens = rule.evidenceTokens ?? [];
    const any = sourceIndex.findEvidence(tokens, {areas: areas ?? undefined, limit: 1});
    if (!any.length) missing.push(rule.id);
  }
  if (missing.length) {
    throw new Error(`消费规则的源码证据找不到（规则或代码漂移）：${missing.join(', ')}`);
  }
}

export function writeCoverageOutputs(matrix, {root = REPO_ROOT, outJson = DEFAULT_JSON, outMd = DEFAULT_MD} = {}) {
  const jsonPath = resolve(root, outJson);
  const mdPath = resolve(root, outMd);
  mkdirSync(dirname(jsonPath), {recursive: true});
  mkdirSync(dirname(mdPath), {recursive: true});
  const jsonText = JSON.stringify(matrix, null, 2) + '\n';
  writeFileSync(jsonPath, jsonText);
  const md = renderCoverageMarkdown(matrix, {
    jsonRel: outJson.replace(/\\/g, '/'),
    jsonSha256: hashText(jsonText),
    command: `node selection-engine/audit/blueocean-field-coverage.mjs --out-json=${outJson.replace(/\\/g, '/')} --out-md=${outMd.replace(/\\/g, '/')}`,
  });
  writeFileSync(mdPath, md);
  return {jsonPath, mdPath, jsonBytes: Buffer.byteLength(jsonText), mdBytes: Buffer.byteLength(md)};
}

function hashText(text) {
  return createHash('sha256').update(text).digest('hex');
}

function parseArgs(argv) {
  const opts = {
    outJson: DEFAULT_JSON,
    outMd: DEFAULT_MD,
    runId: null,
    cliResourcesDir: null,
    includeSeries: true,
    quiet: false,
  };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--no-series') opts.includeSeries = false;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg.startsWith('--out-json=')) opts.outJson = arg.slice('--out-json='.length);
    else if (arg.startsWith('--out-md=')) opts.outMd = arg.slice('--out-md='.length);
    else if (arg.startsWith('--run-id=')) opts.runId = arg.slice('--run-id='.length);
    else if (arg.startsWith('--cli-resources=')) opts.cliResourcesDir = arg.slice('--cli-resources='.length);
    else {
      const err = new Error(`不认识的参数：${arg}（用 --help 看用法）`);
      err.code = 'BAD_ARGS';
      throw err;
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        '离线生成蓝海字段覆盖矩阵（只读本地留痕/文档，不调接口、0 积分）',
        '用法：node selection-engine/audit/blueocean-field-coverage.mjs [选项]',
        `  --out-json=<path>   JSON 全量矩阵（默认 ${DEFAULT_JSON}）`,
        `  --out-md=<path>     Markdown 阅读版（默认 ${DEFAULT_MD}）`,
        '  --run-id=<runId>    指定“最近一轮”runId（默认按 attempts/最新输出自动识别）',
        '  --cli-resources=<dir> 指定 sorftime-cli resources 文档目录（离线读取）',
        '  --no-series         不扫 series/**/data/raw 快照（只扫 demo_raw）',
        '  --quiet             只打印产物路径，不打印摘要',
      ].join('\n'),
    );
    return;
  }
  const matrix = await buildCoverageMatrix({
    runId: opts.runId,
    cliResourcesDir: opts.cliResourcesDir,
    includeSeries: opts.includeSeries,
  });
  const out = writeCoverageOutputs(matrix, {outJson: opts.outJson, outMd: opts.outMd});
  if (!opts.quiet) {
    const s = matrix.summary;
    console.log(
      `离线字段覆盖矩阵已生成：US 蓝海在范围端点 ${s.endpoints.inScopeTotal} 个｜业务字段 ${s.fields.inScopeTotal} 个（已观测 ${s.fields.inScopeObserved}，仅文档 ${s.fields.inScopeDocOnly}）｜参与硬门/排序/算账/专利 ${s.fields.decisionImpact}｜未消费 ${s.fields.unconsumed}｜未确认 ${s.fields.unconfirmed}`,
    );
    console.log(`JSON：${relative(REPO_ROOT, out.jsonPath)}（${out.jsonBytes} 字节）`);
    console.log(`Markdown：${relative(REPO_ROOT, out.mdPath)}（${out.mdBytes} 字节）`);
  }
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(err?.code === 'BAD_ARGS' ? 2 : 1);
  });
}
