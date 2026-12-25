// programs/select/select-flags.mjs — 选品专利初筛相关开关
import {intArg} from '../shared.mjs';

/**
 * 专利全量初筛的开关（2026-11-30，纯函数，测试不用起整个 CLI）。
 *
 * 默认开，但**只接美国源**：免费关键词级初筛走 Google Patents 的美国外观设计，
 * 别的平台没有对应源，跳过并在报告 limitation 里写明"没查不等于没问题"。
 * `--no-patent-screen` 显式关闭；`--patent-screen` 是默认开的对称写法（amazon 上无副作用）。
 *
 * @param {{platform:string, args?:object}} input
 * @returns {{patentScreen:boolean, patentScreenLimit:number, patentScreenSkipReason:string|null}}
 */
export function patentScreenFlags({platform, args = {}} = {}) {
  const isAmazon = String(platform) === 'amazon';
  const explicitlyOff = args['no-patent-screen'] === true;
  return {
    patentScreen: isAmazon && !explicitlyOff,
    patentScreenLimit: intArg(args['patent-screen-limit'], 20),
    // 专利密集线（2026-12-10 加，自定线）：关键词级初筛的命中数 ≥ 这个数，就把这个候选排到同档的后面。
    // 由头：那天三个候选全被专利打死，钱花在"算完账才发现不能做"上；专利初筛不花额度，比算账便宜得多。
    // 0 = 不按专利密度重排（只报告、不排序）。
    patentDenseMax: intArg(args['patent-dense-max'], 50),
    // 图搜外观专利闸（2026-12-10 加）：只查排最前面的 N 个候选，一次图搜 450 + 状态核实 150/件。
    // 0 = 不查。默认 3 个：查到的在权命中直接进双闸，比关键词源可靠得多（关键词会搜到同名不同物）
    patentImageGate: intArg(args['patent-image-gate'], 3),
    patentScreenSkipReason: isAmazon
      ? explicitlyOff
        ? '本轮显式 --no-patent-screen：没做关键词级专利初筛，没查不等于没问题。'
        : null
      : '专利初筛只接了美国源（amazon 平台）：这个平台本轮跳过关键词初筛，"没查"不等于"没问题"。',
  };
}
