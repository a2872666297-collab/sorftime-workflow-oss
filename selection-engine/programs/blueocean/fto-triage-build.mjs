// fto-triage-build.mjs — FTO triage 底稿构建（从 fto-triage.mjs 拆出；对外仍由 fto-triage.mjs 导出）
import {analyzeFtoFacts} from './fto-triage-facts.mjs';
import {buildFtoSections} from './fto-triage-sections.mjs';

/**
 * 从候选快照拼 FTO triage 底稿（纯函数，不读写文件、不调接口）。
 * @param {object} candidate 蓝海候选（含 patentRelevanceReview / patentImage / ownBrands 等）
 * @param {{generatedAt?:string, ownBrands?:Array, artifacts?:object}} [opts]
 */
export function buildFtoTriage(candidate = {}, opts = {}) {
  const facts = analyzeFtoFacts(candidate, opts);
  return buildFtoSections(candidate, opts, facts);
}
