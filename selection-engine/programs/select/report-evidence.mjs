// report-evidence.mjs — 报告渲染：深挖复核与改款线索
import {PENDING, cell, idOf, numOf, oneLine, table} from './report-common.mjs';

export function renderReportEvidence({report, push, labels}) {
  // 深挖复核（2026-12-01）：关键词走势/长尾/广告、多平台是否也在卷、1688 多源报价离散、专利法律状态。
  // 只渲染检查过的品；缺哪项写"待核"，不拿空值当结论。
  const reviewed = (report.finalists ?? []).filter(
    (c) => c?.keywordDeep || c?.crossPlatform || c?.supplyCompare || c?.patentLegal || c?.deepCheckError,
  );
  if (reviewed.length) {
    push('## 深挖复核（关键词 / 多平台 / 货源 / 专利）', '');
    push('只查了最靠前的几个品；每项都是外部数据，缺数据写「待核」，不当结论。', '');
    const kwCell = (c) => {
      if (!c.keywordDeep) return PENDING;
      const k = c.keywordDeep;
      return `${k.verdict?.level ?? '?'} / CPC ${k.cpcTrend?.direction ?? '?'} / 长尾 ${k.longTail?.count ?? '?'}`;
    };
    const cpCell = (c) => {
      if (!c.crossPlatform) return PENDING;
      if (c.crossPlatform.verdict === 'also-crowded') return '多平台也在卷';
      if (c.crossPlatform.verdict === 'only-amazon') return '只在 Amazon 多见';
      return PENDING;
    };
    const scCell = (c) => {
      if (!c.supplyCompare) return PENDING;
      const v = c.supplyCompare.verdict?.verdict ?? '?';
      const d = c.supplyCompare.spread?.pctDiff;
      return typeof d === 'number' ? `${v}（价差 ${Math.round(d)}%）` : v;
    };
    const plCell = (c) => {
      if (!c.patentLegal) return PENDING;
      const pl = c.patentLegal;
      return `${pl.verdict ?? '?'}（有效 ${pl.active ?? 0}/过期 ${pl.expired ?? 0}/未核 ${pl.unknown ?? 0}）`;
    };
    push(
      table(
        [labels.id, '关键词', '多平台', '货源', '专利'],
        reviewed.map((c) => [idOf(c), cell(kwCell(c)), cell(cpCell(c)), cell(scCell(c)), cell(plCell(c))]),
      ),
      '',
    );
    const errs = reviewed.filter((c) => c.deepCheckError);
    if (errs.length)
      push(
        '另有 ' +
          errs.length +
          ' 个品复核中断：' +
          errs.map((c) => idOf(c) + '（' + oneLine(c.deepCheckError) + '）').join('、') +
          '。',
        '',
      );
  }

  // 改款线索（2026-11-30）：差评主题 → 可改方向。方向来自映射表，不是改款方案。
  const diffChecked = (report.finalists ?? []).filter((c) => c?.differentiation);
  const diffRows = diffChecked.filter(
    (c) => c.differentiation.ok === true && (c.differentiation.hints?.length ?? 0) > 0,
  );
  const diffNoData = diffChecked.filter((c) => c.differentiation.ok !== true).length;
  if (diffChecked.length) {
    push('## 改款线索（差评主题 → 可改方向）', '');
    push('从"用户抱怨最多的主题"归纳，方向来自固定映射表，不是改款方案；样本薄的品别当结论。', '');
    if (diffRows.length) {
      push(
        table(
          [labels.id, '抱怨 TOP（提及数）', '可改方向', '样本'],
          diffRows.map((c) => {
            const d = c.differentiation;
            const complaints = (d.complaints ?? [])
              .map((x) => `${cell(x.topic, PENDING)}${typeof x.negative === 'number' ? `(${x.negative})` : ''}`)
              .join(' / ');
            const hints = (d.hints ?? []).map((h) => h.action).join('；');
            return [
              idOf(c),
              cell(complaints, PENDING),
              cell(hints, PENDING),
              d.thinSample ? `样本薄（提及 ${numOf(d.totalMentions) ?? '?'}）` : '可用',
            ];
          }),
        ),
        '',
      );
      if (diffNoData) push(`另有 ${diffNoData} 个品没拉到评论主题（product_customers_say 无返回），改款线索待核。`, '');
    } else {
      push(
        diffNoData
          ? `这一轮 ${diffNoData} 个品都没拉到评论主题（product_customers_say 无返回）：改款线索待核，不是"没有抱怨"。`
          : '拉到了评论主题，但没有命中映射表里的维度：只说明这些抱怨暂无可执行方向，不代表没问题。',
        '',
      );
    }
  }
}
