// synthesis-sections.mjs — synthesis.mjs 拆出的分段拼装 helper（2026-12-25 纯职责拆分，行为不变）
import {CROWDED_LABEL, LEAD_LABEL, LEAD_NOTE} from '../audit/picks-sheet.mjs';
import {categoryTrend, trendLine} from './select/trends.mjs';

export const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const pctText = (v) => {
  const n = num(v);
  return n === null ? null : `${n > 0 ? '+' : ''}${Math.round(n * 10) / 10}%`;
};
export const clip = (s, n = 70) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
export const normName = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export const VIEW_LABEL = Object.freeze({
  trend: '趋势体检',
  category: '类目体检',
  keyword: '关键词体检',
  social: '社媒旁证',
  seller: '店铺画像',
  compliance: '合规筛查',
  creator: '达人画像',
  history: '今昔对比',
  tree: '类目树',
  discover: '类目发现',
  keywords: '词库',
  mercado: '美客多找品',
  monitoring: '监控任务',
  favorites: '关键词收藏夹',
});

export function marketTrendLines(o) {
  const L = [];
  if (o.category?.name) L.push(`看的类目：${o.category.name}`);
  const t =
    Array.isArray(o.categoryTrend?.points) && o.categoryTrend.points.length
      ? categoryTrend(o.categoryTrend.points)
      : null;
  L.push(t ? trendLine(t, {kind: 'market'}) : '类目走势：没有月序列，判不了');
  const items = Array.isArray(o.items) ? o.items : [];
  if (items.length) {
    const up = items.filter((x) => (num(x?.growthPct) ?? 0) > 0).length;
    const down = items.filter((x) => (num(x?.growthPct) ?? 0) < 0).length;
    L.push(`头部商品 ${items.length} 个：近 3 个月 vs 前 3 个月，在涨 ${up} 个、在跌 ${down} 个`);
    for (const x of items.slice(0, 3))
      L.push(
        `  ${clip(x.title, 48)}：月销 ${x.salesMonthly ?? '—'}，${pctText(x.growthPct) ?? '判不了'}${x.takeoffPeriod ? `，拐点 ${x.takeoffPeriod}` : ''}`,
      );
  } else L.push('头部商品：一个都没取到');
  return L;
}
export function marketCategoryLines(o) {
  const L = [];
  const m = o.market ?? null;
  if (!m?.demand) L.push(o.notes?.[0] ?? '这个方向词没有找到细分类目');
  else {
    const c = m.competition ?? {};
    const q = m.quality ?? {};
    L.push(
      `类目：${m.name}；月销 ${m.demand.monthlySalesVolume ?? '—'}，均价 ${m.demand.avgPrice ?? '—'}${m.notes ? `（${clip(m.notes, 60)}）` : ''}`,
    );
    L.push(
      `前三产品份额 ${c.top3ProductShare ?? '—'}%、前三品牌 ${c.top3BrandShare ?? '—'}%、自营 ${c.amazonOwnedShare ?? '—'}%、平均评论 ${c.avgReviewCount ?? '—'} 条、近 3 个月新品占比 ${c.newProduct3mShare ?? '—'}%`,
    );
    if (q.returnRate !== null && q.returnRate !== undefined) L.push(`退货率 ${q.returnRate}%`);
    if (m.growth?.momPct !== null && m.growth?.momPct !== undefined) L.push(`环比 ${pctText(m.growth.momPct)}`);
  }
  for (const n of Array.isArray(o.notes) ? o.notes.slice(0, 2) : []) L.push(`口径：${clip(n, 120)}`);
  return L;
}
export function marketKeywordLines(o) {
  const L = [];
  const k = o.detail?.keywords ?? null;
  if (k)
    L.push(
      `「${o.keyword ?? o.detail?.name ?? ''}」：月搜索量 ${k.monthlySearchVolume ?? '—'}，点击价 ${k.cpc ?? '—'}，购买转化率 ${k.searchConversionRate90d ?? '—'}%`,
    );
  else L.push(o.notes?.[0] ?? '这个词没取到关键词详情');
  if (Array.isArray(o.extends) && o.extends.length) L.push(`长尾 / 相关词 ${o.extends.length} 个`);
  const rk = o.ranking?.summary;
  if (rk && o.ranking?.asin)
    L.push(`${o.ranking.asin} 在这个词下：自然位最好第 ${rk.bestOrganic ?? '—'}，共 ${rk.total ?? '—'} 个位置`);
  for (const n of Array.isArray(o.notes) ? o.notes.slice(0, 2) : []) L.push(`口径：${clip(n, 120)}`);
  return L;
}
export function marketSocialLines(o) {
  const L = [];
  const rd = o.reddit;
  if (rd?.ok)
    L.push(
      `Reddit「${rd.keyword ?? ''}」：相关帖宽口径 ${rd.relevant?.loose ?? '—'} 条、严口径 ${rd.relevant?.strict ?? '—'} 条${rd.relevanceVerdict ? `；${clip(rd.relevanceVerdict, 80)}` : ''}`,
    );
  else L.push(rd?.note ?? 'Reddit：没取到');
  if (o.quora?.itemCount)
    L.push(`Quora：${o.quora.itemCount} 个问题${o.quora.verified === false ? '（字段没核过，要人工看）' : ''}`);
  L.push('社媒是需求 / 痛点旁证，不是销量');
  return L;
}
export function marketSellerLines(o) {
  const L = [];
  const n = Array.isArray(o.matches) ? o.matches.length : null;
  if (o.detail?.name)
    L.push(
      `卖家「${o.detail.name}」：${o.detail.nationality ?? '国籍未知'}，在售 ${o.detail.totalProductCount ?? '—'} 个，反馈 ${o.detail.feedbackCount ?? '—'} 条`,
    );
  else if (n !== null) L.push(`同名卖家 ${n} 个，没取到画像`);
  else L.push('没取到卖家');
  return L;
}
export function marketComplianceLines(o) {
  const L = [];
  const p = o.patent;
  L.push(p?.riskLevel ? `专利风险：${p.riskLevel}（${clip(p.reason, 90)}）` : '专利：没查成');
  if (o.categoryBlacklist && (Array.isArray(o.categoryBlacklist) ? o.categoryBlacklist.length : true))
    L.push('类目禁售 / 共识黑名单：有命中，看合规筛查报告');
  return L;
}
export function marketGenericLines(o) {
  const L = [];
  const keys = ['markets', 'rows', 'items', 'matches', 'creators', 'videos', 'candidates'];
  const parts = keys.filter((k) => Array.isArray(o[k])).map((k) => `${k} ${o[k].length} 个`);
  L.push(parts.length ? parts.join('，') : '跑完了，报告里没有可摘的条目');
  return L;
}

export function buildSynthesisContract(steps, multi) {
  // 回答契约：要几个、给了几个（选品程序自己核的，这里照抄）。选品报告里有 answer 这一块就核，没给数量也说一声"无从核对"
  return steps
    .filter((s) => s.program === 'select' && s.out?.answer && typeof s.out.answer === 'object')
    .map((s) => {
      const a = s.out.answer;
      const sf = a.shortfalls ?? {};
      const kinds = [sf.products && '品', sf.money && '钱', sf.data?.length && '数据', sf.time && '时间'].filter(
        Boolean,
      );
      return {
        step: s.name,
        platform: s.platform,
        multi,
        asked: a.asked?.count ?? null,
        delivered: a.delivered?.count ?? null,
        satisfied: a.satisfied ?? null,
        shortfall: a.shortfall ?? null,
        kinds,
      };
    });
}

export function buildCrossPlatform(multi, platforms, selectRan, plainLeads, crowded, pending) {
  // 多平台联合选品：各平台各出一行。只并排摆，不横比——月销、评论数在各平台不是一个口径
  return multi
    ? platforms.map((pf) => {
        const ss = selectRan.filter((x) => x.platform === pf);
        return {
          platform: pf,
          leads: plainLeads.filter((r) => r.platform === pf).length,
          crowded: crowded.filter((r) => r.platform === pf).length,
          pending: pending.filter((r) => r.platform === pf).length,
          source: ss.map((x) => x.lines.find((l) => l.startsWith('品来源：'))?.slice(4) ?? null).find(Boolean) ?? null,
          calls: ss.reduce((n, x) => n + (x.calls ?? 0), 0),
          incomplete: ss.some((x) => x.lines.some((l) => /没跑完|额度线/.test(l))),
        };
      })
    : null;
}

export function buildSynthesisHeadline(ctx) {
  const {ran, platformLabel, callsKnown, calls, selectRan, multi, leads, crowded} = ctx;
  const {pending, contract, rows, trendCategories, crossPlatform, conflicts} = ctx;
  // ── 结论先行 ──
  const headline = [];
  headline.push(
    ran.length
      ? `这轮在 ${platformLabel} 跑了 ${ran.map((s) => s.name).join(' + ')}，各步合计调用 ${callsKnown ? calls : `约 ${calls}`} 次。`
      : '这轮一步都没真跑：不是判不过，也不是没问题。',
  );
  if (selectRan.length) {
    // 多平台时不报"合在一起几条"（两个平台的数加起来没有意义），下面按平台各报一句
    if (!multi && leads.length) {
      headline.push(
        `选出 ${LEAD_LABEL} ${leads.length} 条${crowded.length ? `（其中 ${crowded.length} 条所在类目难进，单列）` : ''}；${pending.length} 条没过初筛。`,
      );
    } else if (!leads.length) {
      const why = selectRan.map((s) => s.lines.find((l) => /没跑完|额度线/.test(l))).filter(Boolean);
      headline.push(
        `这一轮没选出 ${LEAD_LABEL}${why.length ? `：${why.join('；')}` : '：按这套判据过筛的品为 0，换个方向词再扫才知道是不是这批词不行'}`,
      );
    }
    for (const c of contract) {
      const who = c.multi ? `（${c.platform}）` : '';
      if (c.satisfied === null || c.satisfied === undefined) headline.push(`没给数量${who}，无从核对够不够。`);
      else if (c.satisfied) headline.push(`你要 ${c.asked} 个${who}，给了 ${c.delivered ?? '—'} 个，够了。`);
      else
        headline.push(
          `你要 ${c.asked} 个${who}，给了 ${c.delivered ?? '—'} 个，不够${c.kinds.length ? `——不够的是：${c.kinds.join('、')}` : ''}。`,
        );
    }
  }
  // 辅助分析：结论先行里带上"看的类目 / 类目走势 / 头部商品涨跌"这几句（逐个商品的明细行留在证据里）
  for (const s of ran.filter((x) => x.program === 'market' || x.program === 'brief')) {
    const brief = s.lines.filter((l) => !l.startsWith('  ')).slice(0, s.view === 'trend' ? 3 : 2);
    brief.forEach((l, i) => headline.push(i === 0 ? `${s.name}：${l}` : l));
  }
  // 环节诊断、没挂在某条线索上的单品档案：各给一句结论
  for (const x of ran.filter(
    (item) =>
      item.program === 'stage' || (item.program === 'dive' && rows.every((r) => r.joined?.dive?.step !== item.name)),
  )) {
    if (x.lines[0]) headline.push(`${x.name}：${x.lines[0]}`);
  }
  const checked = leads.filter((r) => r.checked);
  if (leads.length) {
    if (checked.length)
      headline.push(
        `${checked.length} 条 ${LEAD_LABEL} 在这一轮里被别的步骤单独查过（算账 / 诊断 / 排名），其余 ${leads.length - checked.length} 条只过了初筛。`,
      );
    else
      headline.push(
        `这 ${leads.length} 条 ${LEAD_LABEL} 都只过了初筛，还没有哪一步单独查过它们：拿货价、头程、关税、专利都没核，不能说值得做。`,
      );
  }
  const comparable = checked.length || trendCategories.length;
  if (crossPlatform)
    headline.splice(
      1,
      0,
      `${crossPlatform.length} 个平台各跑了一遍选品：${crossPlatform.map((c) => `${c.platform} ${LEAD_LABEL} ${c.leads} 条`).join('、')}。各平台的月销、评论数不是一个口径，只并排摆、不横比。`,
    );
  headline.push(
    conflicts.length
      ? `对不上的有 ${conflicts.length} 处，下面单列，先别下单。`
      : comparable
        ? '这一轮查到的地方，没有发现对不上的。'
        : '这一轮没有能互相对照的步骤，谈不上对不对得上。',
  );
  return headline;
}

export function buildSynthesisCaliber(ctx) {
  const {platformLabel, day, platforms, selectRan, ran, steps, callsKnown, leads, trendCategories} = ctx;
  // ── 口径 ──
  const caliber = [];
  caliber.push(
    `站点：${platformLabel}；数据取自 ${day ?? '本轮'} 的接口调用，原始返回都在 demo_raw.jsonl，每个数字都能指回是哪一步出的。`,
  );
  caliber.push(LEAD_NOTE);
  caliber.push('清单的先后是程序排的（先查谁），不是推荐强度：不许说"排前面的更值得做"。');
  if (platforms.length > 1)
    caliber.push('各平台的月销、评论数不是一个口径：字段不同、只归空值不做换算，评论数是否含变体没核实——不横比。');
  for (const s of selectRan.slice(0, 1))
    for (const l of Array.isArray(s.out?.limitations) ? s.out.limitations.slice(0, 2) : []) caliber.push(clip(l, 200));
  for (const s of ran.filter((x) => x.program === 'market'))
    for (const l of s.lines.filter((x) => x.startsWith('口径：')).slice(0, 2)) caliber.push(`${s.name}的${l}`);
  for (const s of steps.filter((x) => x.status !== 'ran'))
    caliber.push(
      `「${s.name}」没跑：${s.reason}${s.status === 'failed' ? '（程序报错，不是判不过）' : '（缺参数，不是失败）'}`,
    );
  if (!callsKnown) caliber.push('有的步骤没记调用次数，合计只是已记的那部分。');
  const notCovered = [
    ...new Set(
      leads.map((r) => r.market).filter((m) => m && !trendCategories.some((c) => normName(c.name) === normName(m))),
    ),
  ];
  if (trendCategories.length && notCovered.length)
    caliber.push(
      `趋势体检只看了 ${trendCategories.map((c) => c.name ?? '—').join('、')}；${LEAD_LABEL}所在的另外 ${notCovered.length} 个类目这轮没做趋势体检：${notCovered.slice(0, 6).join('、')}${notCovered.length > 6 ? '…' : ''}。`,
    );
  return caliber;
}

export function renderSynthesisSteps(s, L) {
  L.push('## 二、数据证据（每条来自哪一步）', '');
  L.push('| 步骤 | 类型 | 结果 | 调用 |', '| --- | --- | --- | ---: |');
  for (const st of s.steps) {
    const kind =
      st.program === 'select' || st.program === 'stage'
        ? `环节 No.${st.num}`
        : `数据面 No.${st.num ?? '—'}${st.view ? `（${VIEW_LABEL[st.view] ?? st.view}）` : ''}`;
    L.push(
      `| ${st.name} | ${kind} | ${st.status === 'ran' ? '跑了' : st.status === 'skipped' ? `跳过：${st.reason}` : `报错：${st.reason}`} | ${st.calls ?? '—'} |`,
    );
  }
  for (const st of s.steps.filter((x) => x.status === 'ran')) {
    L.push('', `**${st.name}**（${st.platform}${st.site ? ` ${st.site}` : ''}）`, '');
    for (const l of st.lines) L.push(`- ${l}`);
  }
}

export function renderSynthesisPicks(s, L) {
  const {leads, crowded} = s.picks;
  if (s.crossPlatform) {
    L.push('', '### 跨平台对照（只并排摆，不横比）', '');
    L.push('| 平台 | 线索 | 其中类目难进 | 没过初筛 | 品来源 | 调用 |', '| --- | ---: | ---: | ---: | --- | ---: |');
    for (const c of s.crossPlatform)
      L.push(
        `| ${c.platform}${c.incomplete ? '（没跑完）' : ''} | ${c.leads} | ${c.crowded} | ${c.pending} | ${c.source ? clip(c.source, 40) : '—'} | ${c.calls} |`,
      );
  }
  if (leads.length || crowded.length) {
    L.push('', `### ${LEAD_LABEL}（只说明没被排除，还没算账）`, '');
    for (const r of [...leads, ...crowded].slice(0, s.picks.shown)) {
      L.push(
        `- **${r.id}** ${r.title}${r.platformLabel ? `｜${r.platformLabel}` : ''}${r.market ? `｜类目：${r.market}` : ''}`,
      );
      L.push(
        `  - 售价 ${r.price ?? '—'}、月销 ${r.salesMonthly ?? '—'}、评论 ${r.reviewCount ?? '—'} 条、评分 ${r.star ?? '—'}${r.lead && r.verdict === '擦线' ? '｜擦线' : ''}${r.crowded ? `｜${CROWDED_LABEL}` : ''}`,
      );
      for (const j of r.joinedLines ?? []) L.push(`  - ${j}`);
      for (const f of r.flags) L.push(`  - ⚠ ${f.text}`);
    }
    if (s.picks.truncated > 0) L.push(`- …还有 ${s.picks.truncated} 条没列，见选品报告的清单`);
    if (s.picks.pendingCount) {
      L.push(
        '',
        `没过初筛的 ${s.picks.pendingCount} 条（待核 / 不做），原因最多的是：${s.picks.pendingWhy.join('；') || '没记录'}`,
      );
    }
  }
}

export function renderSynthesisRisks(s, L) {
  L.push('', '## 三、对不上的地方', '');
  if (!s.conflicts.length) L.push(s.headline.at(-1));
  for (const c of s.conflicts) L.push(`- **${c.id}** ${c.title}：${c.what}（来自：${c.from.join(' / ')}）`);
  L.push('', '## 四、风险清单（带这条提醒的线索有几个）', '');
  if (!s.risks.length) L.push('线索行上没有带提醒。');
  for (const r of s.risks) {
    const leadPart = r.ids.length ? `${r.ids.length} 条${r.ids.length <= 5 ? `（${r.ids.join('、')}）` : ''}` : '';
    const pendingPart = r.pendingIds?.length
      ? `${r.ids.length ? '；另外 ' : ''}${r.pendingIds.length} 条没过初筛的品也带这条`
      : '';
    L.push(`- ${r.label}：${leadPart}${pendingPart}`);
  }
}

export function renderSynthesisActionsCaliber(s, L) {
  L.push('', '## 五、可执行建议（按这个顺序做）', '');
  if (!s.actions.length) L.push('这轮没有待办。');
  s.actions.forEach((a, i) => L.push(`${i + 1}. ${a}`));
  L.push('', '## 六、口径说明', '');
  for (const k of s.caliber) L.push(`- ${k}`);
}
