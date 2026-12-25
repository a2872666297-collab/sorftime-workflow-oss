// audit/fx-recalc.mjs — 把旧档案的人民币成本行按今天的汇率重算一份新文件（2026-12-11）
//
// 为什么：2026-12-10 那几份深挖档案是拿 7.2 折的美元。汇率现在接实时了（economics/fx-live.mjs），
// 旧文件的美元数跟新跑出来的对不上。**不改原件**——原件是证据，改了以后没人能证明当时算的是多少；
// 这里按今天的汇率重算一份，另存一个文件，原件留着。
//
// 只重算带人民币原值的行（货款 / 头程 / 关税）：这些才是汇率算出来的。平台佣金、履约费、售价
// 本来就是美元口径，不跟着动。判定、缺项、口径文字都不重判，只把"毛利为正"这类带金额的结论跟着改。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/fx-recalc.mjs                 # 扫 out/dive，按实时汇率重算，写新文件
//   node selection-engine/audit/fx-recalc.mjs --dry            # 只看会怎么变，不落盘
//   node selection-engine/audit/fx-recalc.mjs --rate=6.6882    # 指定汇率（不联网）
//   node selection-engine/audit/fx-recalc.mjs --dir=out/dive   # 换目录
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {refx, renderDossierMarkdown} from '../economics/cost-stack.mjs';
import {loadLiveFx, FX_CACHE_FILE} from '../economics/fx-live.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, dflt = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
const has = (name) => process.argv.includes(`--${name}`);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const DIR = resolve(REPO, arg('dir', 'out/dive'));
const DRY = has('dry');
const ONLY = arg('file', null);
const RATE_ARG = arg('rate', null) === null ? null : num(arg('rate'));

/** 老档案没存 cny 字段：从 landed / 报价里把人民币原值找回来，并按"原值 ÷ 旧汇率 ≈ 这一行的美元数"核一遍 */
export function deriveCny(dossier, supply) {
  const landed = supply?.landed ?? dossier.supply?.landed ?? null;
  const quote = supply?.quote ?? dossier.supply?.quote ?? null;
  const oldRate = num(landed?.exchangeRate?.usdCny) ?? num(dossier.fx?.cnyPerUsd);
  const lines = dossier.costLines ?? [];
  const out = [];
  if (!landed || !oldRate) return out;
  const landPerPackage = landed?.landedCostPerPackage;
  const goodsCnyRaw =
    num(quote?.unitPriceCny) !== null
      ? num(quote.unitPriceCny) * (num(dossier.unit?.itemsPerPackage) ?? 1)
      : typeof landPerPackage === 'object' && landPerPackage !== null
        ? num(landPerPackage.midCny)
        : num(landPerPackage);
  const candidates = {
    goods: goodsCnyRaw,
    freight: num(landed.freight?.perUnitCny?.mid),
    duty: num(landed.duty?.perUnitCny?.low) ?? num(landed.duty?.perUnitCny?.mid),
  };
  for (const [key, cny] of Object.entries(candidates)) {
    const line = lines.find((l) => l.key === key);
    const usd = num(line?.usd);
    if (!line || cny === null || usd === null || usd <= 0) continue;
    if (Math.abs(cny / oldRate - usd) / usd > 0.02) continue; // 对不上就不猜，免得重算改错行
    out.push({key, cny});
  }
  return out;
}

/** 把找回的人民币原值挂到成本行上（返回副本） */
export function withCny(dossier, supply) {
  const derived = deriveCny(dossier, supply);
  if (!derived.length) return dossier;
  const d = JSON.parse(JSON.stringify(dossier));
  for (const {key, cny} of derived) {
    const line = d.costLines.find((l) => l.key === key);
    if (line) line.cny = cny;
  }
  return d;
}

function listDossiers(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listDossiers(p));
    else if (entry.isFile() && entry.name.endsWith('.json') && !/-fx\d{8}/.test(entry.name)) out.push(p);
  }
  return out;
}

async function main() {
  let fx;
  if (RATE_ARG !== null) {
    fx = {ok: true, rate: RATE_ARG, date: '指定值', source: '--rate 参数'};
  } else {
    const live = await loadLiveFx({cacheFile: resolve(REPO, FX_CACHE_FILE), force: true});
    if (!live?.ok) {
      console.error(`[fx-recalc] 没取到汇率：${live?.error ?? '未知原因'}。要么联网重跑，要么用 --rate= 指定。`);
      process.exit(2);
    }
    fx = {ok: true, rate: live.rates.CNY, date: live.date, source: live.source};
  }
  const rate = Math.round(fx.rate * 10000) / 10000;
  const files = ONLY ? [resolve(REPO, ONLY)] : listDossiers(DIR);
  if (!files.length) {
    console.log(`[fx-recalc] ${DIR} 下没找到档案`);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  console.log(
    `[fx-recalc] 汇率 1 USD = ${rate} 元（${fx.date}，${fx.source}）｜扫描 ${files.length} 份${DRY ? '｜dry-run 不落盘' : ''}`,
  );
  const rows = [];
  for (const file of files) {
    let raw;
    let dossier;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
      dossier = raw.dossier ?? raw; // 深挖档案的外层有 dossier；单独存档案时就是本体
    } catch (e) {
      rows.push({file, skipped: `读不出来：${String(e?.message ?? e).slice(0, 60)}`});
      continue;
    }
    if (!dossier?.costLines?.length) {
      rows.push({file, skipped: '没有成本行'});
      continue;
    }
    const supply = raw.supply ?? dossier.supply ?? null;
    const oldRate = num(dossier.fx?.cnyPerUsd) ?? num(supply?.landed?.exchangeRate?.usdCny);
    const prepared = withCny(dossier, supply);
    const hasCny = (prepared.costLines ?? []).some((l) => num(l.cny) !== null);
    if (!hasCny) {
      rows.push({file, skipped: '没有人民币原值（这单没用 1688 货源，汇率不影响它）'});
      continue;
    }
    const recalced = refx(prepared, rate, {source: fx.source, date: fx.date});
    const before = dossier.totals ?? {};
    const after = recalced.totals ?? {};
    // 新文件保留外层结构（facts / supply / patent 这些别丢），只换掉 dossier
    const wrapped = raw.dossier
      ? {...raw, dossier: recalced, fxRecalc: {from: oldRate, to: rate, date: fx.date, source: fx.source}}
      : recalced;
    rows.push({
      file,
      asin: dossier.product?.id ?? null,
      oldRate,
      beforeGoods: (dossier.costLines ?? []).find((l) => l.key === 'goods')?.usd ?? null,
      afterGoods: (recalced.costLines ?? []).find((l) => l.key === 'goods')?.usd ?? null,
      beforeProfit: before.grossProfit ?? null,
      afterProfit: after.grossProfit ?? null,
      beforeMargin: before.grossMarginPct ?? null,
      afterMargin: after.grossMarginPct ?? null,
      recalced,
      wrapped,
      changedLines: recalced.fx?.recalcedLines ?? 0,
    });
  }

  console.log('');
  console.log('| 档案 | 旧汇率 | 货款(旧→新) | 毛利(旧→新) | 毛利率(旧→新) |');
  console.log('| --- | ---: | --- | --- | --- |');
  for (const r of rows) {
    if (r.skipped) {
      console.log(`| ${r.file.replace(REPO + '\\', '')} | — | 跳过：${r.skipped} | — | — |`);
      continue;
    }
    const name = r.file.replace(REPO + '\\', '').replace(/\\/g, '/');
    console.log(
      `| ${name} | ${r.oldRate ?? '?'} | $${r.beforeGoods ?? '—'} → $${r.afterGoods ?? '—'} | $${r.beforeProfit ?? '—'} → $${r.afterProfit ?? '—'} | ${r.beforeMargin ?? '—'}% → ${r.afterMargin ?? '—'}% |`,
    );
  }

  if (DRY) return;
  let written = 0;
  for (const r of rows) {
    if (r.skipped || !r.recalced) continue;
    const outJson = r.file.replace(/\.json$/, `-fx${stamp}.json`);
    const outMd = r.file.replace(/\.json$/, `-fx${stamp}.md`);
    writeFileSync(outJson, `${JSON.stringify(r.wrapped, null, 1)}\n`);
    writeFileSync(
      outMd,
      `${renderDossierMarkdown(r.recalced)}\n\n> 汇率重算：原件是 ${r.oldRate ?? '?'} 口径，这一份按 1 USD = ${rate} 元（${fx.date}，${fx.source}）重算；` +
        `原件没动，还在同目录。重算只改人民币成本行（${r.changedLines} 行），平台费与售价不动。\n`,
    );
    written += 1;
  }
  console.log('');
  console.log(`[fx-recalc] 写了 ${written} 份新文件（原件没动）；跳过 ${rows.filter((r) => r.skipped).length} 份`);
}

// 只在直接跑这个文件时执行；被测试 import 时不动任何文件
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
