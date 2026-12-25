// 从 flow.mjs 拆出的子模块（F-008 文件规模治理）：seller-sense.mjs
import {appendFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stats as budgetStats} from '../../../platforms/core/budget.mjs';
import {
  runTask,
  SELLER_SENSE_ALWAYS,
  SELLER_SENSE_LABELS,
  sellerSenseInput,
  sellerSenseVerdicts,
} from '../../../local/tasks.mjs';
import {productVetoReasons} from '../product-rules.mjs';

/** 中国卖家常识闸的台账：每一行的判定都落一笔，供 audit/seller-lens-gaps.mjs 找"模型拦了、关键词没覆盖"的词 */
export const SELLER_SENSE_LEDGER =
  process.env.SORFTIME_SELLER_LEDGER ??
  fileURLToPath(new URL('../../../out/audit/seller-lens-ledger.jsonl', import.meta.url));
export async function sellerSenseGateCore(
  rows,
  {category = null, size = 20, review = true, run = runTask, log = null, ledger = null, note = null} = {},
  recordSenseCall,
) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r?.title && r?.id);
  const stats = {
    judged: 0,
    n: list.length,
    calls: 0,
    failed: 0,
    reviewFailed: 0,
    ms: 0,
    tokens: 0,
    changed: 0,
    pass: 0,
    veto: 0,
    check: 0,
    untagged: 0,
    splitRetries: 0,
    available: true,
    errors: [],
  };
  const byId = new Map();
  const records = [];
  const account = (res) => recordSenseCall(stats, res);
  // 问一遍；模型漏答的行（校验没过、或它跳过没写）单独再问一次，不让哪一行凭空没有结论
  const askOnce = async (chunk, firstMap = null) => {
    const opts = firstMap ? {label: 'seller-sense:review'} : {};
    const input = sellerSenseInput(chunk, {first: firstMap});
    const res = await run('seller-sense', input, opts);
    account(res);
    if (!res.ok) return {ok: false, map: new Map(), errors: res.errors ?? [], available: res.available};
    const out = sellerSenseVerdicts(
      res,
      input,
      chunk.map((r) => String(r.id)),
    );
    let left = chunk.filter((r) => !out.has(String(r.id)));
    // 漏答/校验没过的行：整批补问最多两轮，还剩的就逐条单独问（2026-12-18：6 条凑一块补问时模型对“Herb Grinder”
    // 仍吐出非法原因码，拆成单条就问对了）。只有全试完仍没有结论的才算没判。
    for (let extraPass = 0; extraPass < 2 && left.length; extraPass++) {
      const input2 = sellerSenseInput(left, {first: firstMap});
      const again = await run('seller-sense', input2, opts);
      account(again);
      if (again.ok)
        for (const [k, v] of sellerSenseVerdicts(
          again,
          input2,
          left.map((r) => String(r.id)),
        ))
          out.set(k, v);
      left = left.filter((r) => !out.has(String(r.id)));
    }
    for (const r of left) {
      const input3 = sellerSenseInput([r], {first: firstMap});
      const solo = await run('seller-sense', input3, opts);
      account(solo);
      if (solo.ok) for (const [k, v] of sellerSenseVerdicts(solo, input3, [String(r.id)])) out.set(k, v);
    }
    return {ok: true, map: out, errors: []};
  };
  // 本地模型贪心解码偶尔会陷入重复循环（旧 Ollama 网关的重复守卫会直接回 HTTP 500「token repeat limit reached」，
  // 整块一条判定都拿不到；同一输入重发也一样）。这时把这一块拆成两半分别再问，不因为解码退化就把整块丢掉。
  // llama-server 目前不返回这条错误；留着是兼容旧网关。
  const ask = async (chunk, firstMap = null) => {
    const one = await askOnce(chunk, firstMap);
    if (one.ok || one.available === false || chunk.length <= 1) return one;
    if (!/token repeat limit/i.test(String(one.errors?.[0] ?? ''))) return one;
    stats.splitRetries = (stats.splitRetries ?? 0) + 1;
    const mid = Math.ceil(chunk.length / 2);
    const pieces = [await ask(chunk.slice(0, mid), firstMap), await ask(chunk.slice(mid), firstMap)];
    const okPieces = pieces.filter((p) => p.ok);
    const badPieces = pieces.filter((p) => !p.ok);
    const map = new Map();
    for (const p of okPieces) for (const [k, v] of p.map) map.set(k, v);
    const errors = badPieces.flatMap((p) => p.errors ?? []);
    if (!okPieces.length)
      return {ok: false, map: new Map(), errors, available: pieces.every((p) => p.available !== false)};
    return {ok: true, map, errors, failedPieces: badPieces.length};
  };
  for (let start = 0; start < list.length; start += size) {
    const chunk = list.slice(start, start + size);
    if (!sellerSenseInput(chunk).items.length) continue;
    const one = await ask(chunk);
    if (!one.ok) {
      stats.failed += 1;
      stats.errors.push(...one.errors);
      // 本地模型没开 / 没装：整层不存在，后面的块也不用问了。只是这一块没跑成（2026-12-07 实测偶发 HTTP 500）：
      // 记下这几行没判，接着看下一块，不因为一块把后面的全停掉
      if (one.available === false) {
        stats.available = false;
        stats.untagged += list.length - start;
        break;
      }
      stats.untagged += chunk.length;
      continue;
    }
    if (one.failedPieces) {
      stats.failed += one.failedPieces;
      stats.errors.push(...one.errors);
    }
    const first = one.map;
    let final = first;
    if (review) {
      const two = await ask(chunk, first);
      if (two.ok) {
        // 复审只覆盖它真正答了的行；分半重问里没跑成的半边退回初判，不把初判也丢掉
        final = new Map(first);
        for (const [k, v] of two.map) final.set(k, v);
        if (two.failedPieces) {
          stats.reviewFailed += two.failedPieces;
          stats.errors.push(...two.errors);
        }
      } else {
        stats.reviewFailed += 1;
        stats.errors.push(...two.errors);
      }
    }
    for (const r of chunk) {
      const id = String(r.id);
      const f = final.get(id);
      const a = first.get(id);
      if (!f) {
        stats.untagged += 1;
        continue;
      }
      const out = {
        code: f.code,
        verdict: f.verdict,
        reason: f.reason,
        first: a ? {code: a.code, verdict: a.verdict} : null,
        // 改判与否由程序比（不信模型自己报的 changed）
        changed: Boolean(a && (a.verdict !== f.verdict || a.code !== f.code)),
      };
      byId.set(id, out);
      stats.judged += 1;
      stats[out.verdict] += 1;
      if (out.changed) stats.changed += 1;
      records.push({
        at: new Date().toISOString(),
        runId: budgetStats().runId ?? null,
        id,
        title: String(r.title),
        category,
        brand: r.brand ?? null,
        ...out,
        keywordVeto: productVetoReasons(r.title),
        ...(note ? {note} : {}),
      });
    }
  }
  if (ledger && records.length) {
    try {
      mkdirSync(join(ledger, '..'), {recursive: true});
      appendFileSync(ledger, `${records.map((x) => JSON.stringify(x)).join('\n')}\n`);
    } catch (err) {
      log?.(`常识闸台账写入失败：${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
  if (stats.failed && log)
    log?.(
      stats.judged
        ? `中国卖家常识闸：本地模型有 ${stats.untagged} 条没判成（${(stats.errors[0] ?? '原因没记录').slice(0, 60)}），已判的照常生效，没判的由关键词规则兜底`
        : `中国卖家常识闸：本地模型没跑成（${(stats.errors[0] ?? '原因没记录').slice(0, 60)}），这一层不拦任何品，由关键词规则兜底`,
    );
  if (stats.reviewFailed && log)
    log?.(
      `中国卖家常识闸：复审有 ${stats.reviewFailed} 次没跑成（${(stats.errors[0] ?? '原因没记录').slice(0, 60)}），没复审到的行沿用初判`,
    );
  return {byId, stats};
}

/**
 * 把常识闸的结论贴到判品结果上。veto / check 的降级并写明原因（这条原因详情救不了，所以不再花详情）：
 *   硬码（枪械弹药 / 防身警械 / 烟具电子烟 / 二手翻新回收）的 veto → 默认与待核两种画像下都是"不做"；
 *   其余 → "待核"；有点名行业的资质（note）时只提醒、不改判定
 */
export function applySellerSense(x, sense, {regulated = 'block'} = {}) {
  const s = typeof sense === 'function' ? sense(x) : sense?.get(String(x?.row?.id));
  if (!s || s.verdict === 'pass' || x?.verdict === '不做') return x;
  const label = SELLER_SENSE_LABELS[s.code] ?? s.code;
  const why = `中国卖家常识闸${label ? `（${label}）` : ''}：${s.reason}`;
  const hard = SELLER_SENSE_ALWAYS.has(s.code);
  const toReject = s.verdict === 'veto' && hard && (regulated === 'block' || regulated === 'pending');
  if (regulated === 'note' && !hard) return {...x, sense: s, notes: [...(x.notes ?? []), why]};
  if (toReject) return {...x, verdict: '不做', sense: s, hard: [...(x.hard ?? []), why]};
  return {...x, verdict: '待核', sense: s, pending: [...(x.pending ?? []), why]};
}

/** 常识闸的一句话战报（日志和 meta 用） */
export function sellerSenseSummary(stats) {
  if (!stats || !stats.judged) return null;
  const parts = [`普货 ${stats.pass}`, `不做 ${stats.veto}`, `待核 ${stats.check}`];
  return `看了 ${stats.judged} 个：${parts.join('、')}${stats.changed ? `，复审改判 ${stats.changed} 个` : ''}`;
}
