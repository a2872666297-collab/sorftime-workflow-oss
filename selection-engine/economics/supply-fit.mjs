// supply-fit.mjs — 供应商小单能力：把 1688 起订量（MOQ）与试水件数比一下，判"这家能不能给我做小单"。
//
// 职责：把起订量带到算账行上。只报单价和到岸成本、不报"这家 500 件起订"，
// "精铺先拿 150 件试水"看着能算，实际下单时会被起订量顶回来。这一层只回答一个问题——
// **按我打算试水的件数，这家供应商接不接。**
//
// 输入口径（三条，错了结论就错）：
//   1) moq 是 1688 的"件"（原始字段 min_order_quantity，= 第一层 purchase_quantity），不是"包"。
//   2) 资金只认**到岸成本**（USD/单位），不拿零售价冒充成本，也不在这里做汇率换算——
//      换算口径在 platforms/ali1688/cost.mjs，本函数只做乘法。
//   3) moq / qty 都必须与 unitCostPerPackage 同单位：传整包价就让 moq 也是整包数，
//      传单件价就用件数。本函数**不做单位换算**（它不知道每包几件）。
//
// 判定写死（不是 1688 平台规则，是我们自己定的线；改它会让已有报告不可比，所以测试钉住）：
//   unknown    moq 缺（或 qty 缺 / 为 0）—— 判不了，绝不默认"1 件起订"
//   fits       moq ≤ qty               —— 起订量装得下试水件数，直接能做，不压货
//   negotiate  qty < moq ≤ 3×qty       —— 缺口在 3 倍以内：先谈小单/拼单，谈不下再把试水提到 MOQ
//   bulk-only  moq > 3×qty             —— 起订量是试水的 3 倍以上：要么整批压货，要么换供应商
//
// 为什么把 negotiate 上界放在 3 倍（写死，改边界先改任务口径）：
//   - 1688 工厂肯为小单改排产，通常要 2–3 倍的量或少量加价；超过 3 倍，谈成的概率和加价幅度
//     都不由我们控制，再谈就是拿"也许能谈"当结论，不诚实。
//   - 精铺试水的纪律是"小钱验证需求"。起订量超过试水 3 倍，占用资金已经超出一轮试水能扛的
//     容错范围：一批卖不动就直接压死，这不叫试水。
//   - 3 倍以内还有一条退路——把试水提到 MOQ（加钱不换供应商）；超过 3 倍，加钱也换不来
//     对需求的验证价值，只剩整批压货。
//   判定用**原始比值**，不看四舍五入后的 multiple：301 ÷ 100 显示 3.0 倍，但 301 > 300 就是
//   bulk-only，不许因为四舍五入把 bulk-only 说成 negotiate。
import {num} from '../platforms/core/schema.mjs';

/** 谈判上界：moq ≤ 3×qty 算"还能谈"，超过就是整批压货。改它会让已有结论不可比。 */
export const NEGOTIATE_MAX_MULTIPLE = 3;

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 严格正数：只接受有限数字或数字字符串（num 会挡掉 -1/-9999/空串这类哨兵）。
 * 0 / 负数 → null：1688 用 0 表示"没采到"，不是"一件起订"。
 */
function positive(v) {
  const n = num(v);
  return n === null || n <= 0 ? null : n;
}

/**
 * 判断供应商能不能接试水小单。
 *
 * @param {object} input
 * @param {number|string|null} input.moq 起订量（1688 的件；原始字段 min_order_quantity）
 * @param {number|string|null} input.qty 打算试水的件数（与 moq 同单位）
 * @param {number|null} [input.unitCostPerPackage] 单位到岸成本（USD/单位，来自 cost.mjs 的 landed USD）；
 *   缺了资金两栏就是 null，但 verdict 照判——判"能不能小单"不依赖成本。
 * @param {number|null} [input.price] 单件售价（USD）。**不参与本函数**：压货资金必须用到岸成本，
 *   拿零售价算会虚高，所以这里不读它；保留在签名里只为让调用方把售价一起递进来，不另开参数。
 * @returns {{
 *   ok:boolean, moq:number|null, qty:number|null,
 *   verdict:'fits'|'negotiate'|'bulk-only'|'unknown',
 *   moqCapitalUsd:number|null, qtyCapitalUsd:number|null,
 *   multiple:number|null, note:string, actionable:string
 * }}
 *   ok 只回答"能不能按试水件数直接下单"：fits 才是 true；negotiate / bulk-only / unknown 都是 false。
 *   moqCapitalUsd = moq × 单位到岸成本（压起订量要占的钱）；qtyCapitalUsd = qty × 同一单价（试水件数要占的钱）。
 *   两栏单位跟 unitCostPerPackage 一致；本函数只做乘法，不换汇率、不折算包/件。
 */
export function assessSupplyFit({moq, qty, unitCostPerPackage = null, price = null} = {}) {
  void price; // 见 JSDoc：售价不参与判定与资金，避免"用零售价算压货"的虚高口径
  const moqN = positive(moq);
  const qtyN = positive(qty);
  const cost = positive(unitCostPerPackage);

  const moqCapitalUsd = moqN !== null && cost !== null ? round2(moqN * cost) : null;
  const qtyCapitalUsd = qtyN !== null && cost !== null ? round2(qtyN * cost) : null;
  // 展示用比值：保留一位小数；判定另有原始比值，不拿这个数比
  const multiple = moqN !== null && qtyN !== null ? round1(moqN / qtyN) : null;

  // ① 没有起订量：最危险的情况。不许默认 1 件，只能让调用方去问供应商。
  if (moqN === null) {
    return {
      ok: false,
      moq: null,
      qty: qtyN,
      verdict: 'unknown',
      moqCapitalUsd: null,
      qtyCapitalUsd,
      multiple: null,
      note: '报价没给起订量，下单前必须问',
      actionable: '向供应商要最低起订量（MOQ）和对应单价，再决定试水件数',
    };
  }

  // ② 没有试水件数（或写 0）：没有比较对象，同样判不了。0 不是"任意量都能做"。
  if (qtyN === null) {
    return {
      ok: false,
      moq: moqN,
      qty: null,
      verdict: 'unknown',
      moqCapitalUsd,
      qtyCapitalUsd: null,
      multiple: null,
      note: '没给试水件数（或为 0），判不了能不能小单',
      actionable: '先定一个能承受的试水件数，再拿它去问供应商能不能做',
    };
  }

  if (moqN <= qtyN) {
    return {
      ok: true,
      moq: moqN,
      qty: qtyN,
      verdict: 'fits',
      moqCapitalUsd,
      qtyCapitalUsd,
      multiple,
      note: '可以按试水件数下单',
      actionable: '按试水件数下单，先拿样验货，再把这个成本写进选品结论',
    };
  }

  if (moqN <= qtyN * NEGOTIATE_MAX_MULTIPLE) {
    return {
      ok: false,
      moq: moqN,
      qty: qtyN,
      verdict: 'negotiate',
      moqCapitalUsd,
      qtyCapitalUsd,
      multiple,
      note: `起订量是试水的 ${multiple} 倍，谈小单或把试水提到 ${moqN} 件`,
      actionable: '带着试水件数去谈小单（可接受少量加价）；谈不下就把试水提到起订量，按 moqCapitalUsd 重算占用',
    };
  }

  return {
    ok: false,
    moq: moqN,
    qty: qtyN,
    verdict: 'bulk-only',
    moqCapitalUsd,
    qtyCapitalUsd,
    multiple,
    note: `起订量是试水的 ${multiple} 倍，这个品要么整批压货，要么换供应商`,
    actionable: '换一个起订量能做到试水件数的供应商；坚持这家就得按整批压货重算资金和回本周期',
  };
}
