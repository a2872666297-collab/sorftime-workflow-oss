// knowledge/platforms/index.mjs — 各平台知识库的统一入口（2026-12-01）
//
// 职责：按 platform 取平台知识，不在调用处 import 四个文件、也不写一堆 if/else。
// 每个平台文件各自带来源与"没查到"的标注。
//
// 结构约定（每个平台文件都必须一致，tests/platform-knowledge.test.mjs 会核对）：
//   platform / asOf / sources / sites / rules / modes / criteria / dataCaps / risks / vsAmazon（sources 自 2026-12-03 起为空数组）
//
// 纪律：这里**只做汇总与取用**，不加新结论。
import {PLATFORM_KNOWLEDGE as shopee} from './shopee.mjs';
import {PLATFORM_KNOWLEDGE as tiktok} from './tiktok.mjs';
import {PLATFORM_KNOWLEDGE as temu} from './temu.mjs';
import {PLATFORM_KNOWLEDGE as walmart} from './walmart.mjs';

/** 所有有知识库的平台（亚马逊的在 methodology.mjs / playbooks.mjs，不在这里重复一份） */
export const PLATFORM_KNOWLEDGE_ALL = Object.freeze({shopee, tiktok, temu, walmart});

/** 取某平台的知识库；没有就返回 null——**不许套亚马逊**，也不许兜底成别的平台 */
export function knowledgeOf(platform) {
  return PLATFORM_KNOWLEDGE_ALL[String(platform ?? '').toLowerCase()] ?? null;
}

/**
 * 卡上"平台规则要点"要用的精简版：只取会影响"这个品能不能这么做"的几条。
 * 不给全量（40KB 的知识库不适合塞进报告），只给标题 + 一句影响。
 * @returns {Array<{title:string, detail:string}>}
 */
export function rulesBriefOf(platform, {limit = 4} = {}) {
  const k = knowledgeOf(platform);
  if (!k) return [];
  return (k.rules ?? [])
    .filter((r) => r && r.title && r.detail)
    .slice(0, Math.max(0, Number(limit) || 0))
    .map((r) => ({title: r.title, detail: r.detail, impact: r.impact ?? null}));
}

/** 某平台"拿不到的数据"（报告要如实写"缺不等于没问题"） */
export function missingDataOf(platform) {
  const k = knowledgeOf(platform);
  return Array.isArray(k?.dataCaps?.missing) ? k.dataCaps.missing : [];
}

/** 知识库覆盖情况（写进报告口径，读者才知道"这个平台的判断建立在多少证据上"） */
export function coverageOf(platform) {
  const k = knowledgeOf(platform);
  if (!k) return null;
  return {
    platform: k.platform,
    asOf: k.asOf,
    sources: k.sources?.length ?? 0,
    rules: k.rules?.length ?? 0,
    criteria: k.criteria?.length ?? 0,
    risks: k.risks?.length ?? 0,
  };
}
