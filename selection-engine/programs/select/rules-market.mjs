// rules-market.mjs — 类目蓝海判定、品级打标与类目蓝海分（2026-12-18 由 rules.mjs 拆出，F-008）。
import {PET} from './category-rules.mjs';
import {NARROW, REGULATED, isMissing, pos, round} from './rules-data.mjs';
import {isBalancedPeakText} from './rules-categories.mjs';
// 失败模式（2026-11-27 接入）：把"看到信号想到原因"这一步固化，避免报告只剩数字。
// 纪律：这一层只产出"怎么读这些数"，**绝不进 stop**——归因是假设，裁决权不在这儿。
import {explainPatterns, renderPatternNotes} from '../../knowledge/failure-patterns.mjs';
// 时间与钱（2026-11-27 接入）：季节品要能回答"现在下单赶不赶得上"，回款要按三段链路算。
import {parsePeakMonths, peakFeasibility} from '../../knowledge/planning-lead-times.mjs';

/**
 * 细分类目的蓝海判定：**不打一票否决**。
 * 大类目层面几乎全是不合格（亚马逊太卷），真正要找的是细分类目里的缝；
 * 所以这里只逐条标"满足 / 不满足 / 没采到"，外加蓝海分，最后按分排序取前面几个，
 * 被排掉的、缺数据的都原样留在报告里，不悄悄丢。
 * 唯一的硬规则是禁区（食品/儿童/带电等，判据里"首单前不能要认证"）。
 */
export function narrowMarket(rec, members, narrow = NARROW.market, opts = {}) {
  const d = rec?.demand ?? {};
  const c = rec?.competition ?? {};
  const q = rec?.quality ?? {};
  const sym = narrow.symbol ?? '$';
  const tests = [
    [
      '均价',
      d.avgPrice,
      (v) => (narrow.priceMin === null || v >= narrow.priceMin) && (narrow.priceMax === null || v <= narrow.priceMax),
      (v) => `${sym}${round(v, 2)} 不在 ${narrow.priceMin ?? 0}–${narrow.priceMax ?? '不限'}`,
    ],
    [
      '类目月销',
      d.monthlySalesVolume,
      (v) => v >= narrow.monthlySalesMin,
      (v) => `${v} 低于 ${narrow.monthlySalesMin}`,
    ],
    [
      'Top3 品牌份额',
      c.top3BrandShare,
      (v) => v <= narrow.top3BrandMax,
      (v) => `${round(v)}% 超过 ${narrow.top3BrandMax}%`,
    ],
    [
      'Top3 产品份额',
      c.top3ProductShare,
      (v) => v <= narrow.top3ProductMax,
      (v) => `${round(v)}% 超过 ${narrow.top3ProductMax}%`,
    ],
    [
      '平台自营份额',
      c.amazonOwnedShare,
      (v) => v <= narrow.amazonOwnedMax,
      (v) => `${round(v)}% 超过 ${narrow.amazonOwnedMax}%`,
    ],
    // category_report 的 return_rate 实测 0 表示没采到
    [
      '退货率',
      pos(q.returnRate),
      (v) => v <= narrow.returnRateMax,
      (v) => `${round(v)}% 超过 ${narrow.returnRateMax}%`,
    ],
    // 下面三项在 category_search_from_product_name 里，由 fetchMarket 的 withSearch 那一步合并进来
    ['类目平均评论', c.avgReviewCount, (v) => v <= narrow.avgReviewMax, (v) => `${v} 超过 ${narrow.avgReviewMax}`],
    [
      '中国卖家占比',
      c.chinaSellerShare,
      (v) => v <= narrow.chinaSellerMax,
      (v) => `${round(v)}% 超过 ${narrow.chinaSellerMax}%`,
    ],
    [
      '近 3 个月新品占比',
      c.newProduct3mShare,
      (v) => v >= narrow.newShareMin,
      (v) => `${round(v)}% 低于 ${narrow.newShareMin}%`,
    ],
  ];
  // 进入余量（2026-11-27 接）：评论不多的品能分到类目月销的多少。
  // 这是"我这种新面孔进得去吗"，跟 avgReviewMax（"类目评论门槛高不高"）问的不是一件事。
  // 默认不判（headroomMin=null）：样本导出的档位线，不够格在所有预设上一票否决类目。
  // ⚠️ 必须加在 `tests` 数组上、**在 items 算出来之前**，否则等于死代码：
  //    真跑预设 19 时一个 6.4% 的被焊死类目照样"满足"，报告里却看不出来。
  if (narrow.headroomMin !== null && narrow.headroomMin !== undefined) {
    tests.push([
      '进入余量',
      c.reviewHeadroomPct,
      (v) => v >= narrow.headroomMin,
      (v) => `${round(v)}% 低于 ${narrow.headroomMin}%（评论不多的品分不到量，进去只能捡渣）`,
    ]);
  }
  const items = tests.map(([label, value, ok, detail]) => {
    if (isMissing(value)) return {label, value: null, status: 'unknown'};
    return ok(value)
      ? {label, value: round(value), status: 'pass'}
      : {label, value: round(value), status: 'fail', detail: detail(value)};
  });
  // 类目的新品占比没取到时，退一步用榜内近 3 个月上架的占比代理，标签里写明是代理；类目大盘整个没取到就不判
  const ages = (members ?? []).map((r) => r.ageMonths).filter((a) => !isMissing(a));
  const poolNewShare = ages.length ? round((ages.filter((a) => a < 3).length / ages.length) * 100) : null;
  if (rec && isMissing(c.newProduct3mShare)) {
    const label = '榜内近 3 个月上架占比（代理）';
    items.push(
      isMissing(poolNewShare)
        ? {label, value: null, status: 'unknown'}
        : poolNewShare >= narrow.newShareMin
          ? {label, value: poolNewShare, status: 'pass'}
          : {label, value: poolNewShare, status: 'fail', detail: `${poolNewShare}% 低于 ${narrow.newShareMin}%`},
    );
  }
  const isPet = PET.test(String(rec?.name ?? ''));
  const regulated = REGULATED.find(
    ([label, re]) => re.test(String(rec?.name ?? '')) && !(isPet && label === '儿童用品'),
  );
  const allowRegulated = opts.allowRegulated === true;
  const pass = items.filter((x) => x.status === 'pass');
  const fail = items.filter((x) => x.status === 'fail');
  const unknown = items.filter((x) => x.status === 'unknown');
  // 类目级信号归因（2026-11-27 接入）：解释这组结构意味着什么。
  // 只出"怎么读"，不改 status——解释层不参与裁决，禁区和硬线照旧在 tests 里判。
  const {hits: gapHits, alternatives: gapAlts} = explainPatterns({
    marketSales: d.monthlySalesVolume,
    top3BrandShare: c.top3BrandShare,
    top3ProductShare: c.top3ProductShare,
    amazonOwnedShare: c.amazonOwnedShare,
    chinaSellerShare: c.chinaSellerShare,
    newShare: c.newProduct3mShare,
    brandCount: c.brandCount,
    avgPrice: d.avgPrice,
    returnRate: pos(q.returnRate),
  });
  const patterns = renderPatternNotes({
    hits: gapHits.slice(0, 2),
    alternatives: gapHits.length <= 1 ? gapAlts : [],
  });

  // 季节品赶不赶得上（2026-11-27 接入；2026-12-03 修"均衡"误判）：
  // 平台给"均衡"表示全年平稳无淡旺季，不是季节品——以前 Boolean("均衡") 把全年款标成了 seasonal=true，
  // 还报"旺季月份没解析出"。只有真给出具体旺季月/季度时才算季节品并倒推下单日。
  let seasonality = null;
  const peakText = rec?.platformPeakSeason ?? null;
  const balancedPeak = isBalancedPeakText(peakText);
  const isSeasonal = Boolean(peakText && !balancedPeak);
  if (peakText && !balancedPeak) {
    const months = parsePeakMonths(peakText);
    if (!months.length) {
      seasonality = {
        ok: false,
        raw: String(peakText).slice(0, 60),
        note: '旺季月份没解析出（接口给的是文本），赶不赶得上判不了',
      };
    } else {
      const today = opts.today instanceof Date ? opts.today : new Date();
      const currentMonth = today.getMonth() + 1;
      // 找"还未来的最近旺季月"；都在过去就用第一个（peakFeasibility 内部会推到明年）
      const nextPeak = months.find((m) => m > currentMonth) ?? months[0];
      const f = peakFeasibility({peakMonth: nextPeak, today});
      seasonality = f.ok
        ? {raw: String(peakText).slice(0, 60), months, ...f}
        : {ok: false, raw: String(peakText).slice(0, 60), note: f.note};
    }
  }

  return {
    name: rec?.name ?? null,
    nodeId: rec?.id !== null && rec?.id !== undefined ? String(rec.id) : null,
    // 只有盲扫模式下的禁区是硬规则；卖家点名选该行业或放开全品类时，照常作为候选分析并附合规提示
    status: !rec ? '未取到' : regulated && !allowRegulated ? '禁区待确认' : '候选',
    pass,
    fail,
    unknown,
    patterns,
    seasonality,
    // 进入余量：评论不多的品能分到多少类目月销（2026-11-27）。默认不参与 pass/fail 计数，
    // 但一定带进报告——它回答的是"我这种新面孔进得去吗"，avgReviewMax 回答不了。
    headroom: {
      pct: !isMissing(c.reviewHeadroomPct) ? round(c.reviewHeadroomPct) : null,
      tier: c.reviewHeadroomTier ?? null,
      note: c.reviewHeadroomNote ?? null,
      judged: narrow.headroomMin !== null && narrow.headroomMin !== undefined,
    },
    passCount: pass.length,
    failCount: fail.length,
    blueOcean: rec ? marketScore(rec, narrow) : null,
    newProduct3mShare: round(c.newProduct3mShare),
    poolNewShare,
    regulated: regulated ? regulated[0] : null,
    returnRate: pos(q.returnRate),
    seasonal: isSeasonal,
  };
}
/**
 * 品级收窄：只打标，不删行。满足、不满足、未知各一串。
 * 排除清单里现在能判的只有"捆绑套餐"（价格不到类目均价一半且评分低于 4.0）；
 * 促销冲榜要走势数据、专利雷区要查专利，这两条到深挖一步才判。
 */
export function flagProduct(row, {avgPrice = null, narrow = NARROW.product} = {}) {
  const tests = [
    [
      '售价',
      row.price,
      (v) => (narrow.priceMin === null || v >= narrow.priceMin) && (narrow.priceMax === null || v <= narrow.priceMax),
      (v) => `${narrow.symbol ?? '$'}${round(v, 2)} 不在 ${narrow.priceMin ?? 0}–${narrow.priceMax ?? '不限'}`,
    ],
    ['评论数', row.reviewCount, (v) => v <= narrow.reviewMax, (v) => `${v} 超过 ${narrow.reviewMax}`],
    [
      '月销',
      row.salesMonthly,
      (v) => v >= narrow.salesMin && v <= narrow.salesMax,
      (v) => `${v} 不在 ${narrow.salesMin}–${narrow.salesMax}`,
    ],
    ['评分', row.star, (v) => v >= narrow.starMin, (v) => `${v} 低于 ${narrow.starMin}`],
    // 隐赚榜里也会混进老品（实测 Container Sets 那批上架 39–54 个月）；黑马按判据看 3–12 个月
    [
      '上架月数',
      row.ageMonths,
      (v) => v >= (narrow.ageMonthsMin ?? 3) && v <= (narrow.ageMonthsMax ?? 12),
      (v) => `${round(v)} 个月不在 ${narrow.ageMonthsMin ?? 3}–${narrow.ageMonthsMax ?? 12}`,
    ],
  ];
  const meet = [];
  const miss = [];
  const unknown = [];
  for (const [label, value, ok, detail] of tests) {
    if (isMissing(value)) unknown.push(`${label}没采到`);
    else if (ok(value)) meet.push(label);
    else miss.push(detail(value));
  }
  const notes = [];
  if (!isMissing(row.reviewCount) && row.reviewCount < narrow.reviewComfort)
    notes.push(`评论少于 ${narrow.reviewComfort}，新手友好`);
  if (
    !isMissing(avgPrice) &&
    !isMissing(row.price) &&
    row.price < avgPrice * 0.5 &&
    !isMissing(row.star) &&
    row.star < 4
  ) {
    notes.push('价格不到类目均价一半且评分低于 4.0，疑似捆绑套餐');
  }
  if (row.tag?.isPartOrAccessory === true) notes.push('本地模型判断是配件或替换件，需人工确认');
  if (row.tag?.isMultipack === true) notes.push('多件装，整包与单件口径要分开算');
  return {meet, miss, unknown, notes};
}

/**
 * 细分类目的蓝海分（只用于排序，不删行）。权重取自《选品判据-中小卖家》：
 * 需求 25、新品 25、可进入 40（品牌集中 20 + 自营 10 + 评论门槛 10）、价格带 10。
 * 缺数据的项按 0 计（宁可低估，不虚高）。
 */
export function marketScore(rec, narrow = NARROW.market) {
  const d = rec?.demand ?? {};
  const c = rec?.competition ?? {};
  const lin = (v, lo, hi) => (isMissing(v) ? null : Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
  const inv = (v, lo, hi) => {
    const x = lin(v, lo, hi);
    return x === null ? null : 1 - x;
  };
  const parts = {
    demand: round(
      (lin(
        isMissing(d.monthlySalesVolume) ? null : Math.log10(Math.max(d.monthlySalesVolume, 1)),
        Math.log10(3000),
        Math.log10(200000),
      ) ?? 0) * 25,
    ),
    newness: round((lin(c.newProduct3mShare, 5, 40) ?? 0) * 25),
    // 可进入性 40 分（2026-11-27 调整）。原来三项是 20 + 10 + 10，现在拆成 15 + 10 + 5 + 10：
    //   新增「进入余量」10 分——评论不多的品能分到多少类目月销，比"平均评论数"更直接回答"我进得去吗"；
    //   平均评论数从 10 降到 5（它量的是门槛高不高，不是进去能拿多少）；Top3 品牌份额从 20 降到 15。
    // **这组权重是我们自己定的，不是平台口径**（铁律 4）：改动会影响所有预设的排序。
    // 区间取 5%–35%，两端对齐 entry-headroom 的档位线（<10% 被焊死、≥35% 松）。
    entry: round(
      (inv(c.top3BrandShare, 10, 60) ?? 0) * 15 +
        (inv(c.amazonOwnedShare, 0, 15) ?? 0) * 10 +
        (inv(c.avgReviewCount, 100, 1500) ?? 0) * 5 +
        (lin(c.reviewHeadroomPct, 5, 35) ?? 0) * 10,
    ),
    priceFit: round(
      (isMissing(d.avgPrice)
        ? 0
        : narrow.priceMin === null && narrow.priceMax === null
          ? 0.5
          : d.avgPrice >= (narrow.priceMin ?? 0) && d.avgPrice <= (narrow.priceMax ?? Infinity)
            ? 1
            : d.avgPrice < (narrow.priceMin ?? 0)
              ? 0.3
              : 0.5) * 10,
    ),
  };
  const total = round(Object.values(parts).reduce((a, b) => a + (b ?? 0), 0));
  return {total, parts, max: 100};
}
