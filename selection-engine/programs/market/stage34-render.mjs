// stage34-render.mjs — market 视角 structure / voice 的 Markdown 渲染（只整理数据，不补 undefined、不编结论）
const MISSING = '缺';

function cell(v) {
  if (v === null || v === undefined || v === '') return MISSING;
  return String(v).replace(/\|/g, '／').replace(/\s+/g, ' ').trim() || MISSING;
}

function table(headers, rows) {
  const h = headers.map(cell);
  const lines = [`| ${h.join(' | ')} |`, `| ${h.map(() => '---').join(' | ')} |`];
  for (const r of rows ?? []) lines.push(`| ${(r ?? []).map(cell).join(' | ')} |`);
  return lines.join('\n');
}

const pctText = (v) => (v === null || v === undefined ? '缺' : `${v}%`);
const numText = (v) => (v === null || v === undefined ? '缺' : String(v));

function renderProbes(L, o) {
  if (o.unitPriceSummary?.length) {
    L.push('## 接口单价实测汇总（按调用前后免费查余额差，缓存命中不算样本）', '');
    L.push(
      table(
        ['接口', '实测实时调用次数', '余额差合计积分', '折合每次平均积分', '探测批次'],
        o.unitPriceSummary.map((x) => [x.tool, x.measuredCalls, x.creditsSum, x.avgPerCall, x.probesCount]),
      ),
      '',
    );
  }
  if (o.probes?.length) {
    L.push('### 逐笔调用明细', '');
    L.push(
      table(
        ['标签', '实时调用次数', '余额差积分', '平均每次', '结果/备注'],
        o.probes.map((p) => [
          p.label,
          p.liveCalls,
          numText(p.creditsDelta),
          numText(p.avgPerCall),
          p.ok ? (p.note ?? '成功') : `失败：${p.error ?? ''}`,
        ]),
      ),
      '',
    );
  }
}

export function renderStructure(o) {
  const L = [`# 阶段 3 · 类目竞争结构（market structure｜${o.platform} ${o.site}）`, ''];
  L.push(
    `- 观察日：${o.asOf ?? '缺'}；类目数：${o.nodes?.length ?? 0}；--limit=${o.limit ?? '缺'}；余额差单价探测=${o.probed ? '开' : '关'}`,
    '',
  );
  L.push(
    '- 数据状态 passed / pending / unavailable 指「数据完整可用 / 部分字段缺失 / 接口无数据」，不是选品合格或淘汰结论。',
  );
  for (const n of o.notes ?? []) L.push(`- ${cell(n)}`);
  L.push('');
  L.push('## 一、各类目竞争结构总览（分母为各类目 Top100 样本，非整类目口径）', '');
  L.push(
    table(
      [
        '类目',
        'nodeId',
        '样本数',
        '样本月销合计',
        '前3商品份额',
        '前10商品份额',
        '具名Top3品牌份额',
        '具名品牌数',
        '近12月新品数占比',
        '低评论销量占比',
        '中国卖家销量占比',
        '数据状态',
      ],
      (o.nodes ?? []).map((n) => {
        if (!n.ok)
          return [
            n.categoryName ?? '缺',
            n.nodeId,
            0,
            '缺',
            '缺',
            '缺',
            '缺',
            '缺',
            '缺',
            '缺',
            '缺',
            `无数据（${n.reason ?? ''}）`,
          ];
        return [
          n.categoryName ?? '缺',
          n.nodeId,
          n.sampleSize,
          n.salesSum,
          pctText(n.top3ProductSharePct),
          pctText(n.top10ProductSharePct),
          pctText(n.top3BrandSharePct),
          n.brandCount,
          pctText(n.newWindows?.m12?.countSharePct),
          pctText(n.lowReview?.salesSharePct),
          pctText(n.chinaSeller?.salesSharePct),
          n.dataState,
        ];
      }),
    ),
    '',
  );
  for (const n of o.nodes ?? []) {
    L.push(`## 类目：${n.categoryName ?? '缺'}（${n.nodeId}）`, '');
    if (!n.ok) {
      L.push(`- 本次没取到：${cell(n.reason)}`, '');
      continue;
    }
    L.push(
      `- 样本与月销：取回 ${n.sampleSize} 个商品，其中 ${n.salesKnownCount} 个有有效月销，样本月销合计 ${n.salesSum} 件（${n.site}）。`,
      `- 商品集中度（样本月销降序）：前 3 商品占 ${pctText(n.top3ProductSharePct)}，前 10 商品占 ${pctText(n.top10ProductSharePct)}；具名品牌 ${n.brandCount} 个，具名 Top3 品牌占 ${pctText(n.top3BrandSharePct)}（最大品牌 ${cell(n.topBrand?.name)} 占 ${pctText(n.topBrand?.salesSharePct)}；无品牌商品占 ${pctText(n.unbrandedSalesSharePct)}）。`,
      `- 评论余量：评论数中位 ${numText(n.medianReviewCount)} 条；低评论（≤${n.lowReview?.maxReviewsLine} 条自定线）商品 ${n.lowReview?.count ?? '缺'} 个（占已知评论商品 ${pctText(n.lowReview?.countSharePct)}），其月销占已知评论商品月销的 ${pctText(n.lowReview?.salesSharePct)}；低评论高月销（≤${n.lowReview?.maxReviewsLine} 且月销 ≥${n.lowReview?.highSalesLine}）商品 ${n.lowReview?.lowReviewHighSalesCount ?? '缺'} 个。`,
      `- 卖家结构：亚马逊自营 ${n.amazonOwned?.count ?? '缺'} 个、占样本月销 ${pctText(n.amazonOwned?.salesSharePct)}；中国卖家 ${n.chinaSeller?.count ?? '缺'} 个（已知卖家归属 ${n.chinaSeller?.baseCount ?? '缺'} 个样本中数量占 ${pctText(n.chinaSeller?.countSharePct)}、销量占 ${pctText(n.chinaSeller?.salesSharePct)}）。`,
      `- 上架年龄与尾部：已知有效上架日期 ${n.onlineDateKnownCount} 个（未来日期异常 ${n.futureOnlineDateCount} 个已排除），上架月数中位 ${numText(n.medianAgeMonths)}；${n.tailRank?.label ? `${n.tailRank.label}中位月销 ${numText(n.tailRank.medianSales)}` : '第 50–100 名月销中位：缺（有销量商品不足 50 个）'}。`,
      `- 数据状态：${n.dataStateLabel}${n.missing?.length ? `（缺失字段：${n.missing.join('、')}）` : ''}。`,
      '',
      '### 新进入者多窗口（分母只含有效非未来上架日期的商品）',
      '',
      table(
        ['窗口', '日历月范围', '新品数', '数量占比', '销量占比', '分母商品数 / 分母月销'],
        ['m3', 'm6', 'm12']
          .map((k) => n.newWindows?.[k])
          .filter(Boolean)
          .map((w) => [
            `近 ${w.windowMonths} 个月`,
            `${w.startMonth} ～ ${w.endMonth}`,
            numText(w.count),
            pctText(w.countSharePct),
            pctText(w.salesSharePct),
            `${w.baseCount} / ${w.baseSales}`,
          ]),
      ),
      '',
    );
    if (n.priceBands?.length) {
      L.push(
        `### 价格带（${n.currency}；四分位 P25=${n.priceQuartiles?.p25 ?? '缺'}、中位=${n.priceQuartiles?.median ?? '缺'}、P75=${n.priceQuartiles?.p75 ?? '缺'}）`,
        '',
        table(
          ['价格档（按样本四分位互斥切分）', '商品数', '占有效价格商品月销'],
          n.priceBands.map((b) => [b.label, b.count, pctText(b.salesSharePct)]),
        ),
        '',
      );
    }
    if (n.signals?.length) {
      L.push('### 参考提示（均为自定参考线，非平台规则、非硬门、不改候选去留）', '');
      for (const s of n.signals) L.push(`- [${s.level === 'caution' ? '留意' : '结构信息'}] ${cell(s.text)}`);
      L.push('');
    }
    if (n.candidatePositions?.length) {
      L.push('### 本批候选在该类目样本中的位置', '');
      L.push(
        table(
          ['ASIN', '是否在样本内', '样本内月销名次', '候选月销(来源)', '价格相对样本中位', '>3000 爆款标记回应'],
          n.candidatePositions.map((c) => [
            c.asin,
            c.inSample ? '在' : '不在（不当 0 销量）',
            c.sampleRankBySales ?? '—',
            `${numText(c.candidateSales)}（${c.salesSource ?? '缺'}）`,
            c.priceVsMedianPct === null || c.priceVsMedianPct === undefined
              ? '缺'
              : `${c.priceVsMedianPct > 0 ? '+' : ''}${c.priceVsMedianPct}%`,
            c.hotNote ?? '—',
          ]),
        ),
        '',
      );
    }
    L.push(`> ${cell(n.basis)}`, '');
  }
  renderProbes(L, o);
  return L.join('\n');
}

export function renderVoice(o) {
  const L = [`# 阶段 4 · 候选级评论/痛点/卖点/问答（market voice｜${o.platform} ${o.site}）`, ''];
  L.push(`- 候选数：${o.candidates?.length ?? 0}；共享卖点查询词：${o.sharedQueries?.length ?? 0} 个`, '');
  for (const n of o.notes ?? []) L.push(`- ${cell(n)}`);
  if (o.notes?.length) L.push('');
  L.push('## 一、候选总览', '');
  L.push(
    table(
      ['ASIN', '标题（截断）', '差评样本（1–3星 / 本页总条）', '客户之声状态', '卖点查询词', '买家问答状态'],
      (o.candidates ?? []).map((c) => [
        c.asin,
        String(c.title ?? '缺').slice(0, 36),
        `${c.pain?.lowStarCount ?? '缺'} / ${c.pain?.totalReturned ?? '缺'}`,
        c.customers?.ok ? `可用（提及 ${c.customers.totalMentions}）` : `无汇总/缺（${c.customers?.state}）`,
        c.featureWord ?? '缺',
        c.qa?.state ?? '缺',
      ]),
    ),
    '',
  );
  if (o.sharedQueries?.length) {
    L.push('### 卖点查询词共享去重（同词只调一次接口）', '');
    L.push(
      table(
        ['查询词', '服务候选数', '使用它的 ASIN', '是否取到'],
        o.sharedQueries.map((q) => [
          q.term,
          q.usedByCount,
          q.usedBy.join('、'),
          q.ok ? '是' : `否（${q.reason ?? ''}）`,
        ]),
      ),
      '',
    );
  }
  for (const c of o.candidates ?? []) {
    L.push(`## 候选 ${c.asin}`, '');
    L.push(`标题：${c.title ? cell(c.title) : '缺（未取到标题）'}`, '');

    const p = c.pain ?? {};
    L.push('### 1. 差评原文痛点（product_reviews 差评页）', '');
    if (!p.ok) {
      L.push(
        `- 本次没算出痛点：${cell(p.reason)}（总取回 ${numText(p.totalReturned)}，其中 1–3 星 ${numText(p.lowStarCount)}）`,
        '',
      );
    } else {
      L.push(
        `- 本页取回 ${p.totalReturned} 条，其中 1–3 星 ${p.lowStarCount} 条（1 星 ${p.starDistribution?.s1} / 2 星 ${p.starDistribution?.s2} / 3 星 ${p.starDistribution?.s3}）；分析分母 = ${p.baseCount} 条 1–3 星。${p.thinSample ? ' **样本少于 30 条（自定线），比例只作弱线索。**' : ''}`,
        `- 命中至少 1 个痛点规则 ${p.matchedAnyCount} 条；未命中任何规则 ${p.unmatchedCount} 条（规则未覆盖，不等于没问题——下面给出未命中原句供人工读）。`,
        ...(p.unmatchedCount > 0
          ? [
              '',
              table(
                ['未命中规则评论（原句截取）', '星级 / 日期', '原句内容'],
                (p.unmatchedExamples ?? []).map((e) => [
                  e.title ?? '—',
                  `${e.star ?? '缺'}★ / ${e.date ?? '缺'}`,
                  e.quote ?? '缺',
                ]),
              ),
              '',
            ]
          : []),
        '',
        table(
          ['痛点主题（按命中数降序）', '命中条数', '占 1–3 星样本', '接口原句举例（截取）'],
          (p.themes ?? []).map((t) => [
            t.label,
            t.count,
            pctText(t.shareOfLowStarPct),
            (t.examples ?? []).map((e) => `${e.date ?? ''}(${e.star}★)「${cell(e.quote ?? e.title)}」`).join(' ／ '),
          ]),
        ),
        '',
      );
    }
    L.push(`> ${cell(p.basis ?? p.reason ?? '无口径说明')}`, '');

    const cs = c.customers ?? {};
    L.push('### 2. 客户之声主题聚合（product_customers_say，已做脏数据清洗）', '');
    if (!cs.ok) {
      if (cs.summary) L.push(`- 平台概述原文（有概述无主题明细）：${cell(cs.summary)}`, '');
      L.push(`- ${cell(cs.reason)}`, '');
      if (cs.inconsistentCount > 0) {
        L.push(
          table(
            ['已剔除的矛盾主题', 'mention', 'positive', 'negative', '原因'],
            (cs.inconsistentTopics ?? []).map((t) => [t.topic, t.mention, t.positive, t.negative, t.reason]),
          ),
          '',
        );
      }
    } else {
      L.push(
        `- 平台汇总：${cs.summary ? cell(cs.summary) : '缺'}`,
        `- 聚合提及 ${cs.totalMentions} 条；负向占比 ${pctText(cs.negativeSharePct)}；最大负向主题占提及 ${pctText(cs.topThemeSharePct)}${cs.thinSample ? '（样本薄，主题排名只作线索）' : ''}。`,
        '',
        table(
          ['负向主题 Top5', '提及数', '正向', '负向', '主题说明'],
          (cs.topNegative ?? []).map((t) => [t.topic, t.mention, t.positive, t.negative, t.content ?? '—']),
        ),
        '',
      );
      if (cs.inconsistentCount > 0) {
        L.push(`- **已拦截并剔除 ${cs.inconsistentCount} 行数值矛盾主题**（未参与上面的排名和占比）：`, '');
        L.push(
          table(
            ['矛盾主题', '提及数 mention', '正向 positive', '负向 negative', '剔除原因'],
            (cs.inconsistentTopics ?? []).map((t) => [t.topic, t.mention, t.positive, t.negative, t.reason]),
          ),
          '',
        );
      }
      for (const r of cs.refs ?? []) L.push(`- 参考提示：${cell(r)}`);
      L.push(`> ${cell(cs.note)}`, '');
    }

    const f = c.features ?? {};
    L.push('### 3. 同类畅销卖点与本品标题覆盖（similar_product_feature）', '');
    if (!f.ok) {
      L.push(`- ${cell(f.reason)}`, '');
      if (f.basis) L.push(`> ${cell(f.basis)}`, '');
    } else {
      L.push(`- 查询词：${cell(f.queryWord)}；平台样本：${cell(f.sample)}`, '');
      L.push(
        table(
          ['卖点', '商品数占比', '月销占比', '超配差值（月销−商品）', '本品标题字面提及'],
          (f.features ?? []).map((x) => [
            x.feature,
            pctText(x.productCountShare),
            pctText(x.monthlySalesShare),
            x.overIndexPt === null || x.overIndexPt === undefined
              ? '缺'
              : `${x.overIndexPt > 0 ? '+' : ''}${x.overIndexPt} 个百分点`,
            x.titleMentioned ? '提及' : '未提及',
          ]),
        ),
        '',
      );
      L.push(
        `- 相对高频卖点（商品占比前 3，相对位次不设固定线）：${
          (f.topFeaturesByCount ?? []).length
            ? f.topFeaturesByCount
                .map((x) => `${x.feature}（商品 ${x.productCountShare}% / 月销 ${x.monthlySalesShare}%）`)
                .map(cell)
                .join('；')
            : '缺'
        }`,
        '',
      );
      L.push(
        `- 差异化超配线索（超配差值 > 0 且标题未提及，按超配差值降序）：${
          (f.coverageGaps ?? []).length
            ? f.coverageGaps
                .map(
                  (x) =>
                    `${x.feature}（超配 +${x.overIndexPt}pp：商品 ${x.productCountShare}% → 月销 ${x.monthlySalesShare}%）`,
                )
                .map(cell)
                .join('；')
            : '无'
        }`,
      );
      L.push(`> ${cell(f.basis)}`, '');
    }

    const q = c.qa ?? {};
    L.push('### 4. 买家问答 QA（AlexaQuestions 采集任务）', '');
    if (!q.ok) {
      L.push(`- 当前状态：${q.state} — ${cell(q.reason)}`, '');
      if (q.state === 'pending')
        L.push('- 任务仍在采集，重跑同一条 market voice 命令并带 --qa 会自动接在途任务、不重复提交。', '');
    } else {
      L.push(`- ${cell(q.note)}`, '');
      L.push(
        table(
          ['提问意图桶', '条数', '占取回提问', '示例问 / 答（截取）'],
          (q.buckets ?? [])
            .filter((b) => b.count > 0)
            .map((b) => [
              b.label,
              b.count,
              pctText(b.sharePct),
              (b.examples ?? []).map((e) => `问：${cell(e.question)} ／ 答：${cell(e.answer ?? '缺')}`).join(' ／ '),
            ]),
        ),
        '',
      );
    }
  }
  if (o.qaBatch) {
    L.push('## 二、本批 QA 采集与费用记录', '');
    L.push(
      `- 并发数 ${o.qaBatch.concurrency}；轮询上限 ${o.qaBatch.maxPolls} 轮 × ${o.qaBatch.pollMs}ms。`,
      `- ${cell(o.qaBatch.basis)}`,
    );
    L.push(
      `- 实测本批 QA 前后余额：${numText(o.qaBatch.balanceBefore)} → ${numText(o.qaBatch.balanceAfter)}，余额差 **${numText(o.qaBatch.batchCreditsDelta)} 积分**。`,
      '',
    );
  }
  renderProbes(L, o);
  return L.join('\n');
}
