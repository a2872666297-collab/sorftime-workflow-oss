// net-margin.mjs — 把「关税 / 退货预提 / 广告费」加进粗毛利，做成净利情景（2026-12-02）
//
// 职责：dive 的毛利是税前粗口径（货款+头程+佣金+履约），没扣关税、退货、广告。
// 直接拿粗毛利当"能赚多少"会高估，尤其毛利率 20–30% 的品会被算成可做。
//
// 口径（都不许当精确数）：
//   · 关税：没有 HTS 税号，按售价的 0% / 5% / 10% 做情景
//   · 退货预提：类目退货率（默认 12.8%，12-01 主报告类目中位数），按"售价×退货率"计（最保守：整单损失）
//   · 广告：售价的 12%（常见 10–15% 取中）
// 判定：净利(5%税) > 0 → 可做；净利(0%) > 0 但 5% 税后 ≤0 → 擦线；0% 税都 ≤0 → 不做。
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {isMainModule} from '../platforms/core/is-main.mjs';

export const DEFAULTS = Object.freeze({returnRate: 0.128, adRate: 0.12, dutyRates: [0, 0.05, 0.1]});

/**
 * 从一个 dive 的 json 里取粗毛利；没算全（complete=false）返回 null，不许当数字用。
 * @param {object} dossier
 * @returns {{asin:string, price:number, gross:number, fbaShare:number|null}|null}
 */
export function grossFromDossier(dossier) {
  const t = dossier?.totals;
  if (!t || t.complete === false) return null;
  if (!Number.isFinite(t.price) || !Number.isFinite(t.grossProfit)) return null;
  return {
    asin: String(dossier?.product?.id ?? dossier?.product?.asin ?? ''),
    price: t.price,
    gross: t.grossProfit,
    fbaShare: t.fbaSharePct ?? null,
  };
}

/**
 * 货源可疑判定：1688 以图搜图会把人带到别的品类（实测：挂烫机→扫地机滤芯 ¥3、竹蒸笼→纸尿裤、门缝刷→吸尘器配件）。
 * 规则（都写进报告，宁可标可疑也不当成算过）：
 *   ① 货款占售价 <1%：几乎不可能是同款（除了极低成本的纸品/配件）
 *   ② 1688 标题带「适用于/配件/滤芯/替换/纸尿裤/垫」等词，而商品标题不像配件
 * @returns {string|null} 可疑原因；null = 没发现明显问题（不等于核实过）
 */
export function supplySuspicion(dossier, supply = null) {
  const price = Number(dossier?.totals?.price);
  const goods = (dossier?.costLines ?? []).find((l) => l.key === 'goods')?.usd;
  const quoteTitle = String(supply?.quote?.title ?? dossier?.supply?.quote?.title ?? '');
  const productTitle = String(dossier?.product?.title ?? '');
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(goods)) return null;
  const share = goods / price;
  if (share < 0.025) return `货款只占售价 ${(share * 100).toFixed(1)}%，几乎不可能是同款（1688 匹配到别的品）`;
  if (share > 0.95) return `货款占售价 ${(share * 100).toFixed(0)}%，不像正常货源`;
  const partsRe = /(适用于|配件|滤芯|替换|纸尿裤|尿不湿|垫|贴纸|耗材)/;
  if (quoteTitle && partsRe.test(quoteTitle) && !partsRe.test(productTitle)) {
    return `1688 货源标题像配件/耗材（${quoteTitle.slice(0, 18)}…），和商品不像同款`;
  }
  return null;
}

/**
 * 粗毛利 → 三档情景净利。
 * @param {{price:number, gross:number}} row
 * @param {{returnRate?:number, adRate?:number, dutyRates?:number[]}} [opts]
 */
export function netScenarios(row, opts = {}) {
  const {returnRate, adRate, dutyRates} = {...DEFAULTS, ...opts};
  const returns = round2(row.price * returnRate);
  const ad = round2(row.price * adRate);
  const scenarios = dutyRates.map((rate) => {
    const duty = round2(row.price * rate);
    const net = round2(row.gross - returns - ad - duty);
    return {dutyRate: rate, duty, net, netPct: round1((net / row.price) * 100)};
  });
  const base = scenarios.find((s) => s.dutyRate === 0);
  const mid = scenarios.find(
    (s) => s.dutyRate === (dutyRates.includes(0.05) ? 0.05 : dutyRates[Math.min(1, dutyRates.length - 1)]),
  );
  const verdict = !base || base.net <= 0 ? '不做' : mid && mid.net > 0 ? '可做' : '擦线';
  return {returns, ad, scenarios, verdict};
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}
export function round2(n) {
  return Math.round(n * 100) / 100;
}

/** 扫一个 out/dive/<day> 目录，出净利表；算不全的单独列出来 */
export function scanDiveDir(dir, opts = {}) {
  const rows = [];
  const skipped = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    let j;
    try {
      j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      skipped.push({file: f, reason: 'json 读不了'});
      continue;
    }
    const g = grossFromDossier(j.dossier);
    if (!g) {
      skipped.push({file: f, reason: '成本没算全（complete=false 或缺字段）'});
      continue;
    }
    const doubt = supplySuspicion(j.dossier, j.supply);
    if (doubt) {
      skipped.push({file: f, reason: `货源可疑：${doubt}`});
      continue;
    }
    rows.push({...g, ...netScenarios(g, opts)});
  }
  rows.sort((a, b) => (b.scenarios?.[1]?.net ?? 0) - (a.scenarios?.[1]?.net ?? 0));
  return {rows, skipped};
}

/** Markdown 表 */
export function renderNetTable({rows, skipped}) {
  const L = [
    '| 候选 | 售价 | 粗毛利 | 退货预提 | 广告 | 净利(0%税) | 净利(5%) | 净利(10%) | 判定 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const r of rows) {
    const s = r.scenarios;
    L.push(
      `| ${r.asin} | $${r.price.toFixed(2)} | $${r.gross.toFixed(2)} | $${r.returns.toFixed(2)} | $${r.ad.toFixed(2)} | $${s[0].net.toFixed(2)} | $${s[1].net.toFixed(2)} | $${s[2].net.toFixed(2)} | ${r.verdict} |`,
    );
  }
  if (skipped?.length) {
    L.push('', `算不全、没进表的：${skipped.map((x) => `${x.file}（${x.reason}）`).join('；')}`);
  }
  return L.join('\n');
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  const dir = process.argv[2] ?? 'out/dive/2026-12-02';
  const result = scanDiveDir(dir);
  console.log(renderNetTable(result));
  const counts = result.rows.reduce((a, r) => ((a[r.verdict] = (a[r.verdict] ?? 0) + 1), a), {});
  console.log(`\n共 ${result.rows.length} 个；判定分布 ${JSON.stringify(counts)}；算不全 ${result.skipped.length} 个`);
}
