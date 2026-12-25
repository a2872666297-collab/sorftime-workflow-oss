// card-render.mjs — 方案卡 Markdown 渲染（fmtValue / fmtThreshold / renderCards）：从 card.mjs 按职责拆出

import {STRATEGY_NOTE} from '../../knowledge/playbooks.mjs';

import {rulesBriefOf, coverageOf, missingDataOf} from '../../knowledge/platforms/index.mjs';
import {r2} from './card-eval.mjs';
import {ranksLine} from './card-ranking.mjs';

// ── 渲染 ───────────────────────────────────────────────────────────────────
export const oneLine = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
export function fmtValue(row, currency) {
  if (row.value === null || row.value === undefined) return '缺';
  if (typeof row.value === 'boolean') return row.value ? '有' : '无';
  if (typeof row.value === 'string') return row.value;
  const n = Number(row.value);
  if (!Number.isFinite(n)) return '缺';
  const u = row.unit ?? '';
  if (u === '美元') return `${currency}${r2(n)}`;
  if (u === 'kg') return `${r2(n)}kg`;
  if (u === '%') return `${Math.round(n * 10) / 10}%`;
  if (u === 'pt') return `${Math.round(n * 10) / 10}pt`;
  if (u === '星') return `${r2(n)}`;
  return String(Math.round(n));
}
export function fmtThreshold(row) {
  if (row.op === 'bool') return '要有';
  if (row.threshold === null || row.threshold === undefined) return '—';
  if (row.threshold === 'tier' || row.threshold === 'gapLine') return String(row.threshold);
  return `${row.op === 'max' ? '≤' : row.op === 'min' ? '≥' : ''}${row.threshold}${row.unit ?? ''}`;
}

function pushPlatformKnowledge(L, platform) {
  // 平台知识库（2026-12-01）：每个平台一份，带"没查到"的标注。
  // 卡上只放最影响"能不能这么做"的几条，全量在 knowledge/platforms/<platform>.mjs。
  const cov = coverageOf(platform);
  if (cov) {
    L.push(
      `> 平台知识库：${cov.platform} · ${cov.rules} 条规则 / ${cov.criteria} 条判据 / ${cov.risks} 条风险（核实日期 ${cov.asOf}）。下面几条会直接决定这个平台能不能这么做。`,
      '',
    );
    const brief = rulesBriefOf(platform, {limit: 4});
    if (brief.length) {
      for (const r of brief) L.push(`- **${r.title}**：${r.detail}${r.impact ? `（影响：${r.impact}）` : ''}`);
      L.push('');
    }
    const missing = missingDataOf(platform);
    if (missing.length)
      L.push(
        `- 这个平台**拿不到**的数据：${missing.slice(0, 8).join('、')}——对应位置写"待核"，**缺不等于没问题**。`,
        '',
      );
  }
}

function pushMarketRankTable(L, marketRanks) {
  // 类目层排序（2026-12-01）：跟产品层一样，逐维度给名次，不用综合蓝海分。
  // 业内也是排序不是筛：类目机会分是"需求+份额开放+走势+新品动能减风险"，不是一票否决。
  if (marketRanks.length > 1) {
    L.push('### 先看类目：这些类目之间怎么排的', '');
    L.push('类目层也按**逐维度名次**排，不用加权综合分（那会把权衡藏起来）。退潮的类目只降级沉底，不排除。', '');
    // 低价压制这一列只在真采到时出现——没开 --recon 就整列"缺"，白占一行宽
    const hasLow = marketRanks.some((m) => m.ranks.lowPressure);
    L.push(`| 类目 | 容量 | 集中度 | 走势 | 进入余量 |${hasLow ? ' 低价压制 |' : ''} 标记 |`);
    L.push(`| --- | --- | --- | --- | --- |${hasLow ? ' --- |' : ''} --- |`);
    for (const m of marketRanks.slice(0, 10)) {
      const cell = (k, unit) => {
        const r = m.ranks[k];
        if (!r) return '缺';
        const v = unit === '%' ? `${Math.round(r.value * 10) / 10}%` : `${Math.round(r.value)}`;
        return `第 ${r.rank}/${r.total}（${v}）`;
      };
      L.push(
        `| ${oneLine(m.name)} | ${cell('capacity', '件')} | ${cell('concentration', '%')} | ${cell('trend', '%')} | ${cell('headroom', '%')} |${hasLow ? ` ${cell('lowPressure', '%')} |` : ''} ${m.penalty ? '退潮降级' : ''} |`,
      );
    }
    L.push('');
  }
}

function pushGroupHeader(L, g, maxPer) {
  const layerTag = g.layer && g.layer !== '运营模式' ? `（${g.layer}）` : '';
  L.push(`### ${g.name}${layerTag}（能做 ${g.doable} · 擦线 ${g.borderline ?? 0} / 扫了 ${g.total} 个）`, '');
  L.push(`- 打法：${g.thesis}`);
  L.push(`- 适合：${g.whoFor}`);
  L.push(`- 靠什么赢：${g.winBy} · SKU 规模：${g.skuBand}`, '');

  const doable = g.cards.filter((c) => c.verdict !== '不做');
  const cap = maxPer[g.id] ?? 3;
  if (!doable.length) {
    L.push(
      `本轮**没有一个品够到${g.name}**。这不是"没有机会"，是这批候选按这个打法差得都太远；下面列了每个品卡在哪。`,
      '',
    );
  } else {
    L.push(
      `下面**按得分排序**（不是先筛掉再剩）：过线的是"能做"，只差一点的标"擦线"——擦线的品没有失踪，名次就在这儿。**排序只决定先看哪个，不代表前面的更值得做**（打分本身没验证过）。`,
      '',
    );
  }
  return {doable, cap};
}

function pushCardHeader(L, card, i, currency) {
  const mark = card.verdict === '能做' ? '能做' : '**擦线**';
  // 名次不印综合分：不同类目不可比、综合分会藏掉权衡（2026-12-01 用户纠正）。
  // 印的是"同类目里，按月销/评论/售价各排第几"。
  const rk = ranksLine(card.rankInfo, {currency});
  L.push(
    `#### 第 ${i + 1} 名 · ${card.id} · ${card.market ?? '缺'}${card.productType ? ` · ${card.productType}` : ''} — ${mark}${rk ? `（${rk}）` : ''}`,
    '',
  );
  L.push(`**一句话**：${oneLine(card.thesis)}。`, '');
}

function pushCardFailed(L, card, currency) {
  // 擦线的品必须先把"差在哪"摆出来，读者才知道为什么它排在能做后面
  if (card.verdict === '擦线' && card.failed.length) {
    L.push('**差在哪（没到线，但没差到该扔掉）**', '');
    L.push('| 判据 | 实测值 | 线 | 差多少 | 超没超"一票否决" |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const f of card.failed) {
      const pct = f.ratio === null ? '—' : `${Math.round(f.ratio * 100)}%`;
      L.push(
        `| ${f.label} | ${fmtValue(f, currency)} | ${fmtThreshold(f)} | ${pct} | ${f.critical ? '**是**' : '否（只扣分）'} |`,
      );
    }
    L.push('');
  }
}

function pushCardPlan(L, card) {
  // 四维组合：这才是"怎么干"的骨架，比单写首单金额有用
  const p = card.plan;
  const axis = p.platform?.axis ?? '履约';
  L.push(`**建议组合**：供应链=**${p.supply.name}** · 品牌=**${p.brand.name}** · ${axis}=**${p.platform.name}**`, '');
  L.push(`| 维度 | 建议 | 依据 |`);
  L.push('| --- | --- | --- |');
  for (const [dim, val] of [
    ['供应链', p.supply],
    ['品牌', p.brand],
    [axis, p.platform],
  ]) {
    const ev = (val.evidence ?? []).map((e) => `${e.label} ${e.value}${e.unit ?? ''}`).join('、');
    const risk = val.risk ? `；代价：${val.risk}` : '';
    L.push(`| ${dim} | ${val.name} | ${oneLine(val.why)}${ev ? `（${oneLine(ev)}）` : ''}${oneLine(risk)} |`);
  }
  L.push('');
  // 其他模式的进入条件：让卖家自己对号入座，不替他判断"有没有海外仓/直播团队"
  if (p.platform?.alternatives?.length) {
    L.push(`**换模式要什么条件**（${axis}）`, '');
    for (const a of p.platform.alternatives) L.push(`- ${a.name}：需要 ${oneLine(a.need)}；代价：${oneLine(a.risk)}`);
    L.push('');
  }
}

function pushCardFacts(L, card) {
  // 情报段：这些数以前一直在花钱采，却从没进过结论
  if (card.facts?.length) {
    L.push('**对手在干什么（情报，不是判据——不参与能做/不做）**', '');
    L.push('| 看什么 | 采到什么 | 补充 | 来源 |');
    L.push('| --- | --- | --- | --- |');
    for (const f of card.facts) {
      L.push(`| ${f.label} | ${oneLine(f.value)} | ${oneLine(f.note ?? '—')} | ${f.source} |`);
    }
    L.push('');
  }
}

function pushCardEvidence(L, card, currency, gName) {
  if (card.evidence.length) {
    L.push(`**数据支撑（${gName}的硬线）**`, '');
    L.push('| 判据 | 数值 | 线 | 口径 | 来源 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const e of card.evidence) {
      L.push(
        `| ${e.label}${e.kind === '参考' ? '（参考）' : ''} | ${fmtValue(e, currency)} | ${fmtThreshold(e)}${e.thresholdNote ? `（${e.thresholdNote}）` : ''} | ${e.caliber} | ${oneLine(e.note ? `${e.source}（${e.note}）` : e.source)} |`,
      );
    }
    L.push('');
  } else {
    L.push(`**数据支撑**：这个品所有硬线都没采到数据，卡不能当支撑用（见下面的核对清单）。`, '');
  }
}

function pushCardVerify(L, card) {
  const must = card.requiredVerify;
  if (must.length) {
    L.push(`**你去核这几条（${must.length} 条硬缺口，核不过就撤）**`, '');
    L.push('| 核什么 | 卡在哪 | 怎么核 | 核不过怎么办 |');
    L.push('| --- | --- | --- | --- |');
    for (const v of must) {
      L.push(
        `| ${v.dim ? `${v.dim}·` : ''}${v.label} | ${v.threshold === null ? '布尔（有/无）' : fmtThreshold(v)} | ${oneLine(v.how)} | ${oneLine(v.ifUnverified)} |`,
      );
    }
    L.push('');
  } else {
    L.push('**你去核这几条**：无——这个打法的硬线全部拿到了实测数据。', '');
  }
}

function pushCardAction(L, card, currency) {
  const adLine = card.action.adPolicy ? ` · ${card.action.adPolicy}` : '';
  const storeLine = card.action.storePolicy ? ` · ${card.action.storePolicy}` : '';
  L.push(
    `**怎么干**：首批 ${card.action.firstBatchUnits} 件 · 预算 ${card.action.budgetUsd === null ? '**缺**（算不出首单占用）' : `${currency}${r2(card.action.budgetUsd)}`} · ${card.action.depth} · ${card.action.pace}${adLine}${storeLine}`,
    '',
  );
  L.push('**什么时候撤**', '');
  // exitRules 同时有中文 label 和英文 metric/action；优先印中文 label，英文只做兜底。
  // 2026-12-01 实测：只按 metric 拼会把 "daysWithoutSale >= 14 → watch" 印给读者。
  const EXIT_ACTION_ZH = {
    watch: '观察',
    cut: '清退',
    stop: '停止补货',
    reprice: '调价',
    keep: '保持',
    hold: '观望',
    add: '加注',
    scale: '加注',
  };
  for (const r of card.exit.slice(0, 6)) {
    const cond =
      r.condition ??
      r.rule ??
      r.text ??
      r.label ??
      (r.metric ? `${r.metric} ${r.op ?? ''} ${r.threshold ?? ''}`.trim() : '');
    const act = r.action ?? r.act ?? '';
    if (!cond) continue;
    const actZh = EXIT_ACTION_ZH[String(act)] ?? String(act ?? '');
    L.push(`- ${oneLine(cond)}${actZh ? ` → ${oneLine(actZh)}` : ''}`);
  }
  L.push('');
}

function pushRejectedCards(L, g, currency) {
  const rejected = g.cards.filter((c) => c.verdict === '不做');
  if (rejected.length) {
    L.push(`**这一档判不进的品（${rejected.length} 个，卡在哪）**`, '');
    L.push('| 品 | 类目 | 卡住的线 | 实测值 | 线 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const c of rejected.slice(0, 20)) {
      const first = c.failedVeto[0] ?? c.failed[0] ?? null;
      L.push(
        `| ${c.id} | ${c.market ?? '缺'} | ${first ? first.label : '缺'} | ${first ? fmtValue(first, currency) : '缺'} | ${first ? fmtThreshold(first) : '—'} |`,
      );
    }
    L.push('');
  }
}

/**
 * 渲染方案卡。放在 select.md 的「口径」之后、「本轮结论」之前——
 * 读者先看到"我这个打法能做什么"，再看明细。
 */
export function renderCards(
  groups,
  {currency = '$', platform = null, maxPer = {puhuo: 3, jingpu: 4, jingpin: 3, pinpai: 2}} = {},
) {
  const L = [];
  if (!groups.length) return L;
  L.push('## 方案卡：选品策略 × 三个组合维度', '');
  L.push(
    '四个维度分开看：**选品策略** 决定选什么品（下面按它分卡）；**供应链 / 品牌 / 平台模式** 是每个品自己的组合建议（在每张卡里）。平台模式这一维各平台不同：Temu 是托管与发货、TikTok 是内容与渠道、Shopee 是店铺主体、Walmart 是履约与供应链。同一批数据判几遍，不额外取数。',
    '',
  );
  pushPlatformKnowledge(L, platform);
  L.push(`> ${STRATEGY_NOTE}`, '');
  // 口径提醒（2026-12-01 实跑）：预设的硬线（这条工作流的入门线）和打法的线不是一套，
  // 所以"预设可做 5 个、四个打法 0 个能做"这种组合是正常的；不说清楚就看着像自相矛盾。
  L.push(
    '> 两套线别混着读：**预设**给的是这条工作流的入门线（决定"哪些品进候选池"）；**打法卡**在上面再加自己的线（铺货要月销额、精品要售价与评分，等等）。所以候选池里的品，在某个打法下一件都不够是正常结果。',
    '',
  );
  const marketRanks = groups[0]?.marketRanks ?? [];
  pushMarketRankTable(L, marketRanks);
  // 三档口径（2026-12-01 最后定）：以前这里写"结论只有两种：能做/不做"，跟自己下面的"擦线"标题打架。
  // 实际规则：关键硬线（货源报价/首单资金/专利）被否决、或某条线差一半以上 → 不做；只差 50% 以内 → 擦线；
  // 其余过线 → 能做。证据不足不是第四种结论，缺口进「你去核这几条」。
  L.push(
    '结论分三档：**能做 / 擦线 / 不做**。只有关键硬线被否决（货源报价、首单资金、专利）或某条线差一半以上才判"不做"；只差一点的标"擦线"，留在名次里。证据不足不算第四种结论——照样保留，缺口全部进「你去核这几条」。',
    '',
  );

  for (const g of groups) {
    const {doable, cap} = pushGroupHeader(L, g, maxPer);
    for (const [i, card] of doable.slice(0, cap).entries()) {
      pushCardHeader(L, card, i, currency);
      pushCardFailed(L, card, currency);
      pushCardPlan(L, card);
      pushCardFacts(L, card);
      pushCardEvidence(L, card, currency, g.name);
      pushCardVerify(L, card);
      pushCardAction(L, card, currency);
    }
    pushRejectedCards(L, g, currency);
  }
  return L;
}
