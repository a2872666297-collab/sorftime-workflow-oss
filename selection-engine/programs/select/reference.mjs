// select/reference.mjs — 按打法出"参考物清单"（2026-12-02）
//
// 卖家要的不是"哪个会爆"，是"按我这个打法，该照着什么做"。
// 打法不同，要照的东西不同：
//   铺货   → 照正在跑的同类链接形态（价、装数、重量、评论、上架时长、月销额）+ 对手结构
//   精铺   → 照"能小改的款"（差评槽点、配件、变体）
//   精品   → 照头部几条标杆链接（价格段、评论曲线、变体、A+）
//   品牌化 → 照类目品牌矩阵、复购证据、品牌词
//
// 只报拿到手的数；没取的写"没取"，不编。每块都带"怎么读"——参考物不是结论。

const STRATEGY_OF_PRESET = Object.freeze({
  'selection-white-label': 'puhuo',
  'selection-hidden-profit-index': 'jingpu',
  'selection-low-barrier': 'jingpu',
  'selection-light': 'jingpu',
  'selection-fast-turnover': 'jingpu',
  'selection-brand': 'jingpin',
  'selection-high-barrier': 'jingpin',
  'selection-original': 'jingpin',
  'selection-follow': 'puhuo',
});

export function strategyOfPreset(preset) {
  return STRATEGY_OF_PRESET[String(preset ?? '')] ?? 'puhuo';
}

const num = (v) => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n;
};
const median = (xs) => {
  const s = xs.filter((v) => v !== null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const range = (xs) => {
  const s = xs.filter((v) => v !== null);
  return s.length ? `${Math.min(...s)}–${Math.max(...s)}` : null;
};
const money = (v) => (v === null ? '没取到' : `$${Number(v).toFixed(2)}`);
const share = (v) => (v === null ? '没取到' : `${Number(v).toFixed(1)}%`);
const or = (v) => (v === null || v === undefined || v === '' ? '没取到' : v);

/** 从多个可能路径里取第一个有值的（各平台字段名不一致，宁可多试也不编） */
function pick(obj, paths) {
  for (const p of paths) {
    const v = p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
    if (v !== undefined && v !== null) return v;
  }
  return null;
}

/** 本轮候选的形态统计（铺货/精铺都看这个）。传进来什么就统计什么，别在这层筛判定 */
export function formStats(rows = []) {
  const usable = rows.filter((x) => x && typeof x === 'object');
  const price = usable.map((x) => num(pick(x, ['price', 'priceUsd'])));
  const sales = usable.map((x) => num(pick(x, ['salesMonthly', 'sales'])));
  const review = usable.map((x) => num(pick(x, ['reviewCount', 'reviews'])));
  const age = usable.map((x) => num(pick(x, ['ageMonths', 'onlineMonths'])));
  const revenue = usable.map((x, i) =>
    sales[i] !== null && price[i] !== null ? Math.round(sales[i] * price[i]) : null,
  );
  return {
    n: usable.length,
    price: {
      min: price.filter((v) => v !== null).length ? Math.min(...price.filter((v) => v !== null)) : null,
      max: price.filter((v) => v !== null).length ? Math.max(...price.filter((v) => v !== null)) : null,
      median: median(price),
      range: range(price),
    },
    review: {median: median(review), range: range(review)},
    sales: {median: median(sales), range: range(sales)},
    age: {median: median(age), range: range(age)},
    revenue: {median: median(revenue), range: range(revenue)},
  };
}

/** 类目判据里已经算过的数（pass/fail 里带 label + value），直接取，不重算 */
function fromChecks(m, label) {
  const all = [...(m?.pass ?? []), ...(m?.fail ?? [])];
  const hit = all.find((x) => x?.label === label);
  return num(hit?.value);
}

/** 类目层：对手结构与新人余量（优先读判据里已有的 label/value，拿不到就 null） */
export function marketStats(markets = []) {
  const live = markets.filter((m) => m && m.status && m.status !== '未取到');
  const first = live[0] ?? null;
  const headroom = live.map((m) => num(pick(m, ['headroom.pct', 'headroom.sharePct']))).filter((v) => v !== null);
  return {
    count: live.length,
    top3Brand: first ? fromChecks(first, 'Top3 品牌份额') : null,
    selfRun: first ? fromChecks(first, '平台自营份额') : null,
    chinaShare: first
      ? (num(pick(first, ['sellerProfile.chinaShareOfSellers'])) ?? fromChecks(first, '中国卖家占比'))
      : null,
    sellerCount: first ? num(pick(first, ['sellerProfile.total'])) : null,
    avgPrice: first ? fromChecks(first, '均价') : null,
    avgReview: first ? fromChecks(first, '类目平均评论') : null,
    newShare: first ? fromChecks(first, '近 3 个月新品占比') : null,
    headroomMedian: median(headroom),
    names: live
      .slice(0, 3)
      .map((m) => m.name)
      .filter(Boolean),
  };
}

/**
 * 组装参考物清单。返回 [{key, title, read, items:[{label, value, note}]}]
 * 每个 item 都是"照什么 + 拿到什么数 + 怎么读"。
 */
export function buildReferences(report, {strategyId = null} = {}) {
  const strategy = strategyId ?? strategyOfPreset(report?.meta?.preset);
  const picks = report?.picklist ?? [];
  const markets = report?.markets ?? [];
  // 过筛的品优先；没有就用"扫到的行"当形态样本（此时不做判定筛选——参考的是形态，不是结论）
  const usablePicks = picks.filter((x) => x && (x.verdict === '可做' || x.verdict === '擦线'));
  const scanned = [
    ...(report?.passed ?? []).flatMap((p) => p?.products ?? []),
    ...markets.flatMap((m) => m?.rankRows ?? []),
  ];
  const form = formStats(usablePicks.length ? usablePicks : scanned);
  const mkt = marketStats(markets);
  const mainKeyword = markets.map((m) => m?.keywords?.[0]).find(Boolean) ?? null;
  const blocks = [];

  const formBlock = {
    key: 'form',
    title: '照着做的链接形态',
    read: '铺货看形态能不能复制：价、装数、重量、评论、上架时长，五项齐了才算一条能抄的链接。',
    items: [
      {
        label: '样本',
        value: form.n
          ? `本轮扫到 ${form.n} 条链接${usablePicks.length ? '（过筛的）' : '（全部扫到的，不是过筛的）'}`
          : '没取到',
        note: usablePicks.length ? '过筛的品' : '没出过筛的品，形态按扫到的行算——仅供参考，不代表它们合格',
      },
      {
        label: '价位',
        value: form.price.range
          ? `${money(form.price.min)} – ${money(form.price.max)}（中位 ${money(form.price.median)}）`
          : '没取到',
        note: '价位决定广告费能不能打平；太低的价位广告一投就亏',
      },
      {
        label: '月销额（榜上估算）',
        value:
          form.revenue.median === null
            ? '没取到'
            : `${money(form.revenue.median)}/月（${form.revenue.range ? `区间 ${form.revenue.range}` : '区间没取到'}）`,
        note: '月销额才是这条链接的体量，件数跨价位不可比',
      },
      {
        label: '评论门槛',
        value:
          form.review.median === null ? '没取到' : `${Math.round(form.review.median)} 条（区间 ${form.review.range}）`,
        note: '评论是你进场要追的数字；超过一两百条就别硬追',
      },
      {
        label: '上架时长',
        value: form.age.median === null ? '没取到' : `${form.age.median.toFixed(1)} 个月（区间 ${form.age.range}）`,
        note: '几个月就跑出量的链接说明形态可复制；全是几十个月的老链接，说明位置被焊死了',
      },
      {label: '类目均价', value: money(mkt.avgPrice), note: '和上面价位比：明显低于均价说明你在打低价位'},
      {
        label: '类目平均评论',
        value: mkt.avgReview === null ? '没取到' : `${Math.round(mkt.avgReview)} 条`,
        note: '类目平均评论远高于候选，说明这个类目靠评论堆起来的',
      },
    ],
  };

  const rivalBlock = {
    key: 'rivals',
    title: '对手是谁、还剩几个位子',
    read: '铺货不跟品牌打：看中国卖家占比、自营占比、前三家份额，判断是"散的市场"还是"被焊死的市场"。',
    items: [
      {label: '中国卖家占比', value: share(mkt.chinaShare), note: '越高说明这个类目本来就是中国店在跑，供应链你有优势'},
      {label: '亚马逊自营占比', value: share(mkt.selfRun), note: '自营位你抢不到；自营占比高就避开它的正面战场'},
      {label: '前三品牌份额', value: share(mkt.top3Brand), note: '低于 30% 算散场，容易进也容易被别人同样容易地打进'},
      {
        label: '近 3 个月新品占比',
        value: share(mkt.newShare),
        note: '低于 10%：要么壁垒高新人进不来，要么市场在退，两种都得再验',
      },
      {
        label: '进入余量（评论少的品能分到多少月销）',
        value: share(mkt.headroomMedian),
        note: '低于 10% = 被焊死，进去只能捡剩的；10–25% 算有缝',
      },
      {
        label: '本轮看过哪些类目',
        value: mkt.count ? `${mkt.count} 个（${mkt.names.join('、')}…）` : '没取到',
        note: '参考物要看同类目，跨类目比名次没意义',
      },
    ],
  };

  const wordBlock = {
    key: 'words',
    title: '词的打法和代价',
    read: '铺货吃自然流量，但词的结构决定你标题怎么写、广告打不打得起。',
    items: [
      {label: '主词', value: or(mainKeyword), note: '标题前 5 个词对齐主词，别自己造词'},
      {
        label: '主词 CPC / 转化率',
        value: (() => {
          const c = num(pick(report ?? {}, ['meta.cpc']));
          return c === null ? '没取到' : `$${c.toFixed(2)}`;
        })(),
        note: 'CPC × 点击 ÷ 转化，就是每单广告费；超过售价一半这条线就别打',
      },
    ],
  };

  if (strategy === 'puhuo') {
    blocks.push({key: 'form', title: formBlock.title, read: formBlock.read, items: formBlock.items});
    blocks.push(rivalBlock);
    blocks.push(wordBlock);
    blocks.push({
      key: 'avoid',
      title: '不能碰的',
      read: '禁区不是"难做"，是"做了会出事"（合规、侵权、退货率）。',
      items: [
        {
          label: '共识剔除的类目',
          value: (report?.blacklisted ?? []).length
            ? report.blacklisted
                .map((x) => x.name ?? x)
                .slice(0, 8)
                .join('、')
            : '本轮没有剔除',
          note: '带电/儿童/食品/易碎/化学品这类，没资质别碰',
        },
      ],
    });
  } else if (strategy === 'jingpu') {
    blocks.push({
      key: 'form',
      title: '能小改的款的形态',
      read: '精铺看"改哪儿值钱"：先找差评集中点，再看能不能加配件/换包装。',
      items: formBlock.items.slice(0, 4),
    });
    blocks.push({
      key: 'gaps',
      title: '差评与改款空间',
      read: '差评主题是精铺唯一的改款依据；没取就只能靠你自己翻评论。',
      items: [
        {label: '差评主题', value: '没取（要看差评得开深挖/侦察）', note: '取到后看：同一槽点出现 3 次以上才值得改'},
        {label: '变体结构', value: '没取（要看变体得开深挖）', note: '颜色/尺寸/装数是精铺最便宜的差异化'},
        {label: '配件与组合', value: '没取（要看 1688 同款与配件）', note: '加配件比开模便宜，先想加购'},
      ],
    });
    blocks.push(rivalBlock);
  } else if (strategy === 'jingpin') {
    blocks.push({
      key: 'benchmark',
      title: '头部标杆链接',
      read: '精品不看散场，看前三到五家站得住的人长什么样：价格段、评论曲线、变体、A+。',
      items: [
        {label: '前三品牌份额', value: share(mkt.top3Brand), note: '精品要打进价格段，不看份额但要看对手定价'},
        {
          label: '类目均价',
          value: money(mkt.avgPrice),
          note: '你的定价要落在这个带内，偏离太多要么卖不动要么被当低价货',
        },
        {
          label: '评论曲线',
          value: '没取（要看评论增长得开深挖的 product_trend）',
          note: '评论从 0 到 100 用多久，决定你多久能站住',
        },
        {label: '变体与 A+', value: '没取（要看变体与 A+ 得开深挖）', note: '精品靠这两项拉转化'},
      ],
    });
    blocks.push(rivalBlock);
  } else {
    blocks.push({
      key: 'brand',
      title: '品牌矩阵与复购',
      read: '品牌化看两件事：类目里品牌能不能立住，以及这个品有没有复购。',
      items: [
        {
          label: '前三品牌份额',
          value: share(mkt.top3Brand),
          note: '份额低说明多品牌共存，有机会；份额高说明已有强势品牌',
        },
        {label: '复购证据', value: '没取（要看回头客与品牌旗舰店数据）', note: '一次性需求做不成品牌'},
        {label: '品牌词搜索量', value: '没取（要看 keyword_detail）', note: '没有品牌词搜索，说明消费者不认牌子'},
      ],
    });
    blocks.push(rivalBlock);
  }

  return {strategy, blocks};
}

/** 渲染成 markdown（放在报告靠前的位置：这是运营最先要看的） */
export function renderReferences(refs, {strategyName = null} = {}) {
  const L = [];
  if (!refs || !refs.blocks?.length) return L;
  L.push(`## 参考物清单（打法：${strategyName ?? refs.strategy}）`, '');
  L.push('参考物不是结论，是给你照着做的东西：每一块都写清"照什么、拿到什么数、怎么读"。', '');
  for (const b of refs.blocks) {
    L.push(`### ${b.title}`, '');
    L.push(`> ${b.read}`, '');
    for (const it of b.items) L.push(`- **${it.label}**：${it.value}｜${it.note}`);
    L.push('');
  }
  return L;
}
