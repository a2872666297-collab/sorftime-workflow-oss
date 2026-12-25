// response-cache.mjs — 取数缓存的薄封装（全局、按天分桶）
//
// 全局缓存的理由：
//   1. 同一天反复跑（调参、换种子）时，榜单和类目大盘当天不会变，重拉一遍只是白花额度；
//   2. 方向词→细分类目的映射几个月都不会变，类目关键词一周内也基本稳，可以放长 TTL；
//   3. 跨天必须重新拉：选品看的是当天数据，缓存不能跨天装新。
//
// 文件格式：{savedAt, schema, payload}。读的时候把 payload 原样返回，不让时间戳污染解析器。
// 坏文件（JSON 断了、没有 payload）当作没缓存，重新拉。
//
// ── 结构版本（2026-11-27 加）─────────────────────────────────────────────
// 起因：给 marketRecord 加了 reviewHeadroomPct 字段，但缓存里存的是**映射后的记录**，
// 新字段在缓存里根本不存在——程序读了一整天旧结构，还看不出来。手动把缓存目录挪走才验证成功。
// 这种事不报错、只是静默地少一个字段，属于最危险的一类。
//
// 做法：
//   · 派生记录（我们自己映射出来的，形状由代码决定）带 schema 版本；版本对不上就当没缓存。
//   · 原始回包（服务端定形状，如 boards/ 下的榜单）**不校验**——服务端改结构时本来就该按接口
//     重新适配，拿代码版本号去作废它们只会白花额度。
//   · 改了 adapter 的输出结构，就把 CACHE_SCHEMA +1。
//
// 判断"派生 vs 原始"用路径：boards/ 是原始回包，其余（markets / deep / detail / keywords…）
// 都是派生记录。这个约定在本仓库里是稳定的。

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

/**
 * 派生记录的结构版本。**改了这些记录的输出字段就 +1。**
 * 1 → 2（2026-11-27）：marketRecord 增加 reviewHeadroomPct / reviewHeadroomTier / reviewHeadroomNote，
 *   并把 reviewHeavyShare 的算法从"只算 1001+"修成"算 501+"（旧正则匹配了一个不存在的分档名）。
 * 3 → 4（2026-12-03）：pct() 对 (0,1) 裸数字不再 ×100（修 amazonOwnedShare / returnRate <1% 被放大 100 倍 bug），
 *   marketRecord 增加 platformPeakSeason 透传字段。
 */
export const CACHE_SCHEMA = 4;

/**
 * 只有这些目录存的是**我们自己映射出来的记录**（形状由代码决定），才做结构校验。
 *   markets/    marketRecord（类目大盘）
 *   keywords/   类目关键词记录
 *   deep/       单品/关键词级的派生记录
 * 其余目录是**服务端原样返回**的回包，形状由接口决定，不该因为我们的代码版本号被作废：
 *   boards/（榜单）、directions/（方向词→类目，TTL 30 天）、detail/（商品详情）、search/、top/
 *
 * ⚠️ 只对上面三个目录校验版本，不能对所有非 boards/ 的路径都校验：
 * directions/ 的"方向词→类目"缓存 TTL 30 天，一次作废会白烧 30 次调用，一个品都拉不到。
 * 那类映射几个月才变一次，跟记录字段结构毫无关系。改别的目录的内容形状时，把目录名加进来。
 */
const VERSIONED_DIRS = Object.freeze(['markets', 'keywords', 'deep']);

/** 这个路径存的是不是我们要校验结构的派生记录 */
const isDerivedRecord = (file) => {
  const parts = String(file).replace(/\\/g, '/').split('/');
  return parts.some((p) => VERSIONED_DIRS.includes(p));
};

export function readFresh(file, {maxAgeDays = null, now = Date.now(), schema = CACHE_SCHEMA} = {}) {
  if (!existsSync(file)) return null;
  let rec;
  try {
    rec = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!rec || rec.savedAt === undefined || rec.payload === undefined) return null;
  // 派生记录：结构版本对不上就当没缓存（升级前的旧记录没有 schema 字段，同样算对不上）
  if (isDerivedRecord(file) && rec.schema !== schema) return null;
  if (maxAgeDays === null) return rec.payload;
  const ageMs = now - Date.parse(rec.savedAt);
  if (!Number.isFinite(ageMs) || ageMs < 0) return null;
  return ageMs <= maxAgeDays * 86400000 ? rec.payload : null;
}

export function writeCache(file, payload, {schema = CACHE_SCHEMA} = {}) {
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, JSON.stringify({savedAt: new Date().toISOString(), schema, payload}, null, 1) + '\n');
  return payload;
}

/** 文件名用的 slug：词/名字 → 小写连字符 */
export function slug(text, max = 48) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max);
}
