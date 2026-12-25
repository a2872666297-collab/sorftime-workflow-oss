// tool-usage.mjs — 接口使用审计：一册 MCP 工具（数量以工具清单快照为准），哪些代码里接了、哪些真调用过、哪些没接。
//
// 归属以代码为准："接上了"不等于"用上了"——一个工具只有同时满足
// "程序源码里有它的调用"和"原始留痕里真调过"才算在用。
//
// 三个数各有出处，不许互相顶替：
//   工具清单  docs/mcp-tools-snapshot.json（tools/list 现读落盘；--live 刷新）
//   代码引用  扫 selection-engine 源码里的字符串字面量（不含测试与夹具）
//   调用次数  仓库根 demo_raw.jsonl（每次真实调用的原始留痕）
// 用法（仓库根目录）：
//   node selection-engine/audit/tool-usage.mjs             审计并重写 docs/接口总表.md
//   node selection-engine/audit/tool-usage.mjs --live      先刷新工具清单再审计（只调 tools/list，不花业务额度）
import {existsSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';

import {listTools, repoRoot} from '../platforms/core/mcp.mjs';
import {readRawLinesSync} from './raw-log-store.mjs';
import {countFamilies} from './tool-counts.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

const SNAPSHOT = join(repoRoot, 'docs', 'mcp-tools-snapshot.json');
const OUT = join(repoRoot, 'docs', '接口总表.md');
/** 扫哪些目录找"代码引用"；夹具、测试、留痕不算 */
const SOURCE_DIRS = ['platforms', 'programs', 'economics', 'analyzers', 'compliance', 'local'];

/** 递归列出目录下的源码文件（跳过夹具、测试、临时目录） */
export function listSourceFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (['fixtures', 'node_modules'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listSourceFiles(p));
    else if (/\.(mjs|js)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

/** 源码里以字符串字面量出现这个工具名的文件（相对 selection-engine 的路径） */
export function referencingFiles(tool, files) {
  const needles = [`'${tool}'`, `"${tool}"`];
  return files.filter((f) => {
    const text = readFileSync(f, 'utf8');
    return needles.some((n) => text.includes(n));
  });
}

/** 原始留痕里每个工具真调过几次 */
export function callCounts(rawLog) {
  const counts = new Map();
  // 留痕已按日 / 按 run 切成多份：导出函数是同步的（签名不变），走同步入口；没有留痕时一条也不产出
  for (const line of readRawLinesSync({rawPath: rawLog})) {
    try {
      const o = JSON.parse(line);
      if (o?.tool) counts.set(o.tool, (counts.get(o.tool) ?? 0) + 1);
    } catch {
      // 坏行跳过：留痕文件尾部可能正在写
    }
  }
  return counts;
}

/** 三档：在用（接了也调过）/ 接了没调过 / 没接 */
export function classify({referenced, called}) {
  if (!referenced.length) return '没接';
  return called > 0 ? '在用' : '接了没调过';
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--live')) {
    const tools = await listTools();
    writeFileSync(
      SNAPSHOT,
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          count: tools.length,
          source: 'tools/list',
          tools: tools.map((t) => ({name: t.name, description: String(t.description ?? '').slice(0, 200)})),
        },
        null,
        1,
      ) + '\n',
    );
  }
  if (!existsSync(SNAPSHOT)) throw new Error(`没有工具清单快照 ${relative(repoRoot, SNAPSHOT)}：先跑 --live`);
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  const tools = (snapshot.tools ?? []).map((t) => t.name).sort();
  const engine = join(repoRoot, 'selection-engine');
  const files = SOURCE_DIRS.flatMap((d) => listSourceFiles(join(engine, d)));
  const counts = callCounts(join(repoRoot, 'demo_raw.jsonl'));
  const rows = tools.map((tool) => {
    const referenced = referencingFiles(tool, files).map((f) => relative(engine, f).split('\\').join('/'));
    const called = counts.get(tool) ?? 0;
    return {tool, family: family(tool), referenced, called, status: classify({referenced, called})};
  });
  const tally = {};
  for (const r of rows) tally[r.status] = (tally[r.status] ?? 0) + 1;

  // 生产调用（2026-12-07 加）：以调用台账的 label 为准，排掉覆盖验证 / 探路 / 冒烟 / 测试。
  // "留痕里调过"不等于"工作流用了"——全量覆盖之后每个工具都调过，只有台账能分开。
  const ledgerFile = join(repoRoot, 'out', 'audit', 'call-ledger.jsonl');
  const prodCounts = new Map();
  if (existsSync(ledgerFile)) {
    for (const line of readFileSync(ledgerFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (!o?.tool || !o.label) continue;
        if (/cover|probe|tool-|smoke|test/i.test(o.label)) continue;
        prodCounts.set(o.tool, (prodCounts.get(o.tool) ?? 0) + 1);
      } catch {
        // 坏行跳过
      }
    }
  }
  for (const r of rows) r.prod = prodCounts.get(r.tool) ?? 0;
  const prodUsed = rows.filter((r) => r.prod > 0).map((r) => r.tool);
  const prodMissing = tools.filter((t) => !prodUsed.includes(t));

  // 把"覆盖验证"和"工作流真用"分开算，别让全量覆盖把口径吹大：
  //   生产引用 = 除 programs/coverage 之外的源码
  //   工作流真用过 = 生产引用 且 覆盖开始前留痕里真调过（之后所有工具都有覆盖调用，不能再用来判断）
  const rel = (f) => relative(engine, f).split('\\').join('/');
  const prodFiles = files.filter((f) => !rel(f).startsWith('programs/coverage/'));
  const prodRef = tools.filter((tool) => referencingFiles(tool, prodFiles).length > 0);
  const coverageOnly = tools.filter(
    (tool) => referencingFiles(tool, files).length > 0 && referencingFiles(tool, prodFiles).length === 0,
  );
  const COVERAGE_START = '2026-11-27T03:34:00.000Z';
  const preCoverage = new Set();
  for (const line of readRawLinesSync({rawPath: join(repoRoot, 'demo_raw.jsonl')})) {
    try {
      const r = JSON.parse(line);
      if (r.tool && !r.tool.startsWith('cli:') && (r.collectedAt ?? '') < COVERAGE_START) preCoverage.add(r.tool);
    } catch {
      // 尾部正在写的坏行跳过
    }
  }
  const workflowUsed = prodRef.filter((t) => preCoverage.has(t));

  const L = [];
  L.push('# Sorftime 接口总表（由代码与留痕生成，别手改）');
  L.push('');
  L.push(
    `> 生成：\`node selection-engine/audit/tool-usage.mjs\`（工具清单快照 ${snapshot.capturedAt ?? '?'}，共 **${tools.length} 个** MCP 工具；调用次数来自仓库根 \`demo_raw.jsonl\` 的原始留痕）。`,
  );
  L.push(
    `> 三档：**在用** ${tally['在用'] ?? 0} 个（程序源码里有调用、留痕里也真调过）／**接了没调过** ${tally['接了没调过'] ?? 0} 个（有封装，但没在任何一次真实运行里调过）／**没接** ${tally['没接'] ?? 0} 个。`,
  );
  L.push(
    `> **口径提醒**：全量覆盖会让每个工具都"调过"，所以"在用"只证明接口能用，**不等于都进了工作流**。分开看：生产程序（不把 coverage 计划算进来）源码里引用 **${prodRef.length}** 个；只在覆盖计划里引用 **${coverageOnly.length}** 个；覆盖开始前真实调用过（工作流真用过的上限）**${workflowUsed.length}** 个。`,
  );
  L.push(
    `> **生产流程真调过（台账 label 排掉覆盖/探路/冒烟/测试）：${prodUsed.length} / ${tools.length} 个**${prodMissing.length ? `；还没调过的：${prodMissing.map((t) => `\`${t}\``).join('、')}` : '。'}`,
  );
  L.push(
    '> 口径以 `out/audit/call-ledger.jsonl` 为准：同一工具在生产 label 下调过一次就算"用上"；只会计数，不评价用得好不好。',
  );
  L.push('> "接了"不等于"用上了"：新增工具先接进生产程序、再真调一次留痕，才算进工作流；只进 coverage 计划的不算。');
  L.push(
    `> 平台分布：${countFamilies(tools)
      .map((x) => `${x.family} ${x.count}`)
      .join('、')}。`,
  );
  L.push('');
  L.push('| 状态 | 工具 | 调用次数 | 生产调用 | 代码在哪 |');
  L.push('| --- | --- | ---: | ---: | --- |');
  const order = {在用: 0, 接了没调过: 1, 没接: 2};
  for (const r of [...rows].sort(
    (a, b) => order[a.status] - order[b.status] || b.called - a.called || a.tool.localeCompare(b.tool),
  )) {
    L.push(
      `| ${r.status} | \`${r.tool}\` | ${r.called} | ${r.prod} | ${
        r.referenced
          .slice(0, 3)
          .map((f) => `\`${f}\``)
          .join('<br>') || '—'
      } |`,
    );
  }
  L.push('');
  L.push('## CLI 端点（sorftime-cli）');
  L.push('');
  const cliFile = join(repoRoot, 'docs', 'cli-coverage.json');
  if (!existsSync(cliFile)) {
    L.push(
      '> 还没跑过全量覆盖：`node selection-engine/programs/coverage.mjs cli`（结果会写进 `docs/cli-coverage.json`）。',
    );
  } else {
    const cov = JSON.parse(readFileSync(cliFile, 'utf8'));
    const items = cov.items ?? [];
    const tallyCli = {};
    for (const it of items) tallyCli[it.status] = (tallyCli[it.status] ?? 0) + 1;
    L.push(
      `> 覆盖时间：${cov.ranAt ?? '?'}；**${items.length} 个平台×端点**：${Object.entries(tallyCli)
        .map(([k, v]) => `${k} ${v}`)
        .join('｜')}。`,
    );
    const rawCli = new Set([...counts.keys()].filter((k) => k.startsWith('cli:')).map((k) => k.slice(4)));
    const covNames = new Set(items.map((it) => it.endpoint));
    const missingRaw = [...covNames].filter((n) => !rawCli.has(n));
    L.push(
      `> 留痕里出现过的 CLI 端点名 **${rawCli.size}** 个（覆盖清单有 ${covNames.size} 个不同端点名；同一个端点跨平台会算多行）${missingRaw.length ? `；没有留痕的：${missingRaw.map((x) => `\`${x}\``).join('、')}` : '，**全部有留痕**'}。`,
    );
    L.push(
      '> 写接口（收藏夹）跑的"加→验→删"闭环，订阅类跑"建任务→立刻删"探针；账号状态已核对恢复。skipped 表示这次没跑（例如临时只跑了一个子集）。',
    );
    L.push('');
    const bad = items.filter((it) => ['error', 'cleanup-error'].includes(it.status));
    if (bad.length) {
      L.push('| 接口 | 域名 | 错误 |');
      L.push('| --- | ---: | --- |');
      for (const b of bad.slice(0, 60))
        L.push(
          `| \`${b.endpoint}\` | ${b.domain} | ${String(b.error ?? b.message ?? b.code ?? '')
            .replace(/\|/g, '\\|')
            .slice(0, 120)} |`,
        );
      L.push('');
    } else {
      L.push('（没有报错的端点。）');
      L.push('');
    }
  }
  writeFileSync(OUT, L.join('\n') + '\n');
  console.log(
    `MCP 工具 ${tools.length} 个：在用 ${tally['在用'] ?? 0}、接了没调过 ${tally['接了没调过'] ?? 0}、没接 ${tally['没接'] ?? 0}；已写入 ${relative(repoRoot, OUT)}`,
  );
  return {tools: tools.length, ...tally};
}

const family = (name) => {
  const m = String(name ?? '').match(/^(tiktok|walmart|shopee|temu|ali1688|reddit|quora|patent|mercado)_/);
  return (
    {
      tiktok: 'TikTok Shop',
      walmart: 'Walmart',
      shopee: 'Shopee',
      temu: 'Temu',
      ali1688: '1688',
      patent: '专利',
      quora: 'Quora',
      reddit: 'Reddit',
      mercado: 'Mercado',
    }[m?.[1]] ?? 'Amazon/通用'
  );
};

const isMain = isMainModule(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export {main};
