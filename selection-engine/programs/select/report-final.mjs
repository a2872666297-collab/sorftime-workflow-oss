// report-final.mjs — 报告渲染：精品单品评审、深挖结果、本地模型加工记录与口径限制
import {PREMIUM_TIERS, formatUsdRange, startupCostFor} from '../../knowledge/premium-startup-costs.mjs';
import {cnyPerUsdNow} from '../../economics/config.mjs';
import {isMissing} from './rules.mjs';
import {PENDING, cell, list, localeLine, num, table} from './report-common.mjs';

export function renderReportFinal({report, m, push, labels, usd}) {
  if (m.settings?.mode === 'premium') renderPremiumReview({report, m, push, usd});

  if (report.finalists.length) renderFinalists({report, push, labels, usd});
  else if (!m.settings.deep) {
    push(
      '## 深挖',
      '',
      '这一轮没有开深挖：走势、1688 算账、专利都没查。上面的品只是"值得细看"，不是"可以做"的结论。',
      '',
    );
  }

  push('## 本地模型加工记录', '', localeLine(report.local), '');
  push('## 口径与限制', '');
  for (const line of report.limitations) push(`- ${line}`);
  if (!m.selfcheck)
    push(
      `- 真实调用 ${m.callsUsed} 次（失败 ${m.callsFailed} 次）；额度 ${cell(m.creditBefore)} → ${cell(m.creditAfter)}。`,
    );
  push('');
}

// 精品单品评审（2026-12-01 重写）：卖家常常不知道自己有多少钱可投，逼他填数字就是逼他编。
// 所以反过来——**把"这个品要多少钱、多久、要什么资质"算出来给他看**，他只判断"扛不扛得住"。
// 三档（轻/中/重）门槛与成本都不同；没说资金就默认最保守的轻档，并在报告里写明这是假设。
function renderPremiumReview({report, m, push, usd}) {
  const tierKey = String(m.settings?.premiumTier ?? 'light');
  const tierInfo = PREMIUM_TIERS[tierKey] ?? PREMIUM_TIERS.light;
  push('## 精品单品评审', '');
  push(
    `档位：**${tierInfo.name}**——${tierInfo.what}。该档毛利线 ≥${tierInfo.marginMinPct}%（经验口径，非平台标准，可调）。` +
      (m.settings?.premiumTierProvided
        ? ''
        : '本轮**没有指定档位**，按最保守的轻档处理；要上中/重档用 `--premium-tier=mid|heavy`。'),
    '',
  );
  const rows = (report.finalists ?? []).filter((c) => c?.econ || c?.reviews || c?.patentScreen || c?.patentImage);
  if (!rows.length) {
    push('本轮没有走到评审这一步的品（没开深挖，或没有入围品）。', '');
  } else {
    const priceBasisMargin = (c) => {
      // 售价口径毛利：econ.marginPct 的分母是"退货后净收入"，跟行业说的"毛利率"不是一个分母。
      // 评审统一用售价口径（grossProfit / price），并把这个差别写进口径里。
      const price = num(c.price);
      const gross = num(c.econ?.grossProfit);
      if (price === null || price <= 0 || gross === null) return null;
      return Math.round((gross / price) * 1000) / 10;
    };
    const evalOne = (c) => {
      const margin = priceBasisMargin(c);
      const miss = [];
      if (margin === null) miss.push('毛利没算出来');
      else if (margin < tierInfo.marginMinPct) miss.push(`毛利 ${margin}%<${tierInfo.marginMinPct}%`);
      const hints = c.differentiation?.hints?.length ?? 0;
      if (hints === 0) miss.push('差异化没证据');
      const legal = c.patentImage?.riskLevel ?? null;
      if (legal === 'high' || legal === 'blocked') miss.push(`外观专利命中（${legal}）`);
      else if (legal !== 'low' && legal !== 'clear') miss.push('专利未核实（0 命中≠安全）');
      const sales = num(c.salesMonthly);
      const gross = num(c.econ?.grossProfit);
      const monthlyProfit = sales !== null && gross !== null ? sales * gross : null;
      const cost = startupCostFor(tierKey, {
        unitCostUsd: num(c.econ?.landedCost),
        cnyPerUsd: cnyPerUsdNow().value,
        monthlyProfitUsd: monthlyProfit,
        needsCert: null,
      });
      return {margin, miss, cost, monthlyProfit};
    };
    const body = rows.slice(0, 10).map((c) => {
      const e = evalOne(c);
      return [
        c.id,
        usd(c.price),
        e.margin === null ? PENDING : `${e.margin}%`,
        `${tierInfo.marginMinPct}%`,
        formatUsdRange(e.cost.totalUsd),
        e.cost.paybackMonths ? `${e.cost.paybackMonths[0]}–${e.cost.paybackMonths[1]} 个月` : PENDING,
        e.miss.length ? `缺 ${e.miss.length} 项` : `**按${tierInfo.name}可做**`,
      ];
    });
    push(table(['品', '售价', '毛利（售价口径）', '该档门槛', '启动资金', '回本月数', '结论'], body), '');
    const withMiss = rows.slice(0, 10).filter((c) => evalOne(c).miss.length > 0);
    if (withMiss.length) {
      push('差在哪：', '');
      for (const c of withMiss) push(`- ${c.id}：${evalOne(c).miss.join('；')}`);
      push('');
    }
    // 报价单：把"要多少钱、多久、什么资质"摊开，让卖家自己判断
    const first = rows[0];
    const e0 = evalOne(first);
    push(`### 报价单（${first.id}，按${tierInfo.name}）`, '');
    push(
      `- 模具：${formatUsdRange(e0.cost.moldUsd)}（人民币 ¥${tierInfo.moldCny[0].toLocaleString('en-US')}–${tierInfo.moldCny[1].toLocaleString('en-US')}，按复杂度）`,
    );
    push(`- 认证：${formatUsdRange(e0.cost.certUsd)}（FCC SDoC $500–2,500 / 带射频 $3,000–10,000，**按型号**）`);
    push(
      `- 首批货款：${formatUsdRange(e0.cost.batchUsd)}（${tierInfo.batchUnits[0]}–${tierInfo.batchUnits[1]} 件${tierInfo.unitPremiumPct ? `，单件比现货贵约 ${tierInfo.unitPremiumPct}%` : ''}）`,
    );
    push(`- 广告测试：${formatUsdRange(e0.cost.adUsd)}（30–45 天 × 每日 $10–30，**估算不是实测**）`);
    push(`- 合计：**${formatUsdRange(e0.cost.totalUsd)}**；周期 ${e0.cost.leadDays[0]}–${e0.cost.leadDays[1]} 天`);
    for (const n of e0.cost.notes) push(`- 注意：${n}`);
    push('');
    push('这些是**区间不是报价**，品类/工厂不同差一倍正常。');
    push('');
    const qualified = rows.filter((c) => evalOne(c).miss.length === 0).length;
    push(
      qualified
        ? `本轮 ${qualified} 个品在该档下过满门槛——仍要拿真报价、做法务核对再下单。`
        : '本轮在该档下 **0 个**品过满门槛：报告不会把差一项的说成能做。换档位或换品再看。',
      '',
    );
  }
}

function renderFinalists({report, push, labels, usd}) {
  push('## 深挖结果', '');
  push(
    table(
      [
        '细分类目',
        labels.id,
        '品型',
        '售价',
        '月销',
        '评论',
        '主词',
        '每单广告费',
        '毛利率',
        '隐含ACOS',
        '差',
        '近3月走势',
        '专利',
      ],
      report.finalists.map((c) => [
        c.market,
        c.id,
        cell(c.productType),
        usd(c.price),
        cell(c.salesMonthly),
        cell(c.reviewCount),
        cell(c.mainKeyword),
        usd(c.econ?.adCostPerOrder),
        `${cell(c.econ?.marginPct)}%`,
        `${cell(c.econ?.impliedAcosPct)}%`,
        `${cell(c.econ?.gapPt)}pt`,
        cell(c.trend?.growthPct, '缺'),
        cell(c.patent?.riskLevel, '未查'),
      ]),
    ),
    '',
  );
  for (const c of report.finalists) {
    push(`### ${c.market} · ${c.id}`, '');
    push(c.title ?? '', '');
    const signalLine = finalistSignalsLine(c.signals);
    if (signalLine) push(signalLine, '');
    if (c.decision) {
      push('- 行动条件：' + list(c.decision.go));
      push('- 停止条件：' + list(c.decision.stop));
      push('- 待核：' + list(c.decision.check));
    }
    // 入围复检（2026-11-30）：只有开了 --final-checks 才有；贵，所以只查最后几个
    const recheckLine = finalistRecheckLine(c);
    if (recheckLine) push(recheckLine);
    push('');
  }
}

function finalistSignalsLine(sg) {
  if (!sg) return null;
  const parts = [];
  if (sg.ads?.keywordCount) parts.push(`在投 ${sg.ads.keywordCount} 词`);
  const top = sg.traffic?.top?.[0];
  if (top) parts.push(`最大词「${top.keyword}」月搜 ${top.volume ?? '?'}`);
  if (sg.rank && !isMissing(sg.rank.min)) parts.push(`自然排名 ${sg.rank.min}–${sg.rank.max}`);
  if (sg.seller)
    parts.push(
      `卖家 ${sg.seller.nationality ?? '?'} / ${sg.seller.productCount ?? '?'} SKU / 反馈 ${sg.seller.feedback ?? '?'}`,
    );
  // 内容驱动平台（TikTok）：对手侧信号是「谁在带 + 视频热度」，不是关键词排名
  if (sg.content) {
    const ct = sg.content;
    const bits = [];
    if (ct.creators) bits.push(`带货达人 ${ct.creators}`);
    if (ct.videos) bits.push(`相关视频 ${ct.videos}`);
    if (ct.effectiveVideos) bits.push(`有播放数据的 ${ct.effectiveVideos}`);
    if (bits.length) {
      const tail = ct.sampleSufficient === false ? '（样本不足，只作参考）' : '';
      parts.push(`内容 ${bits.join(' / ')}${tail}`);
    }
  }
  return parts.length ? `- 对手侧：${parts.join('；')}` : null;
}

function finalistRecheckLine(c) {
  if (!(c.reviews || c.variations || c.patentImage)) return null;
  const bits = [];
  if (c.reviews) {
    const a = c.reviews.analysis;
    if (a?.ok) {
      const neg = (a.topNegative ?? [])
        .slice(0, 3)
        .map((t) => `${t.topic}(${t.negative})`)
        .join('、');
      bits.push(`差评主题 ${neg || '无'}（负向 ${a.negativeSharePct ?? '?'}%）`);
    } else {
      bits.push(`差评主题没取到：${a?.note ?? '未知原因'}`);
    }
    // 评论原文（2026-12-01）：摘要给主题，原文给"具体哪句在抱怨"，改款线索靠它
    if (c.reviews.raw?.count) {
      const first = (c.reviews.raw.reviews ?? []).find((r) => r.title || r.body);
      const quote = first ? String(first.title || first.body).slice(0, 40) : '';
      bits.push(
        `评论原文 ${c.reviews.raw.count} 条（≤3 星 ${c.reviews.raw.lowStarCount} 条${quote ? `，如「${quote}…」` : ''}）`,
      );
    }
  }
  if (c.variations) {
    const props = (c.variations.variants ?? [])
      .slice(0, 3)
      .map((v) => v.property)
      .filter(Boolean)
      .join(' / ');
    bits.push(`变体 ${c.variations.count ?? 0} 个${props ? `（${props}）` : ''}`);
  }
  if (c.patentImage) {
    bits.push(
      `外观专利图搜 ${c.patentImage.riskLevel ?? 'unknown'}${c.patentImage.reason ? `：${String(c.patentImage.reason).slice(0, 60)}` : ''}`,
    );
  }
  return `- 入围复检：${bits.join('；')}`;
}
