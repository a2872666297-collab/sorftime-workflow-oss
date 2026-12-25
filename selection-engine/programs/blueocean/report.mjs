// report.mjs — 蓝海报告里那几行文字（纯函数，方便测试；程序只负责拼数据）
//
// 为什么单独拆（2026-12-10）：常识闸那行原来只写"看了 N 个标题"，不写谁看的、花多少 token。
// 结果是本地模型明明跑了，报告和口头结论都可能说成"没启用"——用户只能靠猜。
// 现在这行必须带来源：本地模型（带 token）/ 云端补做 / 云端 API，三种口径分开写。
//
// 2026-12-11 补广告账一节：广告测算进了管线，报告必须把"怎么算的、哪里算不出"写清楚，
// 不许用一句"蓝海"盖过去。

import {mainKeywordShareMdLines} from './insight-notes.mjs';
import {ipChecklistLines} from './signals.mjs';
import {TABOO_LABELS} from './profile.mjs';
import {matchCandidate, scenarios} from './personalize.mjs';
import {capitalLines} from '../../economics/capital-cycle.mjs';
import {hasAccountEvidence} from './account-evidence.mjs';

/** 模型名洗干净：去掉 :latest 后缀和发布者前缀（如 org/qwen4:latest → qwen4） */
export function modelLabel(model) {
  const s = String(model ?? '')
    .split(':')[0]
    .replace(/^[^/]+\//, '')
    .trim();
  return s || '本地模型';
}
/**
 * 常识闸战报：谁看的、花了多少、判了什么。
 * @param {{judged?:number, veto?:number, check?:number, tokens?:number, model?:string, transports?:object}} stats
 * @returns {string}
 */
export function senseReportLine(stats = {}) {
  const judged = Number(stats.judged) || 0;
  const veto = Number(stats.veto) || 0;
  const check = Number(stats.check) || 0;
  const tokens = Number(stats.tokens) || 0;
  const t = stats.transports ?? {};
  const local = Number(t.local) || 0;
  const bridge = Number(t['cloud-bridge']) || 0;
  const api = Number(t['cloud-api']) || 0;
  const who = [];
  if (local) who.push(`🟢 本地 ${modelLabel(stats.model)} 看了 ${judged} 个标题（${tokens} tokens）`);
  if (bridge) who.push(`云端补做（文件桥，token 未计量）看了 ${judged} 个标题`);
  if (api) who.push(`云端 API 看了 ${judged} 个标题${tokens ? `（${tokens} tokens）` : ''}`);
  if (!who.length) who.push(`看了 ${judged} 个标题${tokens ? `（${tokens} tokens）` : ''}（没记到是谁答的）`);
  return `常识闸：${who.join('；')}；判"别做" ${veto} 个、"要核" ${check} 个、其余普货（只作风险提示，不删候选）。`;
}
import {money, pct} from './report-format.mjs';
import {patentImageEffective} from './report-ad.mjs';
export {money, pct} from './report-format.mjs';
export {
  AD_SITE_LABEL,
  adValidationRequirement,
  adPendingLines,
  patentImageEffective,
  adBillLabel,
  adBillReportLines,
} from './report-ad.mjs';

export function productRiskCount(p) {
  const declining = p?.declining ?? p?.trend?.declining;
  return (declining ? 1 : 0) + (p?.signalRisks?.length ?? 0) + (p?.marketRiskCount ?? p?.marketRisks?.length ?? 0);
}
export const yn = (v) => (v === true ? '有' : v === false ? '无' : '缺');
export const val = (v, suffix = '') =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? '缺' : `${Math.round(Number(v) * 100) / 100}${suffix}`;
/**
 * 每个品的硬信号（2026-12-11 补）：榜上行 + 详情 + 单品走势，接口给了但以前没判的都在这里。
 * @param {Array} picks
 * @returns {string[]}
 */
export function signalTableLines(picks = []) {
  const L = [];
  L.push('## 每个品的硬信号（榜上行 + 详情 + 走势，能判的都判了）', '');
  L.push('这些字段接口早就给了，以前只用了其中几项。现在全部标出来；风险条数决定排序时的先后，**不硬砍**。', '');
  L.push(
    '| # | ASIN | 履约 | 变体 | 跟卖 | buybox | 券 / 原价 | BSR | 上架月均 | A+ / 视频 | 单品走势 | 单品红旗 | 类目风险 |',
    '| ---: | --- | --- | ---: | ---: | --- | --- | ---: | ---: | --- | --- | --- | --- |',
  );
  for (const [idx, p] of picks.entries()) {
    const s = p.signals ?? {};
    const t = p.trend ?? null;
    const fulfill = s.platformFulfilled === true ? 'FBA' : s.platformFulfilled === false ? 'FBM' : '缺';
    const coupon = s.coupon !== null && s.coupon !== undefined ? `券 ${s.coupon}` : '—';
    const list = s.listPriceGapPct !== null && s.listPriceGapPct !== undefined ? `原价 +${s.listPriceGapPct}%` : '—';
    const trendText = t?.basis ? `${t.basis} ${t.value}%${t.declining ? '（在掉）' : ''}` : '判不了';
    L.push(
      `| ${idx + 1} | ${p.asin} | ${fulfill} | ${val(s.variationCount)} | ${val(s.sellerCount)} | ${s.buyboxSeller ?? '缺'} | ${coupon} / ${list} | ${val(s.rank)} | ${val(s.monthlyPerLifeMonth)} | ${yn(s.aPlus)} / ${yn(s.video)} | ${trendText} | ${(p.signalRisks ?? []).join('；') || '—'} | ${(p.marketRisks ?? []).join('；') || '—'} |`,
    );
  }
  L.push(
    '',
    '> 上架后月均 = 单品走势的完整月均值（不含当月；上架当月不完整就剔掉），不是"榜上月销 ÷ 月数"——两个字段的统计窗口不是一回事；券 / 原价是榜上给的字面值；BSR 是子类目排名。',
    '',
  );
  return [...L, ...mainKeywordShareMdLines(picks)];
}
/**
 * 认证与类目审核（本地知识，0 积分）：只提示，不否决。
 * @param {Array} picks
 * @param {{site?:string, siteLabel?:string}} [opts]
 * @returns {string[]}
 */
export function certificationLines(picks = [], {site = 'US', siteLabel = '美国站'} = {}) {
  const L = [];
  L.push('## 认证与上架关卡（本地知识，0 积分，只提示不否决）', '');
  L.push('认证是成本，不是禁区；命中只说明"要办"，不说明"不能做"。', '');
  L.push('| ASIN | 认证 / 合规 | 类目审核 |', '| --- | --- | --- |');
  for (const p of picks) {
    const cert = p.certification?.text ?? '判不了';
    const gating = (p.categoryGating ?? []).map((x) => x.label).join('；') || '没命中（**不等于不用审**）';
    L.push(`| ${p.asin} | ${cert} | ${gating} |`);
  }
  if (String(site).toUpperCase() !== 'US')
    L.push('', `> ${siteLabel}：认证按非美国站合规知识给（EU / UK），只把已核实的写成硬线，没核实的单列。`, '');
  else L.push('', '> 美国站：认证矩阵没认出品类只写"需人工核"，不等于不需要；儿童、电器、食品接触这几类最容易漏。', '');
  return L;
}
/**
 * 买家原声（--buyer-voice）：接口对评论太少的品会给"没有汇总"，照实写。
 * @param {Array} picks
 * @returns {string[]}
 */
export function buyerVoiceLines(picks = []) {
  const withVoice = picks.filter((p) => p.buyerVoice);
  if (!withVoice.length) return [];
  const L = ['## 买家原声（--buyer-voice）', ''];
  L.push('| ASIN | 负向提及占比 | 主要话题（负向 / 提及） |', '| --- | ---: | --- |');
  for (const p of withVoice) {
    const b = p.buyerVoice;
    if (b.none) {
      L.push(`| ${p.asin} | 缺 | ${b.reason ?? '没有汇总'} |`);
      continue;
    }
    const topics =
      (b.topics ?? [])
        .slice(0, 4)
        .map((t) => `${t.topic ?? '?'}（${t.negative ?? '?'} / ${t.mention ?? '?'}）`)
        .join('；') || '缺';
    const share = b.totals?.negativeShare ?? null;
    L.push(`| ${p.asin} | ${share === null ? '缺' : `${share}%`} | ${topics} |`);
  }
  L.push('', '> 这是平台对评论做的汇总，不是全量评论；负向占比高只说明"买家在骂什么"，不等于退货率。', '');
  return L;
}

/** 入口计费重一句话：实重 / 体积重 / 计费重。缺字段的旧产物返回 null，不硬造。 */
export function weightTrio(p = {}) {
  if (!('chargeableWeightKg' in p) && !('weightKg' in p)) return null;
  const kg = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? `${Math.round(Number(v) * 1000) / 1000}kg` : '缺');
  const dims =
    Array.isArray(p.dimsCm) && p.dimsCm.length === 3 ? `（包装 ${p.dimsCm.map((x) => Number(x)).join('×')}cm）` : '';
  return `实重 ${kg(p.weightKg)} / 体积重 ${kg(p.dimWeightKg)} / 计费重 ${kg(p.chargeableWeightKg)}${dims}`;
}

export function econPrecheckLine({dropped = 0} = {}) {
  return `- 经济预检（2026-12-19 前移）：佣金 + 履约费占比 + 主词广告占比×1.5 + 目标毛利 ≥ 100% 的直接淘汰（还没算拿货成本）；主词广告取不到时只算佣金+履约+毛利，不按 0 广告下结论；本轮入口因此淘汰 ${dropped} 个`;
}

/**
 * 按图找的同款（--same-goods-image）：图搜只回相似品，不回月销和上架日期。
 * @param {Array} picks
 * @returns {string[]}
 */
export function sameGoodsImageLines(picks = []) {
  const withImg = picks.filter((p) => p.sameGoodsImage);
  if (!withImg.length) return [];
  const L = ['## 按图找的同款（--same-goods-image）', ''];
  L.push('| ASIN | 结果 | 相似品数 | 同款最高评论 | 局面 |', '| --- | --- | ---: | ---: | --- |');
  for (const p of withImg) {
    const x = p.sameGoodsImage;
    if (!x.ok) {
      L.push(`| ${p.asin} | 没取到（${x.reason ?? '未知'}） | ${x.rows ?? 0} | — | — |`);
      continue;
    }
    L.push(`| ${p.asin} | 取到 | ${x.rows ?? 0} | ${x.maxReviews ?? '缺'} | ${x.kind ?? '判不了'} |`);
  }
  L.push(
    '',
    '> 图搜回包没有月销和上架日期：卖不卖得动、新面孔多不多盘不出来，不拿 0 顶。相似是不是同一种货要人看图定。',
    '',
  );
  return L;
}
/** 商标 / 版权：没有接口，只给上架前的人工清单 */
export function ipChecklistBlock(site = 'US') {
  const L = ['## 商标 / 版权（没有接口，上架前人工核）', ''];
  for (const line of ipChecklistLines(site)) L.push(`- ${line}`);
  L.push('');
  return L;
}
/**
 * 画像卡（2026-12-11）：用户没说就按默认，默认要写出来。
 * @param {{profile:object, assumptions:string[]}} p
 */
export function profileLines({profile, assumptions = []} = {}) {
  if (!profile) return [];
  const c = profile.capabilities ?? {};
  const b = profile.budget ?? {};
  const k = profile.constraints ?? {};
  const L = ['## 你的画像（没说就按默认）', ''];
  L.push(`- 站点：${profile.site ?? 'US'}｜首批现金 ¥${b.firstOrderCny ?? '缺'}｜广告 ¥${b.adCny ?? '缺'}`);
  if (String(profile.site ?? 'US').toUpperCase() !== 'US')
    L.push('- 首批现金：GB/DE 按实时汇率折人民币；取不到就按当地币种显示，不编汇率');
  L.push(
    `- 能力：供应链 ${c.supplyChain ? '有' : '没有'}｜设计 ${c.design ? '有' : '没有'}｜内容 ${c.content ? '有' : '没有'}｜认证 ${c.certification ? '有' : '没有'}`,
  );
  L.push(`- 经验：${profile.experience ?? 'none'}｜风险：${profile.risk ?? 'conservative'}`);
  if (profile.identity || profile.role)
    L.push(
      `- 身份：${profile.identity === 'individual' ? '个人卖家' : profile.identity === 'team' ? '团队/公司' : '没说'}｜角色：${profile.role === 'owner' ? '老板' : profile.role === 'operator' ? '运营' : '没说'}`,
    );
  if (profile.taboos?.length)
    L.push(
      `- 默认不做 / 硬筛：${profile.taboos.map((t) => TABOO_LABELS[t] ?? t).join('、')}（卖家明确说“可以做XX”才逐项解锁；不是平台禁售结论）`,
    );
  if (profile.allowedTaboos?.length)
    L.push(`- 卖家已明确解锁：${profile.allowedTaboos.map((t) => TABOO_LABELS[t] ?? t).join('、')}`);
  if (profile.description) L.push(`- 自述原文：${String(profile.description).slice(0, 160)}`);
  const variationLimit =
    k.maxVariationCount === null ? '变体数不限（卖家已解锁）' : `变体 ≤${k.maxVariationCount ?? '?'} 个`;
  L.push(
    `- 约束：≤${k.maxWeightKg ?? '?'}kg｜起订 ≤${k.moqMax ?? '?'} 件｜${variationLimit}｜${k.noCertification ? '不碰需要认证的品' : '认证可按需办'}｜毛利 ≥${profile.goals?.minMarginPct ?? '?'}%`,
  );
  if (assumptions.length) L.push('', `**默认假设**（不对直接说，我改）：${assumptions.join('；')}`);
  if (profile.suggestedDirections?.length) {
    L.push('', '**按画像 + 词库战绩先看的探索方向**（历史战绩、不是本轮结果，不能当推荐）：');
    for (const d of profile.suggestedDirections.slice(0, 4)) L.push(`- ${d.direction}：${d.why}`);
  }
  L.push('');
  return L;
}
/**
 * 新手决策卡（2026-12-11）：只对有账号的品出；没算账的标"线索"。
 * @param {{picks?:Array, profile?:object, policy?:object, dropped?:Array}} p
 */
export function decisionCardLines({picks = [], profile = {}, policy = {}, dropped = []} = {}) {
  const L = ['## 蓝海候选（按你的画像）', ''];
  const withAccount = picks.filter((p) => p.account && p.account.level !== 'bad');
  if (!withAccount.length) {
    if (!picks.length) L.push('这一轮没有符合你画像的蓝海。不拿红海凑数。', '');
    else {
      L.push(`这一轮有 ${picks.length} 个候选，但没有算账通过的可做项（线索，不是可做）。`, '');
      const leads = picks.filter((p) => !p.account);
      if (leads.length)
        L.push(
          `还有 ${leads.length} 个候选没算账（${leads
            .slice(0, 5)
            .map((p) => p.asin)
            .join('、')}${leads.length > 5 ? '…' : ''}）：线索，不是可做。`,
          '',
        );
    }
    if (dropped.length) {
      L.push('被画像挡掉的：', '');
      for (const d of dropped.slice(0, 10)) L.push(`- ${d.asin}：${(d.reasons ?? []).join('；')}`);
      L.push('');
    }
    return L;
  }
  // 顺序已经在主流程定好（本地模型给参考顺序；模型不可用时是程序余量顺序）。这里不再二次排序，免得上面的决策卡和后面的候选品表给出两个不一样的“第 1 名”。
  const ordered = withAccount.map((p) => ({p, pm: matchCandidate({profile, policy, candidate: p})}));
  ordered.forEach(function renderPick({p, pm}, i) {
    const a = p.account;
    const q = a.quote;
    L.push(...pickHeaderLines(p, q, i));
    L.push(...pickOrderLines(p, policy));
    L.push(...pickAccountLines(p, a));
    L.push(...pickChildDemandLines(p));
    L.push(...pickLightsLines(p, q, policy));
    L.push(...pickTrademarkLines(p));
    L.push(...pickMatchLines(pm));
    L.push(...pickScenarioLines(p));
    L.push(...pickCapitalLines(p));
    L.push(
      `- ${policy.testDays ?? 21} 天怎么测：广告 ¥${profile.budget?.adCny ?? '?'}；看点击率、转化率、日均单；${policy.testDays ?? 21} 天卖不到首批 ${policy.stopSellThroughPct ?? 30}% 或 ACOS 高过毛利率就停`,
    );
    L.push('');
  });
  const leads = picks.filter((p) => !p.account);
  if (leads.length)
    L.push(
      `还有 ${leads.length} 个候选没算账（${leads
        .slice(0, 5)
        .map((p) => p.asin)
        .join('、')}${leads.length > 5 ? '…' : ''}）：线索，不是可做。`,
      '',
    );
  return L;
}
function pickHeaderLines(p, q, i) {
  const wants = [];
  if (q?.placeholder === true) wants.push('1688 详情全零占位，问供应商');
  else if (q && q.stock !== null && q.stock !== undefined && Number(q.stock) === 0) wants.push('库存0，问供应商');
  const level = wants.length ? `风险提示（${wants.join(' / ')}）` : p.grade ? '进入候选' : '可试';
  const gradeText = p.grade ? `｜${p.grade.label}` : '';
  const L = [`### ${i + 1}. ${p.asin} — ${level}${gradeText}`, ''];
  if (p.grade?.conclusions?.length) L.push(`- 已核实结论：${p.grade.conclusions.map((g) => g.text).join('；')}`);
  if (p.grade?.gaps?.length) L.push(`- 证据缺口：${p.grade.gaps.map((g) => g.text).join('；')}`);
  if (p.grade?.reminders?.length) L.push(`- 提醒：${p.grade.reminders.map((g) => g.text).join('；')}`);
  return L;
}

function pickOrderLines(p, policy) {
  const fx = p.firstOrder?.fx;
  const cash =
    p.firstOrder?.cashCny != null
      ? `¥${p.firstOrder.cashCny}${fx?.date ? `（汇率 ${fx.date}）` : ''}`
      : p.firstOrder?.cashLocal != null
        ? `${p.firstOrder.currency}${p.firstOrder.cashLocal}（预算 ¥${p.firstOrder.budgetCny ?? '?'}，${p.firstOrder.note ?? '汇率没取到，不硬比'}）`
        : '算不出';
  const L = [`- 首批：${p.firstOrder?.units ?? policy.testUnits ?? 100} 件，约 ${cash}`];
  const wt = weightTrio(p);
  if (wt) L.push(`- 入口计费重：${wt}（头程口径：长×宽×高 cm ÷ 6000 是假设，以货代报价为准）`);
  if (p.commercialBudget) {
    const cb = p.commercialBudget;
    const verdict = cb.status === 'passed' ? '通过' : cb.status === 'rejected' ? '超预算' : '待核';
    const cny = (v) => (v === null || v === undefined ? '缺' : `¥${v}`);
    L.push(
      `- 商业预算核对（${verdict}）：首单到岸成本 ${cny(cb.firstOrderCny)} + 测试广告预算 ${cny(cb.adTestBudgetCny)} = ${cny(cb.cashRequiredCny)}，可投入 ${cny(cb.budgetCny)}。`,
    );
  }
  return L;
}

function pickAccountLines(p, a) {
  const L = [
    `- 账：货款 ${money(a.goods?.usd)} / 关税 ${money(a.duty?.usd)} / 头程 ${money(a.freight?.usd)} / 佣金 ${money(a.referral?.usd)} / 履约 ${money(a.fulfillment?.usd)} / 退货 ${money(a.returns?.usd)} → 毛利 ${money(a.grossProfit)}（${pct(a.grossMarginPct)}），保本 ACOS ${pct(a.breakEvenAcosPct)}`,
  ];
  if (
    a.adCostPerOrder === null ||
    a.adCostPerOrder === undefined ||
    a.netAfterAd === null ||
    a.netAfterAd === undefined
  ) {
    if (p.adBill?.level === 'unknown' && p.adEstimate?.estimated === false) {
      L.push('- 广告：每单广告费和扣广告后利润算不出（完整广告账缺数据，主词也估不出）');
    } else if (a.adCostPerOrder === null || a.adCostPerOrder === undefined) {
      L.push('- 广告：每单广告费算不出；扣广告后利润算不出');
    } else {
      L.push(`- 广告：每单约 ${money(a.adCostPerOrder)}；扣广告后利润算不出（毛利或成本缺项）`);
    }
  } else {
    L.push(
      `- 广告：每单约 ${money(a.adCostPerOrder)}，占售价 ${pct((a.adCostPerOrder / (p.price ?? 1)) * 100)}；扣广告后 ${money(a.netAfterAd)}`,
    );
  }
  return L;
}

function pickChildDemandLines(p) {
  const L = [];
  if (p.salesChild) {
    const c = p.salesChild;
    L.push(
      `- 多子体：代表子体 ${c.asin}${c.property ? `（${c.property}）` : ''} 月销 ${c.monthlySales}${c.zeroDemand ? '（已知零需求，0 是销量 0）' : ''}；不是父体合计（查了 ${c.childrenChecked ?? '?'}/${c.childrenTotal ?? '?'} 个子体，口径 ${c.caliberLabel ?? '缺'}）`,
    );
  }
  if (p.demand) L.push(`- 需求核查：${p.demand.summary}`);
  if (p.entryPath) L.push(`- 可行进入路径：${p.entryPath.summary}`);
  return L;
}

function pickLightsLines(p, q, policy) {
  const lights = [];
  const pv = patentImageEffective(p);
  if (pv?.visionCleared) lights.push(`外观专利：在权 ${pv.blocking} 件均视觉复核 C（单遍，未看全套附图）`);
  else if (p.patentImage?.level === 'high')
    lights.push(
      `外观专利：${
        (p.patentImage.allBlocking?.length ? p.patentImage.allBlocking : p.patentImage.blockingHits)
          ?.map((h) => h.no)
          .join('、') || '有在权命中'
      }`,
    );
  else if (p.patentImage?.level === 'medium') {
    const levels = [...new Set((p.patentDesignLevels ?? []).filter((v) => ['A', 'B', 'C'].includes(v)))];
    lights.push(
      levels.length
        ? `外观专利：看图 ${levels.join('/')}（风险结论，另列不扣证据等级）`
        : '外观专利：证据缺口按等级继续',
    );
  }
  if (p.patentHits) lights.push(`关键词专利命中 ${p.patentHits} 条`);
  if (p.certification?.hard?.length) lights.push(`认证：${p.certification.hard.map((x) => x.name ?? x).join('、')}`);
  if (!q) lights.push('货源：1688 没报价');
  else if (q.placeholder === true) lights.push('货源：1688 详情全零占位（unknown，不是库存 0）');
  else {
    if (q.stock === 0) lights.push('货源：库存 0');
    if (q.moq > (policy.moqMax ?? 9999)) lights.push(`货源：起订 ${q.moq} 件，超过画像上限`);
  }
  return [`- 红灯：${lights.length ? lights.join('；') : '没看到硬红灯'}`];
}

function pickTrademarkLines(p) {
  const L = [];
  if (p.trademark) {
    const tm = p.trademark;
    if (tm.ok === false) {
      L.push(`- 品牌商标：列表品牌公开库没查成（${tm.error ?? '未知原因'}）`);
    } else if (tm.exactLive?.length) {
      L.push(
        `- 品牌商标：列表品牌「${tm.brand}」是竞品在 USPTO 的注册商标（${tm.exactLive.map((x) => `${x.serial} ${(x.classes ?? []).join('/')}`).join('；')}）；做私标本来就用你自己的品牌，不能复用它/跟卖（这不算产品风险）`,
      );
    } else if (tm.liveCount) {
      L.push(`- 品牌商标：竞品列表品牌「${tm.brand}」在 USPTO 有 ${tm.liveCount} 条近似/相关；私标用你自己的品牌`);
    } else {
      L.push(`- 品牌商标：竞品列表品牌「${tm.brand}」未检出同名；私标仍用你自己的品牌`);
    }
    if (Array.isArray(p.ownBrands) && p.ownBrands.length) {
      for (const ob of p.ownBrands) {
        if (!ob.ok) L.push(`- 你的品牌「${ob.brand}」：没查成（${ob.error}）`);
        else if (ob.exactLive?.length)
          L.push(
            `- 你的品牌「${ob.brand}」：USPTO 有同名在册商标（${ob.exactLive.map((x) => `${x.serial} ${(x.classes ?? []).join('/')}`).join('；')}）→ 换名或问律师`,
          );
        else if (ob.liveCount) L.push(`- 你的品牌「${ob.brand}」：有 ${ob.liveCount} 条近似/相关在册，人工核`);
        else L.push(`- 你的品牌「${ob.brand}」：未检出同名在册商标（不是 clearance）`);
      }
    } else {
      L.push('- 自有品牌：未提供（传 `--seller-brand=你的品牌名` 查；没查你的品牌才是真风险）');
    }
  }
  return L;
}

function pickMatchLines(pm) {
  return [
    `- 为什么适合你：${pm.reasons.length ? pm.reasons.join('；') : '没踩硬约束，但也没找到明显匹配点'}`,
    `- 哪里不匹配：${pm.gaps.length ? pm.gaps.join('；') : '没看到硬伤'}`,
  ];
}

function pickScenarioLines(p) {
  const L = [];
  const sc = scenarios({candidate: p});
  if (sc) {
    L.push('', '| 情景 | 售价 | 毛利 | 毛利率 | 每单广告 | 扣广告后 | 保本 ACOS |');
    L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const s of sc)
      L.push(
        `| ${s.name} | ${money(s.price)} | ${money(s.grossProfit)} | ${pct(s.marginPct)} | ${money(s.adCost)} | ${money(s.netAfterAd)} | ${pct(s.breakEvenAcosPct)} |`,
      );
    L.push(`- 情景假设（自定压力假设，不是预测）：${sc.map((s) => `${s.name}=${s.note}`).join('；')}`);
    L.push('- 口径：毛利率 = 毛利 ÷ 售价；扣广告后 = 毛利 − 每单广告；保本 ACOS = 毛利 ÷ 售价。');
  }
  return L;
}

function pickCapitalLines(p) {
  const L = [];
  if (p.capital) {
    L.push('- 资金压力（月销按测试目标达成折算，不是市场预测）：');
    for (const line of capitalLines(p.capital)) L.push(`  - ${line}`);
    if (p.capital.restockSameScaleLocal != null)
      L.push(`  - 同规模下一批备货货款约 ${money(p.capital.restockSameScaleLocal)}（不含新增广告；只是同规模估算）。`);
  }
  return L;
}

/**
 * 算账闭环（2026-12-11，默认前 3 个）：拿货价 / 关税 / 头程 / 毛利 / 1688 货源。
 * 只有算过账且过线的才算"可做"；没轮到的候选是"线索"。
 * @param {{picks?:Array, dropped?:Array, accounted?:number, limit?:number, stopped?:string|null, minMarginPct?:number}} input
 * @returns {string[]}
 */
export function accountLines({
  picks = [],
  dropped = [],
  accounted = 0,
  limit = 0,
  stopped = null,
  minMarginPct = 15,
} = {}) {
  const L = ['## 算账与货源（全部候选，和深挖同一套成本表）', ''];
  if (limit === 0) {
    L.push('这一轮 `--account=0`，**没算账**：下面的候选只是线索，不是"可做"（没算拿货价、关税、头程、毛利）。', '');
    return L;
  }
  const withAccount = picks.filter(hasAccountEvidence);
  const unaccounted = picks.filter((p) => !hasAccountEvidence(p)).length;
  L.push(
    `本轮新算账 ${accounted} 个；最终候选里带算账证据 ${withAccount.length} 个（含沿用旧证据）；毛利率低于 ${minMarginPct}% 且证据齐全、1688 没报价/占位/价格明显离谱的自动不进候选；成本缺项或毛利算不出写进等级缺口继续。`,
    '',
  );
  if (withAccount.length) {
    L.push(
      '| ASIN | 货款 | 关税 | 头程 | 合计 | 毛利 | 毛利率 | 每单广告 | 扣广告后 | 1688 货源 | 库存 |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |',
    );
    for (const p of withAccount) {
      const a = p.account;
      const q = a.quote;
      const qGrade = q?.grade ?? (q?.priceBasis === 'similar-listing' ? 'B' : null);
      const bMark = qGrade ? `${qGrade}级 ` : '';
      const r = q?.priceRangeCny;
      const range =
        r && Number.isFinite(r.min) && Number.isFinite(r.mid) && Number.isFinite(r.max)
          ? `；同类挂牌 ¥${r.min}–¥${r.max}，中位 ¥${r.mid}`
          : '';
      const source =
        q?.placeholder === true
          ? '占位（没返回价）'
          : q
            ? `${bMark}¥${q.cny ?? '?'}/件（${q.moq ?? '?'} 件起${range}）`
            : '没找到';
      const stockCell =
        q?.placeholder === true
          ? 'unknown（非库存 0）'
          : q
            ? qGrade === 'B' || (!qGrade && (q.priceBasis === 'similar-listing' || q.matchReason))
              ? '默认有库存'
              : (q.stock ?? '缺')
            : '缺';
      L.push(
        `| ${p.asin} | ${money(a.goods?.usd)} | ${money(a.duty?.usd)} | ${money(a.freight?.usd)} | ${money(a.totalCost)} | ${money(a.grossProfit)} | ${pct(a.grossMarginPct)} | ${money(a.adCostPerOrder)} | ${money(a.netAfterAd)} | ${source} | ${stockCell} |`,
      );
    }
    L.push(
      '',
      `> 成本来自深挖同一套表（1688 报价 → 关税分层 → 头程 → 佣金/履约/退货）；每单广告优先用广告账的加权口径，没查广告账才用深挖主词那一条；库存 0 可能是 1688 的哨兵，下单前要问供应商；报价是"这条链接的价"，不是"同款的证明"。标“B级”的报价是过筛同类挂牌价中位数（未验证同款）${withAccount.some((p) => Number.isFinite(p.account?.quote?.priceRangeCny?.min)) ? '，表里同时给最低/中位/最高区间、算账用中位' : ''}，按口径直接当采购报价参与算账，下单前要拿样/问厂核实。`,
      '',
    );
  }
  if (unaccounted > 0) {
    L.push(`还有 ${unaccounted} 个候选**没算账**（--account=${limit} 只算前几个）：它们是**线索**，不是可做。`, '');
  }
  if (dropped.length) {
    L.push('**账 / 货源过不去、已经从候选里拿掉的**：', '');
    L.push('| ASIN | 品 | 为什么 |', '| --- | --- | --- |');
    for (const d of dropped)
      L.push(`| ${d.asin} | ${String(d.title ?? '').slice(0, 28)} | ${(d.reasons ?? []).join('；') || '—'} |`);
    L.push(
      '',
      '> 拿掉是因为账算不过来或没有报价，不是数据出错。要翻案先补手工成本（`--cogs-usd` / `--duty-usd` / `--freight-usd`）或找到新货源。',
      '',
    );
  }
  if (!withAccount.length && !dropped.length) L.push('这一轮没有候选，没算账。', '');
  if (stopped) L.push(`> 算账没跑完：${stopped}。没算到的候选按"没算"记，不当作可做。`, '');
  return L;
}
/**
 * 外观专利闸（2026-12-11，默认查前 2 个）：图搜 + 法律状态，有在权命中就不放行。
 * @param {{picks?:Array, dropped?:Array, checked?:number, limit?:number, stopped?:string|null, site?:string}} input
 * @returns {string[]}
 */
export function patentImageLines({picks = [], dropped = [], checked = 0, limit = 0, stopped = null, site = 'US'} = {}) {
  const L = ['## 外观专利（全部候选，默认 100 个上限）', ''];
  if (String(site).toUpperCase() !== 'US' && limit === 0) {
    L.push('这一站不默认跑外观图搜（图搜库以美国为主）；要查加 `--patent-image-gate=N`。', '');
    return L;
  }
  if (limit === 0) {
    L.push('这一轮 `--patent-image-gate=0`，外观专利没查（**没查 ≠ 安全**）。', '');
    return L;
  }
  const withImg = picks.filter((p) => p.patentImage);
  L.push(
    '图搜看的是"长得像不像"，命中相似不等于侵权。在权命中先核法律状态并看图复核：A/B/C 是已核实的外观风险结论，另列展示；只有视觉复核没做完才记证据缺口、按等级继续，不转人工。只有自动/独立复核明确有对应特征的强相关在权才自动淘汰。每个候选约 450 积分 + 状态核实 150/件。',
    '',
  );
  if (withImg.length) {
    L.push('| ASIN | 图搜命中 | 在权命中 | 核了几件 | 结果 |', '| --- | ---: | ---: | ---: | --- |');
    for (const p of withImg) {
      const x = p.patentImage;
      L.push(
        `| ${p.asin} | ${x.hits ?? '缺'} | ${x.blocking ?? '缺'} | ${x.verified ?? 0} | ${patentImageEffective(p)?.tableResult ?? x.level} |`,
      );
    }
    L.push('');
  }
  if (dropped.length) {
    L.push('**被外观专利拦下、已经从候选里拿掉的**：', '');
    L.push('| ASIN | 品 | 在权专利 | 为什么 |', '| --- | --- | --- | --- |');
    for (const d of dropped) {
      const patents =
        (d.hits ?? []).map((h) => `${h.no ?? '?'}${h.title ? `（${String(h.title).slice(0, 28)}）` : ''}`).join('；') ||
        '—';
      L.push(`| ${d.asin} | ${String(d.title ?? '').slice(0, 28)} | ${patents} | ${d.reason ?? '有在权命中'} |`);
    }
    L.push(
      '',
      '> 命中的是"看起来像"的专利，不是法律结论。真正命中的是强相关在权才按不放行处理；A/B/C 看图风险是证据等级，不等于已判侵权。要翻案只能拿授权或改设计，并让律师读权利要求。',
      '',
    );
  }
  if (!withImg.length && !dropped.length) {
    L.push(
      checked > 0
        ? `本轮已查 ${checked} 个候选的外观图搜；没有最终候选，逐条结果见“没进最终候选的”表。`
        : '这一轮没有候选，外观专利没查。',
      '',
    );
  }
  if (stopped) L.push(`> 外观专利没查完：${stopped}。没查到的候选按"没查"记，不当作过了关。`, '');
  return L;
}
