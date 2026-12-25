// report-intro.mjs — 报告头部：回答契约、画像与"积分少就先看这一个"
import {isMissing, round} from './rules.mjs';
import {patentHitNote} from './one-page.mjs';

/**
 * 回答契约 → 报告头部四行（2026-12-02）。
 * 为什么放最上面：上一轮的教训是"要 10 个只给 1 个"被埋在正文里，读者看不出没满足。
 */
export function renderAnswer(a) {
  if (!a) return [];
  const L = [];
  const asked = a.asked ?? {};
  const d = a.delivered ?? {};
  const v = d.verdicts ?? {};
  const bits = [];
  if (asked.count) bits.push(`要 ${asked.count} 个`);
  if (asked.budgetUsd) bits.push(`首批 ≤$${asked.budgetUsd}`);
  if (asked.preset) bits.push(`预设 ${asked.preset}`);
  L.push('## 回答契约（先看这几行）', '');
  L.push(`- **问的是什么**：${bits.join('，') || '没给数量与预算，只按预设扫'}`);
  L.push(
    `- **给了什么**：可测 ${d.count ?? 0} 个（可做 ${v.可做 ?? 0}｜擦线 ${v.擦线 ?? 0}｜待核 ${v.待核 ?? 0}｜不做 ${v.不做 ?? 0}）`,
  );
  L.push(
    `- **哪些没跑**：${(a.notRun ?? []).length ? a.notRun.map((x) => `${x.stage}（${x.why}）`).join('；') : '该跑的都跑了'}`,
  );
  if (a.satisfied === null || a.satisfied === undefined) L.push('- **满足了吗**：没给数量，无法核对');
  else if (a.satisfied) L.push('- **满足了吗**：满足');
  else
    L.push(
      `- **满足了吗**：**没满足**——差 ${a.shortfall?.gap ?? 0} 个（要 ${a.shortfall?.need ?? '?'}，给了 ${a.shortfall?.got ?? 0}）`,
    );

  // 不够在哪：品 / 钱 / 数据 / 时间，四类分开写——它们的解法完全不同
  const sf = a.shortfalls ?? {};
  const gaps = [];
  if (sf.products) gaps.push(`品不够：要 ${sf.products.need} 个，过筛 ${sf.products.got} 个，差 ${sf.products.gap} 个`);
  if (sf.money) gaps.push(`钱不够：${sf.money.note}`);
  if (sf.data?.length) gaps.push(`数据不够：${sf.data.map((x) => `${x.stage}（${x.why}）`).join('；')}`);
  if (sf.time) gaps.push(`时间不够：${sf.time.note}`);
  if (gaps.length) {
    L.push('- **不够在哪**：');
    for (const g of gaps) L.push(`  - ${g}`);
  } else {
    L.push('- **不够在哪**：都不缺');
  }
  return L;
}

/** 画像与选品思路（2026-12-02）：报告第一屏写清"按谁的情况选、所以用了什么规则、画像不对怎么改" */
export function renderProfile(p) {
  if (!p) return [];
  const modeText =
    {
      block: '带电、儿童、食品、服装、大件、日抛这类**整个不进**，只找无认证的轻小件',
      pending: '需要资质的品**只列出来、不算可做**（你点了这个方向，或你是中卖家以上但没工厂）',
      note: '需要认证的类目**可以进推荐**，要办的认证随品列出',
    }[p.categoryMode] ?? '';
  const L = ['## 按谁的画像选（先看这段）', ''];
  L.push(`- **这一层**：${p.tier}${p.directed ? '｜你自己点了品类方向' : '｜没点方向，跨行业找'}`);
  const supply =
    [p.factory ? '有工厂' : null, p.ownBrand ? '自有品牌' : null, p.brandAuthorized ? '有品牌授权' : null]
      .filter(Boolean)
      .join('、') || '无工厂、无品牌';
  L.push(`- **供应链**：${supply}｜首批资金上限 $${p.capitalCapUsd}`);
  for (const r of p.reasons ?? []) L.push(`- ${r}`);
  // "整个不进"上面理由行已经说了；只有"只列不推荐 / 可进推荐"这两种才需要再说一遍这次怎么处理
  if (modeText && p.categoryMode !== 'block') L.push(`- 所以这次：${modeText}`);
  L.push(
    `- 画像不对就说一句重跑：预算不同 → 「首批 $X」；有工厂 → 加 \`--factory\`；有自有品牌 → 加 \`--own-brand\`。规则会跟着变。`,
    '',
  );
  return L;
}

/**
 * "积分少就先看这一个"（2026-12-02）：用户原话——积分少的人只想选一个，并列的清单让人选择困难。
 * 程序按"谁现在就能下结论"定一个（rules.mjs 的 pickFirst），写明为什么是它，其余当备胎各配一句话。
 * 措辞纪律：这是"先看哪个"，不是"哪个更好"（卖得好不好没验证过）。
 */
export function renderPick(pick, report = {}, symbol = '$') {
  const f = pick.first ?? {};
  const fact = (v, fmt) => (isMissing(v) ? null : fmt(v));
  const facts = [
    fact(f.price, (v) => `${symbol}${round(v, 2)}`),
    fact(f.salesMonthly, (v) => `月销 ${round(v, 0)}`),
    fact(f.reviewCount, (v) => `评论 ${v}`),
    fact(f.star, (v) => `${v} 星`),
    fact(f.weightKg, (v) => `${v}kg`),
  ]
    .filter(Boolean)
    .join(' · ');
  const platform = String(report.meta?.settings?.platform ?? report.meta?.platform ?? 'amazon');
  const budget = report.answer?.asked?.budgetUsd ?? null;
  const budgetN = budget === null || budget === undefined || budget === '' ? null : Number(budget);
  const cmd =
    `node selection-engine/programs/run.mjs dive --id=${f.id}` +
    (platform !== 'amazon' ? ` --platform=${platform}` : '') +
    (f.nodeId ? ` --node=${f.nodeId}` : '') +
    (f.mainKeyword ? ` --keyword="${f.mainKeyword}"` : '') +
    (Number.isFinite(budgetN) ? ` --budget=${budgetN}` : '');
  const L = ['## 积分少就先看这一个', ''];
  L.push(`**${f.id ?? ''} · ${f.title ?? ''}**（${f.verdict}）｜${facts}${f.market ? `｜类目：${f.market}` : ''}`, '');
  L.push(`为什么是它：${pick.firstWhy}。`, '');
  if (pick.partialNote) {
    L.push(`> ⚠️ ${pick.partialNote}。`, '');
  }
  // 头名自己的专利词面命中（几件、轻重）要在这里说，不能只在后面的专利段里（2026-12-04 真跑）
  const patentNote = patentHitNote(f.patentScreen);
  if (patentNote) L.push(`> ⚠️ ${patentNote}。`, '');
  if (f.targetCost?.line && f.fallbackTargetCost?.line) {
    L.push(`1688 天花板（按现价 ${symbol}${round(f.price, 2)} 算）：${f.targetCost.line}。`);
  }
  if (f.fallbackTargetCost?.line) {
    const pp = f.pricePremium;
    const hardNote =
      pp && !isMissing(pp.whiteLabelHardLeft)
        ? pp.whiteLabelHardLeft <= 0
          ? `；扣完佣金/履约/主词广告已倒贴 ${symbol}${round(-pp.whiteLabelHardLeft, 2)}（卖不到高价直接亏穿）`
          : `；扣完佣金/履约/主词广告剩 ${symbol}${round(pp.whiteLabelHardLeft, 2)}`
        : '';
    L.push(
      `白牌退路（按${pp?.refLabel ?? '类目均价'} ${symbol}${round(f.fallbackTargetCost.priceUsd, 2)} 算）：${f.fallbackTargetCost.line}${hardNote}。`,
      '',
    );
  }
  if (Array.isArray(f.preDiveChecks) && f.preDiveChecks.length) {
    L.push('⚠️ **花积分深挖前先 0 成本核一遍**：', '');
    for (const c of f.preDiveChecks) L.push(`- ${c}`);
    L.push('');
  }
  if (pick.tied) L.push(`另有 ${pick.tied} 个和它证据一样齐，排在备胎里——先后只是按类目打散，不分强弱。`, '');
  else if (pick.rest.length) L.push(`其余 ${pick.rest.length} 个各差 1 项以上，补数据还要再花调用。`, '');
  L.push('它现在只表示"新手进得去"，挣不挣钱要算账才知道。核完上面没坑，再只对它深挖：', '', '```', cmd, '```', '');
  if (pick.rest.length) {
    L.push('备胎（同一条规矩排，前面的先看）：', '');
    pick.rest.forEach((x, i) => L.push(`${i + 1}. **${x.id}** ${x.title ?? ''} — ${x.why}`));
    L.push('');
  }
  L.push(`> ${pick.rule}。`, '');
  return L;
}
