// programs/blueocean/supply-leads-report.mjs — 报告末尾「1688 人工核价线索」小节（Markdown + HTML 共用数据源）
// 口径（2026-12-23 用户确认，ai-audit 第一步）：
//   只展示本轮未进正式候选、且机器在 1688 见过链接但没用的线索；标清“未验证赚钱、仅供人工核价”。
//   不新增淘汰/放行，不改 QUOTE_MISSING、月销 ≥100、上架 ≤24 个月等任何硬门。

export const SUPPLY_LEADS_TITLE = '1688 人工核价线索（未验证赚钱，仅供人工核价）';

import {cleanOfferUrl} from '../../economics/supply-join/manual-leads.mjs';

// 普通文本单元格：防竖线破表、防换行、防 <tag> 被 Markdown 当内联 HTML 吞字/注入
const escPipe = (v, max = 120) =>
  String(v ?? '')
    .replace(/\|/g, '／')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/\s*\n\s*/g, ' ')
    .slice(0, max) || '—';

function isPassedItem(c) {
  return c?.decisionStatus === 'passed' || (c?.queueStatus === 'passed' && c?.economicsStatus === 'passed');
}

function statusTextOf(c, inDropped) {
  if (isPassedItem(c)) return '已过本轮流程（罕见带参考线索）';
  if (
    inDropped ||
    c?.economicsStatus === 'rejected' ||
    c?.decisionStatus === 'rejected' ||
    c?.queueStatus === 'rejected'
  ) {
    const fc = c?.account?.failureCodes ?? [];
    if (fc.includes('QUOTE_MISSING')) return '已淘汰（没拿到 1688 报价）';
    if (fc.includes('QUOTE_PLACEHOLDER')) return '已淘汰（1688 报价为全零占位）';
    if (fc.includes('QUOTE_GRADE_C') || fc.includes('QUOTE_GRADE_D') || fc.includes('QUOTE_IMPLAUSIBLE'))
      return '已淘汰（报价被判不可信）';
    return '已淘汰（未进正式候选）';
  }
  return '未进正式候选';
}

/**
 * 从最终落盘结构（或运行期 ctx 拼出的同形对象）汇总线索。
 * 兼容 {candidates, picks, account:{dropped}}，也兼容单条带 account 的候选。
 */
export function collectSupplyLeadView({candidates = [], picks = [], account = {}} = {}) {
  const droppedList = Array.isArray(account?.dropped) ? account.dropped : [];
  const byAsin = new Map();
  const merge = (item, inDropped) => {
    if (!item) return;
    const asin = String(item.asin ?? '').trim();
    if (!asin) return;
    const acc = item.account ?? (inDropped ? item.account : null);
    const prev = byAsin.get(asin);
    const cur = {
      asin,
      account: acc ?? prev?.account ?? null,
      inDropped: inDropped || prev?.inDropped || false,
      item: {...(prev?.item ?? {}), ...item, ...(item.account ? {account: item.account} : {})},
    };
    // 深一点的 account 优先（带 supplyLeads / bGradeSkipReason 的那次）
    const prevScore = (prev?.account?.supplyLeads?.length ? 2 : 0) + (prev?.account?.bGradeSkipReason ? 1 : 0);
    const curScore = (cur.account?.supplyLeads?.length ? 2 : 0) + (cur.account?.bGradeSkipReason ? 1 : 0);
    if (curScore >= prevScore) {
      byAsin.set(asin, cur);
    }
  };
  for (const c of Array.isArray(candidates) ? candidates : []) merge(c, false);
  for (const d of droppedList) merge({asin: d?.asin, title: d?.title, account: d?.account}, true);
  for (const p of Array.isArray(picks) ? picks : []) merge(p, false);

  const rows = [];
  const noLinkReasons = [];
  for (const entry of byAsin.values()) {
    if (isPassedItem(entry.item)) continue; // 正式候选已有自己的报价展示，不进这张人工核价表
    const acc = entry.account;
    if (!acc) continue;
    const leads = Array.isArray(acc.supplyLeads) ? acc.supplyLeads.filter((s) => s && (s.url || s.productId)) : [];
    const status = statusTextOf(entry.item, entry.inDropped);
    if (leads.length) {
      for (const s of leads.slice(0, 5)) {
        rows.push({
          asin: entry.asin,
          status,
          url: cleanOfferUrl(s.url, s.productId),
          title: String(s.title ?? '').slice(0, 120),
          listedPriceCny: s.listedPriceCny ?? null,
          moq: s.moq ?? null,
          reason: String(s.reason ?? '').slice(0, 200),
        });
      }
    } else if (acc.bGradeSkipReason && typeof acc.bGradeSkipReason === 'string') {
      noLinkReasons.push({asin: entry.asin, status, reason: acc.bGradeSkipReason});
    }
  }
  return {rows, noLinkReasons};
}

const fmtMoney = (v) => (v === null || v === undefined || v === '' ? '缺' : String(v));

export function supplyLeadsMarkdownLines(input = {}) {
  const {rows, noLinkReasons} = collectSupplyLeadView(input);
  const L = [
    `## ${SUPPLY_LEADS_TITLE}`,
    '',
    '> **这张表是干什么的**：下面列的是**本轮没进正式候选**的亚马逊品。它们在 1688 找货/核规格时，机器其实见过一些链接，但因为规格件数对不上、材质不符、没轮到查详情或参考价口径等原因没采用，最后按规则淘汰/未放行。把这些链接放出来，是让你能自己点进去看一眼（比如机器嫌“单瓶≠4 件套”删了，你可以自己问厂家能不能凑成一套）。',
    '> **边界**：这些线索**都没验证过赚钱、不是已核实的采购成本，也不会自动变成候选**；「月销 ≥100」「上架 ≤24 个月」「1688 完全没报价硬拒」等硬规则都没有改。看中了请点链接向卖家问清整套规格、起订量和运费；人工核到真实整套拿货价后，可单独拿该 ASIN 用 `dive --cogs-usd=<美元拿货价>` 再算账。',
    '',
  ];
  if (!rows.length && !noLinkReasons.length) {
    L.push('这一轮没有可列出的 1688 人工核价线索（进过算账的品要么已拿到可用报价，要么 1688 侧没留下链接线索）。');
    return L;
  }
  if (rows.length) {
    L.push(
      '| 亚马逊 ASIN | 本轮情况 | 1688 链接（可点击） | 1688 商品标题 | 挂牌价（¥） | 起订量 | 机器没采用的原因 |',
      '| --- | --- | --- | --- | ---: | ---: | --- |',
    );
    for (const r of rows) {
      const link = r.url ? `<${r.url}>` : '缺链接';
      L.push(
        `| ${escPipe(r.asin, 20)} | ${escPipe(r.status, 40)} | ${link} | ${escPipe(r.title, 60)} | ${escPipe(fmtMoney(r.listedPriceCny), 20)} | ${escPipe(r.moq ?? '缺', 20)} | ${escPipe(r.reason, 120)} |`,
      );
    }
    L.push(
      '',
      '> 说明：挂牌价是 1688 列表/详情展示价（人民币），不一定含整套运费；多件装或套装凑件请直接在 1688 页面与卖家确认。',
    );
  }
  if (noLinkReasons.length) {
    if (rows.length) L.push('');
    L.push('**部分未进正式候选的品：没留下可点链接，但记下了没拿到 B 级参考价的原因**：', '');
    for (const x of noLinkReasons.slice(0, 20)) {
      L.push(`- \`${x.asin}\`（${escPipe(x.status, 40)}）：${escPipe(x.reason, 160)}`);
    }
  }
  return L;
}

export function supplyLeadsTableModel(input = {}) {
  const {rows, noLinkReasons} = collectSupplyLeadView(input);
  const extraNote = noLinkReasons.length
    ? ` 另有 ${noLinkReasons.length} 个未进正式候选的品没留下链接，原因（已同步写进 blueocean.md）：${noLinkReasons
        .slice(0, 5)
        .map((x) => `${x.asin}：${x.reason}`)
        .join('；')}`
    : '';
  return {
    title: SUPPLY_LEADS_TITLE,
    headers: [
      '亚马逊 ASIN',
      '本轮情况',
      '1688 链接（点击打开）',
      '1688 商品标题',
      '挂牌价（¥）',
      '起订量',
      '机器没采用的原因',
    ],
    rows: rows.map((r) => [
      r.asin,
      r.status,
      r.url ? {text: r.url, href: r.url} : '缺链接',
      r.title || '缺',
      fmtMoney(r.listedPriceCny),
      r.moq === null || r.moq === undefined ? '缺' : String(r.moq),
      r.reason || '—',
    ]),
    emptyText: '这一轮没有可列出的 1688 人工核价线索（进过算账的品要么已拿到可用报价，要么 1688 侧没留下链接线索）。',
    note: `这些链接来自本轮未进正式候选的品的 1688 找货记录，未验证赚钱、不是已核实的采购成本，仅供参考；点击链接列可打开 1688 页面。月销、上架时长和没报价硬拒规则均未改变。${extraNote}`,
  };
}
