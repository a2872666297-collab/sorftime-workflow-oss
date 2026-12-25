// report-appendix.mjs — 报告渲染：剔除/异常类目、类目附录与各细分类目的品
import {caveatHintsOf, isMissing, round} from './rules.mjs';
import {sampleNote} from '../../analyzers/entry-headroom.mjs';
import {platformReportBrief} from './report-brief.mjs';
import {cell, list, table} from './report-common.mjs';

export function renderReportAppendix({report, m, push, labels, usd}) {
  if (report.blacklisted.length) {
    push('## 按共识直接剔除的细分类目（不看数据）', '');
    push(
      table(
        ['细分类目', '剔除原因'],
        report.blacklisted.slice(0, 25).map((x) => [x.name, x.reasons.join('；')]),
      ),
      '',
    );
    if (report.blacklisted.length > 25) push(`……另有 ${report.blacklisted.length - 25} 个，见 JSON。`, '');
  }

  if (report.failedDirections?.length) {
    push('## 取类目出错的方向词（本轮没看成）', '');
    for (const x of report.failedDirections) push(`- ${x.direction}：${x.error}`);
    push('');
  }

  // 本地模型从"不沾边"里捞回来的类目：必须单列。消费者看到它进了流程，得知道是谁放进去的
  if (report.rescued?.length) {
    push('## 🟢 本地模型从模糊匹配里捞回的类目（已进流程，请复核）', '');
    push('正则只判字面，这批是模型判"词面不同但确实是同一个方向"才放行的：', '');
    push(
      table(
        ['细分类目', '方向词', '模型给的理由'],
        report.rescued.map((x) => [x.name, x.direction ?? '', x.reason || '（没给）']),
      ),
      '',
    );
  }

  if (report.loose?.length) {
    push('## 平台模糊匹配带出来、和方向词不沾边的类目（不进流程）', '');
    push(
      table(
        ['细分类目', '方向词', '为什么不进'],
        report.loose.slice(0, 25).map((x) => [x.name, x.direction ?? '', x.reasons.join('；')]),
      ),
      '',
    );
    if (report.loose.length > 25) push(`……另有 ${report.loose.length - 25} 个，见 JSON。`, '');
  }

  // 蓝海分只决定"先验证哪几个类目"（预算有限时总得排个序），不是结论也不是名次。
  // 类目之间的名次在方案卡的「先看类目」表里，按容量/集中度/走势/进入余量逐维度给（2026-12-01 用户纠正）。
  push('## 细分类目（附录：初筛记录，按蓝海分排——蓝海分只用于决定先验证哪几个，不是结论）', '');
  push(
    table(
      [
        '细分类目',
        '蓝海分',
        '判定',
        '满足/不满足',
        '均价',
        '月销',
        'Top3品牌',
        '自营',
        '新品占比',
        '平均评论',
        '词数',
        '榜内条数',
      ],
      report.markets.map((x) => [
        x.name,
        cell(x.score),
        x.status === '候选' ? `候选（${x.passCount} 满 ${x.failCount} 缺 ${x.unknown.length}）` : x.status,
        `${x.passCount}/${x.failCount}`,
        usd(x.pass.find((p) => p.label === '均价')?.value ?? x.fail.find((f) => f.label === '均价')?.value),
        cell(x.pass.find((p) => p.label === '类目月销')?.value ?? x.fail.find((f) => f.label === '类目月销')?.value),
        cell(
          x.pass.find((p) => p.label === 'Top3 品牌份额')?.value ??
            x.fail.find((f) => f.label === 'Top3 品牌份额')?.value,
        ),
        cell(
          x.pass.find((p) => p.label === '平台自营份额')?.value ??
            x.fail.find((f) => f.label === '平台自营份额')?.value,
        ),
        cell(
          x.pass.find((p) => p.label === '近 3 个月新品占比')?.value ??
            x.fail.find((f) => f.label === '近 3 个月新品占比')?.value,
        ),
        cell(
          x.pass.find((p) => p.label === '类目平均评论')?.value ??
            x.fail.find((f) => f.label === '类目平均评论')?.value,
        ),
        x.keywordCount,
        x.rows,
      ]),
    ),
    '',
  );
  for (const x of report.markets) {
    const bad = [...x.fail.map((f) => f.detail ?? f.label), ...x.unknown.map((u) => `${u.label}没采到`)];
    const extraReport = x.platformReport
      ? `；${platformReportBrief(x.platformReport)}`
      : x.platformReportError
        ? `；平台直报没拿到：${x.platformReportError}`
        : '';
    if (bad.length)
      push(`- ${x.name}：${bad.join('；')}${x.regulated ? `；属${x.regulated}，禁区` : ''}${extraReport}`);
    else push(`- ${x.name}：全部判据满足${x.regulated ? `；但属${x.regulated}，禁区` : ''}${extraReport}`);
  }
  push('');

  if (!report.passed.length) {
    push(
      '## 各细分类目的品',
      '',
      '这一轮没有细分类目走到判品这一步（没有取到类目、全部是禁区或取数出错）。按方法，放宽取词或换市场，不要直接下"没有机会"的结论。',
      '',
    );
  } else {
    push('## 各细分类目的品（类目内排序，不跨类目比名次）', '');
  }
  for (const mk of report.passed) {
    push(`### ${mk.name}（蓝海分 ${cell(mk.score)}，满足 ${mk.passCount} 条 / 不满足 ${mk.failCount} 条）`, '');
    push(`用的词：${mk.keywords.map((k) => `「${k}」`).join('、')}；榜内合并 ${mk.rows} 条。`, '');
    // 卖家画像（2026-12-01）：seller_search 按节点查到的卖家结构，回答"大卖瓜分还是散户混战"
    if (mk.sellerProfile?.total) {
      const sp = mk.sellerProfile;
      const top = (sp.top ?? [])
        .filter((x) => x.name)
        .slice(0, 2)
        .map((x) => `${x.name}（${x.nationality ?? '?'}，类目 Top100 上榜 ${x.top100ProductCount ?? '?'} 个）`)
        .join('、');
      push(
        `卖家结构：本类目 Top100 里 ${sp.total} 家卖家，中国卖家按家数占 ${sp.chinaShareOfSellers ?? '?'}%` +
          (top ? `；头部 ${top}` : ''),
        '',
      );
    }
    if (mk.trendLine) push(`${mk.trendLine}。`, '');
    if (mk.patterns?.length) {
      push('这类目怎么读：', '');
      for (const line of mk.patterns) push(`- ${line}`, '');
    }
    // 进入余量（2026-11-27）：回答"我这种新面孔进得去吗"。
    // 跟"类目评论门槛高不高"（avgReviewMax）不是一回事，所以单独一行说清楚。
    if (mk.headroom?.pct !== null && mk.headroom?.pct !== undefined) {
      const tierLabel = {sealed: '被焊死', tight: '偏紧', workable: '有缝', open: '松'}[mk.headroom.tier] ?? '?';
      push(`进入余量：**${mk.headroom.pct}%（${tierLabel}）**——评论不多的品能分到这比例的类目月销。`, '');
      if (mk.headroom.note) push(`- ${mk.headroom.note}`, '');
      // 文案里的样本数从 HEADROOM_SAMPLE 读，别再写死——之前写死"13 个类目"，样本涨到 22 个就成了假话
      if (!mk.headroom.judged) push(`- 这一项默认不参与判定（${sampleNote()}），只作参考。`, '');
    }
    if (mk.seasonality) {
      const season = mk.seasonality;
      if (season.ok) {
        const flag = season.status === 'late' ? '⚠️ 来不及' : season.status === 'tight' ? '⚠️ 很紧' : '✅ 来得及';
        push(`${flag}（旺季 ${season.peakLabel}）：${season.note}`, '');
        push(
          `倒推时间线：最晚下单 ${season.timeline.mustOrder} → 发货 ${season.timeline.mustShip} → 到仓 ${season.timeline.mustArrive} → 上架 ${season.timeline.targetOnShelf}。`,
          '',
        );
      } else {
        push(`季节判断：${season.note}（原始旺季文本：${season.raw ?? '缺'}）`, '');
      }
    }
    push(
      table(
        [
          '判定',
          '来源',
          '名次',
          labels.id,
          '品型',
          '售价',
          '月销',
          '月销售额',
          '评论',
          '上架月',
          '评分',
          '广告费占比',
          '不满足',
          '原因',
        ],
        mk.products
          .slice(0, m.settings.showRows ?? 20)
          .map((p) => [
            p.verdict ?? '未判',
            list(p.sources ?? []),
            p.bestRank ?? p.salesRank ?? '',
            p.id,
            cell(p.productType, '未打标'),
            usd(p.price),
            cell(p.salesMonthly),
            usd(p.revenueMonthly),
            cell(p.reviewCount),
            cell(p.ageMonths),
            cell(p.star),
            isMissing(p.adShare) ? '缺' : `${round(p.adShare * 100)}%`,
            list(p.miss),
            list([...(p.hard ?? []), ...(p.pending ?? []), ...caveatHintsOf(p).map((h) => `⚠ ${h}`)]),
          ]),
      ),
      '',
    );
    const v = mk.verify ?? {};
    if (v.main) {
      push(`主词「${v.main}」（${v.by}）：CPC ${usd(v.cpc)}，购买转化率 ${cell(v.purchaseCvr)}%。`, '');
      if (v.groups?.length) {
        push(
          '关键词分组（本地模型）：' +
            v.groups
              .map(
                (g) =>
                  `${g.name}[${g.intent}] ${g.keywords.slice(0, 4).join(', ')}${g.keywords.length > 4 ? ' 等' : ''}`,
              )
              .join('；'),
          '',
        );
      }
    }
  }
}
