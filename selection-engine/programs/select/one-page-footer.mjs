// programs/select/one-page-footer.mjs — 一页结论版：退出线、成本与下一步
import {num, patentRiskSplit} from './one-page-common.mjs';

export function renderOnePageFooter(ctx, push) {
  const {report, stats, creditsEstimate, validUntil, planEmpty, premiumMode, shortfall, byId, top} = ctx;

  // 退出线（写一次，不每个品刷屏）
  const exitSample = (byId.get(String(top[0]?.id)) ?? {}).exitRules;
  push('## 怎么退出（每个品同一套）', '');
  if (Array.isArray(exitSample) && exitSample.length) {
    for (const r of exitSample.slice(0, 6)) {
      // exitRules 是结构化对象：{label, metric, op, threshold, action}；
      // 老数据可能只有 rule/text 文本，两种都认，别把空串印出来。
      const cond = r.metric
        ? `${r.metric} ${r.op ?? ''} ${r.threshold ?? ''}`.replace(/\s+/g, ' ').trim()
        : (r.rule ?? r.text ?? '');
      const label = r.label ?? r.kind ?? '退出线';
      push(`- ${label}${cond ? `（判据：${cond}）` : ''}`);
    }
  } else {
    push('- 完整报告里每个品都带退出线；这一页只放前六条；没有就说明这轮没到分层那一步');
  }
  push('');

  // 成本与有效期
  push('## 这次花了多少', '');
  const creditBefore = num(report.meta?.creditBefore);
  const creditAfter = num(report.meta?.creditAfter);
  const actualSpent =
    creditBefore !== null && creditAfter !== null && creditBefore >= creditAfter
      ? Math.round(creditBefore - creditAfter)
      : null;
  const creditNote =
    actualSpent !== null
      ? `，实扣 **${actualSpent}** 积分（${creditBefore} → ${creditAfter}）`
      : creditsEstimate
        ? `，约 ${creditsEstimate} 积分`
        : '';
  push(
    `- 调用 **${num(stats.calls) ?? '?'}** 次${num(stats.failed) ? `（失败 ${num(stats.failed)}）` : ''}${creditNote}`,
  );
  if (validUntil) push(`- 数据有效期：**${validUntil}**（过期就要重跑，别拿旧榜下单）`);
  else push('- 数据有效期：**本轮没跑完，没有有效期**——这次的数只能当参考，别拿它下单');
  const cacheInfo = report.meta?.cache ?? null;
  if (cacheInfo && Number(cacheInfo.hits) > 0) {
    push(
      `- 复用缓存 **${cacheInfo.hits}** 个响应（新写缓存 ${cacheInfo.misses ?? 0} 项）。缓存按"项"计、接口调用按"次"计，两个数本来就不相等：一项类目大盘可能含多次调用，类目走势 / 关键词详情 / 余额查询不走缓存。没重新取数的仍是当天那份`,
    );
  }
  const ps = report.patentScreen ?? null;
  if (ps?.ok === false) {
    // 源不可用（超时 / 离线）：一个词都没查成。不能照常写成"命中 0 个"——读起来像查过了（2026-12-03 夜）
    const cause = String(ps.note ?? '专利源不可用').split('；')[0];
    push(`- 专利初筛：**没查成**（${cause}）。本轮的品都没查专利：没查不等于没问题，开模 / 下单前必须补查`);
  } else if (ps?.source === 'official-patent-keyword' && ps?.officialLookups > 0) {
    push(
      `- 专利初筛（免费源不可用，已用官方专利接口兜底）：查了 ${num(ps.officialLookups) ?? 0} 个词（约 ${num(ps.officialCredits) ?? 0} 额度），命中 ${num(ps.officialHits) ?? 0} 个（命中≠侵权，0 命中≠安全）`,
    );
  } else if (ps?.attempted > 0) {
    // 命中的轻重也要给：都是"命中"，1–3 件和十几件不是一回事
    const split = patentRiskSplit(ps.riskCounts);
    push(
      `- 专利初筛：${num(ps.screened) ?? 0} 个品 / ${num(ps.attempted) ?? 0} 个词，命中 ${num(ps.withHits) ?? 0} 个${split ? `（${split}）` : ''}（命中≠侵权，0 命中≠安全）${
        num(ps.failed) ? `；其中 ${num(ps.failed)} 个词没查成，没查成的不等于 0 命中` : ''
      }`,
    );
  }
  // 止损停扫（2026-12-03 夜）：这一轮是主动停的，不是扫完了——必须说，否则"才出 1 个"会被读成"只有 1 个机会"
  const scanStop = report.meta?.scanStop ?? null;
  if (scanStop) {
    push(
      `- 收手原因：连续 **${num(scanStop.streak) ?? '?'}** 个类目没出货，止损停扫（已扫 ${num(scanStop.scanned) ?? '?'} 个，${num(scanStop.yielding) ?? 0} 个出了可做品）——后面的没扫，不是"没有机会"`,
    );
  }
  // 刚扫过又没出货、这一轮跳过的类目（--flop-skip，2026-12-04）：说清是跳过了，不是没看见
  const flop = report.meta?.flopSkipped ?? null;
  if (Number(flop?.count) > 0) {
    const names = Array.isArray(flop.names) ? flop.names : [];
    push(
      `- 刚扫过又没出货、${num(flop.days) ?? 0} 天内没重复扫的类目 **${num(flop.count) ?? 0}** 个（${names.slice(0, 6).join('、')}${names.length > 6 ? '…' : ''}）——是跳过了，不是没看见`,
    );
  }
  push('');

  // 下一步
  push('## 下一步', '');
  if (shortfall > 0) push(`1. 差 ${shortfall} 个：加垂类（--vertical-attempts）或放宽方向词，**不要降门槛凑数**`);
  else if (planEmpty && !premiumMode)
    push('1. 挑 1–2 个不同类目的可做品，先用 `dive` 做单品深挖（核清 1688 拿货价、关税、全年走势与专利）');
  else push('1. 够了：按主力档下单，试款档先小批量');
  push('2. 主力/试款各挑 1 个做深挖（带货证据、评论原文、专利状态）');
  push('3. 上架后按退出线盯：14 天无销量停补货、60 天清退');
  push('');
  push('> 完整数据、口径与逐品明细看同目录 `select.md`；这一页只做决策用，不重算任何数字。');
}
