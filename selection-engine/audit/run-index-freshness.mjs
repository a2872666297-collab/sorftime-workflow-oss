// run-index-freshness.mjs — 最新蓝海轮次必须已登记进 runs/current.json（2026-12-25 审计 F-002 收口）
//
// 背景：runs/current.json 是“当前有效版”唯一入口，但 build 只会重建已有 manifest 的索引；
// 新跑完的蓝海轮如果没人补 spec，就不会进索引（2026-12-19～24 多轮产出游离在索引外）。
// gate 的 delivery 步在这里补一条确定性检查：最新一轮 out/blueocean/<tag>/ 的产物必须出现在
// current 索引某个 manifest 的 artifacts / evidence / outputs 里。只读文件、0 积分；
// 返回问题数组，空数组 = 已登记。
import {existsSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';

const toPosix = (p) => String(p).replace(/\\/g, '/');

/**
 * @param {string} root 仓库根
 * @param {string|null|undefined} latestRunDir 最新蓝海轮目录（通常是 latestBlueoceanRun() 的返回值）
 * @returns {string[]} 问题列表（空 = 已登记）
 */
export function latestBlueoceanIndexIssues(root, latestRunDir) {
  if (!latestRunDir) return [];
  const rel = toPosix(relative(root, latestRunDir));
  const tag = rel.split('/').pop();
  if (!rel || rel.startsWith('..')) return [`最新蓝海轮次目录不在仓库内：${latestRunDir}`];
  const hint = `补 runs/specs/<runId>.json（artifacts 指向 ${rel}/ 下报告）并跑 node selection-engine/audit/run-bundle.mjs build --spec=<spec>`;
  const currentFile = join(root, 'runs', 'current.json');
  if (!existsSync(currentFile))
    return [`最新蓝海轮次（${tag}）未登记进 runs/current.json：缺 runs/current.json；${hint}`];
  let index;
  try {
    index = JSON.parse(readFileSync(currentFile, 'utf8'));
  } catch (e) {
    return [
      `最新蓝海轮次（${tag}）无法核对交付索引：runs/current.json 不是合法 JSON（${String(e?.message ?? e).slice(0, 80)}）`,
    ];
  }
  const topics = index?.topics && typeof index.topics === 'object' ? Object.values(index.topics) : [];
  const prefix = `${rel}/`;
  for (const ref of topics) {
    const manifestPath = ref && typeof ref === 'object' ? ref.manifestPath : null;
    if (!manifestPath) continue;
    const manifestFile = join(root, manifestPath);
    if (!existsSync(manifestFile)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch {
      continue;
    }
    const entries = [
      ...(Array.isArray(manifest?.artifacts) ? manifest.artifacts : []),
      ...(Array.isArray(manifest?.evidence) ? manifest.evidence : []),
      ...(Array.isArray(manifest?.outputs) ? manifest.outputs : []),
    ];
    if (
      entries.some((x) => {
        const p = toPosix(x?.path ?? '');
        return p === rel || p.startsWith(prefix);
      })
    )
      return [];
  }
  return [`最新蓝海轮次（${tag}）未登记进 runs/current.json：${hint}`];
}
