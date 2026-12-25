// run-backtest-render.mjs — renderMarkdown 的分节渲染 helper（从 run-backtest.mjs 拆出，输出逐字不变）

export function renderBacktestOverview(lines, r, {money, CURRENT_GATES, MIN_SAMPLE}) {
  const survivalMonth = r.survival?.month ?? r.survival?.requestedMonth ?? null;
  lines.push(
    `# 历史回测：${r.params.month} 起 ${r.params.months} 个月（Amazon ${r.params.site}${r.params.nodeId ? `，node ${r.params.nodeId}` : ''}）`,
  );
  lines.push('');
  lines.push(
    `跑批日期：${r.date}。数据源：\`product_search_from_history\`（${r.pool.month} 快照${survivalMonth ? ` + ${survivalMonth} 快照` : ''}）+ \`product_trend\`（SalesVolume，ASIN 级）。`,
  );
  lines.push('');
  lines.push(
    `调用：${r.calls.calls}/${r.calls.maxCalls} 次（失败 ${r.calls.failed} 次，剩 ${r.calls.remaining} 次额度）。`,
  );
  lines.push('');
  lines.push('## 口径（先读再读数）');
  lines.push('');
  lines.push(
    `- 样本 = 该 node 当月快照前 ${r.pool.pagesFetched} 页取回 ${r.pool.rows} 条，按月销取 top ${r.params.top}（实际 ${r.top.available} 条）${r.sample.extraGated ? `，再补入池内过现行门槛但不在 top 的 ${r.sample.extraGated} 条` : ''}，共取样 ${r.sample.total} 条。**不是随机抽样**：取样规则决定结论只对"这批品"成立，不是"类目整体涨跌"。`,
  );
  if (r.params.reviewPool) {
    const parts = [];
    if (r.params.reviewMin !== null && r.params.reviewMin !== undefined) parts.push(`评论 ≥${r.params.reviewMin}`);
    if (r.params.reviewMax !== null && r.params.reviewMax !== undefined) parts.push(`评论 ≤${r.params.reviewMax}`);
    lines.push(
      `- **取样池按评论段筛过**（${parts.join('、')}）：默认池是月销头部，评论区动辄几千，现行门槛里的"评论 ≤${CURRENT_GATES.reviewMax}"在那里天然 0 样本（2026-08 / node 3744031 实测：80 条池只有 1 条过线）。改成低评论长尾取样后，门槛才有它该验的人群；代价是**结论只对"低评论段"成立**，不能外推到类目整体。`,
    );
  }
  lines.push(
    `- 接口页面顺序实测${r.pool.sortedDesc ? '是' : '**不是**'}按月销降序${r.pool.sortedDesc ? '' : '，所以"top N"只代表前几页里的最高月销，不是类目真 top N'}。`,
  );
  lines.push(
    `- 现行门槛 = 选品程序 NARROW.product：月销 ≥${CURRENT_GATES.salesMin}、评论 ≤${CURRENT_GATES.reviewMax}、评分 ≥${CURRENT_GATES.starMin}、售价 ${money(CURRENT_GATES.priceMin)}–${money(CURRENT_GATES.priceMax)}、月销售额 ≥${money(CURRENT_GATES.revenueMin)}。与选品线同一份常量，不是回测另设的。`,
  );
  lines.push(
    '- 只套了六条可回溯的门槛（月销 / 评论 / 评分 / 售价带 / 月销售额）。选品程序里的上架月数、广告占比、履约费没进来：历史快照没有这些字段，硬套会把"算不了"当成"不合格"。',
  );
  lines.push(
    `- 涨/跌按阈值：窗口首末变化 ≥ +${r.params.upPct}% 算涨、≤ −${r.params.upPct}% 算跌，之间算"没动"（${r.params.upPct}% 是自定线，可用 --up 改）。样本 <${MIN_SAMPLE} 的组合一律标"样本不足"。`,
  );
  lines.push(
    `- 历史快照的 \`price\` 实测为 0（没采到）：售价按 快照价 → 月销售额÷月销（反推成交价）→ 划线价 顺序补。本次反推 ${r.pool.priceSources.derived} 条、划线价 ${r.pool.priceSources.list_price} 条、缺失 ${r.pool.priceSources.missing} 条；反推价是估算，不是成交凭证。`,
  );
  lines.push(
    '- 走势 `-1` = 没数据：解析层跳过并计数；窗口缺任何一个月直接判"判不了"，不补数、不猜。窗口起点值用走势序列自己的当月值，不拿快照月销替代。',
  );
  lines.push(
    `- 存活率只比较"下月快照前 ${r.survival?.pages ?? r.pool.pagesFetched} 页里是否还出现"，不等于"还在类目里"，也不等于"还在这个名次"。`,
  );
  lines.push('');
}

export function renderHitSection(lines, r, {hitLine}) {
  lines.push('## 结论一：现行门槛选出来的品，后来涨跌如何');
  lines.push('');
  lines.push(
    `- 该月池子 ${r.pool.rows} 条里过现行门槛 ${r.pool.gatePassCount} 条；其中取样（有走势）${r.hit.current.n} 条。`,
  );
  lines.push(`- ${hitLine('现行门槛（取样内有走势）', r.hit.current)}`);
  if (r.hit.rejected) lines.push(`- ${hitLine('未通过门槛（对照）', r.hit.rejected)}`);
  if (r.hit.salesTop) lines.push(`- ${hitLine('直接按月销挑（简单基准，同 N）', r.hit.salesTop)}`);
  lines.push(`- ${hitLine('取样全体（含通过组，不能当对照组）', r.hit.all)}`);
  if (r.hit.current.n === 0 && r.pool.gatePassCount > 0) {
    lines.push(
      `- ⚠️ 过门槛的品不在取样里：池内 ${r.pool.gatePassCount} 条过门槛，但 top ${r.params.top} 按月销取的是评论多的头部品。两条路：\`--include-gated\` 补样，或 \`--review-max=500\` 直接把池换成低评论段（后者才是这套门槛该验的人群）。`,
    );
  }
  lines.push('');
}

export function renderBeatSection(lines, r, {pct, rate}) {
  if (r.beat) {
    lines.push('**第二个效标：跑赢同池中位数**（基准率天然 50%，不受"涨 20% 只有 15% 能做到"这个坑影响）');
    lines.push('');
    const beatLine = (label, b) =>
      b?.beatRate === null || b?.beatRate === undefined
        ? `${label}：算不了（${b?.note ?? '没有基准'}）`
        : `${label}：跑赢 ${b.beat}/${b.n} = ${rate(b.beatRate)}（基准=同池中位 ${pct(b.baselinePct)}）${b.insufficient ? '，样本不足' : ''}`;
    lines.push(`- ${beatLine('现行门槛', r.beat.current)}`);
    if (r.beat.rejected) lines.push(`- ${beatLine('未通过门槛（对照）', r.beat.rejected)}`);
    if (r.beat.salesTop) lines.push(`- ${beatLine('直接按月销挑（简单基准，同 N）', r.beat.salesTop)}`);
    lines.push(`- ${beatLine('取样全体（含通过组，不能当对照组）', r.beat.all)}`);
    lines.push(
      '- 读法：通过组要跟"未通过门槛"直接比，不是跟含通过组的全体比；只有通过组明显高于未通过组才算有区分力。',
    );
    lines.push('- 如果上涨率/平均涨跌 与 跑赢中位 的方向相反，说明没有一致结论，不能挑一个指标下结论。');
    lines.push('');
  }
}

export function renderHitTable(lines, r, {pct, rate}) {
  lines.push('| 口径 | 样本 | 涨 | 没动 | 跌 | 上涨率 | 下跌率 | 平均涨跌 | 中位涨跌 | 样本标记 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [label, hit] of [
    ['现行门槛', r.hit.current],
    ['未通过门槛', r.hit.rejected],
    ['直接按月销挑（同 N）', r.hit.salesTop],
    ['取样全体（含通过组）', r.hit.all],
  ]) {
    if (!hit) continue;
    lines.push(
      `| ${label} | ${hit.n} | ${hit.up} | ${hit.flat} | ${hit.down} | ${rate(hit.upRate)} | ${rate(hit.downRate)} | ${pct(hit.avgChangePct)} | ${pct(hit.medianChangePct)} | ${hit.insufficient ? `样本不足（n=${hit.n}）` : '可读'} |`,
    );
  }
  lines.push('');
}

export function renderGateDiagnosis(lines, r) {
  // 逐条门槛诊断（2026-12-15）：看每道门槛"挡掉的品后来涨得更好还是更差"。
  // 只是这一个类目里的方向，不是因果；小样本不看 p 值，只标 n。
  {
    const rows = (r.detail ?? []).filter((d) => d.outcome?.ok);
    const reasons = [...new Set(rows.flatMap((d) => d.gateFail ?? []))];
    if (reasons.length) {
      const stat = (arr) => {
        const n = arr.length;
        if (!n) return null;
        const changes = arr.map((d) => d.outcome.changePct).sort((a, b) => a - b);
        const avg = changes.reduce((s, x) => s + x, 0) / n;
        const median = n % 2 ? changes[n >> 1] : (changes[n / 2 - 1] + changes[n / 2]) / 2;
        return {
          n,
          upRate: Math.round((changes.filter((x) => x >= r.params.upPct).length / n) * 1000) / 10,
          avg: Math.round(avg * 10) / 10,
          median: Math.round(median * 10) / 10,
        };
      };
      lines.push('**逐条门槛诊断**（"被这条挡住"的品后来涨跌如何；n 小的只当方向，不看因果）');
      lines.push('');
      lines.push('| 门槛 | 被挡样本 | 被挡上涨率 | 被挡平均涨跌 | 被挡中位 | 没被挡上涨率 |');
      lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
      for (const reason of reasons) {
        const fail = rows.filter((d) => (d.gateFail ?? []).includes(reason));
        const pass = rows.filter((d) => !(d.gateFail ?? []).includes(reason));
        const f = stat(fail);
        const p = stat(pass);
        lines.push(`| ${reason} | ${f.n} | ${f.upRate}% | ${f.avg} | ${f.median} | ${p.upRate}% |`);
      }
      lines.push('');
      lines.push(
        '- 读法：被挡组比没被挡组明显更差 → 这条在筛掉差品；被挡组更好 → 这条可能在误杀（还要看毛利/合规等非销量目标）。',
      );
      lines.push('');
    }
  }
}

export function renderFailNotes(lines, r) {
  if (r.notes.fail.length) {
    lines.push('没采到 / 判不了的品（不补数）：');
    lines.push('');
    for (const n of r.notes.fail.slice(0, 40)) lines.push(`- ${n}`);
    if (r.notes.fail.length > 40) lines.push(`- ……其余 ${r.notes.fail.length - 40} 条见 JSON 的 notes.fail`);
    lines.push('');
  }
}

export function renderSweepSection(lines, r, {money, pct, rate, GRID, sweepRow}) {
  lines.push('## 结论二：阈值扫描（样本足的排前面，再按上涨率降序）');
  lines.push('');
  lines.push(
    `网格：月销下限 ${GRID.salesMin.join(' / ')} × 评论上限 ${GRID.reviewMax.join(' / ')} × 售价下限 ${GRID.priceMin.map((v) => money(v)).join(' / ')}，共 ${r.sweeps.length} 组；其余门槛固定为现行线。`,
  );
  lines.push('');
  lines.push(
    '| 月销下限 | 评论上限 | 售价下限 | 过门槛 | 有走势 | 涨 | 没动 | 跌 | 上涨率 | 平均涨跌 | 中位涨跌 | 样本标记 |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of r.sweeps) lines.push(sweepRow(row));
  lines.push('');
  const usable = r.sweeps.filter((x) => !x.insufficient && x.withOutcome > 0);
  if (usable.length) {
    lines.push(
      `可读组合里上涨率最高：月销 ≥${usable[0].gates.salesMin}、评论 ≤${usable[0].gates.reviewMax}、售价 ≥${money(usable[0].gates.priceMin)}（n=${usable[0].withOutcome}，上涨率 ${rate(usable[0].upRate)}，平均 ${pct(usable[0].avgChangePct)}）。`,
    );
  } else {
    lines.push(
      '没有一组达到样本量下限：这张表只能看方向，**不能当"哪条阈值更好"的证据**。要么加大 --top/--max 重跑，要么换更大的类目。',
    );
  }
  lines.push('');
}

export function renderSurvivalSection(lines, r, {survivalLine, MARKER}) {
  lines.push(`## 结论三：低评论高月销位置，${r.params.months} 个月后的存活率（先验基准率）`);
  lines.push('');
  lines.push(`- ${survivalLine(`top ${r.params.top} 里保留下来的`, r.survival.top)}`);
  lines.push(
    `- ${survivalLine(`低评论高月销（评论 ≤${MARKER.reviewMax}、月销 ≥${MARKER.salesMin}）`, r.survival.marker)}`,
  );
  if (r.survival.note) lines.push(`- 说明：${r.survival.note}`);
  lines.push('');
  lines.push('低评论高月销位置不是"选中就会涨"的证据，它只回答"这个位置本身能坐多久"。');
  lines.push('');
}

export function renderDetailSection(lines, r, {pct, money, cell, esc}) {
  lines.push('## 明细（取样逐条）');
  lines.push('');
  lines.push('| ASIN | 月销 | 售价 | 售价来源 | 评论 | 评分 | 过现行门槛 | 没过原因 | 窗口首→末 | 变化 | 最大回撤 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of r.detail) {
    const o = row.outcome;
    const windowText = o?.ok ? `${o.first} → ${o.last}` : '判不了';
    const changeText = o?.ok ? pct(o.changePct) : '—';
    const ddText = o?.ok ? pct(o.maxDrawdownPct) : '—';
    lines.push(
      `| ${row.asin} | ${cell(row.salesMonthly)} | ${row.price === null ? '缺' : money(row.price)} | ${row.priceSource} | ${cell(row.reviewCount)} | ${cell(row.star)} | ${row.gatePass ? '是' : '否'} | ${row.gateFail.length ? esc(row.gateFail.join('；')) : '—'} | ${windowText} | ${changeText} | ${ddText} |`,
    );
  }
  lines.push('');
}

export function renderReproSection(lines, r) {
  lines.push('## 复现');
  lines.push('');
  lines.push('```bash');
  lines.push(r.command);
  lines.push('```');
  lines.push('');
  lines.push(
    '> 回测只使用仓库允许的 MCP 工具，全程走 `guardedCall`（额度上限 + 调用台账 + 留痕）；报告里的"没采到 / 判不了"原样保留，不做插值。',
  );
}
