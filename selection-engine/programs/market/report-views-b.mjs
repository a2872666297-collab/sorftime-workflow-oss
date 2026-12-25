import {MISSING, marketTable, redditLines, table} from './report-core.mjs';
// report-views-b.mjs — 市场体检渲染：关键词/卖家/社媒/收藏/达人/合规/历史/类目树/竞品/监控（从 report.mjs 按职责拆出）

export function renderKeyword(o) {
  const L = [`# 关键词：${o.keyword}（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (o.detail?.keywords) {
    L.push('## 一、这个词的搜索与广告', '');
    const kw = o.detail.keywords;
    L.push(
      table(
        ['指标', '数值'],
        [
          ['月搜索量', kw.monthlySearchVolume],
          ['周搜索排名', kw.weeklySearchRank],
          ['周排名变化（负数 = 上升）', kw.rankChangeWeekly],
          ['建议出价', kw.cpc],
          ['出价区间', kw.cpcMin !== null && kw.cpcMax !== null ? `${kw.cpcMin}–${kw.cpcMax}` : null],
          [
            '购买转化率%',
            kw.purchaseCvr === null || kw.purchaseCvr === undefined ? null : Math.round(kw.purchaseCvr * 100) / 100,
          ],
          ['推导 ACOS%', kw.acosDerived],
          [
            '首页广告位 / 自然位',
            kw.adSlotCount !== null && kw.organicSlotCount !== null
              ? `${kw.adSlotCount} / ${kw.organicSlotCount}`
              : null,
          ],
          ['首页广告日预算', kw.page1AdBudgetDaily],
        ],
      ),
      '',
    );
    L.push('## 二、这个词下的市场（搜索结果口径）', '', marketTable(o.detail), '');
  } else if (o.detail) {
    L.push(
      '## 一、这个词的搜索量与首页统计',
      '',
      table(
        ['指标', '数值'],
        [
          ['月搜索量', o.detail.monthlySearchVolume],
          ['周排名', o.detail.weeklyRank],
          ['首页均价', o.detail.firstPageAvgPrice],
          ['首页平均评论', o.detail.firstPageAvgReviews],
          ['首页平均评分', o.detail.firstPageAvgStar],
          ['商品数', o.detail.productCount],
        ],
      ),
      '',
    );
  }
  if (o.shopeeKeywords?.length) {
    L.push('## 一、关键词索引（shopee_keyword_search，按接口返回顺序）', '');
    L.push(
      table(
        ['关键词', '中文', '排名', '月搜索量', '商品数', 'CPC', '旺季'],
        o.shopeeKeywords
          .slice(0, 15)
          .map((k) => [k.keyword, k.keywordCn, k.rank, k.searchVolume, k.productCount, k.cpc, k.season]),
      ),
      '',
    );
    L.push('- 边界：Shopee 只给搜索量/CPC/商品数，没有点击与转化率，算不了 ACOS；"排名"是搜索量名次，不是销量名次', '');
  }
  if (o.trend?.searchVolumeTrend?.length) {
    const pairs = o.trend.searchVolumeTrend;
    const values = pairs.map((p) => p.value).filter((v) => typeof v === 'number');
    L.push(
      `## 三、搜索量走势（近一年，${pairs.length} 个点）`,
      '',
      `最新 ${values.at(-1) ?? '?'}；一年前 ${values[0] ?? '?'}；最高 ${Math.max(...values)}；最低 ${Math.min(...values)}`,
      '',
    );
  }
  if (o.extends.length) {
    L.push('## 四、相关 / 长尾词', '');
    L.push(
      table(
        ['关键词', '月搜索量', '建议出价', '旺季提示'],
        o.extends
          .slice(0, 20)
          .map((k) => [
            k.keyword,
            k.monthlySearchVolume ?? k.searchVolume ?? null,
            k.recommendedCpcBid ?? null,
            k.seasonality ?? null,
          ]),
      ),
      '',
    );
  }
  if (o.results.length) {
    L.push('## 五、这个词下的商品', '');
    L.push(
      table(
        ['编号', '标题', '售价', '月销', '月销份额%', '评分', '评论'],
        o.results
          .slice(0, 20)
          .map((p) => [
            p.asin ?? p.id,
            String(p.title ?? '').slice(0, 50),
            p.price,
            p.monthlySalesVolume ?? p.salesMonthly,
            p.monthlySalesShareInTop100 ?? p.keywordSignals?.salesSharePct ?? null,
            p.rating ?? p.star,
            p.ratingCount ?? p.reviewCount,
          ]),
      ),
      '',
    );
  }
  if (o.ranking) {
    L.push(
      `## 六、商品 ${o.asin} 在这个词下的排名轨迹`,
      '',
      `共 ${o.ranking.summary?.total ?? '?'} 条记录：自然位 ${o.ranking.summary?.organic ?? '?'}、广告位 ${o.ranking.summary?.ad ?? '?'}；最好自然位第 ${o.ranking.summary?.bestOrganic?.position ?? '?'} 页第 ${o.ranking.summary?.bestOrganic?.position ?? '?'} 位；最新 ${o.ranking.summary?.latestTime ?? '?'}`,
      '',
    );
  }
  if (o.competitorKeywords) {
    L.push(
      `## 七、商品 ${o.asin} 曝光在哪些词下`,
      '',
      table(
        ['关键词', '月搜索量', '曝光位'],
        (o.competitorKeywords.rows ?? [])
          .slice(0, 20)
          .map((r) => [r.keyword, r.monthlySearchVolume, r.exposurePosition]),
      ),
      '',
    );
  }
  if (o.realtime) {
    const r = o.realtime;
    L.push('## 八、实时搜索结果页（CLI）', '');
    L.push(
      `任务 ${r.taskId ?? '—'}｜状态：${r.statusLabel ?? '未知'}${r.submitted ? '（本次提交）' : '（复用已有任务）'}｜轮询 ${r.polls} 次`,
      '',
    );
    if (r.ok && r.rows?.length) {
      L.push(
        table(
          ['位置（原文）', 'ASIN', '标题'],
          r.rows.slice(0, 30).map((x) => [x.positionText, x.asin, String(x.title ?? '').slice(0, 60)]),
        ),
        '',
      );
      L.push(
        '- 这是**此刻真实搜索结果页**（CLI 采集），MCP 只有汇总指标，给不了这一页。除 ASIN / 标题 / 位置外，CLI 其余列没有表头，原样留在 JSON 的 raw 里，不猜含义。',
        '',
      );
    } else {
      L.push(
        `- 没取到页数据：${r.reason ?? '未知原因'}。任务按入参幂等，稍后重跑同一命令即可复用这个任务，不会重复扣费。`,
        '',
      );
    }
  }
  return L.join('\n') + '\n';
}
/** 对象里的标量字段平铺成表（卖家画像各平台字段不同，不逐个硬编） */
export const flat = (obj, prefix = '', depth = 0) =>
  Object.entries(obj ?? {})
    .filter(([k]) => !['raw', 'provenance', 'top500ProductIds', 'platform', 'kind', 'site'].includes(k))
    .flatMap(([k, v]) =>
      v && typeof v === 'object' && !Array.isArray(v) && depth < 2
        ? flat(v, `${prefix}${k}.`, depth + 1)
        : [[prefix + k, Array.isArray(v) ? `${v.length} 项` : v]],
    );
export function renderSeller(o) {
  const L = [`# 卖家 / 店铺：${o.seller ?? o.node ?? ''}（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (o.byNode?.length) {
    L.push(`## 节点 ${o.node} 下的卖家（按平台返回顺序）`, '');
    L.push(
      table(
        ['卖家', '国籍', '上架日期', '月销', '月销售额', '反馈数', 'Top100 商品数'],
        o.byNode
          .slice(0, 20)
          .map((s) => [
            s.name,
            s.nationality,
            s.onlineDate,
            s.demand?.monthlySalesVolume,
            s.demand?.monthlySalesAmount,
            s.feedbackCount,
            s.catalog?.top100ProductCount,
          ]),
      ),
      '',
    );
  }
  if (o.matches.length) {
    L.push('## 按名字搜到的卖家', '');
    L.push(
      table(
        ['卖家', '国籍', '上架日期', '月销', '月销售额', '反馈数', 'Top100 商品数'],
        o.matches
          .slice(0, 10)
          .map((s) => [
            s.name,
            s.nationality,
            s.onlineDate,
            s.demand?.monthlySalesVolume,
            s.demand?.monthlySalesAmount,
            s.feedbackCount,
            s.catalog?.top100ProductCount,
          ]),
      ),
      '',
    );
  }
  if (o.detail) {
    L.push(
      '## 画像',
      '',
      table(
        ['项', '值'],
        flat(o.detail).filter(([, v]) => v !== null && v !== undefined),
      ),
      '',
    );
    L.push(
      '- 口径：卖家 / 店铺接口给的是在售规模、反馈、地域这类画像，没有店铺漏斗（曝光 → 点击 → 加购 → 下单）数据，"转化诊断"做不了。',
      '',
    );
  }
  return L.join('\n') + '\n';
}
export function renderSocial(o) {
  const L = [`# 社媒需求旁证：${o.term}`, ''];
  L.push(...redditLines(o.reddit));
  if (o.quora) {
    L.push(
      o.quora.dataAvailable
        ? `- Quora：${o.quora.items?.length ?? 0} 条`
        : `- Quora：${o.quora.reason ?? '没返回数据'}`,
    );
    for (const it of o.quora.items?.slice(0, 5) ?? [])
      L.push(`  - ${String(it.title ?? it.question ?? '').slice(0, 110)}`);
  }
  if (o.redditDetails?.length) {
    L.push('## 帖子正文与评论（--deep，取最热的 3 条）', '');
    for (const d of o.redditDetails) {
      const post = d.detail ?? {};
      L.push(
        `### ${String(post.title ?? d.id).slice(0, 80)}（${post.subreddit ?? '?'}｜赞 ${post.score ?? post.like_count ?? '?'}｜评论 ${d.commentsCount}）`,
      );
      if (post.content ?? post.selftext)
        L.push(
          `- 正文：${String(post.content ?? post.selftext)
            .replace(/\s+/g, ' ')
            .slice(0, 300)}`,
        );
      for (const c of d.comments.slice(0, 3))
        L.push(
          `  - 评论：${String(c.body ?? c.content ?? c.text ?? c.summary ?? '')
            .replace(/\s+/g, ' ')
            .slice(0, 200)}`,
        );
      L.push('');
    }
  }
  if (o.quoraDetails?.length) {
    L.push('## 问题正文与回答（--deep，取前 3 个）', '');
    for (const d of o.quoraDetails) {
      L.push(`### ${String(d.title ?? d.id).slice(0, 90)}`);
      for (const a of d.answers.slice(0, 2))
        L.push(
          `  - ${String(a.content ?? '')
            .replace(/\s+/g, ' ')
            .slice(0, 240)}`,
        );
      L.push('');
    }
  }
  L.push('', '- 边界：关键词命中不等于购买需求；宽口径只作线索，严口径也要人工读样本。', '');
  return L.join('\n') + '\n';
}
export function renderFavorites(o) {
  const L = [`# 关键词收藏夹（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  const show = (label, res) => {
    if (res === null || res === undefined) return;
    const d = res?.data ?? res?.Data ?? res;
    L.push(`## ${label}`, '');
    if (Array.isArray(d))
      L.push(d.length ? d.map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n') : '（空）');
    else L.push(`- ${JSON.stringify(d).slice(0, 300)}`);
    L.push('');
  };
  if (o.action === 'list') {
    show('文件夹', o.dicts);
    show(o.dict ? `文件夹 ${o.dict} 里的词` : '全部收藏词', o.items);
  } else {
    L.push(`## ${o.action} 结果`, '');
    L.push(
      table(
        ['关键词', '结果', '响应'],
        o.results.map((r) => [
          r.keyword,
          r.ok ? '成功' : '失败',
          String(r.ok ? JSON.stringify(r.response) : r.error).slice(0, 120),
        ]),
      ),
      '',
    );
    L.push(
      '- 这是写操作：会改 Sorftime 账号的 API 收藏夹（与网页版收藏夹不互通），按命令显式执行，不在自动流程里偷偷写。',
      '',
    );
  }
  return L.join('\n') + '\n';
}
export function renderCreator(o) {
  const L = [`# 达人：${o.name}（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (o.creators.length) {
    L.push('## 按名字搜到的达人（按接口返回顺序）', '');
    L.push(
      table(
        ['达人', '粉丝', '近 30 天涨粉', '带货视频数', '带商品数', '近 15 条均播', '蓝V', 'MCN'],
        o.creators
          .slice(0, 20)
          .map((a) => [
            a.name ?? a.id,
            a.fansCount,
            a.recent30d?.fansGrowth,
            a.promoVideoCount,
            a.promoProductCount,
            a.recent15?.avgViews,
            a.flags?.blueVerified ? '是' : '否',
            a.flags?.mcn ? '是' : '否',
          ]),
      ),
      '',
    );
    L.push('- 粉丝数 0 与"没采到"不可区分，已归为未知', '');
  }
  if (o.videos) {
    L.push(`## 排最前那个达人的推广视频（${o.videos.count} 条）`, '');
    if (o.videos.count) {
      L.push(
        `- 总播放 ${o.videos.totalViews ?? '?'}，中位 ${o.videos.medianViews ?? '?'}，最高 ${o.videos.maxViews ?? '?'}；最火一条占 ${o.videos.top1ViewShare ?? '?'}%；样本${o.videos.sampleSufficient ? '够' : '不够，只能当线索'}`,
      );
    } else L.push(`- 没取到视频：${o.videos.error ?? '这个达人没有查到推广视频'}`);
    L.push('');
  }
  return L.join('\n') + '\n';
}
export function renderCompliance(o) {
  const L = [`# 合规筛查：${o.term ?? o.imageUrl ?? ''}`, ''];
  if (o.patent) {
    L.push(`- 专利风险等级：${o.patent.riskLevel ?? '未知'}${o.patent.reason ? `（${o.patent.reason}）` : ''}`);
    if (o.patent.counts)
      L.push(
        `- 命中：共 ${o.patent.counts.totalCount}，未过期 ${o.patent.counts.blockingCount}，已过期 ${o.patent.counts.expiredCount}，状态未核 ${o.patent.counts.undeterminedCount}`,
      );
    if (o.patent.error) L.push(`- 检索出错：${o.patent.error}`);
    for (const c of o.patent.caveats ?? []) L.push(`- 边界：${c}`);
    if (o.patent.needsManualReview) L.push('- 需要人工复核：自动筛查不等于法律意见');
  }
  if (o.categoryBlacklist.length)
    L.push(`- 类目共识黑名单：${o.categoryBlacklist.join('、')}（${o.term} 这个词命中了"做不了"的硬红线）`);
  else if (o.term) L.push('- 类目共识黑名单：没命中（只代表名字上没踩红线，具体品类还要看选品流程里的类目剔除）');
  L.push('');
  return L.join('\n') + '\n';
}

export function renderHistory(o) {
  const L = [`# 今昔对比：${o.term}（${o.month} → 现在，${o.platform}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (!o.category) return L.join('\n') + '\n';
  L.push(
    `细分类目：**${o.category.name}**（节点 ${o.category.id}）；${o.month} 榜上 ${o.then} 个，现在榜上 ${o.now} 个`,
    '',
  );
  L.push(
    '## 两个榜都在的品（变化最大的在前）',
    '',
    table(
      ['编号', '标题', '当时月销', '现在月销', '月销变化%', '当时售价', '现在售价'],
      [...o.kept]
        .sort((a, b) => Math.abs(b.salesChangePct ?? 0) - Math.abs(a.salesChangePct ?? 0))
        .slice(0, 25)
        .map((x) => [x.id, x.title, x.salesThen, x.salesNow, x.salesChangePct, x.priceThen, x.priceNow]),
    ),
    '',
  );
  L.push(
    `## 新进榜（${o.entered.length} 个）`,
    '',
    table(
      ['编号', '标题', '现在月销', '评论'],
      o.entered.slice(0, 25).map((x) => [x.id, x.title, x.salesNow, x.reviewNow]),
    ),
    '',
  );
  L.push(
    `## 掉榜（${o.left.length} 个）`,
    '',
    table(
      ['编号', '标题', '当时月销'],
      o.left.slice(0, 25).map((x) => [x.id, x.title, x.salesThen]),
    ),
    '',
  );
  L.push('- 口径：历史榜是平台存档的当月类目商品快照；"新进榜 / 掉榜"只在两边都扫到的页数范围内比较，是下限。', '');
  return L.join('\n') + '\n';
}
export function renderTree(o) {
  const L = [`# 类目树：${o.platform} ${o.site}${o.node ? `（节点 ${o.node}）` : ''}`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (!o.categories.length) return L.join('\n') + '\n';
  L.push(`数据来源：${o.source ?? MISSING}；一级类目 ${o.categories.length} 个`, '');
  L.push(
    table(
      ['一级类目', '节点', '二级类目（前 8 个）', '二级数'],
      o.categories.map((c) => [
        c.name,
        c.id,
        (c.children ?? [])
          .slice(0, 8)
          .map((x) => x.name)
          .filter(Boolean)
          .join('、'),
        (c.children ?? []).length,
      ]),
    ),
    '',
  );
  L.push('- 类目树只说明平台怎么分类，不代表任何类目值得做；要判断还得看 category / trend。', '');
  return L.join('\n') + '\n';
}
export function renderMercado(o) {
  const L = [`# Mercado Libre 商品搜索：${o.keyword}（${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  L.push(`共 ${o.rows.length} 条${o.pageCount ? `，总页数 ${o.pageCount}` : ''}`, '');
  L.push(
    table(
      ['名次', '商品 ID', '标题', '品牌', '售价 BRL', '累计销量', '评论数', '评分', '卖家', '顶级类目'],
      o.rows
        .slice(0, 30)
        .map((r) => [
          r.rank,
          r.id,
          String(r.title ?? '').slice(0, 50),
          r.brand,
          r.price,
          r.cumulativeSales,
          r.ratings,
          r.score,
          r.seller,
          r.topNode,
        ]),
    ),
    '',
  );
  L.push('- 口径：累计销量 = 上架以来总销量，不是月销；价格是巴西雷亚尔；没有广告/费用字段，不能算利润。', '');
  return L.join('\n') + '\n';
}
/** 监控（只读）：任务清单 + 执行批次 + 明细条数；订阅和删除不在这里 */
export function renderMonitoring(out) {
  const L = [`# Amazon 监控（${out.family ?? 'keyword'}）`, ''];
  L.push(
    `- 任务 ${out.tasks?.length ?? 0} 个${out.taskId ? `；看的是任务 ${out.taskId}` : '（要看批次和明细给 --task-id）'}`,
  );
  if (out.batches?.length)
    L.push(
      `- 执行批次 ${out.batches.length} 个，最近：${out.batches
        .slice(0, 3)
        .map((b) => String(b).slice(0, 40))
        .join('；')}`,
    );
  if (out.detail?.rows) {
    L.push(`- 明细 ${out.detail.rows} 行（最多贴 3 行原始样例，字段口径见接口文档）`, '');
    for (const row of out.detail.sample ?? []) L.push('```', String(row).slice(0, 300), '```');
  } else if (out.taskId) {
    L.push('- 这个任务还没有跑完的明细：订阅后要等排期执行（榜单监控每天北京时间 0 点采集）');
  }
  if (out.nodeId) L.push(`- 榜单节点 ${out.nodeId}（榜单类型 ${out.listType}）`, '');
  return L.join('\n');
}
