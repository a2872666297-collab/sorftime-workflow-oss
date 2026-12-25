// word-bank-merge.mjs — 重算词库时保留"重算不出来"的旧词（2026-12-23；评审打回后改按词并集）
// 背景：留痕/台账会按归档裁剪，重算只能遍历台账里现有的词；被裁掉的词直接消失（首版缺陷：丢 35 个 US 旧验证词，含 2 个有战绩）。
// 口径：站点重算得出来的词整份用新战绩；旧词库里重算不出、但新结果没有的词（按 word 小写对比）并集保留，不改写新词。
// 重算不出的整站（如 DE：原始回包不在本机）沿用旧词库那份。
/**
 * @param {Record<string, Array<object>>} sites 新算出来的站点词表（原地补充）
 * @param {Record<string, Array<object>>} oldSites 旧词库里的站点词表
 * @returns {Array<{site:string, added:number, keptWhole:boolean, total:number}>} 每个站点补回了多少旧词 / 是否整站保留
 */
export function mergeLegacySites(sites, oldSites) {
  const kept = [];
  for (const [site, list] of Object.entries(oldSites ?? {})) {
    if (!Array.isArray(list) || !list.length) continue;
    const current = Array.isArray(sites[site]) ? sites[site] : [];
    const seen = new Set(current.map((x) => String(x?.word ?? '').toLowerCase()));
    const added = [];
    for (const item of list) {
      const key = String(item?.word ?? '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      added.push(item);
    }
    const keptWhole = current.length === 0;
    if (added.length || keptWhole) {
      sites[site] = current.length ? [...current, ...added] : list;
      kept.push({site, added: keptWhole ? list.length : added.length, keptWhole, total: sites[site].length});
    }
  }
  return kept;
}
