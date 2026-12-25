// ip-manual.mjs — 商标 / 版权的人工签收闸（2026-12-11）
//
// 为什么不是自动查：Sorftime 没有商标/版权接口；公开商标库只能查"同名/近似文字"，
// 查不出"整体混淆"，给一个自动"通过"只会让人误以为清过了。所以这里只做一件事：
// 没有人工签收文件，就不许把候选叫"可做"。
//
// 签收文件（每个 ASIN 一份，放 out/ip-cleared/<ASIN>.json）：
//   {"trademark": true, "copyright": true, "by": "谁", "date": "2026-12-11", "note": "查了什么"}
// 两个都 true 才算签收；缺文件、缺字段、读不了都算"待核"。
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

export const IP_MANUAL_DIR = 'out/ip-cleared';

/**
 * @param {string} asin
 * @param {{dir?:string}} [opts]
 * @returns {{cleared:boolean, file:string, trademark?:boolean, copyright?:boolean, by?:string|null, date?:string|null, error?:string}}
 */
export function ipManualOf(asin, {dir = IP_MANUAL_DIR} = {}) {
  const file = join(dir, `${String(asin ?? '').trim()}.json`);
  if (!existsSync(file)) return {cleared: false, file, missing: ['trademark', 'copyright']};
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const trademark = j?.trademark === true;
    const copyright = j?.copyright === true;
    return {
      cleared: trademark && copyright,
      file,
      trademark,
      copyright,
      by: j?.by ?? null,
      date: j?.date ?? null,
    };
  } catch (err) {
    return {cleared: false, file, error: `签收文件读不了：${String(err?.message ?? err).slice(0, 80)}`};
  }
}
