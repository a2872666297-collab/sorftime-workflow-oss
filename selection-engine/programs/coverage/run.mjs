// coverage/run.mjs — 全量覆盖扫描：把每个 MCP 工具、每个 CLI 端点各真调一次，记录结果。
//
// 审计只能证明"代码里提到了这个工具"，证明不了"这个接口真能调通、真能出数"。
// 这个程序按 mcp-plan.mjs / cli-plan.json 逐条发真实请求：
//   read    只读，直接跑；
//   task    异步任务提交（实时 SERP / 评论采集 / 图片搜索这类），提交后只查一次状态，不等结果；
//   write   会改账号的收藏夹（MCP 9 个 + CLI 6 个），默认不跑；--include-writes 时按"加 → 验 → 删"闭环，跑完恢复原样；
//   billing 订阅类（关键词/榜单/跟卖监控），会创建持续扣额度的任务，默认不跑，需要 --include-billing 明确同意。
//
// 每次 MCP 调用的原始返回由 guardedCall 自动追加 demo_raw.jsonl；CLI 的原始返回在这里补写（这是仓库硬规则）。
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, relative} from 'node:path';
import {guardedCall, startRun, stats as budgetStats, BudgetExceeded} from '../../platforms/core/budget.mjs';
import {repoRoot} from '../../platforms/core/mcp.mjs';
import {cliCall} from '../../platforms/core/cli.mjs';
import {MCP_PLAN, PROBE_KEYWORD} from './mcp-plan.mjs';

const CLI_PLAN = JSON.parse(readFileSync(new URL('./cli-plan.json', import.meta.url), 'utf8'));

/** 一条响应压成一句话（报告里看"有没有出数"，不把原始数据复制进报告） */
function sampleOf(res) {
  if (res === null || res === undefined) return '(空响应)';
  if (typeof res === 'string') return res.slice(0, 120);
  const s = JSON.stringify(res);
  const count = Array.isArray(res) ? res.length : Array.isArray(res?.data) ? res.data.length : null;
  return (count === null ? '' : `${count} 条 · `) + s.slice(0, 120);
}

/**
 * MCP 的"软错误"：工具把错误当正文返回（例如 "An error occurred invoking 'x'."），JSON-RPC 层不算失败。
 * 这类必须按 error 记，不然报告会把"接口报错"写成"跑通了"。"No data available." 是正常无数据，不算错。
 */
function classifyResponse(res) {
  if (typeof res === 'string' && /^An error occurred/i.test(res.trim()))
    return {status: 'error', error: res.trim().slice(0, 300)};
  if (typeof res === 'string' && /^No (relevant )?data available\.?$/i.test(res.trim()))
    return {status: 'nodata', note: res.trim()};
  return {status: 'ok'};
}

function summarize(items) {
  const stats = {};
  for (const it of items) stats[it.status] = (stats[it.status] ?? 0) + 1;
  return stats;
}

/** 写接口的探针清理：只清理这次真的加过探针的平台（幂等；删不到也是正常结果） */
async function cleanupMcpProbes(call, items, log) {
  const touched = new Set(
    items
      .filter((x) => x.tool === 'favorite_keyword' && x.status === 'ok')
      .map((x) => x.tool.replace('favorite_keyword', '')),
  );
  const dels = MCP_PLAN.filter(
    (p) => p.tool.endsWith('del_favorite_keyword') && touched.has(p.tool.replace('del_favorite_keyword', '')),
  );
  for (const d of dels) {
    try {
      const res = await call(d.tool, d.args);
      items.push({...d, status: 'cleanup', note: '探针清理', sample: sampleOf(res)});
      log(`cleanup ${d.tool} 已执行`);
    } catch (err) {
      items.push({
        ...d,
        status: 'cleanup-error',
        note: '探针清理失败，需人工确认',
        error: String(err?.message ?? err).slice(0, 200),
      });
    }
  }
}

/**
 * 跑一遍全部 MCP 工具。
 * @param {{only?:string[]|null, includeWrites?:boolean, maxCalls?:number, call?:Function, log?:Function}} [opts]
 */
export async function runMcpSweep({
  only = null,
  includeWrites = false,
  maxCalls = 200,
  call = guardedCall,
  log = () => {},
} = {}) {
  startRun({label: 'coverage:mcp', maxCalls});
  const items = [];
  let stopped = false;
  for (const item of MCP_PLAN) {
    if (only && !only.includes(item.tool)) continue;
    if (stopped) {
      items.push({...item, status: 'skipped', note: '额度用完，未跑'});
      continue;
    }
    if (item.kind === 'write' && !includeWrites) {
      items.push({...item, status: 'skipped', note: '写操作默认不跑（--include-writes 才跑）'});
      continue;
    }
    if (item.kind === 'billing' && !includeWrites) {
      items.push({...item, status: 'skipped', note: '订阅类会持续扣额度，默认不跑'});
      continue;
    }
    const t0 = Date.now();
    try {
      const res = await call(item.tool, item.args);
      const cls = classifyResponse(res);
      items.push({
        ...item,
        status: cls.status,
        ms: Date.now() - t0,
        error: cls.error,
        note: cls.note,
        sample: sampleOf(res),
      });
      log(
        `${cls.status === 'ok' ? 'ok  ' : cls.status === 'nodata' ? '无数据' : '软错'} ${item.tool} · ${sampleOf(res)}`,
      );
    } catch (err) {
      const msg = String(err?.message ?? err);
      const status = err instanceof BudgetExceeded || err?.name === 'BudgetExceeded' ? 'budget' : 'error';
      items.push({...item, status, ms: Date.now() - t0, error: msg.slice(0, 300)});
      log(`${status === 'budget' ? '预算 ' : '出错 '}${item.tool} · ${msg.slice(0, 140)}`);
      if (status === 'budget') stopped = true;
    }
  }
  if (includeWrites && !stopped) await cleanupMcpProbes(call, items, log);
  return {
    channel: 'mcp',
    ranAt: new Date().toISOString(),
    includeWrites,
    items,
    stats: summarize(items),
    budget: budgetStats(),
  };
}

/**
 * CLI 调用留痕：硬规则要求每次 CLI 调用的原始返回都留底。
 * 小响应直接进 demo_raw.jsonl；**超过 2MB 的**（类目树这类，单条 1–10MB）把原始 JSON 写到
 * series/<平台>/data/raw/<日期>/ 下，demo_raw 里追加 "rawRef + 字节数 + sha256" 的引用行——
 * 原始字节一个不少，只是不把 10MB 塞进同一个 jsonl（否则这个文件很快会超过 GitHub 的 100MB 上限）。
 */
function appendCliRaw(endpoint, params, domain, response, rawPath, platform) {
  try {
    const text = JSON.stringify(response ?? null);
    if (text.length <= 2_000_000) {
      appendFileSync(
        rawPath,
        JSON.stringify({
          collectedAt: new Date().toISOString(),
          tool: `cli:${endpoint}`,
          args: params,
          domain,
          response,
        }) + '\n',
      );
      return null;
    }
    const day = new Date().toISOString().slice(0, 10);
    const dir = join(repoRoot, 'series', platform, 'data', 'raw', day);
    mkdirSync(dir, {recursive: true});
    const file = join(dir, `cli-${endpoint}-${domain}.json`);
    writeFileSync(file, text + '\n');
    appendFileSync(
      rawPath,
      JSON.stringify({
        collectedAt: new Date().toISOString(),
        tool: `cli:${endpoint}`,
        args: params,
        domain,
        rawRef: relative(repoRoot, file),
        bytes: text.length,
        sha256: createHash('sha256').update(text).digest('hex'),
      }) + '\n',
    );
    return file;
  } catch (err) {
    console.error('[coverage] CLI 留痕写入失败', endpoint, String(err?.message ?? err));
    return null;
  }
}

/** CLI 计划里的文档名 → 平台目录名（大响应留底要用） */
const CLI_FILE_PLATFORM = {
  '1688-api.md': 'ali1688',
  'account.md': 'amazon',
  'amazon-ai-api.md': 'amazon',
  'amazon-alexa-api.md': 'amazon',
  'amazon-category-api.md': 'amazon',
  'amazon-keyword-api.md': 'amazon',
  'amazon-monitoring-api.md': 'amazon',
  'amazon-patent-api.md': 'amazon',
  'amazon-product-api.md': 'amazon',
  'shopee-api.md': 'shopee',
  'social-api.md': 'social',
  'temu-api.md': 'temu',
  'tiktok-api.md': 'tiktok',
  'walmart-api.md': 'walmart',
};

/**
 * 跑一遍全部 CLI 端点（151 个平台×端点组合）。
 * @param {{only?:string[]|null, includeWrites?:boolean, includeBilling?:boolean, maxCalls?:number,
 *          call?:Function, log?:Function, rawPath?:string}} [opts]
 */
export async function runCliSweep({
  only = null,
  includeWrites = false,
  includeBilling = false,
  maxCalls = 160,
  call = cliCall,
  log = () => {},
  rawPath = process.env.SORFTIME_RAW_LOG ?? join(repoRoot, 'demo_raw.jsonl'),
} = {}) {
  const items = [];
  let stopped = false;
  for (const p of CLI_PLAN) {
    if (only && !only.includes(p.endpoint)) continue;
    const tag = `${p.endpoint}@${p.domain}`;
    if (stopped) {
      items.push({...p, status: 'skipped', note: '调用上限用完，未跑'});
      continue;
    }
    if (items.filter((x) => x.status !== 'skipped').length >= maxCalls) {
      stopped = true;
      items.push({...p, status: 'skipped', note: '调用上限用完，未跑'});
      continue;
    }
    if ((p.kind === 'write' && !includeWrites) || (p.kind === 'billing' && !includeBilling)) {
      items.push({
        ...p,
        status: 'skipped',
        note: p.kind === 'write' ? '写操作默认不跑（--include-writes）' : '订阅类会持续扣额度（--include-billing）',
      });
      continue;
    }
    const t0 = Date.now();
    try {
      const body = call(p.endpoint, p.params, {domain: p.domain, timeoutMs: 240000});
      appendCliRaw(p.endpoint, p.params, p.domain, body, rawPath, CLI_FILE_PLATFORM[p.file] ?? 'misc');
      const code = body?.Code ?? body?.code ?? null;
      const okCode = code === 0 || code === '0' || code === null;
      const d = body?.Data ?? body?.data;
      items.push({
        ...p,
        status: okCode ? 'ok' : 'error',
        ms: Date.now() - t0,
        code,
        message: body?.Message ?? body?.message ?? null,
        consumed: body?.RequestConsumed ?? null,
        left: body?.RequestLeft ?? null,
        sample: sampleOf(d),
      });
      log(
        `${okCode ? 'ok  ' : '业务错'} ${tag} · ${sampleOf(d)}${okCode ? '' : `（${body?.Message ?? body?.message ?? code}）`}`,
      );
    } catch (err) {
      items.push({...p, status: 'error', ms: Date.now() - t0, error: String(err?.message ?? err).slice(0, 300)});
      log(`出错 ${tag} · ${String(err?.message ?? err).slice(0, 140)}`);
    }
  }
  return {
    channel: 'cli',
    ranAt: new Date().toISOString(),
    includeWrites,
    includeBilling,
    items,
    stats: summarize(items),
  };
}

/** 结果 → Markdown 报告 */
export function renderCoverageReport(results) {
  const L = ['# 全量接口覆盖报告', ''];
  for (const r of results) {
    const name = r.channel === 'mcp' ? 'MCP 工具' : 'CLI 端点（平台 × 端点）';
    L.push(`## ${name}`, '');
    L.push(
      `共 ${r.items.length} 条：${Object.entries(r.stats)
        .map(([k, v]) => `${k} ${v}`)
        .join('｜')}`,
      '',
    );
    const bad = r.items.filter((x) => ['error', 'cleanup-error'].includes(x.status));
    const skipped = r.items.filter((x) => x.status === 'skipped');
    if (bad.length) {
      L.push('### 报错的', '', '| 接口 | 平台/域 | 错误 |', '| --- | --- | --- |');
      for (const b of bad)
        L.push(
          `| ${b.tool ?? b.endpoint} | ${b.platform ?? b.domain ?? ''} | ${(b.error ?? b.message ?? '').replace(/\|/g, '\\|').slice(0, 160)} |`,
        );
      L.push('');
    }
    if (skipped.length) {
      L.push('### 没跑的', '');
      const byNote = {};
      for (const s of skipped) (byNote[s.note] ??= []).push(s.tool ?? s.endpoint);
      for (const [note, names] of Object.entries(byNote)) L.push(`- ${note}：${names.join('、')}`);
      L.push('');
    }
    L.push('<details><summary>逐条结果</summary>', '', '| 接口 | 状态 | 结果 |', '| --- | --- | --- |');
    for (const it of r.items) {
      const cell = (it.sample ?? it.error ?? it.note ?? '').replace(/\|/g, '\\|').slice(0, 160);
      L.push(`| ${it.tool ?? it.endpoint} | ${it.status} | ${cell} |`);
    }
    L.push('', '</details>', '');
  }
  return L.join('\n');
}

/** 把一次扫描的 JSON + Markdown 落到 out/coverage/<day>/；按通道分开存，互不覆盖 */
export function writeCoverage(results, {day, outDir = join(repoRoot, 'out/coverage', day), name = null} = {}) {
  mkdirSync(outDir, {recursive: true});
  const base = name ? `coverage-${name}` : 'coverage';
  const jsonPath = join(outDir, `${base}.json`);
  writeFileSync(jsonPath, JSON.stringify({ranAt: new Date().toISOString(), results}, null, 1) + '\n');
  const mdPath = join(outDir, `${base}.md`);
  writeFileSync(mdPath, renderCoverageReport(results) + '\n');
  return {jsonPath, mdPath};
}

export {CLI_PLAN, MCP_PLAN, PROBE_KEYWORD};
