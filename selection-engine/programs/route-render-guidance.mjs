// route-render-guidance.mjs — 链停/跑完后的行动清单收集与渲染（从 route-render.mjs 拆出，行为不变）
import {supplySuspicion} from './net-margin.mjs';
import {dataSurfaceSummary} from './route-plan.mjs';

export function collectStopGuidance(chain, opts) {
  const calls = chain.results.reduce((s, r) => s + (Number(r?.out?.calls ?? r?.out?.callsUsed) || 0), 0);
  const perCall = String(opts?.platform ?? 'amazon').toLowerCase() === 'amazon' ? 6 : 2;
  const creditsSpent = calls * perCall;
  const failed = chain.results
    .filter((r) => r?.out?.label === '执行失败')
    .map((r) => ({name: r?.step?.stage?.name ?? '?', error: r?.out?.error ?? '原因未记录'}));
  const verdicts = chain.results
    .map((r) => ({name: r?.step?.stage?.name ?? '?', label: r?.out?.label ?? null}))
    .filter((x) => x.label && x.label !== '执行失败');
  // 有没有一步是真跑了的：跳过的、报错的都不算
  const ranSomething = chain.results.some((r) => r?.out?.skipped !== true && r?.out?.label !== '执行失败');
  // 判不了（数据不够）的环节：列出缺哪几项，让卖家知道要补什么才能判
  const skipped = chain.results
    .filter((x) => x?.out?.skipped === true)
    .map((x) => ({
      name: x?.step?.stage?.name ?? '?',
      num: x?.step?.stage?.num ?? null,
      reason: x?.out?.reason ?? '缺参数',
    }));
  const unknowns = chain.results
    .filter((r) => /判不了/.test(String(r?.out?.label ?? '')))
    .map((r) => ({
      name: r?.step?.stage?.name ?? '?',
      missing: (r?.out?.verify ?? [])
        .map((v) => v?.label ?? v?.key)
        .filter(Boolean)
        .slice(0, 5),
    }));
  const dossiers = chain.results
    .filter((x) => x?.step?.stage?.program === 'dive' && x?.out)
    .map((x) => {
      const t2 = x?.out?.dossier?.totals ?? {};
      const label = x?.step?.stage?.name ?? '单品档案';
      const doubt = supplySuspicion(x?.out?.dossier, x?.out?.supply);
      const prod = x?.out?.product ?? x?.out?.dossier?.product ?? {};
      return {
        label,
        price: t2.price ?? prod.price ?? null,
        gross: t2.grossProfit ?? null,
        star: prod.star ?? null,
        reviews: prod.reviewCount ?? null,
        ageMonths: prod.ageMonths ?? null,
        onlineDate: prod.onlineDate ?? null,
        complete: t2.complete !== false && !doubt,
        doubt,
      };
    });
  const surfaces = chain.results
    .filter((x) => x?.step?.stage?.program === 'market' && x?.out)
    .map((x) => ({
      name: x?.step?.stage?.name ?? '数据面',
      summary: dataSurfaceSummary(x?.out),
      calls: Number(x?.out?.callsUsed) || 0,
    }));
  return {calls, perCall, creditsSpent, failed, verdicts, ranSomething, skipped, unknowns, dossiers, surfaces};
}

export function buildStopNextSteps({skipped, dossiers, unknowns}, chain) {
  const nextSteps = [];
  for (const s of skipped)
    if (/缺商品/.test(s.reason))
      nextSteps.push(`${s.name}：给一个 ASIN 或链接（命令：run.mjs ${s.num ?? '<环节号>'} --id=<ASIN>）`);
  for (const s of skipped)
    if (/^缺产品词|^缺方向词/.test(s.reason))
      nextSteps.push(
        `${s.name}：给一个产品名或痛点词（命令：run.mjs ${s.num ?? '<环节号>'} --term=<词>），或换成没词也能跑的盲扫打法`,
      );
  for (const d of dossiers)
    if (d.doubt)
      nextSteps.push(
        `${d.label}：核同款——用标题前 3–5 个词在 1688 搜，或图搜后对规格/材质/件数；对不上就换货源，别用这个价算毛利`,
      );
  for (const u of unknowns)
    nextSteps.push(
      `${u.name}：${u.missing.length ? '补 ' + u.missing.join('、') + ' 的数据' : '接口没给关键数据，先人工核'}`,
    );
  if (chain.stopped) nextSteps.push(`先修 ${chain.at} 上面列的那几项，修完重跑同一个环节`);
  return nextSteps;
}

function appendDossierSummary(L, dossiers, dollar) {
  const priceText = (v) => (dollar ? `$${v}` : `${v}`);
  if (dossiers.length >= 2) {
    L.push('');
    L.push('**对比表：**');
    L.push('| 品 | 售价 | 评分 | 评论 | 毛利 | 货源 |');
    L.push('| --- | ---: | ---: | ---: | ---: | --- |');
    for (const d of dossiers) {
      const star = d.star === null ? '—' : d.star;
      const rev = d.reviews === null ? '—' : d.reviews;
      const gross = d.doubt ? '不算数' : d.complete && d.gross !== null ? priceText(d.gross) : '—';
      const src = d.doubt ? '不可信' : d.complete ? '可用' : '没算全';
      L.push(`| ${d.label} | ${priceText(d.price)} | ${star} | ${rev} | ${gross} | ${src} |`);
    }
    const prices = dossiers.map((d) => Number(d.price)).filter((n) => Number.isFinite(n));
    const reviews = dossiers.map((d) => Number(d.reviews)).filter((n) => Number.isFinite(n));
    L.push('');
    L.push('**为什么不能直接说"哪个好"：**');
    if (prices.length >= 2) {
      const lo = Math.min(...prices);
      const hi = Math.max(...prices);
      if (hi > 0)
        L.push(
          `- 价格带不同（${priceText(lo)}–${priceText(hi)}，差 ${Math.round(((hi - lo) / lo) * 100)}%）：客单价不同，比的不是同一类买家`,
        );
    }
    if (reviews.length >= 2)
      L.push(
        `- 评论基数不同（${Math.min(...reviews)}–${Math.max(...reviews)} 条）：评论多的那个"看起来稳"，不代表品更好`,
      );
    L.push('- 上架时间/季节窗口不同：新品和三年老链接的"月销"不是一回事');
  } else if (dossiers.length === 1) {
    L.push('');
    L.push('**单品档案：**');
    for (const d of dossiers) {
      L.push(
        d.doubt
          ? `- ${d.label}：货源不可信（${d.doubt}），毛利不算数`
          : d.complete && d.gross !== null
            ? `- ${d.label}：售价 ${priceText(d.price)} / 毛利 ${priceText(d.gross)}`
            : `- ${d.label}：成本没算全（缺货源或费用）`,
      );
    }
  }
}

export function renderUnstoppedGuidance(chain, opts, info, nextSteps) {
  const {failed, verdicts, skipped, unknowns, dossiers, surfaces, calls, creditsSpent, perCall, ranSomething} = info;
  const L = [];
  if (!ranSomething) {
    L.push(
      failed.length
        ? '**这轮没有跑出任何结论：有步骤报错，其余缺参数。**'
        : '**这轮一步都没跑：都是缺参数，不是判不过，也不是没问题。**',
    );
  } else {
    L.push('**这轮跑完了，没有中途判不过的环节。**');
  }
  if (verdicts.length) {
    L.push('**各环节结论：**');
    for (const v of verdicts) L.push(`- ${v.name}：${v.label}`);
  }
  if (skipped.length) {
    L.push('**跳过的步骤（缺参数，不是失败）：**');
    for (const s of skipped) L.push(`- ${s.name}：${s.reason}`);
  }
  if (failed.length) {
    L.push('**没跑成的步骤（程序报错，不是判不过）：**');
    for (const f of failed) L.push(`- ${f.name}：${f.error}`);
  }
  if (unknowns.length) {
    L.push('**没判出来的环节（缺数据，不是没问题）：**');
    for (const u of unknowns)
      L.push(`- ${u.name}：${u.missing.length ? '缺 ' + u.missing.join('、') : '接口没给关键数据'}`);
  }
  L.push(`- 跑了：${chain.ran.length ? chain.ran.join(' → ') : '（没有一步真跑）'}`);
  L.push(`- 调用：${calls} 次（本轮大约花 ${creditsSpent} 积分，按 ${perCall}/次估）`);
  appendDossierSummary(L, dossiers, true);
  if (surfaces.length) {
    L.push('');
    L.push('**数据面跑出来的：**');
    for (const s of surfaces) L.push(`- ${s.name}：${s.summary ?? '完成'}（调用 ${s.calls} 次）`);
  }
  if (nextSteps.length) {
    L.push('');
    L.push('**下一步（按这个顺序做）：**');
    nextSteps.forEach((n, i) => L.push(`${i + 1}. ${n}`));
  }
  return L.join('\n');
}

export function renderStoppedGuidance(chain, opts, info, nextSteps) {
  const {verdicts, skipped, unknowns, dossiers, surfaces, calls, creditsSpent} = info;
  const L = [];
  const last = chain.results.at(-1);
  const report = last?.out ?? {};
  const fails = (report.lines ?? []).filter((l) => l.status === 'fail');
  if (verdicts.length) {
    L.push('**各环节结论：**');
    for (const v of verdicts) L.push(`- ${v.name}：${v.label}`);
    L.push('');
  }
  L.push(`**链停在这：${chain.at}**`);
  L.push(`- 原因：${chain.reason}`);
  L.push(`- 这轮调用 ${calls} 次（约 ${creditsSpent} 积分；后面的环节没跑，省下来的没花）`);
  if (fails.length) {
    L.push('');
    L.push('**先修这几项（按报告里的顺序，改完再往下跑）：**');
    for (const l of fails) {
      const missingVal = l.value === null || l.value === undefined;
      const val = missingVal ? '没采到' : l.value;
      const line = l.threshold === null || l.threshold === undefined ? '' : `（线 ${l.threshold}${l.unit ?? ''}）`;
      L.push(`- ${l.label}：现在 ${missingVal ? val : `${val}${l.unit ?? ''}`}${line}`);
      if (l.fix) L.push(`  - 怎么改：${l.fix}`);
    }
  } else {
    L.push('- 报告里没有具体不过项，去看 md 里的判据表');
  }
  L.push('');
  L.push('**修完怎么验：**');
  L.push(`- 重跑这一个环节：${opts.command ?? `run.mjs <环节号> --id=<ASIN>`}`);
  L.push(`- 过了再跑后面的：${chain.results.length ? '原来的链条会继续往下走' : '重新说一遍你的问题即可'}`);
  if (skipped.length) {
    L.push('');
    L.push('**跳过的步骤（缺参数，不是失败）：**');
    for (const s of skipped) L.push(`- ${s.name}：${s.reason}`);
  }
  if (unknowns.length) {
    L.push('');
    L.push('**没判出来的环节（缺数据，不是没问题）：**');
    for (const u of unknowns)
      L.push(`- ${u.name}：${u.missing.length ? '缺 ' + u.missing.join('、') : '接口没给关键数据'}`);
  }
  appendDossierSummary(L, dossiers, false);
  if (surfaces.length) {
    L.push('');
    L.push('**数据面跑出来的：**');
    for (const s of surfaces) L.push(`- ${s.name}：${s.summary ?? '完成'}（调用 ${s.calls} 次）`);
  }

  if (nextSteps.length) {
    L.push('');
    L.push('**下一步（按这个顺序做）：**');
    nextSteps.forEach((n, i) => L.push(`${i + 1}. ${n}`));
  }
  L.push('');
  L.push('**后面的环节先别看：** 前面没过，后面的结论会被带偏（例如 Listing 重做时，关键词和广告的结论不可信）。');
  return L.join('\n');
}
