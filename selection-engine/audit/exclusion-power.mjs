// audit/exclusion-power.mjs — 离线：每条硬线到底分不分得开（2026-12-02）
//
// 不调任何接口，只读 out/backtest/*.json（上次回测已落盘的原始样本）。
// 问的问题：被硬线排掉的品，后来是不是真的更差？还是排掉的和留下的没差别？
//
// 效标：**跑赢同池中位数**（在同一个类目内部算，不跨类目比——类目差异远大于判据差异）。
// 判据组明显高于 50% 才算有区分力；接近 50% 就是没有。
//
// 用法：node selection-engine/audit/exclusion-power.mjs
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const DIR = 'out/backtest';
const MIN_N = 5; // 一组少于 5 条就别下结论，只登记

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(1)}%`);

/** 一组里跑赢基准的比例 */
function beatRate(rows, baseline) {
  if (!rows.length) return {n: 0, beat: 0, rate: null};
  const beat = rows.filter((r) => r.outcome.changePct > baseline).length;
  return {n: rows.length, beat, rate: (beat / rows.length) * 100};
}

function analyze(file) {
  const j = JSON.parse(readFileSync(join(DIR, file), 'utf8'));
  const rows = (j.detail ?? []).filter((r) => r?.outcome?.ok && Number.isFinite(r.outcome.changePct));
  if (!rows.length) return null;
  const baseline = median(rows.map((r) => r.outcome.changePct));
  const pass = rows.filter((r) => r.gatePass);
  const fail = rows.filter((r) => !r.gatePass);
  // 每条线单独看：违反这条线的 vs 没违反的
  const rules = new Map();
  for (const r of rows) {
    for (const reason of r.gateFail ?? []) {
      if (!rules.has(reason)) rules.set(reason, {hit: [], rest: []});
      rules.get(reason).hit.push(r);
    }
  }
  for (const [reason, bucket] of rules) {
    bucket.rest = rows.filter((r) => !(r.gateFail ?? []).includes(reason));
  }
  return {file, n: rows.length, baseline, pass, fail, rules};
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
const results = files.map(analyze).filter(Boolean);

const L = [];
L.push('# 排除法验得怎么样（离线，不花额度）');
L.push('');
L.push(`数据源：${DIR} 下 ${results.length} 份回测样本；效标=跑赢同池中位数（类目内算）。`);
L.push('');
L.push('| 样本 | 行数 | 同池中位 | 留下的跑赢率 | 排掉的跑赢率 | 差 |');
L.push('| --- | --- | --- | --- | --- | --- |');
let totPass = {n: 0, beat: 0};
let totFail = {n: 0, beat: 0};
for (const r of results) {
  const p = beatRate(r.pass, r.baseline);
  const f = beatRate(r.fail, r.baseline);
  totPass = {n: totPass.n + p.n, beat: totPass.beat + p.beat};
  totFail = {n: totFail.n + f.n, beat: totFail.beat + f.beat};
  const diff = p.rate === null || f.rate === null ? null : p.rate - f.rate;
  L.push(
    `| ${r.file.replace(/\.json$/, '')} | ${r.n} | ${pct(r.baseline)} | ${p.rate === null ? '—' : `${pct(p.rate)}（${p.beat}/${p.n}）`} | ${f.rate === null ? '—' : `${pct(f.rate)}（${f.beat}/${f.n}）`} | ${diff === null ? '—' : `${diff > 0 ? '+' : ''}${diff.toFixed(1)}pt`} |`,
  );
}
if (totPass.n && totFail.n) {
  const pr = (totPass.beat / totPass.n) * 100;
  const fr = (totFail.beat / totFail.n) * 100;
  L.push(
    `| **合计** | ${totPass.n + totFail.n} | — | **${pct(pr)}**（${totPass.beat}/${totPass.n}） | **${pct(fr)}**（${totFail.beat}/${totFail.n}） | **${pr - fr > 0 ? '+' : ''}${(pr - fr).toFixed(1)}pt** |`,
  );
}
L.push('');
L.push('## 逐条线：违反它的品，后来是不是更差');
L.push('');
L.push('| 硬线 | 违反 n | 违反组跑赢率 | 未违反 n | 未违反组跑赢率 | 差（负=这条线有用） |');
L.push('| --- | --- | --- | --- | --- | --- |');
for (const r of results) {
  for (const [reason, b] of r.rules) {
    const h = beatRate(b.hit, r.baseline);
    const s = beatRate(b.rest, r.baseline);
    const diff = h.rate === null || s.rate === null ? null : h.rate - s.rate;
    const flag = h.n < MIN_N ? '（样本少）' : '';
    L.push(
      `| ${reason}${flag} | ${h.n} | ${pct(h.rate)} | ${s.n} | ${pct(s.rate)} | ${diff === null ? '—' : `${diff > 0 ? '+' : ''}${diff.toFixed(1)}pt`} |`,
    );
  }
}
L.push('');
L.push('读法：差为负 = 违反这条线的品跑赢率更低，说明这条线有用；接近 0 = 这条线没区分力。');
L.push('样本少于 5 条的不下结论，只登记。');
console.log(L.join('\n'));
