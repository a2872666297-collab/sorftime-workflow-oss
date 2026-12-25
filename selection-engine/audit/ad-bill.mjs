// audit/ad-bill.mjs — 广告账的命令行入口（2026-12-11）
//
// 查法、算法、判读都搬到 programs/blueocean/ad-audit.mjs 了——蓝海管线里用的是同一份代码，
// 不许"手工查一套、管线算一套"。这个文件只剩三件事：解析参数、调一遍、把明细落盘。
//
// 用法：
//   node selection-engine/audit/ad-bill.mjs --id=B0HHDQQ6MH --price=32.5
//   [--site=US] [--pages=2] [--max-words=12] [--no-cli]
// 产物：out/audit/ad-bill-<ASIN>.md / .json
import fs from 'node:fs';
import {join} from 'node:path';
import {repoRoot} from '../platforms/core/mcp.mjs';
import {startRun} from '../platforms/core/budget.mjs';
import {fetchCreditLeft} from '../platforms/core/usage.mjs';
import {buildAdBillModel, adBillVerdict, collectAdBill} from '../programs/blueocean/ad-audit.mjs';

// 管线用同一个算法；这里再导出一次，老的引用（含测试）不用改
export {buildAdBillModel, adBillVerdict};

/** 余额差才是实扣。拿不到、前后倒挂、负数一律 null，不能拿内部估算顶。 */
export function actualCreditSpend(before, after) {
  if (before === null || before === undefined || before === '' || after === null || after === undefined || after === '')
    return null;
  const a = Number(before);
  const b = Number(after);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 || b > a) return null;
  return Math.round((a - b) * 100) / 100;
}

/** 广告账的积分行：实扣、余额、内部估算分开写。 */
export function creditReportLine(o = {}) {
  const estimate = o.creditUsed ?? '算不出';
  if (o.creditActual !== null && o.creditActual !== undefined && Number.isFinite(Number(o.creditActual)))
    return `调用 ${o.callsUsed ?? '?'} 次，实扣 ${o.creditActual} 积分（余额 ${o.creditBefore} → ${o.creditAfter}）；内部估算 ${estimate} 积分。`;
  return `调用 ${o.callsUsed ?? '?'} 次，内部估算 ${estimate} 积分；实扣没取到（余额差算不出）。`;
}

const argv = process.argv.slice(2);
const flag = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n) => argv.includes(`--${n}`);
// 入口参数只在 CLI 跑的时候解析（被测试 import 时不许 exit）
function cliConfig() {
  const id = String(flag('id') ?? '').trim();
  if (!id) {
    console.log(
      '用法：node selection-engine/audit/ad-bill.mjs --id=<ASIN> --price=<售价> [--site=US] [--pages=2] [--max-words=12] [--no-cli]',
    );
    process.exit(1);
  }
  return {
    ASIN: id,
    SITE: String(flag('site') ?? 'US').toUpperCase(),
    PRICE: Number(flag('price') ?? 0) || null,
    PAGES: Math.max(1, Number(flag('pages') ?? 2) || 2),
    MAX_WORDS: Math.max(1, Number(flag('max-words') ?? 12) || 12),
    WITH_CLI: !has('no-cli'),
  };
}

async function main() {
  const {ASIN, SITE, PRICE, PAGES, MAX_WORDS, WITH_CLI} = cliConfig();
  startRun({label: `ad-bill:${ASIN}`, maxCalls: 90, platform: 'amazon'});
  let creditBefore = null;
  try {
    creditBefore = (await fetchCreditLeft()).creditLeft;
  } catch {
    /* 余额查不到不拦采集；实扣会写没取到 */
  }
  // CLI 版查全：流量词 2 页、12 个词、词下广告位和走势各 3 个，再补一条实时搜索页
  const out = await collectAdBill({
    asin: ASIN,
    price: PRICE,
    site: SITE,
    pages: PAGES,
    maxWords: MAX_WORDS,
    serpWords: 3,
    trendWords: 3,
    withCli: WITH_CLI,
    log: () => {},
  });
  let creditAfter = null;
  try {
    creditAfter = (await fetchCreditLeft()).creditLeft;
  } catch {
    /* 采集后的余额查不到：照常落盘，实扣写没取到 */
  }
  out.creditBefore = creditBefore;
  out.creditAfter = creditAfter;
  out.creditActual = actualCreditSpend(creditBefore, creditAfter);
  out.verdict = adBillVerdict(out.model, {price: PRICE});

  const md = render(out);
  const dir = join(repoRoot, 'out/audit');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(join(dir, `ad-bill-${ASIN}.md`), md);
  fs.writeFileSync(join(dir, `ad-bill-${ASIN}.json`), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`产物：${join(dir, `ad-bill-${ASIN}.md`)}`);
  console.log(creditReportLine(out));
  if (out.model.blendedCostPerAdOrder !== null)
    console.log(
      `每单广告费（加权）：$${out.model.blendedCostPerAdOrder}；全广告占售价 ${out.model.allAdSharePct}%；全店广告份额 ${out.model.adWordSharePct}%；TACOS 估算 ${out.model.tacosPct}%`,
    );
  console.log(`判读：${out.verdict.level}${out.verdict.reasons.length ? `（${out.verdict.reasons.join('；')}）` : ''}`);
}

function render(o) {
  const L = [];
  const m = o.model;
  const v = o.verdict ?? adBillVerdict(m, {price: o.price});
  L.push(`# 广告费账：${o.asin}（${o.site}）`, '');
  L.push(`口径日期 ${o.at.slice(0, 10)}｜售价 $${m.price ?? '缺'}`, '');
  L.push('## 一、结论', '');
  L.push(
    `- 判读：**${{bad: '过不去', watch: '要注意', ok: '还行', unknown: '算不出'}[v.level] ?? v.level}**${v.reasons.length ? `——${v.reasons.join('；')}` : ''}`,
  );
  L.push(
    `- 每单广告费（按广告点击量加权）：**${m.blendedCostPerAdOrder === null ? '算不出' : `$${m.blendedCostPerAdOrder}`}**`,
  );
  L.push(`- 如果每一单都靠广告：占售价 **${m.allAdSharePct === null ? '算不出' : `${m.allAdSharePct}%`}**`);
  L.push(
    `- 全店广告份额（曝光量×点击份额折算）：**${m.adWordSharePct === null ? '算不出' : `${m.adWordSharePct}%`}**｜TACOS 估算 **${m.tacosPct === null ? '算不出' : `${m.tacosPct}%`}**`,
  );
  L.push(
    `- 参与加权的词：${m.pricedWordCount} 个；有曝光权重的词合计权重 ${m.totalExposureWeight}，其中广告点击 ${m.totalAdClicks}`,
  );
  const bad = m.words.filter((w) => w.adClicks > 0 && w.acosDerived !== null && w.acosDerived > 100);
  if (bad.length)
    L.push(
      `- **广告词质量差**：${bad.length} 个广告词的理论 ACOS 超过 100%（${bad.map((w) => `${w.keyword} ${w.acosDerived}%`).join('、')}），这些词花一单亏一单`,
    );
  for (const n of m.notes) L.push(`- 注意：${n}`);
  L.push('');
  L.push('## 二、这个品的广告事实', '');
  L.push(
    `- 反查流量词 ${o.traffic.length} 个：带广告位 ${o.traffic.filter((t) => t.hasAd).length} 个，带自然位 ${o.traffic.filter((t) => t.hasOrganic).length} 个`,
  );
  L.push(
    `- 广告结构：${o.structure?.campaignCount ?? 0} 个活动、${o.structure?.adGroupCount ?? 0} 个广告组、${o.structure?.keywordCount ?? 0} 个在投词`,
  );
  if (o.cliSerp) {
    L.push(
      `- CLI 实时搜索页（${o.cliSerp.keyword}）：${o.cliSerp.ok ? (o.cliSerp.asinFound ? '这个品在第一页出现' : '第一页没看到这个品') : `没取到（${o.cliSerp.reason ?? o.cliSerp.error ?? '未知'}）`}`,
    );
  }
  L.push('');
  L.push('## 三、逐词数据（只列有广告曝光的词）', '');
  L.push(
    '| 词 | 词内广告占比 | 月搜 | 点击份额 | 曝光权重 | 广告点击 | CPC | 转化率 | 每单广告费 | 理论 ACOS | 来源 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  );
  const adRows = m.words
    .filter((w) => w.adClicks > 0 || w.adRatioPct > 0)
    .sort((a, b) => (b.adClicks || 0) - (a.adClicks || 0));
  for (const w of adRows) {
    const acos =
      w.acosDerived === null || w.acosDerived === undefined
        ? '缺'
        : `${w.acosDerived}%${w.acosDerived > 100 ? '（打不动）' : ''}`;
    L.push(
      `| ${w.keyword} | ${w.adRatioPct ?? 0}% | ${w.monthlySearchVolume ?? '缺'} | ${w.clickSharePct ?? '缺'} | ${w.exposureWeight ?? 0} | ${w.adClicks ?? 0} | ${w.cpc ?? '缺'} | ${w.cvrPct === null || w.cvrPct === undefined ? '缺' : `${Math.round(w.cvrPct * 100) / 100}%`} | ${w.costPerOrder === null ? '算不出' : `$${w.costPerOrder}`} | ${acos} | ${w.from} |`,
    );
  }
  L.push('', '> 只列有广告曝光的词；自然流量词不参与这张表，它们进分母摊薄广告份额。', '');
  if (o.serpAds.length) {
    L.push('## 四、词下广告位（现在谁在投）', '');
    for (const s of o.serpAds) {
      if (s.error) L.push(`- ${s.keyword}：没取到（${s.error}）`);
      else
        L.push(
          `- ${s.keyword}：广告位 ${s.adCount} 个｜这个品在广告位里：${s.asinInAds ? '是' : '否'}｜前几名 ${
            s.top
              .map((x) => x.asin)
              .filter(Boolean)
              .join('、') || '缺'
          }`,
        );
    }
    L.push('');
  }
  if (o.trends.length || o.ranking.length) {
    L.push('## 五、走势', '');
    for (const t of o.trends)
      L.push(
        t.error ? `- ${t.keyword} CPC 走势没取到（${t.error}）` : `- ${t.keyword}：CPC 走势 ${t.points ?? '?'} 个点`,
      );
    for (const r of o.ranking)
      L.push(
        r.error
          ? `- ${r.keyword} 曝光位没取到（${r.error}）`
          : `- ${r.keyword}：曝光记录 ${r.summary?.total ?? '?'} 条（自然 ${r.summary?.organic ?? '?'} / 广告 ${r.summary?.ad ?? '?'}）`,
      );
    L.push('');
  }
  L.push('## 六、算法与不能算的', '');
  L.push('- 每单广告费 = CPC ÷ 购买转化率。转化率优先用关键词接口现算的；样本不够的词不用。');
  L.push('- 词内广告占比（`ad_traffic_ratio`）是这个词内部广告占几成，不是全店占比，不能直接加总。');
  L.push('- 全店广告份额 = Σ(月搜索量 × 这个品的点击份额 × 词内广告占比) ÷ Σ(月搜索量 × 这个品的点击份额)。');
  L.push('- TACOS 估算 = 全店广告份额 × 每单广告费 ÷ 售价。点击份额是"点击"不是"订单"，所以是估算。');
  L.push(
    '- **查不到**：实际花费、实际 TACOS、广告订单占比、实际 CPC——这些只在卖家后台；接口只有对手侧结构和市场侧出价。',
  );
  L.push('- CPC 是市场建议出价，不是这个卖家实际付的钱；转化率是关键词层面的，不是这条链接自己的。');
  L.push('');
  L.push(creditReportLine(o));
  return L.join('\n');
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('ad-bill.mjs')) {
  await main();
}
