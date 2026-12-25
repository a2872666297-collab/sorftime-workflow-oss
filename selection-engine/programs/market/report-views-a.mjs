// report-views-a.mjs — 市场体检渲染：偏好/发现/关键词池/走势（从 report.mjs 按职责拆出）

import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';
import {volumeOf} from '../select/rules.mjs';
import {assessCertification, summarizeCertification} from '../../knowledge/certification-matrix.mjs';
import {renderNonUsNotes} from '../../knowledge/certification-non-us.mjs';
import {MISSING, cell, pct, prefTopicText, productRows, table} from './report-core.mjs';

export function renderPreference(o) {
  const L = [`# 全球消费者偏好分析（跨站证据）：${o.term}`, ''];
  if (o.definition) L.push(`- 产品/场景定义：${o.definition}`);
  L.push(`- 站点：${(o.sites ?? []).map((s) => `${s.platform} ${s.site}`).join('、') || MISSING}`);
  const gp = o.globalPreference;
  if (gp?.file) L.push(`- 官方分析指令：已填入并保存到 ${gp.file}（${gp.chars ?? '?'} 字；是分析框架，不是结论）`);
  else if (gp?.chars) L.push(`- 官方分析指令：已取回 ${gp.chars} 字（还没落盘摘要）`);
  else L.push('- 官方分析指令：没取到（见下面没取到的）');
  L.push('');
  for (const n of o.notes ?? []) L.push(`> ${n}`, '');

  L.push('## 跨站证据总表', '');
  L.push(
    table(
      [
        '平台/站点',
        '细分类目',
        '月销',
        '均价',
        'Top3产品',
        '平均评论',
        '进入余量',
        '近3月新品',
        '买家最常夸',
        '买家最常骂',
      ],
      (o.summary ?? []).map((s) => {
        const sym = s.currency ? (CURRENCY_SYMBOL[s.currency] ?? s.currency) : '';
        return [
          `${s.platform} ${s.site}`,
          s.category ?? MISSING,
          s.monthlySalesVolume,
          s.avgPrice === null || s.avgPrice === undefined ? MISSING : `${sym}${Math.round(s.avgPrice * 100) / 100}`,
          s.top3ProductShare === null || s.top3ProductShare === undefined ? MISSING : pct(s.top3ProductShare),
          s.avgReviewCount,
          s.reviewHeadroomPct === null || s.reviewHeadroomPct === undefined ? MISSING : pct(s.reviewHeadroomPct),
          s.newProduct3mShare === null || s.newProduct3mShare === undefined ? MISSING : pct(s.newProduct3mShare),
          prefTopicText(s.positiveTopics, 'positive'),
          prefTopicText(s.negativeTopics, 'negative'),
        ];
      }),
    ),
    '',
  );
  L.push(
    '- 口径：销量/价格/份额/评论来自各站本次接口返回；不同平台、不同窗口的销量和份额不能直接相加；买家主题是平台对评论的汇总，只作偏好线索，不是逐条人工标注。',
    '',
  );

  for (const s of o.sites ?? []) {
    const title = s.category ? `${s.platform} ${s.site}：${s.category.name}` : `${s.platform} ${s.site}：没定位到类目`;
    L.push(`## ${title}`, '');
    if (s.error) {
      L.push(`- 取数失败：${s.error}`, '');
      continue;
    }
    if (!s.category) {
      L.push('- 这个站没有定位到细分类目，不能用别的站数据替它补；需要换更贴的当地语言产品词，或先把这一站留空。', '');
      continue;
    }
    L.push(`- 细分类目节点：${s.category.id ?? MISSING}`);
    if (s.notes?.length) for (const n of s.notes) L.push(`- ${n}`);
    L.push('');

    L.push('### 买家原声（平台汇总，头部 3 个商品）', '');
    if (s.voice?.length) {
      for (const v of s.voice) {
        if (!v.ok) {
          L.push(`- ${v.title ?? '?'}：${v.note ?? '没取到买家原声'}`);
          continue;
        }
        L.push(`- ${v.title ?? '?'}：${String(v.summary ?? '没有摘要').slice(0, 260)}`);
        if (v.topPositive?.length) L.push(`  - 好评主题：${prefTopicText(v.topPositive, 'positive')}`);
        if (v.topNegative?.length) L.push(`  - 差评主题：${prefTopicText(v.topNegative, 'negative')}`);
        if (v.thinSample) L.push('  - 样本太薄，主题排名只能当线索。');
      }
      if (s.voiceSummary?.positive?.length || s.voiceSummary?.negative?.length) {
        L.push(
          `- 这些头部商品合计最常被夸：${prefTopicText(s.voiceSummary.positive, 'positive')}；最常被骂：${prefTopicText(s.voiceSummary.negative, 'negative')}`,
        );
      }
    } else {
      L.push('- 这一站没取到买家原声；别把它当成"买家没意见"。');
    }
    L.push('');

    if (s.rows?.length) {
      L.push('### 头部商品（按销量截前 10）', '');
      L.push(productRows(s.rows.slice(0, 10), {currency: s.market?.currency ?? 'USD'}), '');
    }
    if (s.similar?.features?.length) {
      L.push('### 平台给的相似品特征', '');
      L.push(
        table(
          ['特征', '商品占比%', '月销占比%'],
          s.similar.features.slice(0, 8).map((f) => [f.feature, f.productCountShare, f.monthlySalesShare]),
        ),
        '',
      );
    }
    if (s.keywords?.length) {
      L.push('### 类目关键词（按搜索量截前 10）', '');
      L.push(
        table(
          ['关键词', '搜索量', '点击价'],
          s.keywords.slice(0, 10).map((k) => [k.keyword, volumeOf(k), k.cpc ?? MISSING]),
        ),
        '',
      );
    }
    if (s.platformReport) {
      const pr = s.platformReport;
      const ex = pr.platformExtras ?? {};
      L.push(
        `- 平台类目报告（${ex.reportWindow ? `Top${ex.reportWindow}` : 'TopN'} 窗口）：平均评论 ${cell(pr.competition?.avgReviewCount)}；平均上架 ${cell(pr.demand?.avgListingDays)} 天；Top3 卖家份额 ${pr.competition?.top3SellerShare === null || pr.competition?.top3SellerShare === undefined ? MISSING : pct(pr.competition.top3SellerShare)}`,
        '',
      );
    }

    if (s.platform === 'amazon' && s.site === 'US') {
      const cert = assessCertification({title: o.term, category: s.category.name ?? ''});
      L.push('### 合规提示（知识层粗筛）', '', `- ${summarizeCertification(cert)}`);
      for (const note of cert.notes ?? []) L.push(`- ${note}`);
      L.push('- 这只是按产品名和类目做的粗筛，不等于该产品完整的认证/检测清单。', '');
    } else {
      const notes = renderNonUsNotes({sites: [s.site]});
      if (notes.length) {
        L.push('### 站点合规提示（知识层，不等于产品完整清单）', '');
        L.push(...notes.map((n) => `- ${n}`), '');
      }
    }
  }

  L.push('## 下一步', '');
  L.push(
    '- 这张表是证据包；完整分析要按官方 `global-preference.md` 指令继续写：把各站证据、缺口和官方模板交给 AI，要求它逐条回答"要不要进、为什么、改什么、哪些待核"。',
    '- 市场数字只认接口返回；文化/审美/生活方式如果没有证据，就写"待核"，不要编。',
    '',
  );
  for (const p of o.sellerPrompts ?? []) L.push(`- 可以这样问卖家：${p}`);
  L.push('');
  return L.join('\n');
}
export function renderDiscover(o) {
  const L = [`# 类目发现（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (o.name?.matches?.length) {
    L.push('## 名字反查到的节点（只有 node_id + 名字，没有市场统计）', '');
    L.push(
      table(
        ['节点', '类目名'],
        o.name.matches.slice(0, 20).map((x) => [x.nodeId, x.name]),
      ),
      '',
    );
  }
  const catTable = (rows) =>
    table(
      ['类目', '节点', 'Top100 月销', '均价', 'Top3 商品份额%', '新品 3 月占比%', '中国卖家占比%', '旺季'],
      rows
        .slice(0, 20)
        .map((x) => [
          x.name,
          x.id,
          x.demand?.monthlySalesVolume,
          x.demand?.avgPrice,
          x.competition?.top3ProductShare,
          x.competition?.newProduct3mShare,
          x.competition?.chinaSellerShare,
          x.peakSeason ?? x.raw?.peak_season ?? null,
        ]),
    );
  if (o.top?.categories?.length) {
    L.push(`## 顶级节点下的子类目（${o.topNode}，Top100 窗口）`, '');
    L.push(catTable(o.top.categories), '');
  }
  if (o.broad?.categories?.length) {
    L.push('## 宽类目扫描（无筛选，按接口默认顺序）', '');
    L.push(catTable(o.broad.categories), '');
  }
  return L.join('\n') + '\n';
}
export function renderKeywords(o) {
  const L = [`# 词库（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  const kwTable = (res, title) => {
    if (!res?.keywords?.length) return;
    L.push(`## ${title}`, '');
    L.push(
      table(
        ['关键词', '中文', '周排名', '30 天搜索量', '精确出价', '购买转化率%', 'Top3 点击份额%'],
        res.keywords
          .slice(0, 20)
          .map((k) => [
            k.keyword,
            k.keywordCn,
            k.rank,
            k.searchVolume30d,
            k.cpcExactBid,
            k.conversionRate,
            k.top3ClickShare,
          ]),
      ),
      '',
    );
  };
  kwTable(o.list, `当前热词榜（${o.category ?? '核心词'}）`);
  kwTable(o.history, `历史热词榜（${o.date}）`);
  kwTable(o.discovered, `按词搜出来的词（${o.seed}）`);
  if (!o.list?.keywords?.length && !o.history?.keywords?.length && !o.discovered?.keywords?.length)
    L.push('（没有取到关键词列表。）');
  return L.join('\n') + '\n';
}
export function renderTrend(o) {
  const L = [`# 走势：${o.term}（${o.platform} ${o.site}）`, ''];
  for (const n of o.notes) L.push(`> ${n}`);
  if (o.category)
    L.push(
      `细分类目：**${o.category.name}**（节点 ${o.category.id}）；取商品榜前 ${o.items.length} 个逐个拉销量走势`,
      '',
    );
  if (o.categoryTrend?.points?.length) {
    const currentMonth = typeof o.asOf === 'string' ? o.asOf.slice(0, 7) : null;
    const complete = o.categoryTrend.points.filter((p) => !currentMonth || p.period < currentMonth);
    const last = complete.slice(-12);
    const sum = (arr) => arr.reduce((s, p) => s + p.value, 0);
    const recent3 = last.slice(-3);
    const prior3 = last.slice(-6, -3);
    const growth =
      prior3.length === 3 && sum(prior3) ? Math.round(((sum(recent3) - sum(prior3)) / sum(prior3)) * 1000) / 10 : null;
    L.push('## 类目大盘月销走势（category_trend，平台直供）', '');
    L.push(
      table(
        ['月份', '月销量'],
        last.map((p) => [p.period, p.value]),
      ),
      '',
    );
    L.push(
      `- 近 3 个完整月 vs 前 3 个完整月：${growth === null ? MISSING : `${growth > 0 ? '+' : ''}${growth}%`}（口径是类目月销量，不是单品${currentMonth ? `；${currentMonth} 还没过完，不计入对比` : ''}）`,
      '',
    );
  }
  L.push('近 3 个完整月对比前 3 个完整月；拐点 = 销量首次明显抬头的月份；波动 = 各完整月销量的离散程度', '');
  L.push(
    table(
      ['编号', '标题', '近 3 月 vs 前 3 月', '最近完整月销量', '拐点', '波动%', '备注'],
      o.items.map((x) => [
        x.id,
        x.title,
        x.growthPct === null ? MISSING : `${x.growthPct > 0 ? '+' : ''}${Math.round(x.growthPct * 10) / 10}%`,
        x.latestFull?.sales ?? null,
        x.takeoffPeriod ?? '—',
        x.volatilityPct ?? null,
        x.note ?? '',
      ]),
    ),
  );
  return L.join('\n') + '\n';
}
