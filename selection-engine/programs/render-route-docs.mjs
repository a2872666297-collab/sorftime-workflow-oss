// render-route-docs.mjs — 从入口验收集生成"支持的问法"一页（2026-12-02）
//
// 为什么自动生成：问法清单手写必然和路由脱节；这里直接读 route-acceptance 的 CASES，
// 文件跟代码不同步时测试会红，跑一下就能修。
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {CASES, runAcceptance} from './route-acceptance.mjs';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

export const ROUTE_DOC = join(repoRoot, 'docs/入口问法清单.md');

/** CASES → Markdown */
export function renderRouteDoc(cases = CASES) {
  const results = runAcceptance(cases);
  const L = [
    '# 入口问法清单（自动生成，别手改）',
    '',
    '> 来源：`selection-engine/programs/route-acceptance.mjs` 的验收集。改了路由就重新生成：',
    '> `node selection-engine/programs/render-route-docs.mjs`',
    '',
    '> 每条问法跑完都会过「准入四问」（钱/证/牌/货）：不过的直接判不做，没核过的标未核。详见 `docs/卖家入口与路由.md`。',
    '',
    '| 卖家这么说 | 认成什么 | 跑哪些环节 | 验收 |',
    '| --- | --- | --- | --- |',
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const c = cases[i];
    const r = results[i];
    const stages = r.got.stages.map((n) => (n === 0 ? '数据面' : `环节 ${n}`)).join(' → ');
    L.push(`| ${c.says} | ${c.name} | ${stages || '—'} | ${r.pass ? '✅' : '❌ ' + r.fails.join('；')} |`);
  }
  L.push('', `共 ${cases.length} 种问法；验收通过 ${results.filter((x) => x.pass).length} 个。`, '');
  return L.join('\n');
}

/** 生成文件 */
export function writeRouteDoc(cases = CASES) {
  const md = renderRouteDoc(cases);
  writeFileSync(ROUTE_DOC, md);
  return md;
}

/** 文件与生成结果是否一致 */
export function routeDocDrift(cases = CASES) {
  const expected = renderRouteDoc(cases);
  let actual;
  try {
    actual = readFileSync(ROUTE_DOC, 'utf8');
  } catch {
    return {ok: false, reason: '文件不存在'};
  }
  // Windows 上 core.autocrlf=true 会把检出文件转成 CRLF，生成的是 LF；比较前统一换行，正文仍须逐字一致
  return actual.replace(/\r\n/g, '\n') === expected ? {ok: true} : {ok: false, reason: '文件与验收集不同步'};
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  writeFileSync(ROUTE_DOC, renderRouteDoc());
  console.log(`✅ 已生成 ${ROUTE_DOC}`);
}
