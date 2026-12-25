// picks-sheet-common.mjs — 合并清单的标签常量与纯展示小件（从 picks-sheet.mjs 拆出，公开出口由主文件再导出）
import fs from 'node:fs';
import path from 'node:path';
import {HEADROOM_TIERS} from '../analyzers/entry-headroom.mjs';

export const LEAD_LABEL = '线索';

export const LEAD_NOTE = `"${LEAD_LABEL}"的意思是：过了初筛（价格带、评论数、评分、月销、重量，不是大牌，不是中国卖家不碰的货），还没算账——拿货价、头程、关税、专利都没核。它不是"值得做"，只是"没被排除"。`;

export const CROWDED_LABEL = '类目难进';

export const RIVAL_QUIET_MAX = 2;

export const RIVAL_QUIET_HINT = '按词找的对手里几乎没有新面孔卖得动';

export const SEEN_ORDER = {从没见过: 0, 今天前几轮见过: 1, 往日见过: 2};

export const TIER_LABEL = Object.fromEntries(HEADROOM_TIERS.map((t) => [t.key, t.label]));

export const TIER_RANK = {open: 0, workable: 1, tight: 2, sealed: 3};

export const hintsOf = (x) =>
  [x.adHeavy && '大词广告打不动', x.feeHeavy && '配送费偏高', x.premium && '比均价贵'].filter(Boolean);

export const isBackup = (x) =>
  x.verdict === '待核' && (x.pending ?? []).some((r) => String(r).includes('同类目已选更优'));

export const fromIndex = (x) => !Array.isArray(x.sources) || x.sources.includes('index');

export const tierRank = (x) => TIER_RANK[x?.headroom?.tier] ?? 1.5;

export const bySeen = (a, b) =>
  SEEN_ORDER[a.seen] - SEEN_ORDER[b.seen] ||
  Number(Boolean(a.rivalHint)) - Number(Boolean(b.rivalHint)) ||
  tierRank(a) - tierRank(b) ||
  (b.rivals?.freshSelling ?? -1) - (a.rivals?.freshSelling ?? -1) ||
  (a.hints.length ? 1 : 0) - (b.hints.length ? 1 : 0) ||
  (b.sales ?? 0) - (a.sales ?? 0);

export const headroomText = (x) =>
  x?.headroom?.pct == null || !x.headroom.tier
    ? '缺'
    : `${x.headroom.pct}% ${TIER_LABEL[x.headroom.tier] ?? x.headroom.tier}${x.mainstream === false ? '*' : ''}`;

export const firstUrl = (v) => {
  const one = Array.isArray(v) ? v[0] : v;
  return typeof one === 'string' && /^https?:\/\//.test(one) ? one : null;
};

export function thumbUrl(image, width = 160) {
  const u = String(image ?? '');
  if (!u) return null;
  return /media-amazon\.com\/images\/I\//.test(u)
    ? u.replace(/(\.[A-Za-z0-9_]*)?\.(jpg|jpeg|png|webp)$/i, `._AC_SX${width}_.jpg`)
    : u;
}

export const tally = (list) => list.reduce((m, x) => ((m[x.seen] = (m[x.seen] ?? 0) + 1), m), {});

export const rivalText = (x) => {
  const r = x?.rivals;
  if (!r) return '没找';
  const judged = r.judged ? '' : '（词没判对口）';
  if (!r.n) return `词不对口（搜回 ${r.scanned ?? '?'} 条，都不是它的对手）${judged}`;
  return `${r.n} 个｜最高评论 ${r.maxReviews ?? '缺'}｜新面孔卖得动 ${r.freshSelling ?? '缺'}${judged}`;
};

export const CARRIED_HINT = '沿用上一份清单：来源那一轮的输出已经不在了，没被任何规则剔除';

export const WATCHLIST_HINT =
  '沿用记分牌里的登记：来源那一轮的输出已经不在了，没被任何规则剔除（类目、图没记，品来源按平台推的）';

export const isCarriedHint = (h) => /沿用上一份清单|沿用记分牌里的登记/.test(String(h));

export const mdCell = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');

export const clip = (s, n) =>
  [...String(s ?? '')].length > n ? `${[...String(s)].slice(0, n).join('')}…` : String(s ?? '');

export const money = (v) => (v == null ? '缺' : `$${v}`);

export const idLabelOf = (sheet) =>
  [...(sheet?.leads ?? []), ...(sheet?.crowded ?? [])].some((c) => c.platform && c.platform !== 'amazon')
    ? '商品编号'
    : 'ASIN';

export function sourceLineOf(leads) {
  const foreign = (leads ?? []).filter((x) => !x.index);
  if (!foreign.length) return '品全部来自隐赚指数榜（potential_product）。';
  const amazon = foreign.filter((x) => !x.platform || x.platform === 'amazon').length;
  const others = foreign.length - amazon;
  const head = amazon ? `⚠️ 有 ${amazon} 条的来源不是隐赚榜，单列在最后` : '亚马逊的品全部来自隐赚榜';
  const tail = others ? `；另有 ${others} 条来自别的平台的类目畅销榜（那些平台没有隐赚榜）` : '';
  return `${head}${tail}。`;
}

export const foreignTitle = (list) =>
  (list ?? []).some((x) => !x.platform || x.platform === 'amazon')
    ? '⚠️ 来源不是隐赚榜的'
    : '别的平台的类目畅销榜（没有隐赚榜）';

export function carriedNote(carried) {
  const n = (carried?.leads ?? 0) + (carried?.crowded ?? 0) + (carried?.backups ?? 0);
  if (!n) return null;
  return `**有 ${n} 条沿用上一份的记录**（线索 ${carried.leads}、${CROWDED_LABEL} ${carried.crowded}、同类目备胎 ${carried.backups}）：它们所在那一轮的输出文件已经不在磁盘上（被盖掉或删了），没有被任何规则剔除，照上一份清单 / 记分牌的登记原样留着、没有重新判；"提醒"一栏写着沿用自哪里，先后不代表什么。`;
}

export const localImageFile = (id, imagesDir) =>
  imagesDir && fs.existsSync(path.join(imagesDir, `${String(id ?? '').replace(/[^A-Za-z0-9._-]/g, '_')}.jpg`))
    ? path.join(imagesDir, `${String(id ?? '').replace(/[^A-Za-z0-9._-]/g, '_')}.jpg`)
    : null;

export const localImageMarkdown = (x, imagesDir) =>
  localImageFile(x.id, imagesDir) ? `![主图](images/${String(x.id).replace(/[^A-Za-z0-9._-]/g, '_')}.jpg)` : '没图';
