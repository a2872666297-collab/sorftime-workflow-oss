// route-render.mjs — 路由计划与停点的人工可读渲染（renderBalance/renderStopGuidance/renderPlan）（从 route.mjs 按职责拆出）

import {CREDIT_APPROVAL_LIMIT} from '../platforms/core/budget.mjs';

import {linkLine} from './link-parse.mjs';

import {renderProfileHeader, renderSensitivity, renderProfileSensitivity} from './seller-profile.mjs';

import {plan} from './route-plan.mjs';
import {
  buildStopNextSteps,
  collectStopGuidance,
  renderStoppedGuidance,
  renderUnstoppedGuidance,
} from './route-render-guidance.mjs';

export function renderBalance(before, after) {
  const ok = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const b = Number(before);
  const a = Number(after);
  if (!ok(before) || !ok(after)) return '余额没取到（不影响上面的结论）';
  const spent = b - a;
  return `余额：${b} → ${a}（这轮真实扣了 ${spent >= 0 ? spent : 0} 积分）`;
}

/**
 * 链停之后给卖家的行动清单：停在哪、先修什么、修完怎么验、这轮花了多少。
 * @param {{ran:string[], stopped:boolean, at:string|null, reason:string|null, results:object[]}} chain
 * @param {{command?:string}} [opts]
 */
export function renderStopGuidance(chain, opts = {}) {
  const info = collectStopGuidance(chain, opts);
  const nextSteps = buildStopNextSteps(info, chain);
  return chain.stopped
    ? renderStoppedGuidance(chain, opts, info, nextSteps)
    : renderUnstoppedGuidance(chain, opts, info, nextSteps);
}

/** 计划 → 人话报告（跑之前先给卖家看，确认了才花积分） */
export function renderPlan(p = plan()) {
  const L = [];
  if (p.link && p.link.url) L.push(`**${linkLine(p.link)}**`, '');
  if (p.term) L.push(`**从话里认出类目：${p.term}**（当选品方向用）`, '');
  if (p.marginTarget) L.push(`**目标毛利：${p.marginTarget}%**（广告环节会用它算可承受的每单广告费）`, '');
  if (p.compareIds?.length)
    L.push(
      `**对比 ${p.compareIds.length} 个品：各跑一次单品档案（成本/毛利/评论），不做胜负判断——口径不同不硬比**`,
      '',
    );
  if (p.capitalMention)
    L.push(
      `**从话里认出预算：${p.capitalMention.usd ? `约 $${p.capitalMention.usd}` : '金额认出来了，但美元折不出来'}**${p.capitalMention.currencyNote ? '（' + p.capitalMention.currencyNote + '）' : ''}`,
      '',
    );
  if (p.myShopSaved) L.push(`**已记住你的店铺：${p.myShopSaved}**（下次说"看看我的店"直接用）`, '');
  if (p.myShopReused) L.push(`**用上次记住的店铺：${p.myShopReused}**`, '');
  if (p.chainPlatforms?.length > 1) {
    L.push(
      `**你点了 ${p.chainPlatforms.length} 个平台：选品在同一条链里按平台各跑一遍、各出各的清单，跑完合一张对照（各平台的数不横比）**`,
      '',
    );
  } else if (p.platforms?.others?.length) {
    L.push(
      `**你提到多个平台：这一轮按 ${p.platforms.primary} 跑；${p.platforms.others.join('、')} 要单独一轮（同一个链里不能混两个平台的接口）**`,
      '',
    );
  }
  L.push(renderProfileHeader(p.profileResolved));
  L.push('');
  if (p.playbook.mode) {
    const c = p.playbook.check;
    L.push(`**打法：按你说的「${p.playbook.mode}」**`);
    for (const n of c.notes) L.push(`- ${n}`);
    L.push(`- 两条路：${c.options.join('；')}`);
  } else {
    const r = p.playbook.recommend;
    L.push(`**打法：推你「${r.primary.id}」，备选「${r.alternative.id}」**`);
    L.push(`- 为什么：${r.why}`);
    L.push(`- 什么时候换：${r.flip}`);
  }
  L.push('');
  if (p.budget)
    L.push(
      p.budget.blueoceanCredits
        ? `**预计花费：最多约 ${p.budget.credits} 积分**（蓝海按自定积分硬预算 ${p.budget.blueoceanCredits} 估；用完自动停、不自动追加，实际以余额差为准；超 ${CREDIT_APPROVAL_LIMIT} 会先停下等你确认）`
        : `**预计花费：最多约 ${p.budget.credits} 积分**（按各环节的调用上限 ${p.budget.calls} 次 × ${p.budget.per} 积分粗估，和额度守卫同一个公式；判不过会提前停、实际更少）`,
    );
  L.push('链会按顺序跑：前面判不过就停，先修它（例如 Listing 判重做，就不往下看关键词和广告）');
  L.push('');
  L.push(`**要跑的环节（${p.fallback ? '没听懂具体问题，先按默认套餐' : `听懂的是：${p.matched.join('、')}`}）**`);
  if (p.secondaryCount) L.push(`- 这句话里有 ${p.secondaryCount} 个问题，已合并成一条链（前面修完再往下）`);
  for (const s of p.steps) {
    const args = Object.entries(s.args)
      .map(([k, v]) => `--${k}=${v}`)
      .join(' ');
    const tag = s.given.length ? `你给的：${s.given.join('、')}` : '参数用默认';
    const viewTag = s.stage.view ? ` ${s.stage.view}` : '';
    // 环节写"环节 N"，辅助分析（数据面 / 单品档案）写"数据面 No.N"，别混成一类
    const headTag = s.stage.num
      ? ['select', 'stage', 'blueocean'].includes(s.stage.program)
        ? `环节 ${s.stage.num} `
        : `数据面 No.${s.stage.num} `
      : '';
    L.push(`- ${headTag}${s.stage.name}（${s.stage.program}${viewTag}）${args ? ' ' + args : ''}｜${tag}`);
  }
  if (p.questions.length) {
    L.push('');
    L.push('**跑之前想确认（最多两个）：**');
    p.questions.forEach((q, i) => L.push(`${i + 1}. ${q}`));
  }
  L.push('');
  L.push(renderSensitivity());
  L.push('');
  L.push(renderProfileSensitivity(p.profileResolved));
  return L.join('\n');
}
