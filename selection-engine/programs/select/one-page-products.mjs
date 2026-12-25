// programs/select/one-page-products.mjs — 一页结论版：最值得看的品与最接近的候选
import {caveatHintsOf} from './rules.mjs';
import {num, cell, money} from './one-page-common.mjs';

export function renderOnePageProducts(ctx, push) {
  const {report, day, byId, currency, planEmpty, premiumMode, screenOnly, fallback, pendingFallback, top, nearMisses} =
    ctx;

  // 最值得看的品（含 1688 倒推拿货天花板）
  push(
    planEmpty && fallback.length
      ? premiumMode
        ? '## 可做品（精品评审明细见完整报告）'
        : screenOnly
          ? '## 这些是可做品（初筛，还没分档）'
          : '## 这些是可做品（深挖没跑完，还没分档）'
      : planEmpty && pendingFallback.length
        ? '## 候选品（待核：带风险标记，可先看拿货天花板）'
        : '## 最值得看的品',
    '',
  );
  if (!top.length) {
    push(
      '这一轮没有够格的品——不是"没有机会"，是这批没过全部门槛。看下面「最接近的候选」（只差 1–2 条自定线），直接看短板和拿货天花板决定做不做。',
      '',
    );
  } else {
    push(
      '| 品 | 类目 | 售价 | 重量 | 月销 | 近3月 | 余量 | 首单 | 1688天花板(按现价，拿货+头程) | 为什么值得看 / 卡在哪 |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |',
    );
    // 这个品所在类目的摘要（查没查类目走势从这里看）
    const marketBriefOf = (c, row) =>
      (report.markets ?? []).find((m) => String(m.nodeId ?? '') === String(c?.nodeId ?? row?.nodeId ?? '')) ?? null;
    for (const row of top) {
      const c = byId.get(String(row.id)) ?? row;
      const mktBrief = marketBriefOf(c, row);
      push(productRowLine(row, c, mktBrief, {day, currency, planEmpty}));
    }
    push('');
    // 类目走势没查的要说明（2026-12-04）：类目走势是整轮最贵的一次调用，默认只给"缓存里已有的"和
    // "出了可做的类目里前 N 个"查；没轮到的不许和"查了没数据"混在一起
    const tc = report.meta?.trendCheck ?? null;
    const unchecked = top.filter(
      (row) => marketBriefOf(byId.get(String(row.id)) ?? row, row)?.trendChecked === false,
    ).length;
    if (unchecked > 0) {
      push(
        `> 上表有 **${unchecked}** 个品写"类目走势没查"：类目走势是整轮最贵的一次调用，本轮${tc ? `只给出货的类目里前 ${num(tc.max) ?? 0} 个现取了` : '没给这些类目查'}（缓存里已有的照旧先查）。这些品所在的类目是不是在退潮 / 淡季没核，深挖前先补查。`,
        '',
      );
    }
    // 两种成本口径不能混着比毛利（2026-12-01）
    if (
      top.some(
        (row) =>
          String(
            (byId.get(String(row.id)) ?? row).supplyFit?.costBasis ?? (byId.get(String(row.id)) ?? row).costBasis,
          ) === 'similar-estimate',
      )
    ) {
      push('> 成本口径：同款报价=1688 真报价；相似品估算=拿相近品推算，毛利偏乐观，别跟同款报价直接比。', '');
    }
    if (planEmpty && premiumMode) {
      push(
        '> 精品模式看的是「精品单品评审」段：档位、该档毛利线、启动资金区间、回本月数。上面这几个只是过了品级判据，评审明细在同目录 `select.md`。',
        '',
      );
    } else if (planEmpty) {
      push(
        '> 还没跑完深挖分档时，先用「1688天花板」去问工厂拿货+头程报价；要出主力/试款分档可加 `--spread`，或对单个品直接做 `dive` 深挖。',
        '',
      );
    }
  }
  if (top.length < 5 && nearMisses.length) {
    push('## 最接近的候选（只差 1–2 条自定线）', '');
    push(
      '| 品 | 类目 | 售价 | 月销 | 评论 | 1688天花板(按现价，拿货+头程) | 只差哪条线 |',
      '| --- | --- | ---: | ---: | ---: | --- | --- |',
    );
    for (const p of nearMisses.slice(0, 5)) {
      push(
        `| ${p.id} | ${p.market ?? '缺'} | ${money(currency, p.price)} | ${cell(num(p.salesMonthly))} | ${cell(num(p.reviewCount))} | ${p.targetCost?.line ?? '缺'} | ${String((p.hard ?? []).join('；')).slice(0, 48)} |`,
      );
    }
    push('');
  }
}

function productRowLine(row, c, mktBrief, {day, currency, planEmpty}) {
  const price = money(currency, c.price ?? row.price);
  const sales = cell(num(c.salesMonthly ?? row.salesMonthly));
  const gap = cell(num(c.econ?.gapPt ?? row.gapPt), 'pt');
  // 换思路后趋势是第一准入条件：近 3 个完整月 vs 前 3 个，正数才算在涨。
  // 初筛没采单品日销快照，这一格给类目走势（2026-12-04：以前初筛永远是"判不了"，花 25 积分查来的类目走势没露面）；
  // 类目走势没查（--trend-check=yielding 下名额用完）就写"没查"，不和"查了没数据"的"判不了"混在一起
  const trendPct = num(c.trend?.growthPct ?? row.trend?.growthPct);
  // 类目走势：优先本品所在市场的走势（初筛清单行上没带 marketTrend，从类目摘要里取——2026-12-04：
  // 以前初筛清单永远走不到这一格，查了的类目走势也印成"判不了"）
  const mt = c.marketTrend ?? mktBrief?.categoryTrend ?? null;
  const trendCell =
    trendPct !== null
      ? `${trendPct > 0 ? '+' : ''}${Math.round(trendPct)}%`
      : mt?.ok
        ? `类目${mt.pct > 0 ? '+' : ''}${mt.pct}%${mt.severe ? '，退潮' : ''}`
        : mktBrief?.trendChecked === false
          ? '类目走势没查'
          : '判不了';
  const cap = money(currency, c.capital?.cashRequiredUsd ?? row.capitalUsd);
  // 往轮已选过的品、回锅类目里的品，在表里标出来（2026-12-04）：不让"以前选过的"看起来像"这轮新发现的"
  const seenMark = c.seenBefore ?? row.seenBefore ?? null;
  const seenLabel = !seenMark
    ? ''
    : day && String(seenMark.firstDay ?? '') === String(day)
      ? '（今天前几轮已选过）'
      : '（往日已选过）';
  const marketCell = `${c.market ?? row.market ?? '缺'}${seenLabel}${mktBrief?.fromHistory ? '（类目回锅）' : ''}`;
  const baseCeiling = c.targetCost?.line ?? row.targetCost?.line ?? null;
  const fb = c.fallbackTargetCost ?? row.fallbackTargetCost ?? null;
  const ceiling = baseCeiling ? (fb?.line ? `${baseCeiling}（白牌按均价：${fb.line}）` : baseCeiling) : '缺';
  const why =
    c.decision?.note ??
    (row.verdict === '待核' && row.pending?.length ? `待核：${row.pending[0]}` : null) ??
    c.notes?.[0] ??
    (c.trial?.ready ? '过全部门槛' : planEmpty ? '可做，待核拿货价' : '待核');
  // 深挖前要 0 成本核的（品牌是不是网红 / 站外溢价、外观风险）：表里点一句，不只头名才提醒（2026-12-04）
  const preChecks = Array.isArray(c.preDiveChecks ?? row.preDiveChecks) ? (c.preDiveChecks ?? row.preDiveChecks) : [];
  const brandCheck = preChecks.find((t) => String(t).includes('先 0 成本搜品牌'));
  const brandName = String(c.brand ?? row.brand ?? '').trim();
  const shapeCheck = preChecks.find((t) => t !== brandCheck && /外观/.test(String(t)));
  // 带几条"只提醒"的标签就贴几条短标签（全句在上一页那段提醒里），免得"为什么"一栏被截断看不全
  const caveatCues = caveatHintsOf({
    adHeavy: c.adHeavy ?? row.adHeavy,
    feeHeavy: c.feeHeavy ?? row.feeHeavy,
    premium: c.premium ?? row.premium,
  }).map((h) => `⚠ ${h.split('，')[0]}`);
  const cues = [
    brandCheck && brandName ? `⚠ 先核品牌「${brandName}」` : null,
    shapeCheck ? '⚠ 外观风险先查' : null,
    ...caveatCues,
  ].filter(Boolean);
  // 重量（2026-12-09 用户定调）：初筛末尾补采过详情后，这一列从"缺"变成实测值；缺就照实写缺，不补 0
  const weightRaw = c.weightKg ?? row.weightKg ?? c.row?.weightKg ?? row.row?.weightKg;
  const weightCell =
    weightRaw === null || weightRaw === undefined || !Number.isFinite(Number(weightRaw))
      ? '缺'
      : `${Number(weightRaw).toFixed(2)}kg`;
  return `| ${row.id} | ${marketCell} | ${price} | ${weightCell} | ${sales} | ${trendCell} | ${gap} | ${cap} | ${ceiling} | ${[String(why), ...cues].join('；').slice(0, 90)} |`;
}
