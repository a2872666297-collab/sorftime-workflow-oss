// _fx.mjs — 测试专用：给一份固定的汇率快照（不是测试文件，node --test 不会跑它）
//
// 2026-12-11 用户定调"汇率必须联网"之后，生产代码取不到实时汇率就写"算不出"，
// 不再拿 7.2 兜底。离线测试没有网络，所以这里显式钉一份确定的数，让算账断言有准头。
// 要测"没汇率 → 算不出"的路径：clearFxSnapshot()，别偷偷塞一个 7.2。
import {clearFxSnapshot, setFxSnapshot} from '../economics/fx-live.mjs';

export const TEST_FX = Object.freeze({
  ok: true,
  base: 'USD',
  date: '2026-12-01',
  source: '测试固定汇率',
  // 口径与接口一致：rates[币种] = 1 USD 兑多少该币种（所以 USD/SGD 的汇率是 1.2905）。
  // 数值取 config.fx.usdPer 的倒数，让历史上按旧表写的断言继续成立。
  rates: {
    USD: 1,
    CNY: 7.2,
    GBP: 1 / 1.3095,
    EUR: 1 / 1.0922,
    SGD: 1 / 0.7749,
    MYR: 1 / 0.2427,
    THB: 1 / 0.029547,
    VND: 1 / 0.00003848,
    IDR: 1 / 0.00005496,
    TWD: 1 / 0.030407,
    PHP: 1 / 0.015683,
    BRL: 1 / 0.19152,
    JPY: 1 / 0.006263,
  },
});

// 导入即生效：这个文件只被测试 import
setFxSnapshot(TEST_FX);

export {clearFxSnapshot, setFxSnapshot};
