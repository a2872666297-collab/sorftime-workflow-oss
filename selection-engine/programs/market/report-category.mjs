// report-category.mjs — 市场体检渲染：类目体检（caliberSection / renderCategory）（从 report.mjs 按职责拆出）

import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';
import {volumeOf} from '../select/rules.mjs';
import {assessCertification} from '../../knowledge/certification-matrix.mjs';
import {renderNonUsNotes} from '../../knowledge/certification-non-us.mjs';
import {caliberCaveats, salesCaliberOf} from '../../knowledge/data-caliber.mjs';
import {renderModelNotes} from '../../knowledge/platform-models.mjs';
import {renderPenaltyNotes} from '../../knowledge/marketplace-penalties.mjs';
import {policyChecks} from '../../knowledge/platform-policies.mjs';
import {marketTable, productRows, table} from './report-core.mjs';

export function caliberSection(o) {
  const platform = String(o.platform ?? 'amazon').toLowerCase();
  const site = String(o.site ?? 'US').toUpperCase();
  const L = [];
  const window = salesCaliberOf(platform);
  if (window) L.push(`- 月销口径：${window}`);
  // 报表里实际用到的字段，决定提醒哪些"平台没有这个口子"
  const fields = [];
  if (o.keywords?.length) fields.push('keyword.searchVolume');
  if (o.market?.demand?.monthlySalesVolume != null) fields.push('demand.monthlySalesVolume');
  if (o.rows?.length) fields.push('variation');
  for (const c of caliberCaveats(platform, fields)) if (c !== `月销口径：${window}`) L.push(`- ${c}`);

  const model = renderModelNotes(platform);
  if (model.length && !model[0].includes('没有建模')) {
    L.push('');
    L.push('**这个平台里卖家是什么角色（决定这些数该怎么看）**');
    L.push('');
    L.push(...model);
  }

  // 平台能力缺口（2026-11-27 补）：别让读者以为"别处也有这个信号，只是这里没显示"。
  // 进入余量依赖评论数分档（ratings_list），实测只有亚马逊 category_report 给这个字段。
  if (platform !== 'amazon') {
    L.push('');
    L.push(
      `- 进入余量判不了：${platform} 的接口不提供评论数分档（只有亚马逊 category_report 有 ratings_list），这一类目选不了"新人还能分到多少量"`,
    );
  }

  const penalty = renderPenaltyNotes(platform);
  if (penalty.length) {
    L.push('');
    L.push('**平台红线（离罚分/封店还有多远）**');
    L.push('');
    L.push(...penalty);
  }

  if (site !== 'US') {
    const nonUs = renderNonUsNotes({sites: [site]});
    if (nonUs.length) {
      L.push('');
      L.push(`**非美国站合规（${site}）**`);
      L.push('');
      L.push(...nonUs);
    }
  }
  if (!L.length) return [];
  return ['## 口径与读法（知识层）', '', ...L, ''];
}

function pushPlatformCategoryReport(L, r) {
  const ex = r.platformExtras ?? {};
  const windowLabel = ex.reportWindow ? `Top${ex.reportWindow}` : 'TopN';
  L.push(`### 平台类目统计报告（平台直报，${windowLabel} 窗口）`, '');
  L.push(
    `- 来源：\`${ex.reportTool ?? r.provenance?.tool ?? '未知'}\`；口径：${r.notes ?? `平台直报的 ${windowLabel} 窗口统计，不含商品排名`}`,
  );
  if (ex.platformOwnedSalesVolumeShare !== null && ex.platformOwnedSalesVolumeShare !== undefined)
    L.push(`- 平台自营销量份额：${ex.platformOwnedSalesVolumeShare}%`);
  if (ex.averageWfsFee !== null && ex.averageWfsFee !== undefined)
    L.push(`- 平均 WFS 配送费：${ex.averageWfsFee}（平台给的字段原值）`);
  if (ex.averageVariationCount !== null && ex.averageVariationCount !== undefined)
    L.push(`- 平均变体数：${ex.averageVariationCount}`);
  L.push('');
  L.push(marketTable(r, {currency: r.currency ?? 'USD'}), '');
  if (ex.topShares?.length) {
    L.push(
      table(
        ['TopN', '产品份额%', '品牌份额%', '卖家份额%'],
        ex.topShares.map((s) => [s.sampleCount, s.productShare, s.brandShare, s.sellerShare]),
      ),
      '',
    );
  }
  L.push('- 注意：这份是平台直报的窗口口径，和上面适配器自己算的大盘口径不同，两份数不能相加或混用。', '');
}

function pushCompetitionSection(L, o, sym) {
  const c = o.competition;
  if (c?.ok) {
    L.push('## 三、门槛与真空', '');
    L.push(
      `- 商品数（第一页）：${c.totalScanned}；月销合计 ${c.monthlySalesSum}；前 5 名占 ${c.top5SalesSharePct ?? '?'}%`,
    );
    L.push(
      `- 评论门槛：${c.reviewBarrier?.level === 'low' ? '低' : c.reviewBarrier?.level === 'medium' ? '中' : '高'}（最高评论 ${c.maxReviews ?? '?'} 条；≤200 低、200–1000 中、>1000 高，是我们的判断线）`,
    );
    L.push(`- 价格带：${sym}${c.price?.min ?? '?'}–${sym}${c.price?.max ?? '?'}，中位 ${sym}${c.price?.median ?? '?'}`);
    L.push(
      `- 近 ${c.newEntrants?.windowMonths ?? 12} 个月上架 ${c.newEntrants?.count ?? '?'} 个（占 ${c.newEntrants?.sharePct ?? '?'}%）`,
    );
    if (c.topBrand)
      L.push(
        `- 最大品牌：${c.topBrand.name}，占 ${c.topBrand.salesSharePct ?? '?'}% 的月销；有牌商品 ${c.namedBrandCount} 个`,
      );
    // "真空"= 低评高销：评论少但卖得多，说明还没被评论壁垒焊死。两条线是我们的，标清楚
    const vacuum = (o.rows ?? []).filter(
      (r) => r.reviewCount !== null && r.reviewCount <= 200 && r.salesMonthly !== null && r.salesMonthly >= 300,
    );
    L.push(
      `- 低评高销（评论 ≤200 且月销 ≥300，我们的线）：${vacuum.length} 个${
        vacuum.length
          ? `，如 ${vacuum
              .slice(0, 3)
              .map((r) => String(r.title ?? '').slice(0, 30))
              .join('；')}`
          : ''
      }`,
    );
    for (const w of c.warnings ?? []) L.push(`- 注意：${w}`);
    L.push('');
  }
}

function pushComplianceSection(L, o) {
  const cert = assessCertification({title: o.term ?? '', category: o.category?.name ?? ''});
  const certHits = (cert.hits ?? []).filter((h) => h.certGate !== false);
  const labelHits = (cert.hits ?? []).filter((h) => h.certGate === false);
  const hasHits = Boolean(cert.hits?.length);
  const pol = policyChecks({category: o.category?.name ?? o.term ?? ''});
  if (hasHits || cert.prop65 || pol.checks.length) {
    L.push('## 合规提示（认证/标签与上架关卡）', '');
    for (const h of certHits) {
      L.push(`- **${h.label}**（依据到 ${h.level}）：${h.requires.join('；')}`);
      if (h.leadsWith) L.push(`  - 卡在哪：${h.leadsWith}`);
      if (h.labelRequires?.length) L.push(`  - 标签义务（不是认证）：${h.labelRequires.join('；')}`);
    }
    for (const h of labelHits) {
      L.push(`- **${h.label}**（标签提醒，依据到 ${h.level}）：${h.requires.join('；')}`);
      if (h.leadsWith) L.push(`  - 卡在哪：${h.leadsWith}`);
    }
    if (!hasHits) L.push('- 按类目名没认出认证线——**没认出不等于不需要**，上架前人工核一遍。');
    if (cert.prop65) L.push('- 销往加州要过 Prop 65（铅/镉/DEHP/双酚 A 等清单物质），原告常是职业打假律师。');
    for (const check of pol.checks) {
      if (check.id === 'category_gating' || check.id === 'account_health')
        L.push(`- **${check.label}**：${check.detail}`);
    }
    if (certHits.length) {
      L.push('- 这是**类目级**提示；单品还要按实际材质与型号再核一遍。周期与费用问检测机构，本库不编。');
    } else if (labelHits.length) {
      L.push('- 这是**类目级**标签提醒；标签义务不是认证，单品还要按实际材质与型号再核一遍。');
    } else {
      L.push('- 这是**类目级**提示；单品还要按实际材质与型号再核一遍。');
    }
    L.push('');
  }
}

function pushLowPriceSections(L, o) {
  if (o.lowPrice?.categories?.length) {
    L.push('## 低价带（亚马逊低价商城口径）', '');
    L.push(
      table(
        ['类目', '低价商品数', '低价月销', '低价占类目月销%', '低价均价', '低价品平均评论', '近 3 月新品占比%'],
        o.lowPrice.categories
          .slice(0, 10)
          .map((x) => [
            x.name,
            x.lowPrice?.productCount,
            x.lowPrice?.monthlySalesVolume,
            x.lowPriceSalesShare,
            x.quality?.avgPrice,
            x.quality?.avgReviewCount,
            x.structure?.newProduct3mRatio,
          ]),
      ),
      '',
    );
  }
  if (o.lowPriceProducts?.products?.length) {
    L.push('### 低价商城产品榜（Amazon Haul，第一页）', '');
    L.push(
      table(
        ['名次', 'ASIN', '标题', '售价', '月销', '评论', '评分', '上架天数'],
        o.lowPriceProducts.products
          .slice(0, 20)
          .map((p, i) => [
            i + 1,
            p.id || p.asin,
            String(p.title ?? '').slice(0, 50),
            p.price,
            p.salesMonthly,
            p.reviewCount,
            p.star,
            p.onlineDays,
          ]),
      ),
      '',
    );
  }
}

function pushKeywordSection(L, o) {
  if (o.keywords?.length) {
    L.push('## 四、类目关键词（按搜索量降序，前 15）', '');
    L.push(
      table(
        ['关键词', '搜索量', '出价', '购买转化率%'],
        o.keywords
          .slice(0, 15)
          .map((k) => [
            k.keyword,
            volumeOf(k),
            k.cpc ?? null,
            k.purchaseCvr === null || k.purchaseCvr === undefined ? null : Math.round(k.purchaseCvr * 100) / 100,
          ]),
      ),
      '',
    );
  }
}

function pushVoiceSection(L, o) {
  if (o.voice?.length) {
    L.push('## 五、头部商品差评痛点（买家原声）', '');
    for (const v of o.voice) {
      L.push(
        `- ${v.title}：${v.ok ? `负向提及占 ${v.negativeSharePct ?? '?'}%（${v.negative ?? '?'}/${v.totalMentions ?? '?'}）${v.thinSample ? '；样本太薄，只能当线索' : ''}` : (v.note ?? '没取到')}`,
      );
      if (v.topNegative?.length)
        L.push(`  - 主要痛点：${v.topNegative.map((t) => `${t.topic}（${t.negative}）`).join('、')}`);
    }
    L.push('');
  }
}

function pushSimilarSection(L, o) {
  if (o.similar?.features?.length) {
    L.push('## 相似品特征（平台给的同类产品特征分布）', '');
    L.push(`样本口径：${o.similar.sample ?? o.similar.notes ?? '未标注'}`, '');
    L.push(
      table(
        ['特征', '商品占比%', '月销占比%', '说明'],
        o.similar.features
          .slice(0, 10)
          .map((f) => [f.feature, f.productCountShare, f.monthlySalesShare, String(f.description ?? '').slice(0, 60)]),
      ),
      '',
    );
  }
}

function pushVocSection(L, o) {
  if (o.voc) {
    const v = o.voc;
    L.push('## 类目 VOC（--voc：平台给的分析指令 + 类目月销 Top200 底数）', '');
    if (v.instructionFile)
      L.push(
        `- 分析指令：\`${v.instructionTool ?? 'category_voc'}\`，${v.instructionChars ?? '?'} 字，存到 ${v.instructionFile}`,
      );
    else L.push('- 分析指令：这次没取到（见错误列表）');
    if (v.basedataFile)
      L.push(
        `- 底数：\`${v.basedataTool ?? 'category_voc_basedata'}\`，${v.basedataCount ?? 0} 个品，存到 ${v.basedataFile}`,
      );
    else L.push('- 底数：这次没取到（见错误列表）');
    if (v.topProducts?.length) {
      L.push('- 底数里月销靠前的几个（只排序展示，不是阶段结论）：');
      for (const p of v.topProducts)
        L.push(`  - ${p.asin ?? '?'}｜${String(p.title ?? '').slice(0, 50)}｜月销 ${p.monthlySalesVolume ?? '缺'}`);
    }
    L.push('- 口径：指令是平台给的流程文本，不是 VOC 结论；按指令分析要另一个模型环节来做，本报告不代它下结论。');
    L.push('- 费用：`category_voc_basedata` 实测一次 200 积分（2026-12-15 余额差）；所以这个选项默认不开。', '');
  }
}

function pushGlobalPreferenceSection(L, o) {
  if (o.globalPreference) {
    const g = o.globalPreference;
    L.push('## 跨站消费偏好分析指令（--global-preference）', '');
    if (g.file) L.push(`- 平台给的指令模板已填入产品名/场景定义，${g.chars ?? '?'} 字，存到 ${g.file}`);
    else L.push('- 指令没取到（见错误列表）');
    L.push(
      '- 口径：它只回分析指令（Amazon 8 站 + Shopee 3 站的新品布局框架），不是分析结果；本报告不把指令当数据。',
      '',
    );
  }
}

function pushExcludedSection(L, o) {
  if (o.excluded.length) {
    L.push(
      '## 被共识黑名单剔除的类目',
      '',
      table(
        ['类目', '原因'],
        o.excluded.map((x) => [x.name, x.reasons.join('；')]),
      ),
      '',
    );
  }
}

export function renderCategory(o) {
  const L = [`# 类目体检：${o.term}（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (!o.category) return L.join('\n') + '\n';
  const sym = CURRENCY_SYMBOL[o.market?.currency] ?? 'USD';
  L.push(
    `细分类目：**${o.category.name}**（节点 ${o.category.id}）；同类候选：${o.candidates.slice(0, 8).join('、') || '无'}`,
    '',
  );
  L.push('## 一、供需与集中度（类目大盘）', '', marketTable(o.market, {currency: o.market?.currency ?? 'USD'}), '');
  if (o.platformReport) pushPlatformCategoryReport(L, o.platformReport);
  L.push(
    '## 二、头部商品（类目商品榜第一页，按月销降序）',
    '',
    productRows(o.rows, {currency: o.market?.currency ?? 'USD'}),
    '',
  );
  pushCompetitionSection(L, o, sym);
  pushComplianceSection(L, o);
  pushLowPriceSections(L, o);
  pushKeywordSection(L, o);
  pushVoiceSection(L, o);
  pushSimilarSection(L, o);
  pushVocSection(L, o);
  pushGlobalPreferenceSection(L, o);
  // 口径与读法放在"类目怎么读"之后、"被剔除的类目"之前：
  // 读者看完数就要立刻知道这些数怎么读，别等到翻到底
  L.push(...caliberSection(o));
  pushExcludedSection(L, o);
  return L.join('\n') + '\n';
}
