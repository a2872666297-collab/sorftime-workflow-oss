// entry-headroom.mjs — 类目"新人还有没有位置"：用评论数分档分布算进入余量。
//
// 背景：原判据"商品评论 ≤500 才做"的理由是"评论太多进不去"，但类目实测显示
//   **每个类目的销量都集中在高评论老品上**（评论 1000+ 的品占类目月销 50%–88%），
//   所以"很多品评论超 500"是常态，不是类目有问题。那个阈值本身没毛病，只是它回答不了"我能不能进去"。
//
// 真正该问的是：**这个类目里，评论不多的品能分到多少销量？**
//   - 3.6%  → 被老品焊死，进去只能捡渣
//   - 28.3% → 新面孔还能抢到一块
// 这个数就是"进入余量"，接口本来就给（category_report 的 ratings_list：评论数分 21 档，
// 每档带商品数和月销占比），不用自己算分位、也不受榜单价格/月销筛选影响。
//
// 纪律：
//   ① 分档边界来自接口（0-50 / 51-100 / … / 1001+），不自己切；
//   ② 阈值为默认值时可配置——评测口径（≤500 评论）应当跟商品级那条线保持一致；
//   ③ 档位线（10/20/35）是 2026-11-25 实测样本上取的，**不是验证过的结论**。
//
// ⚠️ 样本偏差（必须跟结论一起说）：那批样本是**美国站、集中在中小件家居方向**的类目，
//    不是随机抽样。所以三条档位线只对"中小件家居"这一类可信；换成服装、电子、大件，
//    这个百分比该落在什么区间，没有证据。别把它当通用标准。

export const HEADROOM_AS_OF = '2026-11-27';
export const HEADROOM_VERSION = 1;

/**
 * 档位线所依据的样本。
 *
 * ⚠️ **别在文案里写具体类目数。** 样本每跑一次真接口就涨，写死的数字必然过期——
 *   而过期的数字比没有数字更糟，它看起来是准的。
 *   对外文案只说取样日期与范围，具体数量记在这里和调研产物里：
 *   截至 2026-11-27 最后一次核对是 25 个类目（源：demo_raw.jsonl 的 category_report 留痕）。
 */
export const HEADROOM_SAMPLE = Object.freeze({
  date: '2026-11-25',
  market: '美国站',
  // 只在代码内部记录，不往文案里塞（见上面的说明）。样本随真跑自动变多，跑
  // selection-engine/audit/entry-headroom-research.mjs 可以现算当前数量与分位。
  categoriesAtLastCheck: 31,
  // 偏差写在这里，渲染时带出去。2026-11-27 补采了 6 个非家居方向的类目做对照：
  //   家居 25 个平均 18.0%、被焊死 7 个；新方向 6 个平均 15.1%、被焊死 2 个
  //   （充电宝 3.9% / 床垫 6.6% / 沙发 10.6% / 瑜伽裤 13.3% / 蓝牙耳机 21.9% / 连衣裙 34.1%）
  //   分布方向一致，但对照只有 6 个，**不足以下"已通用"的结论**——只能说没发现明显偏差。
  bias: '多数是美国站家居方向的类目；另采了服装/电子/大件各两个做对照，分布方向一致但样本太小，不能说已通用',
});

/** 一句话样本说明，给 note 和报告用。**不含具体类目数**——那个数一直涨，写死了就是假话。 */
export const sampleNote = () =>
  `档位线取自 ${HEADROOM_SAMPLE.date} 的${HEADROOM_SAMPLE.market}类目实测样本，不是验证过的结论；样本${HEADROOM_SAMPLE.bias}`;

/** 分档标签 → {min, max}。max=null 表示最后一档（1001+） */
export function parseReviewBucket(label) {
  const text = String(label ?? '').trim();
  const plus = text.match(/^(\d+)\s*\+$/);
  if (plus) return {min: Number(plus[1]), max: null};
  const range = text.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (range) return {min: Number(range[1]), max: Number(range[2])};
  return null;
}

/** 落在 ≤cap 的档位月销占比合计（百分点）。分档越界的不计入，解析不了就返回 null */
export function salesShareUnderCap(ratingsList, cap = 500) {
  if (!Array.isArray(ratingsList) || !ratingsList.length) return null;
  if (!(Number(cap) > 0)) return null;
  let sum = 0;
  let matched = false;
  for (const row of ratingsList) {
    const bucket = parseReviewBucket(row?.star_range ?? row?.range);
    if (!bucket) continue;
    // 整档都在 cap 以内才算"低评论"；跨界的档（比如 451-500 与 500 的边界）按整档处理，
    // 因为这正是接口给的粒度，自己插值就是造数
    if (bucket.min >= Number(cap)) continue;
    if (bucket.max !== null && bucket.max > Number(cap)) continue;
    const share = Number(row?.monthly_sales_share ?? row?.salesShare);
    if (!Number.isFinite(share)) continue;
    matched = true;
    sum += share;
  }
  return matched ? Math.round(sum * 10) / 10 : null;
}

/**
 * 档位：进入余量越高，说明新人越容易分到量。
 * 边界取自 2026-11-25 的实测样本（详见 HEADROOM_SAMPLE：中位 15.5%，22 个里 8 个低于 20%）。
 * **这是样本导出的线，不是验证过的结论**——要不要按它一票否决，由使用者决定。
 */
export const HEADROOM_TIERS = Object.freeze([
  {
    key: 'sealed',
    label: '被焊死',
    max: 10,
    reading: '评论不多的品只分到不到一成的销量：老品把位置占满了，进去只能捡剩的',
  },
  {key: 'tight', label: '偏紧', max: 20, reading: '新面孔能分到一成多：有机会，但要靠明显差异或价格'},
  {key: 'workable', label: '有缝', max: 35, reading: '新人能分到两三成：正常竞争，选对切入点能站住'},
  {key: 'open', label: '松', max: null, reading: '低评论品拿走三成以上销量：新老更替快，适合新品切入'},
]);

/** 余量百分比 → 档位。
 * 注意：必须先判 null 再转数字。Number(null) === 0 会让"没算出来"变成"被焊死"——
 * 这个陷阱在本项目里已经出现过四次（库存档位、定价判断、平台罚分、这里），当成系统性疾病对待。 */
export function headroomTier(pct) {
  if (pct === null || pct === undefined || pct === '') return null;
  const n = Number(pct);
  if (!Number.isFinite(n)) return null;
  return HEADROOM_TIERS.find((t) => t.max === null || n < t.max) ?? null;
}

/**
 * 算一个类目的进入余量。
 * @param {Array} ratingsList category_report 的 ratings_list
 * @param {{cap?:number}} [opts] cap = 多少条评论以内算"评论不多"，默认 500（与商品级 reviewMax 对齐）
 * @returns {{ok:boolean, cap:number, lowReviewSalesPct:number|null, heavySalesPct:number|null, tier:object|null, note:string}}
 */
export function entryHeadroom(ratingsList, {cap = 500} = {}) {
  const low = salesShareUnderCap(ratingsList, cap);
  if (low === null) {
    return {
      ok: false,
      cap,
      lowReviewSalesPct: null,
      heavySalesPct: null,
      tier: null,
      note: '没有评论数分档数据（ratings_list 为空或格式不认识）：判不了进入余量，不猜',
    };
  }
  const tier = headroomTier(low);
  const heavy = Math.round((100 - low) * 10) / 10;
  return {
    ok: true,
    cap,
    lowReviewSalesPct: low,
    heavySalesPct: heavy,
    tier,
    note: `评论 ≤${cap} 的品只拿到类目月销的 ${low}%，其余 ${heavy}% 被评论更多的品吃掉。${tier ? `${tier.label}：${tier.reading}` : ''}（${sampleNote()}）`,
  };
}

/** 渲染成报告用的几行 */
export function renderEntryHeadroom(headroom) {
  if (!headroom?.ok) return [`- 进入余量：${headroom?.note ?? '没算'}`];
  const t = headroom.tier;
  return [
    `- 进入余量（${{sealed: '被焊死', tight: '偏紧', workable: '有缝', open: '松'}[t?.key] ?? '?'}）：评论 ≤${headroom.cap} 的品占类目月销 ${headroom.lowReviewSalesPct}%`,
    `- 怎么读：${t?.reading ?? '档位未知'}`,
    `- 这个数回答的是"我这种新面孔能分到多少量"，不是"评论多少才能做"——所有类目的销量都集中在老品上，那是常态`,
  ];
}

/** 自检：分档解析覆盖 0-50 与 1001+、档位线递增、不给"保证"类表述 */
export function headroomAudit() {
  const problems = [];
  if (!parseReviewBucket('0-50') || !parseReviewBucket('1001+')) problems.push('分档解析没有覆盖首档或末档');
  if (parseReviewBucket('乱写')) problems.push('解析不认识的标签时应当返回 null');
  let last = -1;
  for (const t of HEADROOM_TIERS) {
    if (t.max !== null && t.max <= last) problems.push(`档位线不递增：${t.key}`);
    if (t.max !== null) last = t.max;
    if (!t.reading) problems.push(`${t.key} 没写怎么读`);
  }
  if (HEADROOM_TIERS[HEADROOM_TIERS.length - 1].max !== null) problems.push('最后一档必须是开区间');
  return {ok: problems.length === 0, problems, asOf: HEADROOM_AS_OF, count: HEADROOM_TIERS.length};
}
