// programs/select/one-page-intro.mjs — 一页结论版：首屏与本周动作
import {caveatHintsOf} from './rules.mjs';
import {num, money, patentHitNote} from './one-page-common.mjs';

function pushTitleAndProfile({report, day}, push) {
  push(`# 一页结论${day ? `（${day}）` : ''}`, '');
  // 画像（2026-12-02）：先说这是按谁的情况选的
  const prof = report.profile;
  if (prof) {
    push(
      `**按谁的画像选**：${prof.tier}｜${[prof.factory ? '有工厂' : null, prof.ownBrand ? '自有品牌' : null].filter(Boolean).join('、') || '无工厂无品牌'}｜首批 ≤$${prof.capitalCapUsd}｜${(prof.reasons ?? [])[1] ?? ''}`,
      '',
    );
  }
}

function pushProductSource(report, push) {
  // 品从哪来（2026-12-03）：隐赚榜 vs 畅销榜必须写在首屏——没隐赚的平台/站点不许让人以为用的是隐赚
  if (report.meta?.productSourceLabel) {
    const platformName = String(report.meta.platformName ?? report.meta.platform ?? '?');
    const siteTag = String(report.meta.site ?? '');
    // "Amazon US" 已经带了站点就不再重复印一遍站点（以前印成 "Amazon US US"）
    const platformLine =
      siteTag && !platformName.toUpperCase().endsWith(` ${siteTag.toUpperCase()}`)
        ? `${platformName} ${siteTag}`
        : platformName;
    push(`**品从哪来**：${report.meta.productSourceLabel}｜平台 ${platformLine}`.trim(), '');
  }
}

function pushPickFirst({report, top, currency}, push) {
  // 积分少就先看这一个（2026-12-02）：并列清单让人挑不动，程序定一个 + 备胎
  if (report.pick?.first) {
    const f = report.pick.first;
    const sales = num(f.salesMonthly);
    push(
      `**积分少就先看这一个**：${f.id} ${f.title ?? ''}（${f.verdict}｜${money(currency, f.price)}｜${sales === null ? '月销缺' : `月销 ${sales}`}）— ${report.pick.firstWhy}`,
      '',
    );
    if (report.pick.partialNote) {
      push(`⚠️ ${report.pick.partialNote}`, '');
    }
    // 头名品的专利词面命中要跟着头名说（见 patentHitNote）
    const patentNote = patentHitNote(f.patentScreen);
    if (patentNote) push(`⚠️ ${patentNote}`, '');
    if (Array.isArray(f.preDiveChecks) && f.preDiveChecks.length) {
      push(`⚠️ 深挖前先 0 成本核：${f.preDiveChecks.join('；')}`, '');
    }
    // 备胎（2026-12-04 收紧）：可做的备胎没进下面那张表时在这里补一行；都没有才列待核的前几个。
    // 以前把所有备胎（含几十个待核、每个带整句原因）铺成一行，一页结论第一屏就读不动了
    const shownIds = new Set(top.map((r) => String(r.id)));
    const restAll = Array.isArray(report.pick.rest) ? report.pick.rest : [];
    const restDoable = restAll.filter((x) => x?.verdict === '可做' && !shownIds.has(String(x.id)));
    if (restDoable.length) {
      push(
        `备胎（可做，同一条规矩排）：${restDoable
          .slice(0, 6)
          .map((x) => `${x.id} ${String(x.title ?? '').slice(0, 36)}`)
          .join('；')}${restDoable.length > 6 ? `…（共 ${restDoable.length} 个）` : ''}`,
        '',
      );
    } else if (restAll.length && !restAll.some((x) => x?.verdict === '可做')) {
      // 备胎里一个可做的都没有、全是待核的才列（最多 5 个）；可做的备胎都在表里时，待核的不铺开，完整报告里逐个都有
      push(
        `备胎（同一条规矩排）：${restAll
          .slice(0, 5)
          .map((x) => `${x.id}（${x.why}）`)
          .join('；')}${restAll.length > 5 ? `；…另有 ${restAll.length - 5} 个见完整报告` : ''}`,
        '',
      );
    }
  }
}

function pushClaimLine(
  {planEmpty, fallback, premiumMode, completionBlocked, screenOnly, s, planRows, shortfall, groups},
  push,
) {
  // 一句话：这条最该被读
  const usable = planRows.length;
  const doableCount = num(s.byVerdict?.可做) ?? fallback.length;
  // 分档为空有两种原因，一句话不能说错：撞上限（重跑可能就有了）vs 仓位限制（重跑也一样）。
  // 2026-12-01 修：一页结论与方案卡口径打架。
  // 以前"一句话"用上游旧的 summary.byVerdict（可做 0 个），方案卡却按打法说"精品 9 个能做"，
  // 同一份报告两个数互相矛盾——这比单个数字错更糟。
  // 现在：有方案卡时，一句话就用方案卡的数（那才是对外推荐的依据）；
  // 上游旧分档（主力/试款）只在下面另起一行标"另一套口径"，不平级混用。
  const cardLine = groups.length ? groups.map((g) => `${g.name} ${g.doable}`).join(' · ') : null;
  const borderlineAll = groups.reduce((n, g) => n + (g.borderline ?? 0), 0);
  // 只在**分档有数**时把方案卡口径并进这句话，并标明各自口径（2026-12-01 修"两个数打架"）。
  // 分档为空时保留原来那套解释（深挖没跑完 / 仓位限制），不再往里塞方案卡——
  // 那两种情况读者首先要知道的是"为什么没有分档"。
  const claim =
    planEmpty && fallback.length
      ? premiumMode
        ? `可做 ${doableCount} 个，精品模式看**单品评审与报价单**（不是分档）`
        : completionBlocked.length
          ? `可做 ${doableCount} 个，但**这个平台算不出分档**（仓位限制，原因见下）`
          : screenOnly
            ? `可做 ${doableCount} 个；这轮是**初筛**（没开精铺 / 深挖），还没分主力 / 试款，拿货价、专利、全年走势都没核`
            : `可做 ${doableCount} 个，但**深挖没跑完，分档还没出来**`
      : `可做 ${doableCount} 个；**能直接上手 ${usable} 个**（目标 15）` +
        (shortfall ? `，差 ${shortfall} 个——不拿观察档凑数` : '') +
        (cardLine
          ? `（这句是**上游分档**口径；按四个打法见「方案卡」：${cardLine}${borderlineAll ? `，另有 ${borderlineAll} 个擦线` : ''}）`
          : '');
  push(`**一句话**：${num(s.markets) ?? '?'} 个细分类目里拉到 ${num(s.rows) ?? '?'} 条榜内行，${claim}。`, '');
  return doableCount;
}

function pushPicklistNotes({report, day, picklist}, push) {
  // 本轮新出 vs 往轮已出（2026-12-04）：老出货类目回锅后再出的品，多半是往轮已经选过的同一个 ASIN。
  // 这几个数必须分开说，不许把"以前选过的"算成"这轮新发现的"。同一天跑了几轮的，"今天前几轮选过的"单列，
  // 不和"往日选过的"混（台账记的是第一次被选的日期）
  const doableRows = picklist.filter((p) => p?.verdict === '可做');
  const seenRows = doableRows.filter((p) => p.seenBefore);
  const earlierToday = day ? seenRows.filter((p) => String(p.seenBefore?.firstDay ?? '') === String(day)).length : 0;
  const seenCount = seenRows.length - earlierToday;
  const freshCount = doableRows.length - seenRows.length;
  const seeded = report.meta?.historySeeded ?? null;
  if (doableRows.length && (seenRows.length > 0 || Number(seeded?.taken) > 0)) {
    const parts = [];
    if (Number(seeded?.taken) > 0) {
      const names = Array.isArray(seeded.names) ? seeded.names : [];
      parts.push(
        `这轮有 **${num(seeded.taken) ?? 0}** 个类目是往轮出过货、直接回锅再扫的（${names.slice(0, 6).join('、')}${names.length > 6 ? '…' : ''}）`,
      );
    }
    const counts = [`**本轮新选出 ${freshCount} 个**`];
    if (earlierToday > 0) counts.push(`**今天前几轮已选出 ${earlierToday} 个**`);
    counts.push(`**往日已选过 ${seenCount} 个**`);
    parts.push(`可做的品里 ${counts.join('、')}（已选过的 = 同一个 ASIN 以前进过清单，这轮重新取数重判，仍然可做）`);
    push(`> ${parts.join('；')}。`, '');
  }
  // 可做里带"只提醒"标签的（2026-12-04）：大词广告打不动 / 配送费偏贵 / 比同类贵都只贴提醒、不拦路，
  // 可做数里混着这些，必须单独说清有几个、各是什么
  const caveatedRows = doableRows.filter((p) => caveatHintsOf(p).length > 0);
  if (caveatedRows.length) {
    const labels = [...new Set(caveatedRows.flatMap(caveatHintsOf))];
    push(
      `> ⚠️ 可做的品里有 **${caveatedRows.length} 个**带提醒（${labels.map((h) => `**${h}**`).join('；')}）：都只是提醒、没拦它进清单，下单前逐个核——广告按本品自己的长尾词核、账按深挖的整账算、卖得贵的先看它凭什么卖这个价。`,
      '',
    );
  }
}

function pushStatusBanners({report, completion, completionBlocked, premiumMode, currency}, doableCount, push) {
  if (completion?.status === 'partial') {
    push(`> ⚠️ **本轮没跑完**：${(completion.reasons ?? []).join('；')}。`, '');
  }
  // 广告费闸在本站判不了（2026-12-03 夜）：德站关键词接口不返回转化率，"可做"结构上不可能出现。
  // 这句话必须紧跟"一句话"，否则"可做 0 个"会被读成"这个站没机会"
  const adCvr = report.meta?.adCvr ?? null;
  if (adCvr?.gate === 'off') {
    push(
      '> ⚠️ 本轮用 `--ad-gate=off` 关了"广告费占售价比必须能算"这条线：**可做的品没有核过广告费**，下单前要自己补核。',
      '',
    );
  } else if (adCvr?.blind) {
    push(
      `> ⚠️ **本站广告费这条线判不了**：关键词接口不返回转化率（本轮 ${num(adCvr.total) ?? '?'} 个类目主词全是 0）。所以"可做 ${doableCount ?? 0} 个"不代表这个站没机会——下面的待核候选都卡在"广告费占售价比算不出"这一条。要么逐个用 dive 核广告费，要么加 \`--ad-gate=off\` 重跑（自定线）。`,
      '',
    );
  }
  if (premiumMode) {
    const tier = report.meta?.settings?.premiumTier ?? 'light';
    const tierName = {light: '轻档（现货改造）', mid: '中档（开模/开版）', heavy: '重档（私模/认证）'}[tier] ?? tier;
    push(
      `> 本轮是**精品模式**（不是精铺）：看的是单品评审与报价单，**不产出主力/试款分档**。档位按最保守的**${tierName}**处理（要换档用 \`--premium-tier\`）。`,
      '',
    );
  } else if (report.meta?.spread === false) {
    push('> 本轮没开精铺模式（`--spread`），所以没有主力/试款分档。', '');
  }
  // 仓位限制（2026-12-01）：分档为空但原因是币种/重量，跟"撞上限"不是一回事——重跑也一样，必须分开说，
  // 否则读者会以为再跑一轮就有结论。
  for (const b of completionBlocked) push(`> ⛔ **分档算不出来（不是没算，也不是没好品）**：${b}`, '');
  if (currency && currency !== 'USD') {
    // 2026-12-11：非美元站"折成美元算账"，汇率只认实时汇率（必须联网）；这页要写清用的是哪天的哪条。
    const conv = report.meta?.fx?.rate ? report.meta.fx : null;
    push(
      conv
        ? `> 币种：本站以 ${currency} 计价；算账时按实时汇率 1 ${currency} = $${conv.rate}（${conv.asOf ?? '日期未知'}）折成美元（**公开参考汇率、不是成交价**）。`
        : `> 币种：本站以 ${currency} 计价（图上价格就是这个币种）。利润、首单占用、回本周期只按美元口径算，本站一律记"缺"，不换算。`,
      '',
    );
  }
}

function pushStrategySummary(groups, push) {
  // 打法分档（2026-12-01）：卖家问的是"我这个打法能做什么"，这一页先给四个数。
  // 只做汇总，判据与数据支撑在完整报告的「方案卡」段——这里不重算。
  // 非亚马逊平台跑完 candidates 是空的、结果在 picklist 里（2026-12-01 实测），两个都认，
  // 否则这一页会静默少掉"四种策略能做几个"这一行。
  // （groups 在"一句话"之前就要算好，所以挪到上面去定义了）
  if (groups.length) {
    const part = groups.map((g) => `**${g.name} ${g.doable} 个**`).join(' · ');
    push(
      `- 四种选品策略能做几个：${part}（各扫 ${groups[0].total} 个候选；判据、四维组合建议、核对清单见完整报告的「方案卡」段）`,
      '',
    );
  }
}

function pushTrendSummary(candidates, push) {
  // 趋势准入统计（2026-12-01 换思路）：这是新的第一道闸，一页结论必须给这三个数，
  // 否则只看到"0 个进主力"，会以为没好东西，其实是"没在涨 / 判不了"。
  const deepCands = candidates.filter((c) => c?.trend);
  if (deepCands.length) {
    const upN = deepCands.filter((c) => num(c.trend.growthPct) > 0 && (num(c.trend.priorAvg) ?? 0) >= 30).length;
    const downN = deepCands.filter((c) => num(c.trend.growthPct) !== null && num(c.trend.growthPct) <= 0).length;
    const unknownN = deepCands.length - upN - downN;
    push(
      `- 趋势准入（近 3 个月）：**在涨 ${upN}** · 走平/下滑 ${downN} · 判不了 ${unknownN}${unknownN ? '（走势没取到或月份不够，按"不做"处理）' : ''}`,
      '',
    );
  }
}

function pushWeekActions({ops, premiumMode, main, trial, watch, vertical}, push) {
  // 这周动作
  push('## 这周做什么', '');
  push(
    `- 上新 **${num(ops.newCount) ?? 0}** 个 · 加注 ${num(ops.scaleCount) ?? 0} · 砍 ${num(ops.cutCount) ?? 0} · 观察 ${num(ops.watchCount) ?? 0}`,
  );
  push(
    premiumMode
      ? '- 分档：精品模式不做主力/试款分档（看单品评审：档位 → 毛利线 → 启动资金 → 回本）'
      : `- 分档：主力 ${main.length} 个（余量 ≥15pt）· 试款 ${trial.length} 个（10–15pt）· 观察 ${watch.length} 个`,
    '',
  );
  if (vertical?.chosen)
    push(
      `- 自动选题：垂类 **${vertical.chosen}**${vertical.mode ? `（${vertical.mode}）` : ''}，展开 ${num(vertical.categories) ?? '?'} 个细分类目`,
      '',
    );
}

export function renderOnePageIntro(ctx, push) {
  pushTitleAndProfile(ctx, push);
  pushProductSource(ctx.report, push);
  pushPickFirst(ctx, push);
  const doableCount = pushClaimLine(ctx, push);
  pushPicklistNotes(ctx, push);
  pushStatusBanners(ctx, doableCount, push);
  pushStrategySummary(ctx.groups, push);
  pushTrendSummary(ctx.candidates, push);
  pushWeekActions(ctx, push);
}
