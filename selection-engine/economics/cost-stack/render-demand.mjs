// economics/cost-stack/render-demand.mjs — 深挖档案的需求/类目/同月/官方序列/证据/品牌/竞争章节
import {barrierLabel, round1} from './shared.mjs';

function renderDemandCore(ctx) {
  const {d, L, section} = ctx;
  if (d.demand) {
    section('需求口径');
    L.push('');
    const attributionBlocked = Boolean(d.salesAttribution?.blocked);
    if (attributionBlocked) {
      L.push(`- ⚠️ **${d.salesAttribution.reason}**`);
      L.push('- 下面仍保留 ASIN 级原始序列供读懂走势；**它不是这个子体的销量，月利润、月目标、备货都不采用**。');
    }
    L.push(
      `- ${d.demand.caliberLabel ?? '无口径'}${d.demand.recommendedMonthlySales !== null && d.demand.recommendedMonthlySales !== undefined ? `：约 ${d.demand.recommendedMonthlySales} 件/月` : ''}${attributionBlocked ? '（ASIN 级／变体聚合口径，不是单 SKU 销量）' : ''}`,
    );
    if (d.demand.mtd) L.push(`- 本月至今：${d.demand.mtd.sales} 件（${d.demand.mtd.period}，不能当完整月）`);
    if (d.demand.latestFullMonth)
      L.push(`- 最近完整月：${d.demand.latestFullMonth.period}，${d.demand.latestFullMonth.sales} 件`);
    const st = d.demand.styleTrend;
    const sn = d.demand.seasonality?.ok ? d.demand.seasonality : null;
    if (st?.growthPct !== null && st?.growthPct !== undefined) {
      const seasonWarn = sn?.growthIsSeasonal
        ? `（⚠️ 这是淡季爬进旺季的季节波峰，不可当全年增长${sn.yoy?.pct !== null && sn.yoy?.pct !== undefined ? `；去年同月 ${sn.yoy.prevPeriod} ${sn.yoy.prev} 件 → ${sn.yoy.period} ${sn.yoy.current} 件，同比 ${sn.yoy.pct >= 0 ? '+' : ''}${sn.yoy.pct}%` : ''}）`
        : '';
      L.push(
        `- 走势：近 3 个完整月比前 3 个完整月${st.growthPct >= 0 ? `涨 ${round1(st.growthPct)}%` : `跌 ${round1(Math.abs(st.growthPct))}%`}${seasonWarn}`,
      );
    }
    if (sn) {
      const levelText = {pulse: '强季节脉冲', seasonal: '明显季节波动', steady: '全年较平稳'}[sn.level] ?? sn.level;
      L.push(
        `- 全年季节画像（近 ${sn.monthsUsed} 个完整月）：**${levelText}**｜峰值 ${sn.peak.period}（${sn.peak.sales} 件）vs 淡季中位 ${sn.offSeasonMedian} 件（峰谷比 ${sn.peakToOffRatio}x），全年中位 ${sn.yearMedian} 件${sn.dormantMonths > 0 ? `，其中 ${sn.dormantMonths} 个月近乎休眠（≤${sn.dormantCutoff} 件）` : ''}`,
      );
      if (sn.arrival?.missesPeak && sn.arrival.note) {
        L.push(`- ⚠️ **到仓时机警告**：${sn.arrival.note}`);
      }
    }
    const claims = d.listingClaimEvidence ?? null;
    if (claims?.lines?.length) {
      L.push('');
      L.push('**标题 / 属性 / 买家评论交叉核验（2026-12-16 补）**');
      L.push('');
      for (const line of claims.lines) L.push(line);
    }
    L.push('');
  }
  // 平台直报的类目统计（2026-12-15 接入，非亚马逊深挖带 nodeId 时才有）
}

function renderCategoryReportSection(ctx) {
  const {d, L, section} = ctx;
  if (d.categoryReport) {
    const cr = d.categoryReport;
    const ex = cr.platformExtras ?? {};
    section('平台类目统计（平台直报）');
    L.push('');
    L.push(
      `- 来源：${ex.reportTool ?? cr.provenance?.tool ?? '平台类目报告'}｜窗口：${ex.reportWindow ? `Top${ex.reportWindow}` : 'TopN'}｜口径：平台直报，不含商品排名，不等于整类目总量`,
    );
    const bits = [];
    const add = (label, val, suffix = '') => {
      if (val !== null && val !== undefined) bits.push(`${label} ${val}${suffix}`);
    };
    add('月销', cr.demand?.monthlySalesVolume, ' 件');
    add('月销额', cr.demand?.monthlySalesAmount);
    add('均价', cr.demand?.avgPrice);
    add('平均上架', cr.demand?.avgListingDays, ' 天');
    add('平均星级', cr.competition?.avgStar);
    add('平均评论', cr.competition?.avgReviewCount);
    add('Top3 产品份额', cr.competition?.top3ProductShare, '%');
    add('Top3 品牌份额', cr.competition?.top3BrandShare, '%');
    add('Top3 卖家份额', cr.competition?.top3SellerShare, '%');
    add('Top10 产品份额', cr.competition?.top10ProductShare, '%');
    add('Top10 卖家份额', cr.competition?.top10SellerShare, '%');
    add('品牌数', cr.competition?.brandCount);
    add('卖家数', cr.competition?.sellerCount);
    add('平台自营份额', ex.platformOwnedSalesVolumeShare, '%');
    add('平均 WFS 费', ex.averageWfsFee);
    if (bits.length) L.push(`- ${bits.join('；')}`);
    if (ex.topShares?.length) {
      L.push(
        `- TopN 份额：${ex.topShares
          .map(
            (s) =>
              `Top${s.sampleCount} 产品 ${s.productShare ?? '缺'}%${s.brandShare != null ? ` / 品牌 ${s.brandShare}%` : ''} / 卖家 ${s.sellerShare ?? '缺'}%`,
          )
          .join('；')}`,
      );
    }
    L.push(
      '- 怎么读：这是平台直报的窗口统计，和上面适配器自己算的大盘不是同一口径，不能相加或混用；它只描述类目，不是本品的评估结论',
    );
    L.push('');
  }
  // 同月对比（2026-12-10 补）：只看自己的序列分不清"在涨"是季节还是本事，三样并排才看得懂
}

function renderRivalMonthlySection(ctx) {
  const {d, L, section} = ctx;
  if (d.rivalMonthly?.months?.length) {
    const rm = d.rivalMonthly;
    section('同月对比（它自己 vs 同款 vs 整类目）');
    L.push('');
    const cell = (v) => (v === null || v === undefined ? '缺' : String(v));
    L.push(`| 谁 | ${rm.months.join(' | ')} | 增幅 |`);
    L.push(`| --- | ${rm.months.map(() => '---:').join(' | ')} | ---: |`);
    const pct = (x) => (x === null || x === undefined ? '判不了' : `${x >= 0 ? '+' : ''}${x}%`);
    L.push(`| **它自己** | ${rm.self.map(cell).join(' | ')} | **${pct(rm.growth?.self)}** |`);
    for (const r of rm.rivals ?? []) {
      const g =
        r.values[0] && r.values[1] !== null && r.values[0] > 0
          ? Math.round(((r.values[1] - r.values[0]) / r.values[0]) * 1000) / 10
          : null;
      L.push(
        `| 同款 ${r.asin}${r.reviews !== null && r.reviews !== undefined ? `（评论 ${r.reviews}）` : ''} | ${r.values.map(cell).join(' | ')} | ${pct(g)} |`,
      );
    }
    if (rm.category) L.push(`| 整类目 | ${rm.category.map(cell).join(' | ')} | ${pct(rm.growth?.category)} |`);
    L.push('');
    if (rm.verdict) L.push(`- **怎么读**：${rm.verdict}`);
    L.push(
      `- 口径：只比最后 ${rm.months.length} 个完整月（当月不算）；同款取搜索结果里月销靠前的最多 3 个，哪条取不到就少一格`,
    );
    L.push('');
  }
}

function renderOfficialSalesSection(ctx) {
  const {d, L, section} = ctx;
  if (d.officialSales || d.monthlyPublished) {
    // CLI 独有：官方披露的周销/月销逐日记录；MCP variation_sales_trend 另外按月回销量。
    // 两者都不是 Sorftime 估算的月销，口径互不相同，写在一节里但逐条标清来源，不能相加或互相替代
    const os = d.officialSales;
    const mp = d.monthlyPublished;
    // 沃尔玛（2026-12-09）：平台回的是父体的日销序列，不是 CLI 那种周销 / 月销快照，标题和行照实写
    const dailySeries = os?.platform === 'walmart';
    section(
      os
        ? dailySeries
          ? '平台披露的销量序列（日销）'
          : '官方披露销量序列（CLI）'
        : 'MCP 月度发布销量（variation_sales_trend）',
    );
    L.push('');
    const val = (v) => (v === null || v === undefined ? '缺' : String(v));
    if (os) {
      L.push(
        dailySeries
          ? `- 最近一日销量：${val(os.latestDaily)} 件（${os.latestDailyDate ?? '缺'}）；序列 ${os.points?.length ?? 0} 条，逐日一条${os.limitation ? `；${os.limitation}` : ''}`
          : `- 最新月销披露：${val(os.latestMonthly)} 件（记录日 ${os.latestMonthlyDate ?? '缺'}）；最新周销披露：${val(os.latestWeekly)} 件`,
      );
      if (!dailySeries) {
        L.push(
          `- 序列 ${os.points?.length ?? 0} 条：周销 ${os.weekly?.length ?? 0} 条、月销 ${os.monthly?.length ?? 0} 条${os.unknownType?.length ? `、类型未知 ${os.unknownType.length} 条（不猜）` : ''}`,
        );
      }
    } else {
      L.push('- CLI 官方披露序列这次没取到（只看到 MCP 月销序列）');
    }
    if (mp) {
      const latest = mp.latest ? `${mp.latest.period} 的 ${mp.latest.sales} 件` : '没有可用月点';
      L.push(`- MCP 月度发布销量（variation_sales_trend）：最新 ${latest}；序列 ${mp.points?.length ?? 0} 个月`);
      L.push(
        '- 口径：这是用目标 ASIN 查到的按月发布销量（多子体时必须是具体子体 ASIN；单子体月销看它；product_variations.sales_volume 只是近 7 天页面快照，-1 是没更新、0 是销量 0）；和 CLI 的周销/月销快照、本工作流估算的月销都不是同一种口径，不能相加或互相替代',
      );
    }
    if (os) L.push(`- 边界：${os.caveat ?? '官方披露值，与 Sorftime 估算的月销不同口径，不可混用'}`);
    L.push('');
  }
}

function renderDemandEvidenceSection(ctx) {
  const {d, L, section} = ctx;
  if (d.demandEvidence?.ok) {
    section('需求与痛点证据');
    L.push('');
    const r = d.demandEvidence.reddit;
    if (r?.ok) {
      L.push(
        `- Reddit：${r.total} 条帖，宽口径相关 ${r.relevant.loose} 条、严口径 ${r.relevant.strict} 条；负向占 ${r.negativeSharePct ?? '?'}%，点赞 ${r.engagement.likes}、回复 ${r.engagement.replies}`,
      );
      if (r.topSubreddits?.length)
        L.push(`- 主要板块：${r.topSubreddits.map((x) => `${x.name}×${x.count}`).join('、')}`);
      if (r.relevanceVerdict) L.push(`- 怎么读：${r.relevanceVerdict}`);
      // 本地模型的判定要能看到"凭什么"：只给条数等于让读者信一个黑盒
      for (const x of r.localRelevance?.examples ?? []) {
        L.push(`- 🟢 本地判为${x.verdict === 'demand' ? '求购' : '在用'}：${x.reason}`);
      }
      for (const s of r.samples.slice(0, 3)) {
        L.push(
          `- ${s.subreddit ?? '?'}｜${s.postType ?? '?'}｜${s.sentiment ?? '?'}｜赞 ${s.likes ?? '?'}/回 ${s.replies ?? '?'}：${s.summary}`,
        );
      }
    } else if (r) {
      L.push(`- Reddit：${r.note}`);
    }
    const rv = d.demandEvidence.reviews;
    if (rv?.ok) {
      L.push(
        `- 评论原声：负向提及占 ${rv.negativeSharePct ?? '?'}%（${rv.negative ?? '?'}/${rv.totalMentions ?? '?'}）${rv.thinSample ? '；样本太薄，排名只能当线索' : ''}`,
      );
      if (rv.topNegative?.length)
        L.push(`- 主要痛点：${rv.topNegative.map((t) => `${t.topic}（${t.negative}）`).join('、')}`);
      if (rv.topPositive?.length)
        L.push(`- 主要卖点：${rv.topPositive.map((t) => `${t.topic}（${t.positive}）`).join('、')}`);
    } else if (rv) {
      L.push(`- 评论原声：${rv.note}`);
    }
    for (const c of d.demandEvidence.caveats ?? []) L.push(`- 边界：${c}`);
    L.push('');
  }
}

function renderBuyerQuestionsSection(ctx) {
  const {d, L, section} = ctx;
  if (d.buyerQuestions?.ok) {
    section('买家会问什么（平台助手收到的提问）');
    L.push('');
    const q = d.buyerQuestions;
    const n = q.questions.length;
    L.push(
      `- 提问 ${n} 条${q.total > n ? `（平台一共 ${q.total} 条，这次取回 ${n} 条）` : ''}${q.boilerplate?.length ? `；另有 ${q.boilerplate.length} 条是页面固定栏目（${q.boilerplate.map((x) => x.question).join(' / ')}），不算买家的提问` : ''}`,
    );
    for (const x of q.questions)
      L.push(
        `  - ${x.variationAsin && d.product?.id && x.variationAsin !== d.product.id ? `[子体 ${x.variationAsin}] ` : ''}${x.question}`,
      );
    L.push('- 怎么读：这些是买家下单前没弄明白的点——Listing / 主图里补一句就少一问，补不上的就是产品要改的地方');
    L.push('- 口径：问题来自平台助手收到的提问；答案是平台用机器写的，没往档案里抄，别当买家原话引用');
    L.push('');
  }
}

function renderBrandProfileSection(ctx) {
  const {d, L, money, section} = ctx;
  if (d.brandProfile?.ok) {
    section('本品品牌的画像');
    L.push('');
    const b = d.brandProfile;
    const cnt = (n) => (n === null || n === undefined ? '?' : n);
    L.push(`- 品牌「${b.brand ?? '?'}」名下 ${b.productCount} 个品`);
    if (b.families) {
      L.push(
        `- 名下一个月卖多少：约 ${b.families.sales} 件${b.families.amount !== null ? `、约 ${money(b.families.amount)}` : ''}（${b.families.count} 家；估——一家人在品表里每行带的是同一个数，按"数一样的算一家"去掉重复后的合计）`,
      );
    }
    if (b.sellers.length)
      L.push(
        `- 在卖的卖家 ${b.sellers.length} 个：${b.sellers.map((s) => `${s.name}（${cnt(s.products)} 个品）`).join('、')}`,
      );
    if (b.categories.length)
      L.push(
        `- 铺在 ${b.categories.length} 个类目：${b.categories.map((c) => `${c.name}（${cnt(c.products)}）`).join('、')}`,
      );
    if (b.selfSubCategories.length) {
      L.push(
        `- 本品所在的细类里，这个品牌放了${b.selfSubCategories.map((s) => `「${s.name ?? '没回名字的细类'}」${cnt(s.products)} 个`).join('、')}`,
      );
    }
    if (b.rank) {
      L.push(
        `- 本品月销 ${b.rank.sales}，在名下${b.rank.listed ? '' : '（本品不在名下，拿本品自己的月销比）'}排第 ${b.rank.position}${b.rank.tied > 1 ? `（${b.rank.tied} 个品数一样）` : ''}，一共 ${b.rank.of} 个品`,
      );
    }
    if (b.top.length) {
      L.push('- 名下月销最高的几个（看它靠什么款吃饭）：');
      for (const p of b.top) {
        L.push(
          `  - ${p.asin}｜月销 ${p.sales}${p.amount !== null ? `｜月销额 ${money(p.amount)}` : ''}｜${p.subCategories.map((s) => s.name ?? '?').join(' / ') || '细类没回'}`,
        );
      }
    }
    L.push(
      '- 怎么读：名下品多、类目散，多半是铺货的牌子，单款多半不是它的主力；名下品少、量集中在一两个款上，是靠这个款吃饭的——这是读法，不是验证过的规律',
    );
    L.push(
      `- 口径：亚马逊按品牌名查的品牌画像（命令行通道）；类目表里的品数加起来是 ${b.categories.reduce((a, c) => a + (c.products ?? 0), 0)}，对不上名下总品数时，差的部分接口没说去哪了；一个品可以同时挂在几个细类下，细类的品数不能相加${b.reported?.sales !== null && b.reported?.sales !== undefined ? `；接口给的合计（${b.reported.sales} 件）把每个子体都算了一遍，只当上限看` : ''}`,
    );
    L.push('');
  }
}

function renderCompetitionSection(ctx) {
  const {d, L, money, section} = ctx;
  if (d.competition?.ok) {
    section('同款与对手');
    L.push('');
    L.push(
      `- 同款 ${d.competition.sameStyleCount} 个（扫了 ${d.competition.totalScanned} 个商品，是下限）；最高评论 ${d.competition.maxReviews ?? '?'} 条，门槛${barrierLabel(d.competition.reviewBarrier?.level)}`,
    );
    if (d.competition.price)
      L.push(
        `- 同款价格带：${money(d.competition.price.min)}–${money(d.competition.price.max)}，中位 ${money(d.competition.price.median)}`,
      );
    if (d.competition.newEntrants)
      L.push(
        `- 近 ${d.competition.newEntrants.windowMonths} 个月上架 ${d.competition.newEntrants.count} 个（占 ${d.competition.newEntrants.sharePct ?? '?'}%）`,
      );
    L.push('');
  }
}

export function renderDemandSections(ctx) {
  renderDemandCore(ctx);
  renderCategoryReportSection(ctx);
  renderRivalMonthlySection(ctx);
  renderOfficialSalesSection(ctx);
  renderDemandEvidenceSection(ctx);
  renderBuyerQuestionsSection(ctx);
  renderBrandProfileSection(ctx);
  renderCompetitionSection(ctx);
}
