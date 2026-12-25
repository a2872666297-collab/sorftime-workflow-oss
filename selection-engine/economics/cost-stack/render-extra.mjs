// economics/cost-stack/render-extra.mjs — 深挖档案的图搜/AI/变体/Listing/流量/专利/带货/备货章节
import {logisticsLines, inventoryLines, patentLines} from '../dossier-playbook.mjs';
import {RESTOCK_MISSING, hasSignals, num, patentLabel} from './shared.mjs';

function renderImageSimilarSection(ctx) {
  const {d, L, money, section} = ctx;
  if (d.imageSimilar?.ok && d.imageSimilar.structure) {
    section('图找同款（按主图搜相似品）');
    L.push('');
    const s = d.imageSimilar.structure;
    const kind = d.imageSimilar.kind;
    L.push(`- 相似品 ${s.n} 个（本品自己不算）；局面：${kind.label}——${kind.why}`);
    L.push(
      `- 最高评论 ${s.maxReviews ?? '?'} 条、中位 ${s.medianReviews ?? '?'} 条；评论不到 ${s.lines.barrierLow} 条的 ${s.lowReview} 个${s.noReviews ? `，另有 ${s.noReviews} 个没回评论数` : ''}`,
    );
    if (s.price)
      L.push(
        `- 价格带：${money(s.price.min)}–${money(s.price.max)}，中位 ${money(s.price.median)}（${s.price.count} 个有价，回包没价的没算）`,
      );
    if (s.brandCount) L.push(`- 品牌数 ${s.brandCount} 个（没写品牌的没算）`);
    L.push('- 评论最多的几个（点图放大，看是不是同一种货）：');
    for (const x of s.topByReviews) {
      L.push(
        `  - ${x.id}｜${x.brand ?? '无品牌'}｜${x.reviews} 条评论${x.star ? `｜${x.star} 星` : ''}${x.price !== null ? `｜${money(x.price)}` : ''}｜${x.title}${x.image ? `｜${x.image}` : ''}`,
      );
    }
    L.push(
      '- 怎么读：图搜回来的是"看着相似"，不等于同一种货——先放大看图再当同款数；局面那句话用的线和清单里同款局面是同一条（自定线，没验证过）',
    );
    L.push(
      `- 口径：亚马逊实时图搜（任务 ${d.imageSimilar.taskId}，等了 ${d.imageSimilar.polls} 轮才出结果）；图搜不回上架日期和月销，"新面孔卖不卖得动"这里盘不了`,
    );
    L.push('');
  }
}

function renderAiReportSection(ctx) {
  const {d, L, section} = ctx;
  if (d.aiReport?.ok) {
    section('平台 AI 解读（全文另存）');
    L.push('');
    L.push(
      `- 平台给这个品写了一份 AI 解读，${d.aiReport.chars} 字，分 ${d.aiReport.parts.length} 块：${d.aiReport.parts.join(' ｜ ')}`,
    );
    L.push(`- 全文：${d.aiReport.file ?? '档案同目录下的 .ai-report.md'}`);
    L.push(
      '- 怎么读：这是平台的 AI 写的，不是本工作流的判断——里面的数字没经过接口核对，不进算账、不进判定；当"别人怎么看这个品"的参考，要引用哪个数自己去接口查',
    );
    L.push(
      `- 口径：亚马逊 AI 解读（任务 ${d.aiReport.taskId}，等了 ${d.aiReport.polls} 轮才生成）；平台只给月销过线的品做`,
    );
    L.push('');
  }
}

function renderFinancialInstructionsSection(ctx) {
  const {d, L, section} = ctx;
  if (d.financialInstructions?.chars) {
    section('平台给的产品财务测算指令（--financial-instructions）');
    L.push('');
    L.push(
      `- 平台回的是测算指令框架，${d.financialInstructions.chars} 字，全文：${d.financialInstructions.file ?? '档案同目录下的 .financial-instructions.md'}`,
    );
    L.push(
      '- 怎么读：它只是"该算什么"的步骤与口径，不是这个品的账；本档案的成本与毛利是程序按接口数和卖家假设算的，二者冲突以本工作流计算为准',
    );
    L.push('');
  }
}

function renderVariantsSection(ctx) {
  const {d, L, section} = ctx;
  if (d.variants?.count) {
    section('变体族');
    L.push('');
    const v = d.variants;
    L.push(
      `- 变体 ${v.count} 个${v.variants[0]?.total ? `（接口自报 ${v.variants[0].total}）` : ''}；规格：${
        v.variants
          .map((x) => x.property)
          .filter(Boolean)
          .slice(0, 8)
          .join('、') || '未标'
      }`,
    );
    const known = v.variants.filter((x) => x.salesAmount !== null);
    if (known.length) {
      const top = [...known].sort((a, b) => b.salesAmount - a.salesAmount)[0];
      L.push(
        `- 变体销售额（接口字段 SalesAmount，单位未核实）：${known.length} 个子体有值，最高 ${top.salesAmount}（${top.property ?? top.asin}）`,
      );
    } else {
      L.push('- 变体销售额：接口对这些子体回 -1（哨兵），没有可用值，不能当 0');
    }
    const knownVolume = v.variants.filter((x) => Number.isFinite(x.salesVolume));
    if (knownVolume.length) {
      L.push(
        `- 变体销量快照（接口字段 sales_volume；近7天更新过才有值，-1 是没更新不是 0，0 就是销量 0）：${knownVolume.length} 个子体有值，${knownVolume
          .map((x) => `${x.property ?? x.asin}=${x.salesVolume}`)
          .join('；')}`,
      );
    } else if (v.variants.some((x) => x.salesVolume === null)) {
      L.push(
        '- 变体销量快照：这些子体 sales_volume 回 -1/缺，表示超过 7 天没更新（不是 0；0 就是销量 0）；不能把父体聚合量当单子体销量。单子体月销看 variation_sales_trend，传具体子体 ASIN',
      );
    }
    L.push('');
  }
}

function renderListingContentSection(ctx) {
  const {d, L, section} = ctx;
  if (d.listingContent) {
    section('Listing 内容');
    L.push('');
    const c = d.listingContent;
    const bits = [];
    if (c.photoCount !== null && c.photoCount !== undefined) bits.push(`图片 ${c.photoCount} 张`);
    if (c.aPlusCount !== null && c.aPlusCount !== undefined) bits.push(`A+ 图 ${c.aPlusCount} 张`);
    if (c.coupon) bits.push(`优惠券：${c.coupon}`);
    if (c.shopLocation) bits.push(`发货地：${c.shopLocation}`);
    if (c.variantCount !== null && c.variantCount !== undefined) bits.push(`变体 ${c.variantCount} 个`);
    L.push(`- ${bits.join('；') || '接口没给可读内容'}`);
    if (c.attributes?.length)
      L.push(
        `- 属性：${c.attributes
          .slice(0, 8)
          .map((a) => `${a.name}=${a.value}`)
          .join('；')}`,
      );
    L.push('- 口径：这是 listing 展示层内容（图片/优惠券/属性/变体），不参与成本与需求判定');
    L.push('');
  }
  // Listing 体检（2026-11-27 接）：硬规则判"会不会被平台改/下架"，归因顺序判"该先改哪儿"。
  // 两件事分开写——把合规线和转化经验混成一段，读者会以为"页面写得好看就合规了"。
}

function renderListingCheckSection(ctx) {
  const {d, L, section} = ctx;
  if (d.listingCheck) {
    section('Listing 体检（标题与主图）');
    L.push('');
    for (const line of d.listingCheck.notes ?? []) L.push(line);
    if (d.listingCheck.diagnosis?.length) {
      L.push('');
      L.push('卖不动时的归因顺序（页面排最后，别一上来就改主图）：');
      for (const s of d.listingCheck.diagnosis) L.push(`${s.step}. ${s.what} —— ${s.why}`);
    }
    L.push('');
    L.push('- 口径：硬规则来自平台官方公告（带生效日，过期日期不当规则用）；归因顺序来自卖家语料，是经验不是统计结论');
    L.push('');
  }
}

function renderTrafficSection(ctx) {
  const {d, L, money, section} = ctx;
  if (d.traffic?.ok || hasSignals(d.signals)) {
    section('流量与广告');
    L.push('');
    if (d.traffic?.ok) {
      L.push(
        `- 流量词 ${d.traffic.keywordCount} 个：全自然位 ${d.traffic.organicOnlyCount}，带广告位 ${d.traffic.adKeywordCount}（${d.traffic.hasAds ? '这条链接在投' : '这些词没投'}）`,
      );
      L.push(`- 边界：${d.traffic.note}`);
    }
    const sg = d.signals ?? {};
    if (
      d.ads?.adCostPerOrderUsd !== null &&
      d.ads?.adCostPerOrderUsd !== undefined &&
      num(d.ads.adCostPerOrderUsd) !== null
    ) {
      L.push(`- 每单广告费约 ${money(num(d.ads.adCostPerOrderUsd))}：${d.ads.basis ?? '主词建议点击价 ÷ 购买转化率'}`);
    }
    if (sg.ads?.keywordCount)
      L.push(
        `- 竞品在投 ${sg.ads.keywordCount} 个词、${sg.ads.campaignCount ?? '?'} 个广告活动${sg.ads.keywordCount >= 30 ? '，这个词靠广告位打' : ''}`,
      );
    const top = sg.traffic?.top?.[0];
    if (top)
      L.push(
        `- 最大流量词「${top.keyword}」月搜 ${top.volume ?? '?'}${top.bid != null ? `，建议出价 ${money(top.bid)}` : ''}${top.ad === undefined ? '' : top.ad ? '，自然位与广告位都有曝光' : top.organic ? '，只在自然位曝光' : ''}`,
      );
    if (sg.rank && sg.rank.min !== null)
      L.push(`- 自然排名 ${sg.rank.min}–${sg.rank.max}${sg.rank.swing > 15 ? '，摆动超过 15 位，靠广告撑位' : ''}`);
    if (sg.seller)
      L.push(
        `- 对手卖家：${sg.seller.nationality ?? '未知'}卖家，${sg.seller.productCount ?? '?'} 个 SKU，店铺反馈 ${sg.seller.feedback ?? '?'}`,
      );
    // 对手店铺（2026-12-09）：Shopee / TikTok / Temu 没有「卖家画像」那种回包，有的是店铺档案，各平台字段统一过（见 shopSignalsOf）
    if (sg.shop) {
      const parts = [
        sg.shop.shopType ?? null,
        sg.shop.rating !== null ? `评分 ${sg.shop.rating}` : null,
        sg.shop.productCount !== null ? `在售 ${sg.shop.productCount} 个商品` : null,
        sg.shop.followers !== null ? `粉丝 ${sg.shop.followers}` : null,
        sg.shop.reviewCount !== null ? `评价 ${sg.shop.reviewCount} 条` : null,
        sg.shop.location ?? null,
      ].filter(Boolean);
      L.push(`- 对手店铺：${sg.shop.name ?? '没取到店名'}${parts.length ? `（${parts.join('，')}）` : ''}`);
    }
    L.push('');
  }
}

function renderPatentSection(ctx) {
  const {d, L, section, pb} = ctx;
  if (d.patent) {
    section('专利');
    L.push('');
    L.push(`- 风险等级：${patentLabel(d.patent.riskLevel)}${d.patent.reason ? `（${d.patent.reason}）` : ''}`);
    if (d.patent.error) L.push(`- 检索出错：${d.patent.error}`);
    for (const c of d.patent.caveats ?? []) L.push(`- 边界：${c}`);
    L.push('- 只按关键词查了美国专利库；无命中只代表没查到，不等于没专利');
    L.push('');
    // 所以下一步干什么（处置动作 + 有有效命中时的处置顺序），不另起章节号
    if (pb?.patent) {
      for (const line of patentLines(pb.patent)) L.push(line);
      L.push('');
    }
  }
}

function renderContentSection(ctx) {
  const {d, L, section} = ctx;
  if (d.content?.videos || d.content?.creators) {
    section('带货证据（TikTok）');
    L.push('');
    const v = d.content.videos;
    if (v) {
      if (!v.count && v.note) L.push(`- 视频：${v.note}`);
      else {
        L.push(
          `- 带货视频 ${v.videos} 条（播放量有效的 ${v.effectiveCount} 条）：总播放 ${v.totalViews ?? '?'}，中位 ${v.medianViews ?? '?'}，最高 ${v.maxViews ?? '?'}；来自 ${v.distinctAuthors} 个达人`,
        );
        if (v.top1ViewShare !== null)
          L.push(
            `- 最火一条占 ${v.top1ViewShare}% 的播放，前三条占 ${v.top3ViewShare}%：${Number(v.top1ViewShare) > 50 ? '单条爆款带动，不是普遍需求' : '播放分散在多条视频里'}`,
          );
        L.push(
          `- 样本够不够：${v.sampleSufficient ? '够（内部门槛：有效视频 ≥10 且总播放 ≥10 万）' : '不够，集中度只能当线索'}`,
        );
        for (const t of v.top ?? [])
          L.push(
            `  - ${t.views ?? '?'} 播放／${t.likes ?? '?'} 赞｜${t.author ?? '?'}｜${t.publishedAt ?? '?'}：${String(t.title ?? '').slice(0, 60)}`,
          );
      }
    }
    const c = d.content.creators;
    if (c) {
      L.push(
        `- 带货达人 ${c.count} 个（粉丝数可查的 ${c.fansKnown} 个${c.fansTotal !== null ? `，粉丝合计 ${c.fansTotal}` : ''}）；蓝V ${c.blueVerified}、MCN ${c.mcn}${c.avgRecent15Views !== null ? `；最近 15 条视频平均播放 ${c.avgRecent15Views}` : ''}`,
      );
      for (const a of c.top ?? [])
        L.push(
          `  - ${a.name ?? a.id}：粉丝 ${a.fansCount ?? '未知'}，近 15 条均播 ${a.avgViews ?? '?'}${a.blueVerified ? '，蓝V' : ''}`,
        );
      L.push(`- 边界：${c.note}`);
    }
    L.push('');
  }
}

function renderRestockSection(ctx) {
  const {d, L, money, section, pb} = ctx;
  if (d.restock) {
    section('备货与资金计划');
    L.push('');
    const r = d.restock;
    if (r.dailySales !== null) L.push(`- 日均销量 ${r.dailySales} 件（${r.dailySalesBasis}）`);
    L.push(
      `- 备货周期 ${r.cycle.low}–${r.cycle.high} 天（${r.logistics.name}：运输 ${r.logistics.low}–${r.logistics.high} 天${r.logistics.productionDays ? ` + 生产 ${r.logistics.productionDays} 天` : ''}；${r.logistics.note}）`,
    );
    if (r.qtyFloor)
      L.push(
        `- 数量下限 ${r.qtyFloor.low}–${r.qtyFloor.high} 件（日均 × 备货周期 + 安全库存 ${r.safety.stock ?? '?'} 件；${r.safety.basis}）`,
      );
    if (r.qtyCeiling !== null) L.push(`- 数量上限 ${r.qtyCeiling} 件（库存资金预算 ÷ 单件到岸成本）`);
    if (r.recommend) L.push(`- 建议首批 ${r.recommend.qty} 件：${r.recommend.basis}`);
    if (r.capital) L.push(`- 这批货压住的资金：${money(r.capital.goods)}（${r.capital.note}）`);
    if (r.daysOfCover !== null) L.push(`- 按日均能卖 ${r.daysOfCover} 天`);
    if (r.reorderPoint) L.push(`- 补货点：库存降到 ${r.reorderPoint.low}–${r.reorderPoint.high} 件之间就该补`);
    if (r.lines?.ok) {
      const l = r.lines;
      L.push(
        `- 断货预警线：可售低于 ${l.warn.qty} 件（${l.warn.days} 天日均）；紧急断货：低于 ${l.urgent.qty} 件（${l.urgent.days} 天）；滞销：实际消化低于预测 ${l.slowMover.dropPct}% 启动清仓`,
      );
      if (l.onHand !== null)
        L.push(
          `- 当前可售 ${l.onHand} 件 ≈ ${l.daysOfCover} 天：${l.status === 'urgent' ? '已到紧急断货线' : l.status === 'warn' ? '已到断货预警线' : '还在安全区'}`,
        );
    } else if (r.lines) {
      L.push(r.lines.zeroDemand ? `- ${r.lines.note}` : `- 预警线算不出：${r.lines.note ?? '缺日均销量'}`);
    }
    if (r.scenarios) {
      const profitWord = r.scenarios.profitBasis ?? '毛利';
      L.push(
        `- 三情景（${r.scenarios.horizonDays} 天；${r.scenarios.note}${profitWord !== '毛利' ? `；每件按「${profitWord}」算` : ''}）：`,
      );
      for (const s of r.scenarios.rows)
        L.push(
          `  - ${s.name}（日均 ${s.dailySales}）：卖 ${s.sold} 件、剩 ${s.leftover} 件，${profitWord} ${money(s.grossProfit)}，压货 ${money(s.leftoverCostLocked)}`,
        );
    }
    for (const m of r.missing ?? []) L.push(`- 算不出：缺${RESTOCK_MISSING[m] ?? m}`);
    for (const w of r.warnings ?? []) L.push(`- 注意：${w}`);
    L.push(`- 口径：${r.note}`);
    L.push('');
    // 头程怎么走（计费重 / 来不来得及）；压货了怎么办（只在卖家给了库龄或售罄率时出）
    if (pb?.logistics) {
      for (const line of logisticsLines(pb.logistics)) L.push(line);
      L.push('');
    }
    if (pb?.inventory?.show) {
      for (const line of inventoryLines(pb.inventory)) L.push(line);
      L.push('');
    }
  }
}

export function renderExtraSections(ctx) {
  renderImageSimilarSection(ctx);
  renderAiReportSection(ctx);
  renderFinancialInstructionsSection(ctx);
  renderVariantsSection(ctx);
  renderListingContentSection(ctx);
  renderListingCheckSection(ctx);
  renderTrafficSection(ctx);
  renderPatentSection(ctx);
  renderContentSection(ctx);
  renderRestockSection(ctx);
}
