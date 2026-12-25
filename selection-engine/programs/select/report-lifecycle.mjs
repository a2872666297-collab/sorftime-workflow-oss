// report-lifecycle.mjs — 报告渲染：方案卡、本轮结论、候选池、最接近候选、准入四问与分层清单
import {caveatHintsOf, isMissing, round} from './rules.mjs';
import {describeWordSample} from './direction-words.mjs';
// 方案卡（2026-12-01）：同一批数据按"精铺/精品"两种打法各判一遍，出两张卡。
// 这里只调用，不重算——判据与渲染都在 card.mjs / knowledge/playbooks.mjs 里。
import {strategyCards, renderCards} from './card.mjs';
import {cnyPerUsdNow} from '../../economics/config.mjs';
import {
  ACTION_LABELS,
  LAYER_GROUPS,
  PENDING,
  actionOf,
  candidateRows,
  capitalOf,
  cell,
  exitRulesLine,
  fieldOf,
  idOf,
  layerKeyOf,
  list,
  numOf,
  oneLine,
  stageOf,
  table,
  textOf,
  truncate,
} from './report-common.mjs';

export function renderReportLifecycle({report, m, push, labels, usd}) {
  // 方案卡（2026-12-01）：卖家要的是"我这个打法能做的品 + 数据支撑"，不是"评分最高的品"。
  // 放在口径之后、结论之前：先给人能做什么，再看这周动作与明细。
  // 只在有候选行时渲染；一个候选都没有时，卡是空的，没有信息量。
  // 注意：这里不能用 lifecycleRows——它在本段之后才声明（const 有 TDZ，会直接抛错）。
  // 非亚马逊平台跑完以后 candidates 是空的、结果在 picklist 里（2026-12-01 实测），两个都认。
  const cardRows =
    Array.isArray(report.candidates) && report.candidates.length
      ? report.candidates
      : Array.isArray(report.picklist)
        ? report.picklist
        : [];
  if (cardRows.length) {
    push(...renderCards(strategyCards(report), {currency: labels.currency, platform: m.platform}));
  }

  // 生命周期层（2026-11-30）：卖家只看三件事——这周上新几个、加注几个、砍几个。
  // 数量优先用程序算好的 summary.ops，没有就数候选行里写了的动作；一个动作都没写就"待核"。
  const lifecycleRows = candidateRows(report);
  const opsSummary = report.summary?.ops ?? null;
  const actioned = lifecycleRows.map((c) => ({row: c, action: actionOf(c)}));
  const knownActioned = actioned.filter((x) => x.action && x.action.kind);
  const withoutAction = actioned.length - knownActioned.length;
  push('## 本轮结论', '');
  push('只看三件事：这周上新几个、加注几个、砍几个。动作与退出线都来自候选行写入的值，本报告不重算。', '');
  const conclusion = (title, kind, countKey) => {
    push(`### ${title}`, '');
    const items = knownActioned.filter((x) => x.action.kind === kind);
    const fromOps = numOf(opsSummary?.[countKey]);
    const count = fromOps ?? (knownActioned.length ? items.length : null);
    if (!lifecycleRows.length) {
      push('本轮没有候选行，数量待核。', '');
    } else if (count === null) {
      push('数量待核：本轮候选行没有写入动作。', '');
    } else {
      push(`本轮 ${count} 个${withoutAction ? `（另有 ${withoutAction} 个候选行没写动作，未计入）` : ''}。`, '');
    }
    if (!items.length) {
      push('本轮无。', '');
      return;
    }
    // 一次列 40 多个品、每个还带 6 条退出线，报告会变成刷屏；结论区只给前 10 个，明细看分层清单。
    for (const {row, action} of items.slice(0, 10)) {
      push(
        `- ${idOf(row)}：${oneLine(action.reason ?? '理由待核')}；退出线：${exitRulesLine(fieldOf(row, 'exitRules'))}`,
      );
    }
    if (items.length > 10) push(`- ……另有 ${items.length - 10} 个，见下方分层清单与 JSON。`);
    push('');
  };
  conclusion('该上新', 'new', 'newCount');
  conclusion('该加注', 'scale', 'scaleCount');
  conclusion('该砍', 'cut', 'cutCount');

  // 交付物本体：先给能做的品，再给过程
  const s = report.summary ?? {};
  const verdicts = s.byVerdict ?? {};
  // 这一段叫"本轮能做的品"，可它判的是**本条预设的硬线**，
  // 而方案卡判的是**每个打法各自的线**（铺货/精铺/精品/品牌化的线比预设线多）。
  // 两个数打架（预设说可做 5、四个打法都说 0 能做）时，读者只会觉得程序自相矛盾。
  // 所以标题写清口径，不再让两种"能做"混在一起。
  push('## 候选池（按本条预设的硬线判，不等于某个打法能做）', '');
  const sourceLabel = m.sourceLabel ?? '';
  push(
    `货源：${sourceLabel}。${m.sourceNote ?? ''}` +
      `跨 ${cell(s.markets)} 个细分类目（候选 ${cell(s.candidateMarkets)} 个）、${cell(s.rows)} 条榜内行；` +
      `可做 ${cell(verdicts.可做)}、待核 ${cell(verdicts.待核)}、不做 ${cell(verdicts.不做)}；其中往轮没选过 ${cell(s.unseen)} 个。`,
    '',
  );
  // 深挖结论回写（2026-11-30）：浅层"可做"不是最终结论，深挖后可能只剩打不正
  if (s.afterDeep && Object.keys(s.afterDeep).length) {
    push(
      `深挖后：${Object.entries(s.afterDeep)
        .map(([k, v]) => `${k} ${v} 个`)
        .join('、')}——以深挖结论为准，上面的浅层判定只是入选池。`,
      '',
    );
  }
  const usedWords = (m.directionsUsed ?? m.directions ?? []).map((w) => String(w));
  push(
    `种子 ${m.seed}；方向词实际用了 ${usedWords.length} 个${
      m.directionSample
        ? `（${describeWordSample(m.directionSample)}。${
            // "今天翻过的词会少抽"只有亚马逊的抽法才成立（它查"最近翻过"表）；非亚马逊的验证词库是换种子换一批
            m.directionSample.platform && String(m.directionSample.platform).toLowerCase() !== 'amazon'
              ? '同一种子配同一份词库能复现，换种子换一批，词库重算后批次会变'
              : '同一天再跑同一个种子，今天翻过的词会少抽、批次会变'
          }；要原样复现就把这批词用 --directions 传回来。这批词：${usedWords.join('、')}）`
        : ''
    }；` +
      (m.salesPaging === 'single'
        ? '畅销榜一次回全部（Top100），没有起页轮换。'
        : '畅销榜起页按类目与种子轮换（每类目读到的是该带上不同的一段）。'),
    '',
  );
  const picks = (report.picklist ?? []).filter((x) => x.verdict !== '不做');
  if (picks.length) {
    push(
      table(
        [
          '判定',
          '细分类目',
          labels.id,
          '品型',
          '售价',
          '月销',
          '月销售额',
          '评论',
          '上架月',
          '广告费占比',
          `${labels.fulfillment}占比`,
          '1688天花板(按现价，拿货+头程)',
          '低评高销',
          '来源',
          '往轮',
          '原因',
        ],
        picks
          .slice(0, m.settings.showRows ?? 20)
          .map((p) => [
            p.verdict,
            p.market,
            p.id,
            cell(p.productType, '未打标'),
            usd(p.price),
            cell(p.salesMonthly),
            usd(p.revenueMonthly),
            cell(p.reviewCount),
            cell(p.ageMonths),
            isMissing(p.adShare) ? '缺' : `${round(p.adShare * 100)}%`,
            isMissing(p.fulfillmentShare) ? '缺' : `${round(p.fulfillmentShare * 100)}%`,
            cell(p.targetCost?.line, '缺'),
            p.hidden?.pass === true ? '是' : p.hidden?.pass === false ? '否' : '缺',
            list(p.sources),
            p.seenBefore ? `选过（${p.seenBefore.firstDay ?? '?'}）` : '新',
            list([...(p.hard ?? []), ...(p.pending ?? []), ...caveatHintsOf(p).map((h) => `⚠ ${h}`)]),
          ]),
      ),
      '',
    );
    if (picks.some((p) => p.targetCost?.ok)) {
      const fxHere = cnyPerUsdNow();
      push(
        `> 1688 天花板口径：按售价 − 官方佣金 − 实测履约费（未取到时已标「未扣履约费」）− 退货损耗 − 情景预留倒推，汇率${fxHere.value === null ? '**没取到实时汇率，人民币上限算不出（要联网重跑）**' : `按 ${fxHere.live ? `实时 ${fxHere.value}（${fxHere.date ?? ''}）` : `调用方给的 ${fxHere.value}`}`}；**常规**=假设广告 25%+目标净利 15%，**轻广**=假设广告 15%+目标净利 15%（均含头程，换假设结果会变）。`,
        '',
      );
    }
    const over = picks.length - (m.settings.showRows ?? 20);
    if (over > 0) push(`……另有 ${over} 个可做/待核的品，见 JSON 的 picklist。`, '');
    // 时间轴（2026-11-30）：日销快照走势。口径是"月销快照"，不是"当天卖了多少"。
    const withTrend = picks.filter((p) => p.trendLine);
    if (withTrend.length) {
      push('趋势备注：', '');
      for (const p of withTrend.slice(0, m.settings.showRows ?? 20)) {
        push(`- ${p.id}：${p.trendLine}${p.trendDowngrade ? `（${p.trendDowngrade}，已降为待核）` : ''}`);
      }
      push('');
    }
  } else {
    push(
      '这一轮没有品通过全部硬线。先看下方「最接近的候选」（只差 1–2 条自定线），确认哪条自定线可以放宽，不要直接下"没有机会"。',
      '',
    );
  }

  // 最接近的候选（2026-12-02）：保底端上桌，把"只差 1–2 条自定线、未踩红线"的品和倒推拿货价一起摆给卖家拍板
  const near = Array.isArray(report.nearMisses) ? report.nearMisses : [];
  if (near.length) {
    push('## 最接近的候选（只差 1–2 条自定线，供人工拍板）', '');
    push(
      '以下商品**未踩共识红线、也非已知大牌**，只是卡在 1–2 条自定线（如价格带/月销额/履约占比）上；先看短板能否接受，再拿右侧天花板去 1688 问价。',
      '',
    );
    push(
      table(
        [
          '细分类目',
          labels.id,
          '品型/标题',
          '售价',
          '月销',
          '月销售额',
          '评论',
          '评分',
          '1688天花板(按现价，拿货+头程)',
          '只差哪条线',
        ],
        near
          .slice(0, m.settings.showRows ?? 10)
          .map((p) => [
            p.market,
            p.id,
            cell(p.productType, truncate(p.title ?? '', 28)),
            usd(p.price),
            cell(p.salesMonthly),
            usd(p.revenueMonthly),
            cell(p.reviewCount),
            cell(p.star),
            cell(p.targetCost?.line, '缺'),
            list(p.hard),
          ]),
      ),
      '',
    );
  }

  // 准入四问（2026-12-02）：钱/证/牌/货。接进流程后每个候选都带 admission.line。
  const admitted = [...(report.candidates ?? []), ...(report.picklist ?? [])].filter((x) => x?.admission?.line);
  if (admitted.length) {
    push('## 准入四问（钱 / 证 / 牌 / 货）', '');
    const seen = new Set();
    for (const c of admitted) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      push(`- ${c.id}：${c.admission.line}`);
    }
    push(
      ...(admitted.some((c) => c?.decision?.admissionBlocked)
        ? ['', '其中标"不做"的，是被准入挡下的，不是品级判死。']
        : []),
    );
    push('');
  }

  // 分层清单（2026-11-30）：按候选行自带的 layer 分四组；没写 layer 的单独归"待核"。
  // 资金占用与回本只渲染 capital 里写了的数，不在这里按售价或订单量折算。
  const moneyOrPending = (v) => (numOf(v) === null ? PENDING : `${labels.currency}${round(v, 2)}`);
  const monthsOrPending = (v) => (numOf(v) === null ? PENDING : `${round(v, 1)} 个月`);
  push('## 分层清单', '');
  push('按候选行自带的 layer 分组：core→核心层、secondary→次要层、test→测试层；没写 layer 的单独归"待核"。', '');
  const byLayer = new Map(LAYER_GROUPS.map(([key]) => [key, []]));
  for (const c of lifecycleRows) byLayer.get(layerKeyOf(c)).push(c);
  const showRows = m.settings.showRows ?? 20;
  for (const [key, label] of LAYER_GROUPS) {
    const group = byLayer.get(key);
    push(`### ${label}（${group.length} 个）`, '');
    if (!group.length) {
      push('本轮无。', '');
      continue;
    }
    push(
      table(
        [labels.id ?? '编号', '细分类目', '售价', '阶段', '动作', '资金占用', '回本', '退出线', '结论有效期'],
        group.slice(0, showRows).map((c) => {
          const action = actionOf(c);
          const capital = capitalOf(c);
          return [
            idOf(c),
            textOf(fieldOf(c, 'market')) ?? textOf(fieldOf(c, 'marketName')) ?? PENDING,
            numOf(c.price) === null ? PENDING : usd(c.price),
            stageOf(c),
            action?.kind ? ACTION_LABELS[action.kind] : PENDING,
            moneyOrPending(capital.cashRequiredUsd ?? fieldOf(c, 'cashRequiredUsd')),
            monthsOrPending(capital.paybackMonths),
            exitRulesLine(fieldOf(c, 'exitRules')),
            textOf(fieldOf(c, 'validUntil')) ?? PENDING,
          ];
        }),
      ),
      '',
    );
    if (group.length > showRows) push(`……另有 ${group.length - showRows} 个，见 JSON。`, '');
  }
  push(
    '口径：资金占用 = capital.cashRequiredUsd，回本 = capital.paybackMonths，退出线 = exitRules 压成一句；' +
      '没写的写"待核"，不按 0 或惯例天数补。现金周期（capital.cashCycleDays）只留在原始 JSON 里，不折算成回本。',
    '',
  );
}
