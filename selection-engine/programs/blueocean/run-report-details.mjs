// run-report-details.mjs — 蓝海运行报告的后半段：外观/广告账/算账/看货信号/被拦类目/页脚
import {adBillSectionLines, blockedMarketsLines, summarizeSenseBlocks} from './markdown-sections.mjs';
//（2026-12-18 从 blueocean.mjs 拆出；逐字搬移，渲染口径与拆分前一致）
import {
  accountLines,
  buyerVoiceLines,
  certificationLines,
  ipChecklistBlock,
  patentImageLines,
  sameGoodsImageLines,
  senseReportLine,
  signalTableLines,
} from './report.mjs';

/** @param {object} ctx @returns {string[]} */
export function reportDetailLines(ctx) {
  const {
    SITE,
    SITE_LABEL,
    NO_SELLER_SENSE,
    MIN_MARGIN_PCT,
    blocked,
    picks,
    account,
    patentImage,
    adAudit,
    buyerVoice,
    sameGoodsImage,
    scoreboard,
    budgetStop,
    senseBlocks,
    sellerSenseWarnings,
    s,
    actualCredits,
  } = ctx;
  const L = [];
  // 外观专利（2026-12-11 默认前 2 个）：查过什么、拦下谁，单列
  L.push(
    '',
    ...patentImageLines({
      picks,
      dropped: patentImage.dropped,
      checked: patentImage.checked,
      limit: patentImage.limit,
      stopped: patentImage.stopped,
      site: SITE,
    }),
    '',
  );
  // 广告账（2026-12-11 进管线）：查过什么、查不出的写清楚，账过不去的单列
  L.push('', ...adBillSectionLines(picks, adAudit, SITE, SITE_LABEL, adAudit.dropped), '');
  // 算账与货源（2026-12-11 闭环）：拿货价 / 关税 / 头程 / 毛利 / 1688 报价
  L.push(
    '',
    ...accountLines({
      picks,
      dropped: account.dropped,
      accounted: account.accounted,
      limit: account.limit,
      stopped: account.stopped,
      minMarginPct: MIN_MARGIN_PCT,
    }),
    '',
  );
  // 看货信号 / 认证 / 买家原声 / 图搜同款 / 商标清单（2026-12-11 补）
  if (picks.length) {
    L.push(...signalTableLines(picks), '');
    L.push(...certificationLines(picks, {site: SITE, siteLabel: SITE_LABEL}), '');
    const bv = buyerVoiceLines(picks);
    if (bv.length) L.push(...bv, '');
    if (buyerVoice.stopped) L.push(`> 买家原声没查完：${buyerVoice.stopped}`, '');
    const img = sameGoodsImageLines(picks);
    if (img.length) L.push(...img, '');
    if (sameGoodsImage.stopped) L.push(`> 图搜同款没查完：${sameGoodsImage.stopped}`, '');
    L.push(...ipChecklistBlock(SITE), '');
  }
  L.push(...blockedMarketsLines(blocked));
  L.push('', `调用 ${s.calls} 次，积分约 ${actualCredits()}（记账口径；内部估算 ${s.creditUsed}）。`, '');
  if (scoreboard?.registered) {
    L.push(
      `> 已登记观察名单 ${scoreboard.registered} 个（名单共 ${scoreboard.total} 个）；2–3 周后跑 \`${scoreboard.recheckCommand}\` 看涨跌。**验证要等时间**，不是说这些品已经涨。`,
      '',
    );
  } else if (scoreboard?.error) {
    L.push(`> 观察名单没登记成：${scoreboard.error}`, '');
  }
  if (budgetStop) {
    L.push(`> ⚠️ 这一轮**没跑完**：${budgetStop}。停在这里之后没查到的品没有进候选——别把"没查"当成"过了关"。`, '');
  }
  if (senseBlocks.length) {
    // 战报写明谁看的、花多少 token（2026-12-10）：本地模型明明跑了，报告不写来源就会被人当成"没启用"
    const sense = summarizeSenseBlocks(senseBlocks);
    L.push(senseReportLine(sense), '');
    // 拦掉的都列出来（最多 12 条）：模型判的不是硬规则，人可以看着理由捞回来
    if (sellerSenseWarnings.length) {
      L.push('**模型常识闸提示（只作风险提示，不删候选；请人工复核）**：', '');
      L.push('| ASIN | 类目 | 标题 | 模型结论 | 模型给的理由 |', '| --- | --- | --- | --- | --- |');
      for (const x of sellerSenseWarnings.slice(0, 12))
        L.push(
          `| ${x.asin} | ${x.category} | ${x.title} | ${x.verdict === 'veto' ? '建议不做' : '建议核'} | ${x.reason || x.code || '—'} |`,
        );
      if (sellerSenseWarnings.length > 12) L.push(`| … | 其余 ${sellerSenseWarnings.length - 12} 条略 | | | |`);
      L.push('');
    }
  } else if (!NO_SELLER_SENSE) {
    L.push('常识闸：这一轮本地模型不在、也没配云端 AI，**这一层没跑**——只靠关键词地板兜底。', '');
  }
  return L;
}
