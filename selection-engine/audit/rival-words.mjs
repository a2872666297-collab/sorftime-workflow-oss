// audit/rival-words.mjs — 搜词对口判定：按词找对手时（competitors-by-word.mjs），判每个搜的词对这条线索对口不对口。
// 走本地模型的 rival-word 任务（0 积分）。尺子是"搜这个词的人会不会买它"，不是"是不是同一种货"——
// 花样不同的两个首饰盒互相对口，same-goods 那把尺子在这里太严（树脂首饰盒搜 trinket box 回来 20 个，全被判成不同）。
// 自评：audit/rival-word-eval.mjs 拿 evals/cases/rival-word-gold.json 打分（改了提示词、换了模型、发现判错的必跑）。
import {rivalWordInput, runTask} from '../local/tasks.mjs';

/**
 * lead = 线索标题；words = [{word, results: [搜回来的标题…]}]。
 * 返回 {verdicts: Map<词, {onTarget, reason}>, stats}。
 * 一个词一次问：几个词放一起问，模型会互相带偏（2026-12-07 实测："labels for storage bins" 单独问答"不对口"，
// 和别的词一起问就答"对口"）。没答上来的单独再问一次；还没答的不给结论，由调用方按"对口"算
 * （一个可能跑偏的词，好过把这条线索唯一的对手数据扔掉），数量记在 stats.unanswered。
 * 本地模型没开：stats.available=false、verdicts 是空的，调用方写明"没判"。
 */
export async function judgeRivalWords(lead, words, {run = runTask} = {}) {
  const input = rivalWordInput(lead, words);
  const verdicts = new Map();
  const stats = {words: input.words.length, calls: 0, ms: 0, available: true, off: 0, unanswered: 0};
  for (const w of input.words) {
    let left = w;
    for (let attempt = 0; attempt < 2 && left; attempt += 1) {
      let res;
      try {
        res = await run('rival-word', {lead: input.lead, words: [left]});
      } catch (err) {
        res = {ok: false, errors: [String(err?.message ?? err).slice(0, 80)], available: err?.available};
      }
      stats.calls += 1;
      stats.ms += res?.ms ?? 0;
      if (!res?.ok) {
        if (res?.available === false) stats.available = false;
        break;
      }
      const row = (res.value?.words ?? []).find((r) => String(r.id) === String(left.id));
      if (!row) continue;
      verdicts.set(left.word, {onTarget: row.onTarget, reason: row.reason ?? ''});
      if (!row.onTarget) stats.off += 1;
      left = null;
    }
    // 本地模型没开：后面的词不再问
    if (!stats.available) break;
  }
  stats.unanswered = input.words.length - verdicts.size;
  return {verdicts, stats};
}
