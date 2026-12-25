// tool-counts.mjs — 现读 MCP 工具数与 CLI 端点数，产出可粘贴进文档的 Markdown
//
// 工具数会变：MCP 服务端声明 tools/listChanged=true，随时可能增减；
// CLI 端点文档由 sorftime-cli 自带脚本生成。文档不手写数字，由这个脚本现读后贴。
//
// 只调 tools/list（不计额度、不写 demo_raw.jsonl，与 callTool 的数据调用不是一回事）。
// 用法（仓库根目录）：
//   node selection-engine/audit/tool-counts.mjs             读线上 MCP + 本地 CLI 文档，打印并落快照
//   node selection-engine/audit/tool-counts.mjs --offline   只读上次快照，不连网
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

import {listTools, readMcpAuth, repoRoot} from '../platforms/core/mcp.mjs';
import {runMainOrExit} from '../platforms/core/entry-runner.mjs';

const DEFAULT_CLI_INDEX = join(
  process.env.USERPROFILE ?? '',
  '.agents/skills/sorftime-cli/resources/_endpoints-index.md',
);

/** MCP 工具名 → 平台族（按前缀；没有前缀的算 Amazon/通用） */
export function familyOf(name) {
  const m = String(name ?? '').match(/^(tiktok|walmart|shopee|temu|ali1688|reddit|quora|patent|mercado)_/);
  return m ? m[1] : 'amazon_general';
}

const FAMILY_LABEL = Object.freeze({
  amazon_general: 'Amazon/通用',
  walmart: 'Walmart',
  tiktok: 'TikTok Shop',
  shopee: 'Shopee',
  temu: 'Temu',
  ali1688: '1688',
  patent: '专利',
  quora: 'Quora',
  reddit: 'Reddit',
  mercado: 'Mercado',
});

/** 按平台族计数，顺序按数量降序 */
export function countFamilies(names) {
  const map = new Map();
  for (const n of names) map.set(familyOf(n), (map.get(familyOf(n)) ?? 0) + 1);
  return [...map.entries()]
    .map(([family, count]) => ({family, label: FAMILY_LABEL[family] ?? family, count}))
    .sort((a, b) => b.count - a.count);
}

/**
 * 解析 sorftime-cli 的 _endpoints-index.md。
 * 该文件由 CLI 自带脚本生成，不要手改——这里只读。
 * 返回每个文档文件的端点数、总行数、去重后的端点名个数，以及按平台归并的计数。
 */
export function parseCliIndex(md) {
  const rows = [];
  for (const m of String(md).matchAll(/\| \[([^\]]+)\]\([^)]+\) \| `([^`]+)` \| (\d+) \|/g)) {
    rows.push({file: m[1].replace(/\.md$/, ''), names: m[2].split(',').map((s) => s.trim()), count: Number(m[3])});
  }
  const domainOf = (file) => {
    if (file.startsWith('amazon')) return 'amazon';
    if (file === '1688-api') return 'ali1688';
    if (file === 'shopee-api') return 'shopee';
    if (file === 'walmart-api') return 'walmart';
    if (file === 'temu-api') return 'temu';
    if (file === 'tiktok-api') return 'tiktok';
    if (file === 'social-api') return 'social';
    if (file === 'account') return 'account';
    return 'other';
  };
  const byDomain = new Map();
  for (const r of rows) {
    const d = domainOf(r.file);
    byDomain.set(d, (byDomain.get(d) ?? 0) + r.count);
  }
  return {
    files: rows.length,
    total: rows.reduce((s, r) => s + r.count, 0),
    uniqueNames: new Set(rows.flatMap((r) => r.names)).size,
    byDomain: [...byDomain.entries()].map(([domain, count]) => ({domain, count})).sort((a, b) => b.count - a.count),
    rows,
  };
}

const SNAPSHOT = (day) => join(repoRoot, 'out/audit', `tool-counts-${day}.json`);
const shanghaiDay = (d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);

/** 生成可直接贴进文档的一段 Markdown */
export function renderMarkdown({day, server, mcp, cli}) {
  const L = [];
  L.push(
    `> 工具数快照：${day}（MCP 服务端自报 ${server?.name ?? '?'} ${server?.version ?? '?'}，协议 ${server?.protocolVersion ?? '?'}）`,
  );
  L.push('');
  L.push(`- MCP：**${mcp.total} 个工具**（${mcp.families.map((f) => `${f.label} ${f.count}`).join('、')}）`);
  L.push(
    `- CLI：**${cli.total} 个端点**（${cli.files} 个文档文件，去重后 ${cli.uniqueNames} 个名字；${cli.byDomain.map((d) => `${d.domain} ${d.count}`).join('、')}）`,
  );
  L.push(
    '- 数字会变：MCP 服务端声明 `tools/listChanged`，清单随时可能增减；CLI 端点文档由 `gen-index.sh` 生成。以现读为准，别抄旧数字。',
  );
  return L.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes('--offline');
  const cliIndex = args.find((a) => a.startsWith('--cli-index='))?.slice('--cli-index='.length) ?? DEFAULT_CLI_INDEX;
  const day = shanghaiDay();
  const snap = SNAPSHOT(day);

  if (!existsSync(cliIndex)) throw new Error(`找不到 CLI 端点文档：${cliIndex}`);
  const cli = parseCliIndex(readFileSync(cliIndex, 'utf8'));

  let mcp;
  let server = null;
  if (offline) {
    if (!existsSync(snap)) throw new Error(`没有 ${snap}，先联网跑一次`);
    const prev = JSON.parse(readFileSync(snap, 'utf8'));
    mcp = prev.mcp;
    server = prev.server;
    console.log(`# 离线：读 ${snap}`);
  } else {
    // 直连 initialize 只为一件事：拿服务端自报的版本号。失败不影响工具计数
    try {
      // 凭证来源统一走 readMcpAuth（环境变量 / config.toml / ~/.sorftime/mcp.json）
      const key = readMcpAuth().auth ?? undefined;
      const r = await fetch('https://mcp.sorftime.com/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: key,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'tool-counts', version: '0'}},
        }),
      });
      const text = await r.text();
      for (const line of text.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const payload = JSON.parse(line.slice(6));
        if (payload.id === 1)
          server = {...payload.result?.serverInfo, protocolVersion: payload.result?.protocolVersion};
      }
    } catch (err) {
      console.error(`[tool-counts] 拿不到服务端版本：${String(err?.message ?? err)}（不影响计数）`);
    }
    const tools = await listTools();
    mcp = {
      total: tools.length,
      families: countFamilies(tools.map((t) => t.name)),
      names: tools.map((t) => t.name).sort(),
    };
  }

  mkdirSync(join(repoRoot, 'out/audit'), {recursive: true});
  writeFileSync(snap, JSON.stringify({day, server, mcp, cli}, null, 1) + '\n');
  // 顺带留一份纯名字清单，便于和上次做差集
  const nameList = join(repoRoot, 'out/audit', `mcp-tools-${mcp.total}-${day.replace(/-/g, '')}.json`);
  if (mcp.names) writeFileSync(nameList, JSON.stringify(mcp.names, null, 1) + '\n');

  console.log(renderMarkdown({day, server, mcp, cli}));
  console.log('');
  console.log(`快照：${resolve(snap)}`);
  if (mcp.names) console.log(`工具名清单：${resolve(nameList)}`);
  if (cli.rows.length) {
    console.log('');
    console.log('CLI 各文档文件：' + cli.rows.map((r) => `${r.file} ${r.count}`).join('、'));
  }
}

runMainOrExit(import.meta.url, main);
