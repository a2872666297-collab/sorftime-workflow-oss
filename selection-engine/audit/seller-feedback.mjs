// seller-feedback.mjs — 把人工回传的样品/报价证据自动并回 claim chart、账和结论（2026-12-15）
//
// 人不做"选品判断"，只做只有人能做的事：拍样品、问供应商拿价。回来以后不用手改报告——
// 写一个 JSON 喂进来，脚本自动更新权利要求特征状态、按新报价重算毛利、给新的动作建议。
//
// 用法：
//   node selection-engine/audit/seller-feedback.mjs --asin=B0H3DMHYVH --file=out/legal-review/seller-input-B0H3DMHYVH.json
// JSON 示例：
// {
//   "quoteCny": 2.3, "quoteNote": "义乌厂 2026-12-16 回复 500 件价", "quoteDate": "2026-12-16",
//   "samples": ["out/legal-review/products/B0H3DMHYVH-sample-1.jpg"],
//   "structure": [{"item": "锥形立柱", "found": false, "evidence": "实拍+供应商确认"}],
//   "features": [{"no": "US11077981B2", "claimNo": 1, "text": "conical columns", "status": "absent", "evidence": "实拍没有立柱"}]
// }
// 输出：out/legal-review/<ASIN>-feedback.json 和 .md
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseCliArgs} from './cli-common.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const args = parseCliArgs();
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[%,$]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/** 纯函数：把人工证据并进 review/candidate，返回新的对象（不修改入参） */
export function applySellerFeedback({review, candidate, input = {}}) {
  const charts = JSON.parse(JSON.stringify(review?.charts ?? []));
  const updates = [];
  for (const f of input.features ?? []) {
    const no = String(f.no ?? '').trim();
    const claimNo = Number(f.claimNo);
    const text = String(f.text ?? '')
      .trim()
      .toLowerCase();
    if (!no || !claimNo || !text) continue;
    const chart = charts.find((c) => c.no === no);
    if (!chart) continue;
    for (const cl of chart.chart ?? []) {
      if (Number(cl.claimNo) !== claimNo) continue;
      for (const kind of ['matched', 'missing']) {
        for (let i = 0; i < (cl[kind] ?? []).length; i += 1) {
          if (!String(cl[kind][i]).toLowerCase().includes(text)) continue;
          cl.sellerStatus = f.status === 'present' ? 'present' : f.status === 'absent' ? 'absent' : 'unclear';
          cl.sellerEvidence = String(f.evidence ?? '').slice(0, 300);
          cl.sellerUpdatedAt = new Date().toISOString();
          updates.push({no, claimNo, kind, feature: String(cl[kind][i]).slice(0, 120), status: cl.sellerStatus});
        }
      }
    }
  }

  const account = candidate?.account ? JSON.parse(JSON.stringify(candidate.account)) : null;
  let newAccount = null;
  const oldCny = num(account?.quote?.cny);
  const newCny = num(input.quoteCny);
  if (account && newCny !== null && newCny > 0 && oldCny !== null && oldCny > 0 && num(account.goods?.usd) !== null) {
    const goods = num(account.goods.usd);
    const totalCost = num(account.totalCost);
    const price = num(account.priceUsd ?? candidate?.price);
    const newGoods = Math.round(goods * (newCny / oldCny) * 100) / 100;
    newAccount = {
      ...account,
      quote: {...(account.quote ?? {}), cny: newCny, note: String(input.quoteNote ?? '').slice(0, 200)},
      goods: {...(account.goods ?? {}), usd: newGoods, source: 'seller-quote', basis: `卖家回传报价 ${newCny} 元/件`},
      totalCost: totalCost !== null ? Math.round((totalCost - goods + newGoods) * 100) / 100 : null,
    };
    if (newAccount.totalCost !== null && price !== null) {
      newAccount.grossProfit = Math.round((price - newAccount.totalCost) * 100) / 100;
      newAccount.grossMarginPct = Math.round((newAccount.grossProfit / price) * 1000) / 10;
      newAccount.breakEvenAcosPct = newAccount.grossMarginPct;
      const ad = num(account.adCostPerOrder) ?? 0;
      newAccount.netAfterAd = Math.round((newAccount.grossProfit - ad) * 100) / 100;
    }
  }

  const presentCount = updates.filter(
    (u) => u.status === 'present' && charts.find((c) => c.no === u.no)?.detail?.legal_bucket === 'blocking',
  ).length;
  const absentCount = updates.filter((u) => u.status === 'absent').length;
  const margin = num(newAccount?.grossMarginPct ?? account?.grossMarginPct);
  let decision;
  if (presentCount > 0) decision = '需要律师/改款：卖家证据显示在权或待审专利的某个权利要求特征已对应，不能当"不落入"';
  else if (margin !== null && margin < 15) decision = `需改价/改款：按回传报价毛利 ${margin}% < 15%（自定线）`;
  else if (absentCount > 0) decision = '可继续：卖家证据确认相关权利要求特征缺失；请保留照片与证据';
  else decision = '证据已记录，但还没把关键权利要求特征确认完：继续按结构清单补证据';
  return {
    generatedAt: new Date().toISOString(),
    disclaimer: '这不是律师意见；人工回传证据只影响风险初筛和账，不构成不侵权结论。',
    input,
    featureUpdates: updates,
    before: account
      ? {
          quoteCny: oldCny,
          goodsUsd: num(account.goods?.usd),
          totalCost: account.totalCost,
          grossProfit: account.grossProfit,
          grossMarginPct: account.grossMarginPct,
          netAfterAd: account.netAfterAd,
        }
      : null,
    after: newAccount
      ? {
          quoteCny: newCny,
          goodsUsd: newAccount.goods.usd,
          totalCost: newAccount.totalCost,
          grossProfit: newAccount.grossProfit,
          grossMarginPct: newAccount.grossMarginPct,
          netAfterAd: newAccount.netAfterAd,
        }
      : null,
    charts,
    decision,
  };
}

async function main() {
  if (!args.asin || !args.file) {
    console.error('用法：--asin=<ASIN> --file=<卖家回传.json>');
    process.exit(2);
  }
  const ASIN = String(args.asin).trim();
  const input = JSON.parse(fs.readFileSync(String(args.file), 'utf8'));
  const rvFile = path.join(REPO, 'out/legal-review', `${ASIN}.json`);
  if (!fs.existsSync(rvFile)) throw new Error(`先跑 legal-review：没有 ${rvFile}`);
  const review = JSON.parse(fs.readFileSync(rvFile, 'utf8'));
  // 找最新候选记录
  let candidate = null;
  for (const d of fs.readdirSync(path.join(REPO, 'out/blueocean')).sort().reverse()) {
    const f = path.join(REPO, 'out/blueocean', d, 'candidates.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) {
      try {
        const c = JSON.parse(line);
        if (String(c.asin) === ASIN) {
          candidate = c;
          break;
        }
      } catch {
        /* 坏行跳过 */
      }
    }
    if (candidate) break;
  }
  const out = applySellerFeedback({review, candidate, input});
  const outDir = path.join(REPO, 'out/legal-review');
  fs.writeFileSync(path.join(outDir, `${ASIN}-feedback.json`), `${JSON.stringify(out, null, 1)}\n`, 'utf8');
  // 同步更新主审查 JSON 的 claim chart 与 account（下一次读就是最新）
  if (candidate?.account && out.after) candidate.account = out.after;
  review.charts = out.charts;
  review.sellerFeedback = {
    generatedAt: out.generatedAt,
    decision: out.decision,
    featureUpdates: out.featureUpdates,
    after: out.after,
  };
  fs.writeFileSync(rvFile, `${JSON.stringify(review, null, 1)}\n`, 'utf8');
  const md = [
    `# ${ASIN} 卖家回传证据更新`,
    '',
    `> ${out.disclaimer}`,
    '',
    `**新建议：${out.decision}**`,
    '',
    '## 人工证据',
    `- 样品照片：${(input.samples ?? []).join('、') || '未提供'}`,
    ...(input.structure ?? []).map(
      (s) => `- 结构「${s.item}」：${s.found ? '有' : '没有'}（${s.evidence ?? '无说明'}）`,
    ),
    '',
    '## 权利要求特征更新',
    ...(out.featureUpdates.length
      ? out.featureUpdates.map((u) => `- ${u.no} 权利要求 ${u.claimNo}：${u.status}｜${u.feature}`)
      : ['- 没有匹配到特征（检查 no/claimNo/text）']),
    '',
    '## 账更新',
    out.before
      ? `- 回传前：报价 ${out.before.quoteCny ?? '?'} 元，毛利 ${out.before.grossMarginPct ?? '?'}%，扣广告 ${out.before.netAfterAd ?? '?'}`
      : '- 没有候选账',
    out.after
      ? `- 回传后：报价 ${out.after.quoteCny} 元，毛利 ${out.after.grossMarginPct ?? '?'}%，扣广告 ${out.after.netAfterAd ?? '?'}`
      : '- 未给 quoteCny，账不变',
    '',
  ];
  fs.writeFileSync(path.join(outDir, `${ASIN}-feedback.md`), `${md.join('\n')}\n`, 'utf8');
  console.log(md.join('\n'));
  console.log(`写入 out/legal-review/${ASIN}-feedback.json / .md，并更新 ${ASIN}.json`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
