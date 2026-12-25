// playbooks.mjs — 蓝海主线的四档变体（铺货 / 精铺 / 精品 / 品牌化）
//
// 用户定调（2026-12-10）：蓝海是主心骨，四档不是另起一条流程，只换"筛孔"——
// 同一套「方向词 → 隐赚榜 → 类目闸 → 品闸 → 排序」，四档各有一个默认值。
//
// 三条纪律：
//   · 不加 --mode 时落回 BASE_LINES，**一个数字都不许变**；tests/blueocean-playbooks.test.mjs 钉住。
//   · 这里只放"哪条线取什么值"，判定逻辑仍在 rules.mjs 和程序里。
//   · 履约费、广告费两条线从 thresholds.mjs 取，不在这里再写一份（同一件事只有一个出处）。
//   · 四档全是自定线，不是平台规则；同名参数（--review-max 等）随时单条压过档位。
import {SELECTION_LINES} from '../../knowledge/thresholds.mjs';
import {PROGRAMS} from '../catalog.mjs';

export const PLAYBOOK_MODES = Object.freeze(['铺货', '精铺', '精品', '品牌化']);

/**
 * 今天的蓝海线（= 精铺档）。这组数字就是回归基线：
 * 改任何一条，都要同时改测试，并在报告的口径段说清。
 */
export const BASE_LINES = Object.freeze({
  trendMin: 0, // 类目同比下限 %
  top3Max: 50, // 前三产品份额上限 %
  avgReviewMax: 1000, // Top100 平均评论（仅报告展示）
  headroomMin: 10, // 进入余量下限 %（评论 ≤500 的品能分到类目月销的几成）
  reviewMax: 300, // 单品评论上限
  salesMin: 100, // 月销下限
  salesMax: 3000, // 月销上限（超过是爆款，不是新人能挤的位置）
  priceMin: 15, // 售价下限（当地货币）
  priceMax: 50, // 售价上限（当地货币）
  ageMaxMonths: 24, // 上架月数上限
  feeShareMax: SELECTION_LINES.fulfillmentShareMaxPct, // 履约费占售价上限 %
  adShareMax: SELECTION_LINES.adShareMaxPct, // 每单广告费占售价上限 %（只美国站算得出）
  patentDenseMax: 50, // 关键词级专利命中多少条沉底（只沉底、不砍）
  patentImageGate: 100, // 外观图搜前 N 件（2026-12-11 用户定调"全部补死"：默认 100 = 覆盖当前所有候选；每个约 450 积分 + 状态核实 150/件×2）
  blockSeasonal: true, // 季节脉冲闸
  blockFestival: true, // 节日词闸
  ratingMin: 4, // 评分下限
});

/**
 * 四档各自改哪几条。精铺留空 = 原样，等于把"默认这条线就是精铺"写在代码里。
 * 每条都是自定线，附一句为什么（数字来源见 docs/蓝海选品.md）。
 */
export const MODE_LINES = Object.freeze({
  铺货: Object.freeze({
    priceMin: 8, // 低客单轻小件
    priceMax: 30,
    reviewMax: 500, // 铺货不靠评论壁垒，多给候选
    salesMax: 8000, // 铺货要跑量，允许更大的品
    ageMaxMonths: 36, // 不挑新链接
    feeShareMax: 20, // 低客单一单运费就能吃光利润，必须比默认更严
    adShareMax: 15, // 铺货打不起广告
    top3Max: 60, // 铺货进散市场，容忍度略高
    headroomMin: 5, // 不要求余量，但取不到数据仍不放过
    blockSeasonal: false, // 铺货不分季节，随时上
  }),
  精铺: Object.freeze({}),
  精品: Object.freeze({
    priceMin: 30, // 高客单才撑得起投入
    priceMax: 120,
    reviewMax: 800, // 精品不怕老链接，敢打头部
    salesMin: 300, // 要有量才能摊投入
    salesMax: 10000,
    ageMaxMonths: 36, // 看成熟市场
    trendMin: 5, // 只做在涨的类目
    top3Max: 70, // 集中度高说明有人站住了、有溢价，不是坏事
    headroomMin: 0, // 精品不靠"评论少的余量"进
    feeShareMax: 35, // 高客单扛得住
    adShareMax: 50, // 愿意投，但要看
    ratingMin: 4.3,
  }),
  品牌化: Object.freeze({
    priceMin: 40,
    priceMax: 200,
    reviewMax: 1500, // 成熟类目，评论本来就多
    salesMin: 500,
    salesMax: 20000,
    ageMaxMonths: 60, // 要看历史，老链接才有复购
    trendMin: 10,
    top3Max: 80,
    headroomMin: 0,
    feeShareMax: 40,
    adShareMax: 60,
    ratingMin: 4.4,
  }),
});

/** 每档的定位、坑、以及"这档在蓝海线里做不到什么"（报告照实写，不假装做完） */
export const MODE_META = Object.freeze({
  铺货: Object.freeze({
    what: '批量上架低客单轻小件，靠上新和数量吃自然流量',
    watch: '别碰带电 / 儿童 / 品牌货；一单运费就能吃掉利润，所以履约线比默认更严',
    limits: Object.freeze([
      '蓝海一个类目只出一个可做，铺货要"一类多品"这点这里做不到（报告按一类一个出）',
      '不算每个款的首单钱（要卡每款 ≤$300，得自己拿清单去核）',
    ]),
  }),
  精铺: Object.freeze({
    what: '同时测 3–5 个款，每款只备 30–50 件，用数据挑 1–2 个加注',
    watch: '资金不够时精铺会变成"每个款都备不足"，反而测不出结论',
    limits: Object.freeze(['主力 / 试款分档要靠算账（--dive=N）来分，这里只出候选']),
  }),
  精品: Object.freeze({
    what: '1–2 个品做深：改款、认证、备货、广告集中打',
    watch: '没工厂 / 自有品牌就做精品，等于用贸易商的钱打工厂的仗',
    limits: Object.freeze([
      '不看头部链接的形态（价格段、评论曲线、变体、A+）——那要走 select 的品牌预设或深挖',
      '图搜专利默认没开：要查得自己加 --patent-image-gate=N（一次约 450 积分/件）',
    ]),
  }),
  品牌化: Object.freeze({
    what: '注册品牌、做品牌页与复购，长期经营',
    watch: '没有复购和品牌词搜索时，做品牌就是多花钱',
    limits: Object.freeze([
      '蓝海没有品牌维度：前三品牌份额、自营占比、品牌词搜索量、复购率都没接——这档只解决"找货"，解决不了"做品牌"',
    ]),
  }),
});

/** 档位默认的数量（只在卖家没显式给 --want / --seeds 时生效） */
export const MODE_QUANTITY = Object.freeze({
  铺货: Object.freeze({want: 20}),
  精铺: Object.freeze({want: 5}),
  精品: Object.freeze({want: 2}),
  品牌化: Object.freeze({want: 2}),
});

const LINE_LABELS = Object.freeze({
  trendMin: '类目同比下限',
  top3Max: '前三份额上限',
  avgReviewMax: 'Top100 均评',
  headroomMin: '进入余量下限',
  reviewMax: '评论上限',
  salesMin: '月销下限',
  salesMax: '月销上限',
  priceMin: '售价下限',
  priceMax: '售价上限',
  ageMaxMonths: '上架月数上限',
  feeShareMax: '履约费占比上限',
  adShareMax: '广告费占比上限',
  patentDenseMax: '专利命中沉底线',
  patentImageGate: '图搜件数',
  blockSeasonal: '季节闸',
  blockFestival: '节日闸',
  ratingMin: '评分下限',
});

const fmtValue = (v) => (typeof v === 'boolean' ? (v ? '开' : '关') : String(v));

/** "评论上限 800、售价下限 30" 这种给人看的一串 */
export function describeLines(keys = [], lines = {}) {
  return keys.map((k) => `${LINE_LABELS[k] ?? k} ${fmtValue(lines[k])}`).join('、');
}

/**
 * 算出本轮真正生效的线。
 * @param {{mode?: string|null, given?: object}} input
 *   mode  : 四档之一；null / '' = 不加档（锁死：等于 BASE_LINES）
 *   given : 卖家显式传的参数（已经是数字 / 布尔），压过档位默认值
 * @returns {{mode: string|null, lines: object, changed: string[], overridden: string[]}}
 */
export function resolveLines({mode = null, given = {}} = {}) {
  const key = mode ? String(mode).trim() : '';
  if (key && !PLAYBOOK_MODES.includes(key)) {
    throw new Error(`不认识的打法「${key}」：可选 ${PLAYBOOK_MODES.join(' / ')}`);
  }
  const modeLines = key ? (MODE_LINES[key] ?? {}) : {};
  const merged = {...BASE_LINES, ...modeLines};
  const overridden = [];
  for (const [k, v] of Object.entries(given ?? {})) {
    if (v === undefined || v === null) continue;
    if (!(k in BASE_LINES)) throw new Error(`内部错误：没有这条判定线 ${k}`);
    if (typeof v !== typeof BASE_LINES[k]) {
      throw new Error(`内部错误：${k} 的类型不对（要 ${typeof BASE_LINES[k]}，给了 ${typeof v}）`);
    }
    merged[k] = v;
    // 只有"和档位默认不一样"的才算卖家自己改过；同值的重复给不刷屏
    if (v !== (modeLines[k] ?? BASE_LINES[k])) overridden.push(k);
  }
  const changed = key ? Object.keys(modeLines).filter((k) => modeLines[k] !== BASE_LINES[k]) : [];
  return {mode: key || null, lines: Object.freeze(merged), changed, overridden};
}

/**
 * 报告头那一段：说清这轮按哪档、改了哪几条、卖家又单改了什么。
 * 不加档时返回空串——默认报告一个字都不许多。
 */
export function modeBanner(mode, resolved) {
  if (!mode) return '';
  const meta = MODE_META[mode] ?? {};
  const out = [];
  out.push(`**打法变体：${mode}**｜${meta.what ?? ''}`);
  if (resolved.changed.length) {
    out.push(
      `本档改了：${describeLines(resolved.changed, resolved.lines)}；其余照默认（${BASE_LINES.reviewMax} 条评论 / $${BASE_LINES.priceMin}–$${BASE_LINES.priceMax} 那套）。`,
    );
  } else {
    out.push('本档不改线，和默认蓝海同一套数字。');
  }
  if (resolved.overridden.length) {
    out.push(`你又单独改了：${describeLines(resolved.overridden, resolved.lines)}（以你为准）。`);
  }
  out.push('**注意：这不是默认蓝海（新人挤得进去的位置），是同一套流程换了个筛孔。**');
  if (meta.limits?.length) {
    out.push(`这一档做不到的：${meta.limits.join('；')}。`);
  }
  return out.join('');
}

/**
 * 卖家入口用（2026-12-10）：点名了打法、又是亚马逊三站时，这一步改走蓝海主线。
 * 只换"跑哪个程序 + 带哪档"，不碰流程；不点名打法时入口完全不走这里（默认路径一个字不变）。
 *
 * @param {{mode:string, num?:number, site?:string, term?:string|null, want?:number|string|null,
 *          max?:number|string|null, params?:object, name?:string}} input
 * @returns {{stage:object, args:object, given:string[], defaults:string[]}}
 */
export function blueoceanStep({
  mode,
  num = 1,
  site = 'US',
  term = null,
  want = null,
  max = null,
  params = {},
  name = '选品（蓝海主线）',
} = {}) {
  const m = String(mode ?? '').trim();
  if (!PLAYBOOK_MODES.includes(m)) throw new Error(`入口只认四档打法：${m}（可选 ${PLAYBOOK_MODES.join(' / ')}）`);
  const args = {mode: m};
  const given = ['mode'];
  const defaults = [];
  const up = String(site || 'US').toUpperCase();
  if (up !== 'US') {
    args.site = up;
    defaults.push('site');
  }
  if (term) {
    args.directions = String(term);
    given.push('directions');
  }
  if (want !== null && want !== undefined && want !== '') {
    args.want = String(want);
    given.push('want');
  }
  if (max !== null && max !== undefined && max !== '' && Number(max) > 0) {
    args.max = String(Math.trunc(Number(max)));
    given.push('max');
  }
  // 卖家给的其他参数只留蓝海认的（select 专有参数不能硬塞过来，蓝海会当场拒绝）
  const skip = new Set(['mode', 'site', 'directions', 'want', 'max', 'preset', 'platform']);
  const allowed = new Set(PROGRAMS.blueocean.flags);
  for (const [k, v] of Object.entries(params ?? {})) {
    if (skip.has(k) || !allowed.has(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    args[k] = String(v);
    given.push(k);
  }
  return {
    stage: {num, name: `${name}·${m}`, program: 'blueocean', blockKey: 'select', keyForBlock: 'select'},
    args,
    given,
    defaults,
  };
}
