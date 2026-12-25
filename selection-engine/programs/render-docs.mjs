// render-docs.mjs — 把"生成得出、又必须和人一起改"的文档渲染到 docs/ 下，别手抄进 AGENTS.md。
//
// 2026-11-27 立；2026-12-02 改成「环节 + 数据面」两段式（架构见 docs/架构-三层与编号.md）。
// 起因：总表是 renderCatalog 生成的，却手工贴进 AGENTS.md（18KB ≈ 8 千 token），每轮都要重付一次，
// 还跟 workflows.json 悄悄漂移。现在生成物落盘成文件，AGENTS.md 只留一句指针，用测试盯住同步。
//
// 跑法：node selection-engine/programs/render-docs.mjs
//       node --test … 里的 docs 测试会检查有没有漂移
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCatalog, renderCatalog} from './catalog.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';

export const CATALOG_DOC = join(repoRoot, 'docs/工作流总表.md');

const HEAD = [
  '# 环节总表（路由只看这里）',
  '',
  '> **本文件由程序生成，不要手改。** 跑 `node selection-engine/programs/render-docs.mjs` 重新生成。',
  '> 数据源是仓库根 `workflows.json`；改了总表就重新生成，测试会卡住漂移。',
  '> AGENTS.md 里只留一句指针——总表 18KB，塞进每轮都要读的 AGENTS.md 等于每轮白烧 8 千 token。',
  '',
  '> 结构：环节（一整套，占主编号 1..13）/ 数据面（取数通道，不占编号）/ 选品 38 个打法预设（挂在环节 1 下）。',
  '> 数据源是 `workflows.json` 的 stages / dataSurfaces / aliases 三块，由 `catalog.mjs` 的 `renderCatalog` 生成。',
  '> `<…>` 是占位符，跑之前必须换成真实的词 / 编号。',
  '',
];

/** 总表 → 完整 Markdown 文档（表头 + 生成结果 + 末尾换行） */
export function renderCatalogDoc(list) {
  return [...HEAD, renderCatalog(list), ''].join('\n');
}

/** 渲染并写盘；返回写出的路径。--dry 只返回内容不写 */
export function writeCatalogDoc(list = loadCatalog()) {
  const md = renderCatalogDoc(list);
  writeFileSync(CATALOG_DOC, md);
  return {file: CATALOG_DOC, bytes: Buffer.byteLength(md)};
}

/** 磁盘上那份是不是跟 workflows.json 同步（测试与 --check 用） */
export function catalogDocDrift(list = loadCatalog()) {
  let onDisk;
  try {
    onDisk = readFileSync(CATALOG_DOC, 'utf8');
  } catch {
    return {ok: false, reason: 'docs/工作流总表.md 还不存在，先跑 render-docs.mjs 生成'};
  }
  // 比的是"内容有没有漂移"，不是换行符：Windows 上 core.autocrlf=true 会把检出文件转成 CRLF，
  // 旧写法直接拿字符串比，会在每台 Windows 机器上永远报"第 1 行不同步"（2026-12-11 修）。
  const norm = (s) => s.replace(/\r\n/g, '\n');
  const a = norm(onDisk).split('\n');
  const b = norm(renderCatalogDoc(list)).split('\n');
  if (a.length === b.length && a.every((l, k) => l === b[k])) return {ok: true, reason: null};
  const i = a.findIndex((l, k) => l !== b[k]);
  return {
    ok: false,
    reason: `docs/工作流总表.md 与 workflows.json 不同步：第 ${i + 1} 行\n  文件里：${a[i] ?? '(缺行)'}\n  应该是：${b[i] ?? '(缺行)'}`,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const d = catalogDocDrift();
    console.log(d.ok ? '✅ 总表文档与 workflows.json 同步' : `❌ ${d.reason}`);
    process.exit(d.ok ? 0 : 1);
  }
  const {file, bytes} = writeCatalogDoc();
  console.log(`✅ 已生成 ${file}（${bytes} bytes）`);
}
