// marketplace-penalties.mjs — 亚马逊以外的平台红线：Shopee 罚分、TikTok 账号健康分，Temu 未核实。
//
// 拆分依据：
//   platform-policies.mjs 第 9 行自己写着「只覆盖亚马逊美国站。TikTok/Shopee/Temu 的封店与资金
//   扣留是另一套逻辑，语料里有大量真实吐槽，但官方条款我们没核全，宁可不写」。
//   那份克制是对的。现在补上与这份平行的第二份 —— **核到了多少写多少，没核到的明说没核到**。
//
// 纪律：
//   ① 每个平台标置信度；Temu 的官方罚则本次没核到，就写"未核实"，不许拿卖家吐槽当平台条款；
//   ② 阈值**按站点分开写**（Shopee 各站 LSR 线不同），不许合成一个数；
//   ③ 罚分/扣分是"平台规则"，不是行业基准——写结论时别说成"行业惯例"。

export const PENALTY_AS_OF = '2026-11-27';
export const PENALTY_VERSION = 1;

/**
 * Shopee 卖家罚分体系。
 * 关键坑：LSR（迟发货率）看的是**承运商揽收扫描时间**，不是你在后台点"发货"的时间。
 * 阈值按站点不同，所以写成表，不给单一数字。
 */
export const SHOPEE_PENALTY = Object.freeze({
  platform: 'shopee',
  label: 'Shopee 卖家罚分',
  metrics: [
    {
      key: 'LSR',
      name: '迟发货率（Late Shipment Rate）',
      measure: '过去一段时间内，承运商**扫描**时间超出规定时限的订单占比',
      trap: '点了发货但包裹还在仓库等揽收，超时照样计分——不能靠点按钮规避',
      siteThresholds: [
        {site: 'MY', line: 'LSR 达到 10% 及以上会罚分', confidence: 'official'},
        {
          site: 'SG',
          line: 'LSR 超过 5% 计罚分；LSR ≥10% 计 1 分；LSR ≥10% 且迟发订单 ≥30 单计 2 分',
          confidence: 'official',
        },
      ],
      note: '各站点阈值不一样，用之前先查你所在站点的卖家教育页；上表只记了本次核到的两个站',
    },
    {
      key: 'NFR',
      name: '未履约率（Non-Fulfilment Rate）',
      measure: '下了单但没履约（超时取消等）的订单占比',
      trap: '缺货导致的取消会直接进这一项',
      siteThresholds: [],
      confidence: 'official',
    },
    {
      key: 'FHR',
      name: '快速交付率（Fast Handling Rate）',
      measure: '在规定时限内完成发货的比例',
      since: '2026-05-11',
      trap: '新增项：低于阈值会进罚分体系',
      siteThresholds: [],
      confidence: 'third-party',
      caveat: '"2026-05-11 起纳入罚分"来自第三方解读，未在官方页逐字核到',
    },
  ],
  consequence: '罚分累计到一定程度，部分卖家权限会被暂停（官方页面提到最长可到 28 天）',
  confidence: 'official',
  sources: ['Shopee 卖家教育页：Late Shipment Rate (LSR) / high LSR penalty points（MY、SG 站，2026-11-27 查证）'],
});

/**
 * TikTok Shop 账号健康分（AHR）。
 * 2026 年从"违规扣分"改成 0–1000 的健康分，节点处罚在 150/100/50/0。
 */
export const TIKTOK_PENALTY = Object.freeze({
  platform: 'tiktok',
  label: 'TikTok Shop 账号健康分（AHR）',
  what: 'Violation Points（违规扣分）被 Account Health Rating 取代，按持续行为评分而不是累计罚分',
  scale: '0–1000',
  since: '2026-07',
  previewSince: '2026-05',
  nodes: [
    {score: 150, effect: '限制新商品上架与广告活动'},
    {score: 100, effect: '节点处罚（比上一档更重）'},
    {score: 50, effect: '节点处罚（继续加重）'},
    {score: 0, effect: '最重档，可能停店'},
  ],
  recovery: '扣分在 90 天后清零，除非提前申诉成功或整改恢复',
  measures: ['延长账期', '冻结货款', '从货款 / 保证金 / 待结算款项中扣罚资金'],
  confidence: 'official',
  sources: [
    'TikTok Shop 学习中心：账号健康分与节点处罚说明（2026-11-27 查证）',
    '第三方报道：AHR 自 2026-05 可预览、2026-07 取代 Violation Points（用于交叉验证，不作主源）',
  ],
});

/** Temu：官方罚则本次没核到。写清楚，别拿卖家吐槽当条款 */
export const TEMU_PENALTY = Object.freeze({
  platform: 'temu',
  label: 'Temu 卖家处罚',
  what: '本次**未核到**官方罚则原文',
  corpusOnly: '语料里有卖家自述"一个月罚金一万多、理由是莫须有的问题"，属个人经历，不是平台条款',
  confidence: 'unverified',
  caveat: '要用 Temu 的处罚规则做判断，必须先找到官方卖家协议/规则页；在此之前只能写"未核实"',
});

export const MARKETPLACE_REDLINES = Object.freeze([SHOPEE_PENALTY, TIKTOK_PENALTY, TEMU_PENALTY]);

/** 这一平台的红线核到什么程度 */
export function redlineCoverage(platform) {
  const p = MARKETPLACE_REDLINES.find((x) => x.platform === String(platform ?? '').toLowerCase());
  if (!p)
    return {
      ok: false,
      platform,
      note: `没有建模这个平台的红线（已建模：${MARKETPLACE_REDLINES.map((x) => x.platform).join(' / ')}）`,
    };
  return {
    ok: p.confidence !== 'unverified',
    platform: p.platform,
    label: p.label,
    confidence: p.confidence,
    note:
      p.confidence === 'unverified'
        ? `${p.label}：${p.what}。${p.caveat}`
        : `${p.label}：官方口径已核（${p.sources?.length ?? 0} 个来源）`,
    caveats: [p.caveat, ...(p.metrics?.map((m) => m.caveat) ?? [])].filter(Boolean),
  };
}

/**
 * 罚分风险评估：只做"离红线还有多远"的提醒，不预测会不会被封。
 * @param {{platform:string, site?:string, lsr?:number, nfr?:number, ahr?:number}} p
 */
export function penaltyReadiness({platform, site = null, lsr = null, nfr = null, ahr = null} = {}) {
  const p = String(platform ?? '').toLowerCase();
  const alerts = [];
  // 先判空再转数字：Number(null) 是 0，会把"没给 LSR"读成"LSR 0%"
  const has = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  if (p === 'shopee') {
    const line = SHOPEE_PENALTY.metrics[0].siteThresholds.find((t) => t.site === String(site ?? '').toUpperCase());
    if (has(lsr)) {
      const v = Number(lsr);
      if (v >= 10)
        alerts.push({level: 'high', msg: `LSR ${v}%：已在多数站点的罚分区（${line?.line ?? '具体阈值按站点查'}）`});
      else if (v >= 5) alerts.push({level: 'watch', msg: `LSR ${v}%：已接近部分站点的罚分线（如 SG 站 5%）`});
    }
    if (!line) alerts.push({level: 'info', msg: `站点 ${site ?? '(没给)'} 的 LSR 阈值本次没核到，只用通用提醒`});
    alerts.push({level: 'info', msg: 'LSR 看承运商扫描时间，不是后台点"发货"的时间'});
  } else if (p === 'tiktok') {
    if (has(ahr)) {
      const v = Number(ahr);
      const node = [...TIKTOK_PENALTY.nodes].sort((a, b) => b.score - a.score).find((n) => v <= n.score);
      if (node)
        alerts.push({level: v <= 150 ? 'high' : 'watch', msg: `AHR ${v}：落在 ${node.score} 分节点上——${node.effect}`});
      else alerts.push({level: 'info', msg: `AHR ${v}：高于 150，暂无节点处罚`});
    }
    alerts.push({level: 'info', msg: 'AHR 是 0–1000 的持续评分；扣分 90 天后清零，提前申诉成功也可恢复'});
  } else if (p === 'temu') {
    alerts.push({level: 'unknown', msg: 'Temu 官方罚则未核实：任何"会罚多少"的说法都不能当结论'});
  } else {
    alerts.push({level: 'info', msg: '这个平台的红线不在本文件里（亚马逊见 platform-policies.mjs）'});
  }
  if (has(nfr)) alerts.push({level: 'info', msg: `NFR ${nfr}%：缺货导致的取消会直接进这一项`});
  return {ok: true, alerts, note: '只提醒"离红线还有多远"，不预测封不封店'};
}

/** 渲染成报告段落 */
export function renderPenaltyNotes(platform) {
  const c = redlineCoverage(platform);
  if (!c.ok && c.confidence === 'unverified') return [`- ${c.label}：**未核实官方罚则**，别把卖家吐槽当平台条款`];
  if (!c.ok) return [`- ${c.note}`];
  const p = MARKETPLACE_REDLINES.find((x) => x.platform === String(platform).toLowerCase());
  const L = [`- ${p.label}（官方口径）`];
  for (const m of p.metrics ?? []) L.push(`  - ${m.name}：${m.measure}${m.trap ? `｜坑：${m.trap}` : ''}`);
  if (p.nodes) for (const n of p.nodes) L.push(`  - ${n.score} 分节点：${n.effect}`);
  if (p.recovery) L.push(`  - 恢复：${p.recovery}`);
  if (p.consequence) L.push(`  - 后果：${p.consequence}`);
  for (const c2 of c.caveats) L.push(`  - 注意：${c2}`);
  return L;
}

/** 自检：阈值必须标站点、official 必须有来源、未核实必须有 caveat */
export function penaltyAudit() {
  const problems = [];
  for (const p of MARKETPLACE_REDLINES) {
    if (!['official', 'third-party', 'unverified'].includes(p.confidence)) problems.push(`${p.platform} 置信度不合法`);
    if (p.confidence === 'official' && !p.sources?.length) problems.push(`${p.platform} 标了 official 却没写来源`);
    if (p.confidence === 'unverified' && !p.caveat) problems.push(`${p.platform} 未核实却没写"要去哪查"`);
    for (const m of p.metrics ?? []) {
      // 各站阈值不同的项，不许只给一个数字
      if (
        m.siteThresholds?.length &&
        new Set(m.siteThresholds.map((t) => t.line)).size === 1 &&
        m.siteThresholds.length > 1
      ) {
        problems.push(`${p.platform}.${m.name} 多个站点写了同一句阈值，等于没分站点`);
      }
    }
  }
  return {ok: problems.length === 0, problems, asOf: PENALTY_AS_OF, count: MARKETPLACE_REDLINES.length};
}
