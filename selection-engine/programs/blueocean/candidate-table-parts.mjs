// candidate-table-parts.mjs — 蓝海“候选品”一节的共用渲染件（blueocean.md 与运行报告两套渲染原来各写一份）。
// 只做纯渲染：输入 picks，输出 Markdown 行；不改候选、不读文件、不花积分。
import {weightTrio} from './report.mjs';
import {revenueFootnote} from './revenue-view.mjs';
import {stageReviewLines} from './stage-review.mjs';

export const CANDIDATE_TABLE_HEADER_LINES = [
  '| # | 等级 | 已核实结论 / 证据缺口 | 最弱项（离线的余量） | ASIN | 品 | 类目 | 售价 | 月销 | 月销额 | 评论 | 评分 | 上架月数 | 品牌 | 类目同比 | 履约占比 | 广告占比 | 广告账 | 账 | 商标版权 | 红旗 | 专利命中 | 外观 | 单品季节 | 往轮 |',
  '| ---: | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- | --- | --- | ---: | ---: | --- | ---: | --- |',
];

/** 主表之后的共用段落：口径脚注、入口计费重、阶段复查、兜底来源备注。 */
export function candidateDetailLines(picks) {
  const L = [];
  L.push('', ...revenueFootnote(picks));
  const wtRows = picks.map((p) => ({p, text: weightTrio(p)})).filter((x) => x.text);
  if (wtRows.length) {
    L.push('', '**入口计费重（头程口径，÷6000 是假设，以货代报价为准）**：');
    for (const {p, text} of wtRows) L.push(`- ${p.asin}：${text}`);
  }
  L.push(...stageReviewLines(picks));
  if (picks.some((p) => (p.adShareSource && p.adShareSource.source === 'keyword_detail') || p.weightSource)) {
    L.push('', '**兜底来源备注**：');
    for (const p of picks) {
      if (p.adShareSource && p.adShareSource.source === 'keyword_detail')
        L.push(
          '- ' +
            p.asin +
            '：主词广告占比换源 keyword_detail（主词「' +
            p.adShareSource.keyword +
            '」，cpc ' +
            p.adShareSource.cpc +
            '，购买转化率 ' +
            p.adShareSource.purchaseCvr +
            '%）',
        );
      if (p.weightSource && p.weightSource.source === 'product_content_item_weight')
        L.push(
          '- ' +
            p.asin +
            '：重量来自 listing 属性 Item Weight（' +
            (p.weightSource.rawText || '') +
            (p.weightSource.itemCount > 1 ? ' ÷ ' + p.weightSource.itemCount + ' 件' : '') +
            '）',
        );
    }
  }
  return L;
}

/** 多子体候选代表子体表；没有多子体返回空数组。 */
export function multiChildSectionLines(picks, title) {
  const multiChild = picks.filter((p) => p.salesChild);
  if (!multiChild.length) return [];
  const L = [
    '',
    title,
    '',
    '| ASIN | 代表子体 | 规格 | 子体月销 | 口径 | 查了几个/共几个 |',
    '| --- | --- | --- | ---: | --- | ---: |',
  ];
  for (const p of multiChild) {
    const c = p.salesChild;
    L.push(
      `| ${p.asin} | ${c.asin} | ${c.property ?? '缺'} | ${c.monthlySales}${c.zeroDemand ? '（已知零需求）' : ''} | ${c.caliberLabel ?? '缺'} | ${c.childrenChecked ?? '?'}/${c.childrenTotal ?? '?'} |`,
    );
  }
  return L;
}

/** 同款/专利两件事表；没有数据返回空数组。patentText 决定专利结论单元格，note 是表尾口径说明。 */
export function sameGoodsSectionLines(picks, {patentText, note}) {
  if (!picks.some((p) => p.sameGoods || p.patentRisk)) return [];
  const L = [
    '',
    '**入口与候选核过的两件事**（同款强度、专利法律状态；已核实硬失败才淘汰，未核部分写等级缺口）：',
    '',
    '| # | ASIN | 同款数 | 同款最高评论 | 近一年卖得动的同款 | 专利命中 | 核了几件 | 专利结论 |',
    '| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  let i = 0;
  for (const p of picks) {
    i += 1;
    const sg = p.sameGoods;
    L.push(
      `| ${i} | ${p.asin} | ${sg ? sg.n : '判不了'} | ${sg && sg.maxReviews != null ? sg.maxReviews : '缺'} | ${sg ? sg.freshSelling : '缺'} | ${p.patentHits ?? '没查'} | ${p.patentRisk ? p.patentRisk.verified : 0} | ${patentText(p)} |`,
    );
  }
  L.push('', note, '');
  return L;
}
