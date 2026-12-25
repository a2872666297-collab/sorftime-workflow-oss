// freshness.mjs — 知识库新鲜度自检
//
// 知识库建完就会过时。但**不能指望每个用这套工作流的 AI 都记得去设定时任务**——
//   换个 AI、换个客户端、甚至同一个 AI 换个会话，那条 schedule 就没了。
//   所以兜底必须下沉到代码：**程序启动时自己知道知识过期了没有**，过期就喊。
//
// 三层保险（缺一层都会漏）：
//   ① 程序自检（本文件）——不依赖任何 AI 的调度能力，跑起来就查，谁都绕不过去
//   ② AGENTS.md 条款——AI 读到项目就知道"该建定期复核"，以及没有调度能力时怎么降级
//   ③ 有调度能力的 AI 建真任务——最省事的一层，但**不能当唯一一层**
//
// 怎么判过期：
//   - 常规：距 AS_OF 超过保质期 → 'due'；超过 1.5 倍 → 'stale'
//   - 特例（planning）：入仓截止日期每年 8 月才公布。所以**每年 8 月之后**，
//     只要 CUTOFF_INSTANCES 最新年份还是去年，一律判 'stale'——
//     哪怕文件昨天刚更新过。日期型知识和普通知识不能一套判法。

import {fileURLToPath} from 'node:url';
import {CERT_MATRIX_AS_OF, CERT_MATRIX_VERSION} from './certification-matrix.mjs';
import {RETURN_RATE_AS_OF, RETURN_RATE_VERSION} from './return-rate-benchmarks.mjs';
import {FAILURE_PATTERNS_AS_OF, FAILURE_PATTERNS_VERSION} from './failure-patterns.mjs';
import {PLANNING_AS_OF, PLANNING_VERSION, CUTOFF_INSTANCES} from './planning-lead-times.mjs';
import {SUPPLIER_AS_OF, SUPPLIER_VERSION} from './supplier-diligence.mjs';
import {RETURN_REASONS_AS_OF, RETURN_REASONS_VERSION} from './return-reasons.mjs';
import {POLICY_AS_OF, POLICY_VERSION} from './platform-policies.mjs';
import {AD_STRATEGY_AS_OF, AD_STRATEGY_VERSION} from './ad-strategy.mjs';
import {COMPARABILITY_AS_OF, COMPARABILITY_VERSION} from './comparability.mjs';
import {DATA_CALIBER_AS_OF, DATA_CALIBER_VERSION} from './data-caliber.mjs';
import {LISTING_AS_OF, LISTING_VERSION} from './listing-optimization.mjs';
import {PLATFORM_MODELS_AS_OF, PLATFORM_MODELS_VERSION} from './platform-models.mjs';
import {INVENTORY_AS_OF, INVENTORY_VERSION} from './inventory-health.mjs';
import {LOGISTICS_AS_OF, LOGISTICS_VERSION} from './logistics-choice.mjs';
import {PATENT_AS_OF, PATENT_VERSION} from './patent-risk.mjs';
import {PRICING_AS_OF, PRICING_VERSION} from './pricing-promo.mjs';
import {NON_US_AS_OF, NON_US_VERSION} from './certification-non-us.mjs';
import {PENALTY_AS_OF, PENALTY_VERSION} from './marketplace-penalties.mjs';
import {LIFECYCLE_AS_OF, LIFECYCLE_VERSION} from './lifecycle-rules.mjs';
import {DUTY_AS_OF, DUTY_VERSION} from '../economics/duty-us.mjs';
import {FULFILLMENT_ECONOMICS_AS_OF, FULFILLMENT_ECONOMICS_VERSION} from './fulfillment-economics.mjs';

/**
 * 保活期（天）。越容易过时的越短。
 * 这些数是我们定的（config），不是平台规则——想调就调，调完跑测试。
 */
export const SHELF_LIFE_DAYS = Object.freeze({
  certification: 180, // 法规变化慢，半年一核够
  returnRate: 120, // 行业数字与平台政策会漂
  returnReasons: 180, // 退货归因靠卖家经验，变化慢
  failurePatterns: 365, // 经验规则最稳，一年一核
  planning: 90, // 入仓截止/回款政策变得最快
  supplier: 180, // 卖家经验变化慢，但平台规则（代发/质检责任）会变
  platformPolicies: 90, // 绩效线与类目审核名单变得快，且错了直接丢账号
  adStrategy: 180, // 广告打法靠平台机制，机制变了才变
  comparability: 365, // 口径规则由接口设计决定，接口不改它就不变
  dataCaliber: 365, // 哨兵值与统计窗口是接口行为，服务端不改它就不变；但改一次就是静默错数
  listing: 180, // 标题字符数/图片规范这类硬线一出就是"某日生效"，半年一核
  platformModels: 180, // 平台模式（全托管/半托管、联盟门槛）变得比行业常识快
  inventory: 180, // 库龄分段与仓储费年年调（本文件不含金额，但判定档位要跟官方对齐）
  logistics: 180, // 时效区间随航线与旺季变；价目表另有一份
  patent: 365, // 专利类型与侵权处置流程很稳；算的是判断框架不是法规数字
  pricing: 180, // 券/活动/Vine 的规则与费用每年变
  nonUsCert: 180, // GPSR/EPR 已生效，UK/JP/AU 待核；半年一核
  penalties: 90, // 平台罚分体系改得最勤（TikTok 2026-07 刚把扣分制换成 AHR）
  duty: 90, // 关税一直在变：基础税率与 301 归属每次算账联网重核，对华附加那一层要人工核（2026-12-02 用户指出）
  lifecycle: 120, // 运营分层/清退线靠行业文章与卖家经验，比平台条款稳，但 ACOS 分阶段口径半年会漂
  fulfillmentEconomics: 180, // 配送费占售价的行业区间与 FBA 尺寸分段；费率每年 1 月调，半年一核
});
export const DAY = 86400000;
export function ageInDays(asOf, today) {
  const t = new Date(`${asOf}T00:00:00`);
  if (Number.isNaN(t.getTime())) return null;
  return Math.floor((today.getTime() - t.getTime()) / DAY);
}
/**
 * 查一遍知识库的新鲜度。
 *
 * @param {object} [opts]
 * @param {Date} [opts.today]
 * @returns {{ok: boolean, items: object[], due: string[], stale: string[], message: string}}
 */
export function checkKnowledgeFreshness({today = new Date()} = {}) {
  const now = today instanceof Date ? today : new Date(today);
  if (Number.isNaN(now.getTime()))
    return {ok: true, items: [], due: [], stale: [], message: '日期无效，跳过新鲜度检查'};

  const items = [
    {
      key: 'certification',
      file: 'certification-matrix.mjs',
      label: '认证矩阵',
      asOf: CERT_MATRIX_AS_OF,
      version: CERT_MATRIX_VERSION,
      shelfLife: SHELF_LIFE_DAYS.certification,
      recheck: '认证法规（CPSC / FDA / eCFR / 亚马逊合规页）',
    },
    {
      key: 'returnRate',
      file: 'return-rate-benchmarks.mjs',
      label: '退货率基准',
      asOf: RETURN_RATE_AS_OF,
      version: RETURN_RATE_VERSION,
      shelfLife: SHELF_LIFE_DAYS.returnRate,
      recheck: '退货率基准与高退货标签 / 退货处理费政策',
    },
    {
      key: 'failurePatterns',
      file: 'failure-patterns.mjs',
      label: '失败模式规则表',
      asOf: FAILURE_PATTERNS_AS_OF,
      version: FAILURE_PATTERNS_VERSION,
      shelfLife: SHELF_LIFE_DAYS.failurePatterns,
      recheck: '行业共识与平台政策（跟卖、类目审核门槛、账户绩效）',
    },
    {
      key: 'planning',
      file: 'planning-lead-times.mjs',
      label: '时间与钱',
      asOf: PLANNING_AS_OF,
      version: PLANNING_VERSION,
      shelfLife: SHELF_LIFE_DAYS.planning,
      recheck: 'FBA 入仓截止（每年 8 月重发，且各站点日期不同）/ 回款周期（DD+7、双周结算或每日 DoD）/ 资金档位',
    },
    {
      key: 'supplier',
      file: 'supplier-diligence.mjs',
      label: '货源判断',
      asOf: SUPPLIER_AS_OF,
      version: SUPPLIER_VERSION,
      shelfLife: SHELF_LIFE_DAYS.supplier,
      recheck: '卖家货源语料与平台代发/质检责任规则',
    },
    {
      key: 'returnReasons',
      file: 'return-reasons.mjs',
      label: '退货归因',
      asOf: RETURN_REASONS_AS_OF,
      version: RETURN_REASONS_VERSION,
      shelfLife: SHELF_LIFE_DAYS.returnReasons,
      recheck: '退货原因分类与各类改法（语料里的退货主题 + 平台无理由退货政策）',
    },
    {
      key: 'platformPolicies',
      file: 'platform-policies.mjs',
      label: '平台红线',
      asOf: POLICY_AS_OF,
      version: POLICY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.platformPolicies,
      recheck: '账号绩效线（ODR/LSR/售前取消 + 自配送的 OTDR/VTR）、类目审核名单、受限品牌',
    },
    {
      key: 'adStrategy',
      file: 'ad-strategy.mjs',
      label: '广告策略',
      asOf: AD_STRATEGY_AS_OF,
      version: AD_STRATEGY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.adStrategy,
      recheck: '广告机制（匹配方式/归因窗口/广告位规则）与卖家实操共识',
    },
    {
      key: 'comparability',
      file: 'comparability.mjs',
      label: '跨平台可比性',
      asOf: COMPARABILITY_AS_OF,
      version: COMPARABILITY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.comparability,
      recheck: '各平台接口的统计窗口（整类目/TopN/滚动周期）有没有变',
    },
    {
      key: 'dataCaliber',
      file: 'data-caliber.mjs',
      label: '接口口径速查',
      asOf: DATA_CALIBER_AS_OF,
      version: DATA_CALIBER_VERSION,
      shelfLife: SHELF_LIFE_DAYS.dataCaliber,
      // 这一份错了不报错、只是数字悄悄变样：哨兵值 0 当真实 0、滚动值按月相加、同一个数当三个证据
      recheck: '各平台哨兵值（star/ratings/score=0）与统计窗口；接口改口径时先在 SENTINELS / SALES_WINDOWS 留痕',
    },
    {
      key: 'listing',
      file: 'listing-optimization.mjs',
      label: 'Listing 与流量诊断',
      asOf: LISTING_AS_OF,
      version: LISTING_VERSION,
      shelfLife: SHELF_LIFE_DAYS.listing,
      // 这类规则是"某日起生效"，过期了不会报错，只会让你照着旧上限写标题
      recheck: '标题字符上限与生效日、主图规范、Vine 参与条件（平台公告页）',
    },
    {
      key: 'platformModels',
      file: 'platform-models.mjs',
      label: '平台模式',
      asOf: PLATFORM_MODELS_AS_OF,
      version: PLATFORM_MODELS_VERSION,
      shelfLife: SHELF_LIFE_DAYS.platformModels,
      recheck: 'Temu 全/半托管规则、TikTok 联盟开放合作门槛、Shopee 免运分摊口径',
    },
    {
      key: 'inventory',
      file: 'inventory-health.mjs',
      label: '库存健康',
      asOf: INVENTORY_AS_OF,
      version: INVENTORY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.inventory,
      recheck: '库龄附加费的分段档位（本文件不含费率，但档位要跟官方对齐）；清货渠道是否还有效',
    },
    {
      key: 'logistics',
      file: 'logistics-choice.mjs',
      label: '头程选择',
      asOf: LOGISTICS_AS_OF,
      version: LOGISTICS_VERSION,
      shelfLife: SHELF_LIFE_DAYS.logistics,
      recheck: '各运输方式时效区间（旺季会变）；体积重除数 6000/5000；装箱与入仓规则',
    },
    {
      key: 'patent',
      file: 'patent-risk.mjs',
      label: '专利风险',
      asOf: PATENT_AS_OF,
      version: PATENT_VERSION,
      shelfLife: SHELF_LIFE_DAYS.patent,
      recheck: '专利类型划分与侵权处置流程；检索接口的覆盖范围（只覆盖美国）',
    },
    {
      key: 'pricing',
      file: 'pricing-promo.mjs',
      label: '定价与促销',
      asOf: PRICING_AS_OF,
      version: PRICING_VERSION,
      shelfLife: SHELF_LIFE_DAYS.pricing,
      recheck: '券 / 会员专享折扣 / 站内活动 / Vine 的规则与费用；促销叠加口径',
    },
    {
      key: 'nonUsCert',
      file: 'certification-non-us.mjs',
      label: '非美国站合规',
      asOf: NON_US_AS_OF,
      version: NON_US_VERSION,
      shelfLife: SHELF_LIFE_DAYS.nonUsCert,
      // 2026-11-27 已把 EU/UK/JP/AU 全部核成 official；下轮重点转向"法规版本有没有换"
      recheck:
        'EU GPSR/EPR 目录变化；英国 UKCA/CE 双轨安排（GOV.UK 会改版）；日本 PSE 品目数与技適要求；澳洲 EESS/ACMA 注册要求',
    },
    {
      key: 'penalties',
      file: 'marketplace-penalties.mjs',
      label: '平台红线（非亚马逊）',
      asOf: PENALTY_AS_OF,
      version: PENALTY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.penalties,
      // 每站阈值不同，复核要逐站核，不能只看一个站
      recheck: 'Shopee 各站 LSR/NFR/FHR 阈值；TikTok AHR 节点分值；Temu 官方罚则（目前未核实）',
    },
    {
      key: 'lifecycle',
      file: 'lifecycle-rules.mjs',
      label: '运营循环',
      asOf: LIFECYCLE_AS_OF,
      version: LIFECYCLE_VERSION,
      shelfLife: SHELF_LIFE_DAYS.lifecycle,
      recheck:
        'ACOS 分阶段基准（新品/成长/成熟）、类目退货惩罚线、库存周转与 181 天库龄费门槛、评论增速基准、DD+7 与 14 天结算政策',
    },
    {
      key: 'duty',
      file: '../economics/duty-us.mjs',
      label: '美国关税快照',
      asOf: DUTY_AS_OF,
      version: DUTY_VERSION,
      shelfLife: SHELF_LIFE_DAYS.duty,
      // 基础税率与 301 归属每次算账由 economics/duty-live.mjs 联网重核（USITC 官方税表），这里要人工核的是没有结构化来源的那一层
      recheck:
        '对华附加（91 FR 47318 的 12.5%）是否仍有效、有无新的对华附加税或排除；HTS_BASE_RATES / SECTION_301 快照与联网值是否一致（不一致以联网为准并更新快照）',
    },
    {
      key: 'fulfillmentEconomics',
      file: 'fulfillment-economics.mjs',
      label: '履约成本占售价基准',
      asOf: FULFILLMENT_ECONOMICS_AS_OF,
      version: FULFILLMENT_ECONOMICS_VERSION,
      shelfLife: SHELF_LIFE_DAYS.fulfillmentEconomics,
      recheck:
        '配送费占售价的行业区间（15–25% 健康 / 25% 警戒 / 30% 不适合）是否还成立、低价带是否仍要更严；FBA 尺寸分段（小号/大号标准、20 磅大件线）是否与当年官方口径一致',
    },
  ];

  for (const it of items) {
    it.ageDays = ageInDays(it.asOf, now);
    if (it.ageDays === null) {
      it.status = 'unknown';
      it.note = `AS_OF 不是合法日期：${it.asOf}`;
      continue;
    }
    if (it.ageDays <= it.shelfLife) it.status = 'fresh';
    else if (it.ageDays <= it.shelfLife * 1.5) it.status = 'due';
    else it.status = 'stale';
  }

  // 特例：planning 的日期型校验——每年 8 月起，入仓截止实例必须是当年的
  const planningItem = items.find((x) => x.key === 'planning');
  const latestYear = CUTOFF_INSTANCES.length ? Math.max(...CUTOFF_INSTANCES.map((x) => x.year)) : 0;
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (currentMonth >= 8 && latestYear < currentYear) {
    // 哪怕刚才判了 fresh，这条也能把它压成 stale——日期型知识另算
    planningItem.status = 'stale';
    planningItem.note =
      `已进入 ${currentYear} 年 8 月之后，但入仓截止实例最新只到 ${latestYear} 年——` +
      '具体日期每年重发，必须把 CUTOFF_INSTANCES 换成新一年的，否则排产会按错日期算';
    planningItem.dateCheckFailed = true;
  }

  const due = items.filter((x) => x.status === 'due').map((x) => x.label);
  const stale = items.filter((x) => x.status === 'stale').map((x) => x.label);
  const ok = stale.length === 0;

  let message = '知识库新鲜度：全部在保活期内';
  if (stale.length) {
    message = `知识库已过期：${stale.join('、')}——结论里的行业判断要打折扣，先复核再引用`;
  } else if (due.length) {
    message = `知识库该复核了：${due.join('、')}`;
  }

  return {ok, items, due, stale, message, latestCutoffYear: latestYear, currentYear};
}
/**
 * 把检查结果压成几行警告，程序启动时打印。
 * 全部新鲜时返回空数组——不许每次启动都刷屏，那会让人直接无视警告。
 */
export function renderFreshnessWarning(result) {
  if (!result || result.ok) return [];
  const lines = [`⚠️ ${result.message}`];
  for (const it of result.items ?? []) {
    if (it.status !== 'due' && it.status !== 'stale') continue;
    const flag = it.status === 'stale' ? '已过期' : '该复核';
    lines.push(`   · ${it.label}（${it.file}）AS_OF ${it.asOf}，${it.ageDays} 天前，保活 ${it.shelfLife} 天 → ${flag}`);
    if (it.note) lines.push(`     ${it.note}`);
    lines.push(`     要查：${it.recheck}`);
  }
  lines.push('   复核口径见 AGENTS.md「知识库维护」一节；改完把 AS_OF 改成当天，跑一遍测试。');
  return lines;
}
/**
 * 该复核哪些文件——**由程序算，不由人写死轮转表**。
 *
 * 2026-11-27 立。起因：月度复核任务的提示词里手写了"四个文件 + 按月轮转"，
 * 知识层从 4 个涨到 18 个之后，那张表**悄悄失效**——9 个文件永远不会被复核。
 * 手写的轮转表只要没人维护就必然腐化，所以改成每次现算。
 *
 * 排序规则：先 stale，再 due，最后按"已经用掉保质期的比例"从高到低。
 * 这样即使全部新鲜，也会优先复核"最接近过期"的那份，轮转永远不会停。
 *
 * @param {{today?: Date, limit?: number}} [opts]
 * @returns {{mustReview: object[], rotate: object[], message: string}}
 */
export function pickReviewTargets({today = new Date(), limit = 2} = {}) {
  const r = checkKnowledgeFreshness({today});
  const order = {stale: 0, due: 1, unknown: 2, fresh: 3};
  const ratio = (it) => (Number.isFinite(it.ageDays) && it.shelfLife > 0 ? it.ageDays / it.shelfLife : 0);
  const sorted = [...(r.items ?? [])].sort(
    (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || ratio(b) - ratio(a),
  );
  const mustReview = sorted.filter((it) => it.status === 'stale' || it.status === 'due' || it.status === 'unknown');
  const rotate = sorted.filter((it) => !mustReview.includes(it)).slice(0, limit);
  const total = (r.items ?? []).length;
  return {
    mustReview,
    rotate,
    total,
    message:
      mustReview.length > 0
        ? `有 ${mustReview.length} 个文件到点（共 ${total} 个）：${mustReview.map((x) => x.label).join('、')} —— 这轮先复核它们`
        : `共 ${total} 个文件，全部在保质期内；这轮按"最接近过期"轮 2 个：${rotate.map((x) => `${x.label}（已用掉 ${Math.round(ratio(x) * 100)}% 保质期）`).join('、')}`,
  };
}

// ---- CLI（给定时复核任务用：node selection-engine/knowledge/freshness.mjs [--json]）----
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const asJson = process.argv.includes('--json');
  const r = checkKnowledgeFreshness({today: new Date()});
  const pick = pickReviewTargets({today: new Date()});
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: r.ok,
          items: r.items.map(({label, file, asOf, ageDays, shelfLife, status, recheck}) => ({
            label,
            file,
            asOf,
            ageDays,
            shelfLife,
            status,
            recheck,
          })),
          mustReview: pick.mustReview.map((x) => x.file),
          rotate: pick.rotate.map((x) => x.file),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`知识库共 ${pick.total} 个文件；${r.ok ? '全部在保质期内' : r.message}`);
    console.log('');
    console.log(pick.message);
    const show = (it, tag) => {
      console.log(`  [${tag}] ${it.label}  ${it.file}`);
      console.log(`        AS_OF ${it.asOf}（${it.ageDays} 天 / 保活 ${it.shelfLife} 天）${it.status}`);
      console.log(`        要查：${it.recheck}`);
    };
    for (const it of pick.mustReview) show(it, it.status === 'stale' ? '已过期' : '该复核');
    for (const it of pick.rotate) show(it, '轮转');
    console.log('');
    console.log('复核纪律见 AGENTS.md「知识库维护」：没变就写"无变化"；新数字当场联网核实，只留本体不留外链；');
    console.log('改完把该文件 AS_OF 改成当天，跑 node --test selection-engine/tests/*.test.mjs 必须全绿。');
  }
}
