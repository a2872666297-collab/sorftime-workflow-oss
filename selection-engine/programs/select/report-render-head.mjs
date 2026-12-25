// report-render-head.mjs — 报告渲染：标题、参考物、有效期、数据自检与口径
import {STRATEGIES} from '../../knowledge/playbooks.mjs';
import {renderReferences} from './reference.mjs';
// 数据自检（2026-12-01）：出报告前把"整批没采到/整段缺失"显式打在头上，防静默失败。
import {dataHealth, renderHealth} from './health.mjs';
import {cnyPerUsdNow} from '../../economics/config.mjs';
import {missingCaps, validityOf} from './report-common.mjs';
import {renderAnswer, renderPick, renderProfile} from './report-intro.mjs';

export function renderReportHead({report, m, push, labels}) {
  push(`# ${m.title ?? '蓝海选品'} · 细分类目优先`, '');
  push(
    `跑批日期：${m.day}。顺序：${m.flowNote ?? '选细分类目 → 定该市场的词 → 拉品 → 合并去重 → 可做/待核/不做 → 验证 → 深挖'}。`,
    '',
  );
  if (m.selfcheck) push(`> 自检：${m.note}`, '');
  // 画像与选品思路（2026-12-02）：最先说明"按谁的情况选"，再看给了什么
  if (report.profile) push(...renderProfile(report.profile));
  // 积分少就先看这一个（2026-12-02）：程序替卖家定一个 + 备胎，不让人在并列清单里挑
  if (report.pick?.first) push(...renderPick(report.pick, report, labels.currency), '');
  // 回答契约（2026-12-02）：问什么 / 给什么 / 哪些没跑 / 满足没——摆在最上面，不许埋进正文
  if (report.answer) push(...renderAnswer(report.answer), '');
  // 参考物清单（2026-12-02）：运营最先要看的是"照什么做"，不是"谁排第一"
  if (report.references) {
    const st = STRATEGIES[report.references.strategy];
    push(...renderReferences(report.references, {strategyName: st?.name ?? report.references.strategy}), '');
  }
  // 数据有效期（2026-11-30）：这份报告的结论能用多久。优先程序汇总，其次候选行，缺了"待核"。
  const validity = validityOf(report);
  push(`数据有效期：${validity.value}${validity.note}。`, '');
  // 完成度与数据来源（2026-12-01）：半成品不许被当成成品读。
  // 判据由 select.mjs 写进 meta.completion（撞上限 / 深挖没跑完），这里只如实渲染。
  const completion = m.completion ?? null;
  if (completion?.status === 'partial') {
    push(`> ⚠️ **本轮没跑完**：${(completion.reasons ?? []).join('；')}。下面的分档与结论可能不完整，别当成品用。`, '');
  }
  if (m.spread === false && !report.trialPlan) {
    push('> 本轮**没开精铺模式**（加 `--spread`）：不做垂类展开、不做主力/试款分档，所以没有资金分档与试水清单。', '');
  }
  const cacheInfo = m.cache ?? null;
  if (cacheInfo && Number(cacheInfo.hits) > 0) {
    push(
      `> 本次**复用缓存** ${cacheInfo.hits} 个响应（新写缓存 ${cacheInfo.misses ?? 0} 项）。缓存按"项"计、接口调用按"次"计，两个数本来就不相等：一项类目大盘可能含多次调用，类目走势 / 关键词详情 / 余额查询不走缓存。没重新取数的部分仍是缓存当天那份。`,
      '',
    );
  }
  // 数据自检（2026-12-01）：放在方案卡之前——先告诉读者"这份报告的哪些数是空的"，
  // 再看结论。一天里 4 个静默失败都是"数字不对/段落消失但不报错"，只能靠显式核对暴露。
  push(...renderHealth(dataHealth(report)));

  // 首单预算档（2026-12-08）：只压不松，三条线都是自定线；不写出来读者会以为跑的是默认档。
  if (m.budgetTier) {
    const t = m.budgetTier;
    push(
      `> 首单预算档：**${t.label}**（${t.rmb}）——首单 ≤$${t.capitalCapUsd}、评论 ≤${t.reviewMax}、重量 ≤${t.weightKgMax}kg、建议月广告 ≤$${t.adBudgetUsdPerMonth}/月。这是自定线，可用 --budget-tier 改；售价带不按档改，首单资金会先把贵的品卡掉。超档不剔除：评论超档降「待核」（看差评能否改良）、重量超档交履约费判、首单超档在行上标「可分批/降起订量」。`,
      '',
    );
  }

  // 缓存口径（2026-12-08）：默认不跨轮复用；显式 --cache 才复用。写清免得读者以为是旧数。
  if (m.cacheMode === 'fresh')
    push('> 本轮数据没有跨轮复用：默认每轮独立缓存目录（显式 --cache=<目录> 才复用）；同一次运行内的去重仍在。', '');
  if (m.fresh) push('> 本轮加了 --fresh：数据全部重新查了一遍，没有跨轮复用。', '');

  push('## 口径', '');
  // 方法论覆盖（2026-12-01 固化）：六个阶段逐个报状态。报告第一节就要说清"哪一步没做"，
  // 因为读者只会看到结论，不会知道这一步根本没跑。
  const method = m.methodology ?? null;
  if (Array.isArray(method) && method.length) {
    push('**方法论六步（本文按这个顺序做的）**', '');
    for (const s of method) {
      const mark = s.status === 'ok' ? '✓' : '⚠';
      push(
        `- ${mark} 第 ${s.id} 步「${s.name}」：${s.question}${s.status === 'ok' ? '' : `（缺数据：${s.missing.join('、')}——这一步只做了能做的部分）`}`,
      );
    }
    push('');
  }
  push(`- ${m.boardNote}`);
  if (Array.isArray(m.categories?.topNodesUsed) && m.categories.topNodesUsed.length > 0) {
    const extraDirs = Array.isArray(m.categories.directionsUsed) ? m.categories.directionsUsed : [];
    const extraPart = extraDirs.length ? ` + 跨行业补抽 ${extraDirs.length} 个方向词（${extraDirs.join('、')}）` : '';
    push(
      `- 选市场：日常安全行业直筛 ${m.categories.topNodesUsed.length} 个行业（${m.categories.topNodesUsed.join('、')}）${extraPart}，命中 ${m.categories.total} 个可用细分类目，按共识与发现层门禁剔除 ${m.categories.blacklisted} 个；蓝海分只用于排序。`,
    );
  } else if (m.categories?.broadPages > 0) {
    const extraDirs = Array.isArray(m.categories.directionsUsed) ? m.categories.directionsUsed : [];
    const extraPart = extraDirs.length ? ` + 跨行业补抽 ${extraDirs.length} 个方向词（${extraDirs.join('、')}）` : '';
    push(
      `- 选市场：全站蓝海直筛 ${m.categories.broadPages} 页${extraPart}，命中 ${m.categories.total} 个可用细分类目，按共识剔除 ${m.categories.blacklisted} 个；蓝海分只用于排序。`,
    );
  } else {
    push(
      `- 选市场：${m.directions.length} 个方向词（${m.directions.join('、')}）命中 ${m.categories.total} 个可用细分类目，按共识剔除 ${m.categories.blacklisted} 个；蓝海分只用于排序。`,
    );
  }
  push('- 判据只打标不否决：只有禁区（食品/儿童/带电等）例外。蓝海分不是机会的证明，是排序依据。');
  // 定位（2026-12-02）：把它能兑现的和不能兑现的分开写，别让排序顺序被当成推荐强度
  push(
    '- **本质是「筛 + 算」，不是「预测爆款」**：筛掉明显不能做的（有客观标准）、算清账（四则运算）。中间"谁比谁好"的排序（蓝海分、隐赚名次）**没有验证过**，只决定先看哪个，不代表更值得做。',
  );
  // 判据覆盖（2026-12-01）：缺哪几条必须写出来，否则"没数据"会被读成"没问题"
  const missCaps = missingCaps(m.caps);
  if (missCaps.length) {
    push(`- 本平台缺这些判据：${missCaps.join('、')}——对应位置显示「缺」或「没采到」，**缺不等于没问题**。`);
  }
  if (m.gapThresholds) {
    push(
      `- 分档线：主力 ≥${m.gapThresholds.main}pt、试款 ≥${m.gapThresholds.trial}pt；首单上限 $${m.capitalCapUsd ?? 500}（默认值，可 --main-gap-pt / --trial-gap-pt / --capital-cap 覆盖）。`,
    );
  }
  // Temu 结构性提醒（2026-12-01）：全托管/半托管的定价权与履约主体完全不同，混在一张表里比毛利是错的
  if (String(m.platform) === 'temu') {
    push(
      `- Temu：本轮托管模式筛选 = ${m.settings?.managed ?? 'all'}（all 表示没筛）。全托管（买手核价、平台定售价）与半托管（自主定价）**账完全不是一套**；没筛时看毛利必须分开。`,
    );
  }
  // 汇率必须带日期（2026-12-01）：以前只有一个 7.2，没人知道是哪天的
  // 过期提醒（2026-12-08）：不联网，只看写死的 asOf；超过 30 天就标出来，要准就更新
  // 汇率口径（2026-12-11）：只认实时汇率；没取到就写"算不出"，不拿固定假设顶
  const fxNow = cnyPerUsdNow();
  if (fxNow.value === null) {
    push(
      '- 成本换算：**没有实时汇率，CNY/USD 换算算不出**（要联网重跑）。人民币成本、到岸价、人民币上限这几栏留空，不用旧假设顶。',
    );
  } else {
    push(
      fxNow.live
        ? `- 成本换算：CNY/USD 按实时汇率 ${fxNow.value}（${fxNow.date ?? '当天'}，${fxNow.source}${fxNow.stale ? '，旧缓存' : ''}）。这是公开参考汇率，不是结汇价；下单前按银行成交价复核。`
        : `- 成本换算：CNY/USD 按调用方给的 ${fxNow.value}（不是实时汇率）。`,
    );
  }
  if (String(m.platform) === 'tiktok') {
    push(
      '- TikTok 成本：达人佣金行业口径 **10–30%**（开放计划 5–15%、重点计划 15–25%）、平台佣金 2–8%。**这两笔没进当前毛利模型**，看毛利要自己再扣。',
    );
  }
  push(`- ${m.rankNote}`, '');
}
