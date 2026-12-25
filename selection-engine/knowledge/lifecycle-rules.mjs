// lifecycle-rules.mjs — 运营循环：分层、阶段、加注/清退线、结论保质期、资金周期（2026-11-30 建）
//
// 为什么这个文件：
//   仓库已有的知识回答"这个品值不值得做"（认证 / 退货 / 失败模式 / 备货 / 货源 / 广告 / 库存 / 红线），
//   但没有回答"选出来之后怎么养"：哪些品放核心层、哪些只配待在测试层、养多久加注、什么时候砍、
//   一次性结论多久过期。缺了这块，报告只能给一次性判断，运营侧没有可执行的循环。
//
// ⚠️ 四条纪律（和本仓库其他 knowledge/*.mjs 一致，测试会逐条卡）：
//   1. **每个阈值都要标明级别**。行业文章 / 平台页 → 'documented'；
//      多位卖家经验一致但无官方原文 → 'consensus'；我们自己定的配置或内插值 → 'estimate'，
//      并在 note 里写明"行业经验，无权威出处"。
//   2. **互相矛盾的口径都保留，不挑一个当唯一真理**：
//      · 成长期 ACOS：一档 40–50%，另一档 25–40%，新品 35–50%；
//      · 试销窗口：30–45 天 与 60–90 天 两种口径；
//      · 退回率：类目中位 + 惩罚线，和仓库既有区间方向一致但宽度不同。
//      规则里给区间 / 覆盖表，并在 note 写明分歧，别只留一个数。
//   3. **只写程序算得出来的信号**：metric 只能取 SIGNAL_METRICS 里那 7 个。
//      算不出来的（"点击 100 次无单"、评论增速）映射到最接近的信号，并在 note 里写清人工怎么补核。
//   4. **缺失 ≠ 0**：信号缺失时判 unknown，绝不当 0 判通过（Number(null) === 0）。
//
// 来源级别（沿用 knowledge/ 现有取值，没另造一套）：
//   'documented' = 有行业文章 / 平台页面依据，数字能对上原文
//   'consensus'  = 多位卖家经验或服务商口径一致，但没有官方原文
//   'estimate'   = 我们自己定的配置或内插值，note 里必须说明"行业经验，无权威出处"

export const LIFECYCLE_VERSION = '2026-11-30.2';
/** 上次核对外部来源的日期。程序据此判断是否过期（见 knowledge/freshness.mjs）。 */
export const LIFECYCLE_AS_OF = '2026-11-30';

import {EXIT_RULES, SCALE_RULES} from './lifecycle-rules-data.mjs';
import {runLifecycleAudit} from './lifecycle-rules-audit.mjs';
export * from './lifecycle-rules-data.mjs';
// ───────────────────────── 九、纯函数：比较与评估 ─────────────────────────

export const OP_FN = Object.freeze({
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
});

/**
 * 拿一个信号值去比一条规则。
 * @returns {'triggered'|'not-triggered'|'unknown'|'invalid-rule'}
 */
export function compareSignal(value, rule) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
  const fn = OP_FN[rule?.op];
  if (!fn || typeof rule?.threshold !== 'number' || !Number.isFinite(rule.threshold)) return 'invalid-rule';
  return fn(value, rule.threshold) ? 'triggered' : 'not-triggered';
}
/**
 * 把一组信号跑一遍全部规则，返回逐条状态。
 * 不返回"该不该清退"的最终结论——那要人结合库存与现金判；这里只给命中清单。
 *
 * @param {object} signals 形如 {daysWithoutSale: 9, returnRatePct: 12, ...}
 * @returns {{id:string, kind:'exit'|'scale', metric:string, value:number|null, status:string, action:string}[]}
 */
export function evaluateRules(signals = {}) {
  const rows = [];
  const run = (kind, rules) => {
    for (const rule of rules) {
      const raw = signals?.[rule.metric];
      rows.push({
        id: rule.id,
        kind,
        metric: rule.metric,
        value: typeof raw === 'number' && Number.isFinite(raw) ? raw : null,
        status: compareSignal(raw, rule),
        action: rule.action,
      });
    }
  };
  run('exit', EXIT_RULES);
  run('scale', SCALE_RULES);
  return rows;
}
// ───────────────────────── 十、自检 ─────────────────────────

export const CN_RE = /[\u4e00-\u9fa5]/;
/** 固定的合法阶段转移表（阶段自检用；与 STAGES.next 必须一致）。 */
export const ALLOWED_STAGE_TRANSITIONS = Object.freeze({
  candidate: ['trial', 'exit'],
  trial: ['scale', 'watch', 'exit'],
  scale: ['watch', 'exit'],
  watch: ['scale', 'exit'],
  exit: [],
});
/**
 * 自检：阈值非正、阶段转移非法、id 重复、置信度越界、区间写反。
 *
 * 这个函数是**离线纯函数**，测试与程序启动都能跑；返回 problems 空数组才算合格。
 * @returns {{ok:boolean, problems:string[], asOf:string, version:string, counts:object}}
 */
export function auditLifecycle() {
  return runLifecycleAudit({
    CN_RE,
    ALLOWED_STAGE_TRANSITIONS,
    LIFECYCLE_AS_OF,
    LIFECYCLE_VERSION,
  });
}
