// run-keyword-patent.mjs — 蓝海：关键词专利闸（标题相关性 AI 复核/逐件核法律状态/发明权利要求对照）
// （2026-12-18 从 blueocean.mjs 拆出；2026-12-25 子步骤拆到 run-keyword-patent-steps.mjs，行为不变）
import {ipDepth} from './ip-depth.mjs';
import {evaluateKeywordLegalRisk, resolveKeywordPatentOutcome, searchKeywordHits} from './run-keyword-patent-steps.mjs';

export function createKeywordPatentScreen(ctx) {
  return {keywordPatentScreen: (p, state) => keywordPatentScreen(ctx, p, state)};
}

/** 关键词专利阶段：强相关在权 → paused；强相关没核完 → manual；其余放行给图搜 */
async function keywordPatentScreen(ctx, p, state) {
  const {PATENT_CHECK, isBudgetStopError: isBudgetStop} = ctx;
  if (!PATENT_CHECK) {
    p.patentStatus = 'manual';
    return {status: 'manual', stage: 'keyword', reason: '这一轮没查专利（--no-patent），专利没查完'};
  }
  const DEPTH = ctx.IP_DEPTH ?? ipDepth('standard');
  // 2026-12-22 复评修：阶段预留按档位把新增的扩展检索最坏开销也算进去（每次 60 积分），
  // 不然预算只剩旧预留那么多时会放 deep/max 进门、扩展花完钱后被 guardedCall 掐断。
  const depthExtraCalls = DEPTH.expandQueries ? Math.max(0, Math.trunc(Number(DEPTH.extraQueryCap) || 0)) : 0;
  const need = ctx.canSpend('keyword', state, {credits: depthExtraCalls * 60, calls: depthExtraCalls});
  if (!need.ok) return {status: 'unchecked', stage: 'keyword', reason: need.reason};
  const word = p.patentKeyword;
  if (!word) {
    p.patentStatus = 'manual';
    return {status: 'manual', stage: 'keyword', reason: '没有货名，专利查不了'};
  }
  try {
    const searched = await searchKeywordHits(ctx, p, {word, DEPTH});
    const risk = await evaluateKeywordLegalRisk(ctx, p, {DEPTH, patentRaw: searched.patentRaw});
    return await resolveKeywordPatentOutcome(ctx, p, {DEPTH, list: searched.list, risk});
  } catch (e) {
    if (isBudgetStop(e)) return {status: 'unchecked', stage: 'keyword', reason: String(e.message ?? e)};
    p.patentStatus = 'manual';
    return {status: 'manual', stage: 'keyword', reason: `关键词专利没查成：${String(e?.message ?? e).slice(0, 80)}`};
  }
}
