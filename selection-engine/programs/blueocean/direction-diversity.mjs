// direction-diversity.mjs — 蓝海方向词源头形态簇分布与画像建议防扎堆（纯函数，0 接口调用）
//
// 背景（2026-12-24 用户定调"上游开宽水源，不在下游修堤坝"）：
//   实测一轮 20 个方向词里前 8 个全是 mat（宠物喂食垫/狗碗垫/舔食垫/猫砂垫/嗅闻垫/杯垫/沥水垫/水槽垫），
//   根因是画像建议组内按"战绩×轻小权重"取裸分前 5 且免检直通，绕过了近重复降权与探索池。
// 本模块只做"探索方向怎么分散"，不改任何选品硬门、评级或候选排序；抛货词过滤由调用方注入 isBulky。

export const DEFAULT_DIRECTION_EXPLORE_COUNT = 6; // 自定线：画像建议词进池时默认留出 6 个均匀探索名额（可 --direction-explore-count 改；2026-12-24 晚由 4 上调）

const TAIL_SKIP = new Set(['set', 'sets', 'pack', 'packs', 'pcs', 'piece', 'pieces', 'ct', 'count']);
const STOP_TAIL = new Set(['of', 'for', 'with', 'and', 'the', 'to', 'in', 'on']);

function singularWord(token) {
  const t = String(token ?? '').toLowerCase();
  if (t === 'knives') return 'knife';
  if (/ches$|shes$|xes$|zes$|sses$/.test(t) && t.length > 4) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !/ss$|us$|is$/.test(t)) return t.slice(0, -1);
  return t;
}

/** 取方向词的头名词（跳过尾部"4 件套/set/pack/for/with"等修饰），作为形态归簇的主干 */
export function headNounOf(word) {
  const toks = String(word ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  // 英文中心词在 "for + 用途/对象" 之前（lick mat for dogs 的中心词是 mat，不是 dogs）
  const forIdx = toks.indexOf('for');
  const copy = forIdx > 0 ? toks.slice(0, forIdx) : toks.slice();
  while (copy.length > 1) {
    const last = copy[copy.length - 1];
    if (TAIL_SKIP.has(last) || STOP_TAIL.has(last) || /^\d+$/.test(last)) copy.pop();
    else break;
  }
  const head = copy[copy.length - 1] ?? toks[toks.length - 1] ?? '';
  return singularWord(head);
}

const CLUSTER_SYNONYMS = {
  mat: ['mat', 'coaster', 'pad', 'trivet', 'placemat'], // 垫子/杯垫/锅垫/餐垫同属垫形态簇，防"换个用途又是垫"
  tray: ['tray', 'platter'], // 托盘/餐盘托
  box: ['box', 'case'], // 盒/箱壳
};
const SYNONYM_TO_CLUSTER = Object.fromEntries(
  Object.entries(CLUSTER_SYNONYMS).flatMap(([k, list]) => list.map((w) => [w, k])),
);

/** 方向词形态簇键：同义词（mat/coaster 等）归同一簇，其余按规范头名词各自成簇 */
export function wordClusterOf(word) {
  const h = headNounOf(word);
  if (!h) return 'unknown';
  return SYNONYM_TO_CLUSTER[h] ?? h;
}

const round1 = (v) => Math.round(Number(v) * 10) / 10;

/** 方向词源头形态簇分布统计（供报告"源头形态覆盖"如实展示，不拿下游配额遮丑） */
export function directionClusterSummary(words = []) {
  const list = (Array.isArray(words) ? words : []).map((w) => String(w ?? '').trim()).filter(Boolean);
  const clusters = {};
  for (const w of list) {
    const c = wordClusterOf(w);
    clusters[c] = (clusters[c] ?? 0) + 1;
  }
  const padTrayCount = (clusters.mat ?? 0) + (clusters.tray ?? 0);
  return {
    total: list.length,
    clusterCount: Object.keys(clusters).length,
    clusters,
    padTrayCount,
    padTraySharePct: list.length ? round1((padTrayCount * 100) / list.length) : 0,
  };
}

/** 组内按形态簇去重挑词：每个形态簇只取排序最高的那 1 个（入参须已排好序），最多 maxCount 个，绝不拿同簇凑满 */
export function pickDiverseGroupWords(sortedList, maxCount = 5, {clusterOf = wordClusterOf} = {}) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(sortedList) ? sortedList : []) {
    const c = clusterOf(item?.word ?? item);
    if (seen.has(c)) continue;
    seen.add(c);
    out.push(item);
    if (out.length >= maxCount) break;
  }
  return out;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (const ch of String(s ?? '1')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h || 1;
}

/** 确定性均匀洗牌（不加战绩、不加形态权重：探索词一律平等，守"不凭感觉加权重"纪律） */
function uniformShuffle(items, seedTag) {
  const a = items.slice();
  const rand = mulberry32(hashStr(seedTag));
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 把探索词均匀穿插进主列表（避免探索词全堆末尾在截断时永远轮不到） */
function interleaveEvenly(main, extra) {
  if (!extra.length) return main.slice();
  const out = [];
  const step = Math.max(1, Math.floor(main.length / (extra.length + 1)));
  let j = 0;
  for (let i = 0; i < main.length; i += 1) {
    out.push(main[i]);
    if ((i + 1) % step === 0 && j < extra.length) out.push(extra[j++]);
  }
  while (j < extra.length) out.push(extra[j++]);
  return out;
}

/**
 * 画像自动建议词进池的防窄混流（只作用于 --directions-from-profile，手写 --directions 不走这里）：
 *   1) 组间轮转交错摊开 4 组建议，剔除禁忌/抛货/停用词，建议源词上限仍 20；
 *   2) 主建议位对同一形态簇设上限 clusterCap（默认 14 个主位时 cap=2，至少覆盖 8 种形态簇）；
 *   3) 留出 exploreCount（默认 6，2026-12-24 晚由 4 上调）个探索名额（主位不足时一并补齐目标总数；
 *      exploreCount=0 例外：不留就是不留，不拿词库词补），从词库干净词里"均匀随机"抽（非抛货、非禁忌、非停用），
 *      优先抽未验证过的新词（yieldCats 无或 0），不够再退回有战绩词；均匀穿插进主建议词中，不让画像建议 100% 锁死整轮方向。
 * @returns {{words:string[], stats:object}}
 */
export function blendProfileDirections({
  groups = [],
  bankWords = [],
  seedsCount = 20,
  exploreCount = DEFAULT_DIRECTION_EXPLORE_COUNT,
  seedTag = '1',
  isTaboo = null,
  isBulky = null,
  isStopped = null,
} = {}) {
  const targetTotal = Math.max(0, Math.min(Math.trunc(Number(seedsCount)) || 0, 20));
  const cleanWord = (w) =>
    String(w ?? '')
      .trim()
      .toLowerCase();
  const usable = (w) =>
    Boolean(w) &&
    !(typeof isTaboo === 'function' && isTaboo(w)) &&
    !(typeof isBulky === 'function' && isBulky(w)) &&
    !(typeof isStopped === 'function' && isStopped(w));

  const lists = (Array.isArray(groups) ? groups : []).map((g) =>
    Array.isArray(g?.seedWords) ? g.seedWords.map(cleanWord).filter((w) => w && usable(w)) : [],
  );
  const roundRobin = [];
  const seen = new Set();
  for (let round = 0; lists.some((l) => l.length > round); round += 1) {
    for (const list of lists) {
      const w = list[round];
      if (w && !seen.has(w)) {
        seen.add(w);
        roundRobin.push(w);
      }
    }
  }
  const suggestedPool = roundRobin.slice(0, 20); // --directions-from-profile 建议源词仍限 20 个

  const exploreReq = Math.max(0, Math.trunc(Number(exploreCount) || 0));
  const exploreReserved = Math.min(exploreReq, Math.floor(targetTotal / 2));
  const mainTarget = Math.max(0, targetTotal - exploreReserved);
  const clusterCap = Math.max(1, Math.ceil(Math.max(1, mainTarget) / 8));

  const clusterCounts = {};
  const mainWords = [];
  let droppedByCluster = 0;
  for (const w of suggestedPool) {
    if (mainWords.length >= mainTarget) break;
    const c = wordClusterOf(w);
    if ((clusterCounts[c] ?? 0) >= clusterCap) {
      droppedByCluster += 1;
      continue;
    }
    clusterCounts[c] = (clusterCounts[c] ?? 0) + 1;
    mainWords.push(w);
  }

  const chosen = new Set(mainWords);
  // 2026-12-24 晚：探索位优先给"未验证过的新词"（词库无 yieldCats 记录或 =0），不够再退回有战绩词。
  // 依据（2026-12-24 US 一轮，非证明）：本轮仅有的 2 个新候选（leather stamping tools、wood carving）
  // 全部来自 4 个探索位，16 个"有战绩"建议词一个新候选没带来；至少别把探索名额再花回验证过的词上。
  const bankNew = [];
  const bankOld = [];
  const bankSeen = new Set();
  for (const item of Array.isArray(bankWords) ? bankWords : []) {
    const w = cleanWord(typeof item === 'string' ? item : item?.word);
    if (!w || chosen.has(w) || bankSeen.has(w) || !usable(w)) continue;
    bankSeen.add(w);
    const yielded = Math.max(0, Number(typeof item === 'object' && item ? (item.yieldCats ?? 0) : 0) || 0);
    (yielded > 0 ? bankOld : bankNew).push(w);
  }
  const shuffledNew = uniformShuffle(bankNew, `${seedTag}#dir-explore`);
  const shuffledOld = uniformShuffle(bankOld, `${seedTag}#dir-explore-old`);
  // 2026-12-24 晚评审：显式 exploreCount=0 就是不留探索名额——建议词不足目标总数也不拿词库词补（0 = 不留）
  const needed = exploreReq > 0 ? Math.max(0, targetTotal - mainWords.length) : 0;
  const exploreWords = needed > 0 ? [...shuffledNew, ...shuffledOld].slice(0, needed) : [];

  // 词库干净词不足时宁少不凑（不拿超额同簇或抛货词硬填 targetTotal）
  const words = interleaveEvenly(mainWords, exploreWords).slice(0, targetTotal);
  const mainSet = new Set(mainWords);
  const newWordSet = new Set(bankNew);
  const suggestedUsed = words.filter((w) => mainSet.has(w)).length;
  return {
    words,
    stats: {
      mode: 'profile_blend',
      targetTotal,
      clusterCap,
      droppedByCluster,
      suggestedUsed,
      exploreUsed: words.length - suggestedUsed,
      exploreUnverified: words.filter((w) => !mainSet.has(w) && newWordSet.has(w)).length,
      exploreReserved,
      ...directionClusterSummary(words),
    },
  };
}
