// economics/cost-stack/render.mjs — renderDossierMarkdown（头部/成本/判定章节 + 调用各章节渲染器）
import {CURRENCY_SYMBOL} from '../../platforms/core/schema.mjs';
import {FREIGHT_CHANNELS} from '../freight-rates.mjs';
import {cnyPerUsdNow} from '../config.mjs';
import {pricingLines} from '../dossier-playbook.mjs';
import {refx} from './refx.mjs';
import {renderDemandSections} from './render-demand.mjs';
import {renderExtraSections} from './render-extra.mjs';
import {COST_LABELS, gateLabel, num, round1, statusLabel} from './shared.mjs';

function renderDossierHeader({d, L, rate, fxDate}) {
  L.push(`# ${d.product.title ?? d.product.id ?? '单品'}｜深挖档案`);
  L.push('');
  L.push(
    `- 平台：${d.platform}｜币种：${d.product.currency ?? 'USD'}｜口径日期：${d.asOf}｜判定：${gateLabel(d.gate)}`,
  );
  if (d.product.id)
    L.push(
      `- 商品：${d.product.id}${d.product.seller ? `（${d.product.seller}）` : ''}${d.product.launchedAt ? `，上架 ${d.product.launchedAt}` : ''}`,
    );
  // 实时刷新（--refresh）的结果写在头部：这份档案的详情是不是刚让平台重采过
  if (d.realtimeRefresh?.ok) {
    const r = d.realtimeRefresh;
    const when = r.finishedAt
      ? `${r.finishedAt.slice(4, 6)}-${r.finishedAt.slice(6, 8)} ${r.finishedAt.slice(8, 10)}:${r.finishedAt.slice(10, 12)}`
      : '';
    L.push(
      `- 详情：${r.triggered ? `已让平台实时重采${when ? `（${when} 采完，北京时间）` : ''}` : `平台的数据在 ${r.updateHours} 小时内更新过，没重新采`}`,
    );
  }
  if (d.unit.itemsPerPackage)
    L.push(
      `- 单位：一组 ${d.unit.itemsPerPackage} 件${d.unit.packageWeightKg ? `，整包 ${d.unit.packageWeightKg}kg` : ''}${d.unit.dimsCm ? `，包装 ${d.unit.dimsCm.join('×')}cm` : ''}`,
    );
  // 汇率一行：只讲事实（哪个汇率、哪天、重算过没有），不写"历史口径"这种话
  const rateUsed = rate ?? num(d.fx?.cnyPerUsd);
  if (rateUsed !== null) {
    const when = d.fx?.date ? String(d.fx.date).slice(0, 40) : rate !== null && fxDate ? String(fxDate) : '当天';
    const recalced = Boolean(d.fx?.recalculated);
    L.push(
      `- 汇率：1 USD = ${Math.round(rateUsed * 10000) / 10000} 元（${when}${recalced ? '，人民币成本行按这个汇率重算过' : ''}）`,
    );
  }
  L.push('');
}

function renderDossierCostSection({d, L, money}) {
  L.push('## 一、成本与毛利');
  L.push('');
  L.push('| 项目 | 金额 | 来源 | 依据 |');
  L.push('| --- | ---: | --- | --- |');
  for (const l of d.costLines)
    L.push(
      `| ${l.label} | ${money(l.usd)}${l.pct !== null && l.pct !== undefined ? `（${l.pct}%）` : ''} | ${l.source} | ${l.basis ?? '—'} |`,
    );
  L.push(
    d.totals.complete
      ? `| **合计** | **${money(d.totals.totalCost)}** | — | 售价 ${money(d.totals.price)} − 合计 = 毛利 ${money(d.totals.grossProfit)}（${d.totals.grossMarginPct ?? '?'}%） |`
      : `| **已知成本小计** | **${money(d.totals.totalCost)}** | — | 售价 ${money(d.totals.price)} − 已知成本 = ${money(d.totals.grossProfit)}；**这不是毛利**：还缺 ${d.missing.map((k) => COST_LABELS[k]).join('、')} |`,
  );
  // 拿货价存疑（2026-12-10 补）：这条以前只在并账（audit/dive-summary）时才算，单份档案不标——
  // 实测摆件那份把 0.5 元的玻璃花瓶套装算成货款 $0.07（整包 1.429kg），照出毛利 58.3%，看着像真的。
  // 口径同并账：每包货款折成每公斤人民币，比最便宜的海运还便宜 → 这条报价多半不是同款，毛利不能当真。
  {
    const cogs = d.costLines.find((l) => l.key === 'goods');
    const kg = num(d.unit?.packageWeightKg);
    const seaFloor = FREIGHT_CHANNELS?.['海运普船']?.priceCnyPerKg;
    const floor = Array.isArray(seaFloor) ? seaFloor[0] : null;
    const fx = cnyPerUsdNow().value;
    if (cogs && cogs.usd !== null && kg && floor && fx) {
      const cnyPerKg = Math.round(((cogs.usd * fx) / kg) * 10) / 10;
      if (cnyPerKg < floor) {
        L.push('');
        L.push(
          `> ⚠️ **拿货价存疑**：货款折成 ${cnyPerKg} 元/kg，比海运普船下限 ${floor} 元/kg 还便宜。没人把货卖得比运费还便宜，这条报价多半不是同款——**下面的毛利不能当真**，先去核拿货价。`,
        );
      }
    }
  }
  // 同款报价拿不到时的参考价（2026-12-10 用户定调"人不能参与也要有数"）：
  // 1688 同类款挂牌价的中位数，只作参考——不进合计、不改判定，免得把估的当真的。
  if (!d.costLines.some((l) => l.key === 'goods') && d.supplyEstimate?.cnyPerPiece) {
    const e = d.supplyEstimate;
    const range = Array.isArray(e.rangeCny) ? `${e.rangeCny[0]}–${e.rangeCny[1]} 元` : `${e.cnyPerPiece} 元`;
    const minMax =
      Number.isFinite(e.minCny) && Number.isFinite(e.maxCny) ? `最低 ¥${e.minCny} / 最高 ¥${e.maxCny}；` : '';
    L.push('');
    L.push(
      `> ℹ️ **拿货价没找到同款，给你个参考**：1688 同类款挂牌价中位数 ¥${e.cnyPerPiece}/件（${minMax}四分位 ${range}，样本 ${e.samples} 条）。${e.basis}。上面的账**没有把它算进去**，货款仍算缺。`,
    );
  }
  // 扣广告后（2026-12-02）：毛利只扣货款 / 头程 / 平台费；广告费按主词点击价 ÷ 转化率另算，单列一行，
  // 卖家一眼看到"卖一单真正剩多少"。没算出来就不写这行（不拿毛利顶替）。
  const adCostNum = d.costLines.some((l) => l.key === 'ad') ? null : num(d.ads?.adCostPerOrderUsd);
  if (d.totals.netProfitAfterAd !== null && d.totals.netProfitAfterAd !== undefined && d.totals.price) {
    L.push('');
    if (adCostNum !== null) {
      L.push(
        `- **扣广告后一件剩 ${money(d.totals.netProfitAfterAd)}**（占售价 ${round1((d.totals.netProfitAfterAd / d.totals.price) * 100)}%）= 毛利 ${money(d.totals.grossProfit)} − 每单广告费 ${money(adCostNum)}（占售价 ${round1((adCostNum / d.totals.price) * 100)}%）`,
      );
      L.push(`- 广告费怎么算的：${d.ads?.basis ?? '主词建议点击价 ÷ 购买转化率'}`);
      const mp = d.totals.monthlyProfit;
      if (mp && mp.fullAdUsd !== null) {
        const halfPart = mp.halfAdUsd !== null ? `，拉到一半自然单月赚 ${money(mp.halfAdUsd)}` : '';
        const offPart =
          mp.offSeasonSalesUsed !== null && mp.offSeasonHalfAdUsd !== null
            ? `；⚠️ 但淡季月销仅 ${mp.offSeasonSalesUsed} 件，淡季全广告月赚 ${money(mp.offSeasonFullAdUsd)} / 半自然单 ${money(mp.offSeasonHalfAdUsd)}`
            : '';
        L.push(
          `- **月赚盘子**（按月销 ${mp.monthlySalesUsed} 件）：全广告月赚 ${money(mp.fullAdUsd)}${halfPart}${offPart}`,
        );
      }
      // 哪些费用还没进表就点名哪些，别把已经算了的（比如关税）也说成没算
      const notIn = [
        ['duty', '关税'],
        ['returns', '退货预提'],
      ]
        .filter(([k]) => !d.costLines.some((l) => l.key === k))
        .map(([, name]) => name);
      if (notIn.length) L.push(`- ${notIn.join('、')}没进这张表（见下方"没核到的"）；进了以后剩下的更少`);
    }
  }
  // 三块"下一步"（让利 / 专利处置 / 头程清货）由流程算好挂在 d.playbook 上；直接拿 buildDossier 的输出渲染时没有它，就都不出
}

function renderDossierPricingSection({L, money, pb}) {
  // 定价与让利：只在"有针对本品的话"时出（卖家给了让利力度 / 标价锁死 / 评价不足 / 价格和类目比得出结论 / 毛利很薄）
  if (pb?.pricing?.show) {
    L.push('');
    for (const line of pricingLines(pb.pricing, money)) L.push(line);
  }
}

function renderDossierJudgementSection({d, L}) {
  L.push('');
  L.push('## 二、判定');
  L.push('');
  L.push('| 检查 | 结果 | 说明 |');
  L.push('| --- | --- | --- |');
  for (const c of d.checks) L.push(`| ${c.label} | ${statusLabel(c.status)} | ${c.detail} |`);
  L.push('');
  // 合规与认证（2026-11-27 接 knowledge 层）：认证是成本不是禁区。
  // 命中只说明"这条链要多几张纸、卡在哪一步"，不参与"能不能做"的判定——所以并进判定这一节，不单起章节号。
}

function renderDossierCertificationSection({d, L}) {
  if (d.certification) {
    const cert = d.certification;
    const certHits = (cert.hits ?? []).filter((h) => h.certGate !== false);
    const labelHits = (cert.hits ?? []).filter((h) => h.certGate === false);
    if (certHits.length) {
      L.push(
        `**合规与认证**（${certHits.length} 条线，依据级别到 ${[...new Set(certHits.map((h) => h.level))].join('/')}）`,
      );
      L.push('');
      for (const h of certHits) {
        L.push(`- **${h.label}**：${h.requires.join('；')}${h.leadsWith ? `\u3000卡在哪：${h.leadsWith}` : ''}`);
        if (h.labelRequires?.length) L.push(`  - 标签义务（不是认证）：${h.labelRequires.join('；')}`);
      }
      L.push('- 周期与费用要问检测机构，本库不编；认证是成本，不是禁令。');
      L.push('');
    }
    if (labelHits.length) {
      L.push(`**合规标签提醒**（${labelHits.length} 条线，不是认证硬门）`);
      L.push('');
      for (const h of labelHits) {
        L.push(`- **${h.label}**：${h.requires.join('；')}${h.leadsWith ? `\u3000卡在哪：${h.leadsWith}` : ''}`);
      }
      L.push('- 这是标签义务，不是认证；别按「没认证能力就淘汰」处理。');
      L.push('');
    }
    if (certHits.length || labelHits.length) {
      for (const n of cert.notes ?? []) L.push(`- ${n}`);
    } else if (!cert.unknown) {
      L.push('**合规与认证**');
      L.push('');
      L.push('- 按标题没认出品类线——**没认出不等于不需要**，上架前人工核一遍。');
      if (cert.prop65) L.push('- 销往加州仍有 Prop 65 暴露风险（铅/镉/DEHP/双酚 A 等），别当"无事"。');
      L.push('');
    }
  }
  // 退货/差评归因（2026-11-27 接 knowledge 层）：从差评主题反推原因与"能不能救"。
  // 拿不到退货率也照样能说——主题比比率更有行动价值。
}

function renderDossierReviewSection({d, L}) {
  if (d.reviewDiagnosis) {
    const {reasons = [], note = ''} = d.reviewDiagnosis;
    const hit = reasons.filter((r) => r.priority > 0).slice(0, 3);
    if (hit.length) {
      L.push('**退货 / 差评归因**（从买家原声主题反推）');
      L.push('');
      const fixLabel = {
        listing: '改图文可救',
        packaging: '改包装可救',
        supplier: '要动供应链',
        partial: '只能缓解',
        none: '基本无解',
      };
      for (const r of hit) {
        L.push(`- **${r.label}**（${fixLabel[r.fixable] ?? r.fixable}）：${r.actions?.[0] ?? r.what}`);
      }
      if (note) L.push(`- ${note}`);
      L.push('');
    }
  }
}

/** 档案 → Markdown（给人看/进报告；表格列不超过 5 列） */
export function renderDossierMarkdown(dossier, {fxRate = null, fxSource = null, fxDate = null} = {}) {
  const rate = num(fxRate);
  // 渲染时按当前汇率重算（2026-12-11）：老档案只要存了人民币原值，打开就是今天的价
  const d =
    rate !== null
      ? refx(dossier, rate, {source: fxSource, date: fxDate, appliedAt: new Date().toISOString()})
      : dossier;
  const L = [];
  // 金额符号跟币种走；算账一律用币种代码，符号只管显示
  const sym = CURRENCY_SYMBOL[d.product.currency] ?? d.product.currency ?? '$';
  const money = (v) => (v === null || v === undefined ? '—' : `${sym}${v}`);
  renderDossierHeader({d, L, rate, fxDate});
  renderDossierCostSection({d, L, money});
  const pb = d.playbook ?? null;
  renderDossierPricingSection({L, money, pb});
  renderDossierJudgementSection({d, L});
  renderDossierCertificationSection({d, L});
  renderDossierReviewSection({d, L});
  // 章节号按实际出现顺序递增：某块没数据就跳过，不许出现"三"后面直接"五"的断号
  const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四'];
  let sectionNo = 2;
  const section = (title) => {
    L.push(`## ${CN[sectionNo]}、${title}`);
    sectionNo += 1;
  };
  const sectionCtx = {d, L, money, section, pb};
  renderDemandSections(sectionCtx);
  renderExtraSections(sectionCtx);
  if (d.unknowns.length || d.caveats.length) {
    section('没核到的与口径');
    L.push('');
    for (const u of d.unknowns) L.push(`- 待核：${u}`);
    for (const c of d.caveats) L.push(`- 口径：${c}`);
    L.push('');
  }
  return L.join('\n');
}
