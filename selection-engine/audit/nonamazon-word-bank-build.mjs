// audit/nonamazon-word-bank-build.mjs — 从留痕现算"亚马逊以外的验证词库"（0 积分、离线）
//
// 背景（2026-12-08）：沃尔玛 / Shopee 的日常入口没有卖家点的词时，拿本站热词榜当方向词，每个词花 1 次类目搜索。
// 留痕逐词盘过：沃尔玛热词榜上的词绝大多数搜了回 0 类目、或回了类目但全被共识黑名单剔掉，带出过可用细分类目的
// 只有个别——热词榜是"买家在搜什么"（品牌 / 影视 IP / 杂货），不是"能做什么货"。
// 同期静态英文方向词过半带回了可用细分类目。逐词的原始证据在 demo_raw.jsonl（热词榜回包 + 按词类目搜索回包）。
//
// 一个词算"验证过" = 在某轮亚马逊以外的选品里被当方向词翻过（meta.categories.directionsUsed，含补抽），并且
//   · 带回过词面沾边的可用细分类目（markets[].direction = 该词，且类目名与词有共同核心名词，nameRelevance > 0），或
//   · 它的"不沾边"类目被本地模型捞回过（rescued[].direction = 该词）。
// 热词榜上的词反过来算"黑名单"：翻过但从来没验证过 → denyWords，运行时不再为它花搜索调用。
// 词面有硬伤的词（大牌 / 卖家禁忌 / 品牌IP / 强季节…，见 programs/select/direction-words.mjs 的 hotWordRejectionReasons）
// 不进词库——那些词即使捞回过类目也不是通款方向词。
//
// 用法（仓库根目录）：
//   node selection-engine/audit/nonamazon-word-bank-build.mjs            只看：各平台多少验证词、多少黑名单词
//   node selection-engine/audit/nonamazon-word-bank-build.mjs --write   写出 programs/select/nonamazon-word-bank.json
// 数据来源：out/boards/<日期>/<轮>/select.json（每轮每词的结局）+ demo_raw.jsonl（热词榜上有哪些词）。
// 跑过一轮沃尔玛 / Shopee 选品就有自己的词；刚装仓库词库是空的，日常入口退回"热词预筛 + 站点词表"。
import fs from 'node:fs';
import path from 'node:path';
import {readRawLines, rawLogSources} from './raw-log-store.mjs';
import {hotWordRejectionReasons} from '../programs/select/direction-words.mjs';
import {nameRelevance} from '../programs/select/rules.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

/** 热词榜回包的判定：walmart_keyword_list 是沃尔玛的；shopee_keyword_search 不带 keyword 参数的是 Shopee 热词榜 */
const HOT_TOOLS = new Set(['walmart_keyword_list', 'shopee_keyword_search']);

const walkBoards = (dir) => {
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkBoards(p));
    else if (e.name === 'select.json') out.push(p);
  }
  return out;
};

/**
 * 从留痕算词库。纯读：rawFile（demo_raw.jsonl，按行流式）、boardsDir（各轮 select.json）。
 * @returns {{rounds:number, words:number, hotWords:number, platforms:Object, denyWords:Array, excluded:Array}}
 */
export async function buildNonAmazonWordBank({rawFile, boardsDir, asOf, log = console.log} = {}) {
  const hotWordsByPlatform = await collectHotWordsByPlatform(rawFile);
  const {wordStats, rounds} = collectWordStats(boardsDir);
  const {platforms, excluded, denyWords} = summarizeWordBank({wordStats, hotWordsByPlatform});
  if (log) logWordBankSummary({rounds, wordStats, hotWordsByPlatform, platforms, denyWords, excluded, asOf, log});
  return {
    rounds,
    words: wordStats.size,
    hotWords: [...hotWordsByPlatform.values()].reduce((a, s) => a + s.size, 0),
    platforms,
    denyWords,
    excluded,
  };
}

async function collectHotWordsByPlatform(rawFile) {
  // ── 1. 留痕：热词榜上有哪些词（按平台） ──
  const hotWordsByPlatform = new Map(); // platform -> Set(word)
  // 留痕已按日 / 按 run 切成多份：走统一入口。遗留文件和切分目录里都没有来源时整段跳过（与原"文件不存在"一致）
  const rawSources = rawFile ? rawLogSources({rawPath: rawFile}) : [];
  if (rawSources.length) {
    for await (const line of readRawLines({rawPath: rawFile, sources: rawSources})) {
      if (!line.includes('walmart_keyword_list') && !line.includes('shopee_keyword_search')) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (!HOT_TOOLS.has(j?.tool)) continue;
      if (j.tool === 'shopee_keyword_search' && j.args?.keyword !== undefined && j.args?.keyword !== null) continue; // 带词的是关键词明细，不是热词榜
      const platform = j.tool === 'walmart_keyword_list' ? 'walmart' : 'shopee';
      const rows = Array.isArray(j.response?.data) ? j.response.data : [];
      if (!hotWordsByPlatform.has(platform)) hotWordsByPlatform.set(platform, new Set());
      for (const r of rows) {
        const w = String(r?.keyword ?? '')
          .toLowerCase()
          .trim();
        if (w) hotWordsByPlatform.get(platform).add(w);
      }
    }
  }
  return hotWordsByPlatform;
}

function collectWordStats(boardsDir) {
  // ── 2. 各轮 select.json：每轮每词的结局 ──
  // 词 → 平台 → {rounds, cats(词面沾边的可用类目), rescued, lastRound}
  const wordStats = new Map();
  let rounds = 0;
  for (const file of walkBoards(boardsDir)) {
    let j;
    try {
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const platform = String(j?.meta?.platform ?? '').toLowerCase();
    if (!platform || platform === 'amazon') continue;
    // categories.directionsUsed 是全量翻过的词（首批 + 补抽）；meta.directionsUsed 只有首批
    const used =
      (Array.isArray(j?.meta?.categories?.directionsUsed) && j.meta.categories.directionsUsed.length
        ? j.meta.categories.directionsUsed
        : null) ??
      (Array.isArray(j?.meta?.directionsUsed) && j.meta.directionsUsed.length ? j.meta.directionsUsed : null) ??
      (Array.isArray(j?.meta?.directions) ? j.meta.directions : null);
    if (!used?.length) continue;
    rounds += 1;
    const rescuedWords = new Map(); // word -> count（本地模型从不沾边里捞回的）
    for (const r of j?.rescued ?? []) {
      const w = String(r?.direction ?? '')
        .toLowerCase()
        .trim();
      if (w) rescuedWords.set(w, (rescuedWords.get(w) ?? 0) + 1);
    }
    const catsByWord = new Map(); // word -> Set(类目名)
    for (const m of j?.markets ?? []) {
      const w = String(m?.direction ?? '')
        .toLowerCase()
        .trim();
      const name = String(m?.name ?? '').trim();
      if (!w || !name) continue;
      // 只认词面沾边的类目：模糊匹配带出来的（anyHit=false 时平台会整批放行）不算这个词的功劳
      if (!(nameRelevance(w, name).shared > 0)) continue;
      if (!catsByWord.has(w)) catsByWord.set(w, new Set());
      catsByWord.get(w).add(name);
    }
    const round = String(j?.meta?.day ?? path.basename(path.dirname(path.dirname(file))));
    for (const raw of used) {
      const w = String(raw ?? '')
        .toLowerCase()
        .trim();
      if (!w) continue;
      if (!wordStats.has(w)) wordStats.set(w, {});
      const per = wordStats.get(w);
      const o = per[platform] ?? {rounds: 0, cats: new Set(), rescued: 0, lastRound: ''};
      o.rounds += 1;
      for (const c of catsByWord.get(w) ?? []) o.cats.add(c);
      o.rescued += rescuedWords.get(w) ?? 0;
      if (round > o.lastRound) o.lastRound = round;
      per[platform] = o;
    }
  }
  return {wordStats, rounds};
}

function summarizeWordBank({wordStats, hotWordsByPlatform}) {
  // ── 3. 汇总：词库词（验证过、词面没有硬伤）+ 热词黑名单（翻过但从没验证过） ──
  const platforms = {};
  const excluded = [];
  const denyWords = [];
  for (const [word, per] of wordStats) {
    for (const [platform, o] of Object.entries(per)) {
      const validated = o.cats.size > 0 || o.rescued > 0;
      const isHot = hotWordsByPlatform.get(platform)?.has(word) ?? false;
      if (!validated) {
        if (isHot) {
          // 黑名单按词合并：哪个平台翻过没结果都算数（词的浪费不分平台）
          const existing = denyWords.find((x) => x.word === word);
          if (existing) {
            existing.rounds += o.rounds;
            if (!existing.platforms.includes(platform)) existing.platforms.push(platform);
          } else {
            denyWords.push({word, rounds: o.rounds, platforms: [platform], reason: ''});
          }
        }
        continue;
      }
      const reasons = hotWordRejectionReasons(word);
      if (reasons.length) {
        excluded.push({word, platform, reasons});
        continue;
      }
      (platforms[platform] ??= []).push({
        word,
        cats: o.cats.size,
        rescued: o.rescued,
        rounds: o.rounds,
        names: [...o.cats].slice(0, 6),
        lastRound: o.lastRound,
      });
    }
  }
  for (const list of Object.values(platforms)) {
    list.sort(
      (a, b) => b.cats - a.cats || b.rescued - a.rescued || b.rounds - a.rounds || a.word.localeCompare(b.word),
    );
  }
  denyWords.sort((a, b) => a.word.localeCompare(b.word));
  for (const d of denyWords) d.reason = `热词翻过 ${d.rounds} 轮，没带回过可用类目（${d.platforms.join('、')}）`;
  return {platforms, excluded, denyWords};
}

function logWordBankSummary({rounds, wordStats, hotWordsByPlatform, platforms, denyWords, excluded, asOf, log}) {
  log(
    `选品轮 ${rounds} 个（亚马逊以外）；翻过的词 ${wordStats.size} 个；热词榜词 ${[...hotWordsByPlatform.values()].reduce((a, s) => a + s.size, 0)} 个。AS_OF ${asOf}`,
  );
  for (const [platform, list] of Object.entries(platforms)) {
    log(`${platform}：验证过 ${list.length} 个词`);
    for (const x of list.slice(0, 12))
      log(
        `    ${x.word}｜可用类目 ${x.cats}${x.rescued ? `｜捞回 ${x.rescued}` : ''}｜翻过 ${x.rounds} 轮｜最近 ${x.lastRound}`,
      );
  }
  if (denyWords.length)
    log(
      `热词黑名单 ${denyWords.length} 个（翻过但没带回过可用类目，运行时不再为它们花搜索调用）：\n    ${denyWords.map((d) => d.word).join('、')}`,
    );
  if (excluded.length)
    log(
      `验证过但词面有硬伤、不进词库的 ${excluded.length} 个（大牌 / 禁忌 / 品牌IP…）：${excluded
        .slice(0, 10)
        .map((x) => `${x.word}(${x.reasons[0]})`)
        .join('、')}${excluded.length > 10 ? '…' : ''}`,
    );
}

/** 命令行入口：node selection-engine/audit/nonamazon-word-bank-build.mjs [--write] */
async function main() {
  const argv = process.argv.slice(2);
  const flag = (name, dflt) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    const i = argv.indexOf(`--${name}`);
    if (eq !== undefined) return eq.slice(name.length + 3);
    return i !== -1 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
  };
  const WRITE = argv.includes('--write');
  const root = process.cwd();
  const RAW = flag('raw', path.join(root, 'demo_raw.jsonl'));
  const BOARDS = flag('boards', path.join(root, 'out', 'boards'));
  const OUT = flag('out', path.join('selection-engine', 'programs', 'select', 'nonamazon-word-bank.json'));
  const AS_OF = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); // 上海日
  const result = await buildNonAmazonWordBank({rawFile: RAW, boardsDir: BOARDS, asOf: AS_OF});
  if (!WRITE) return result;
  const {platforms, denyWords} = result;
  if (!Object.keys(platforms).length && !denyWords.length) {
    console.log('留痕里还没有亚马逊以外的选品轮，词库会是空的——先跑一轮再重算，不写空文件');
    process.exitCode = 2;
    return result;
  }
  const payload = {
    asOf: AS_OF,
    note: '由 selection-engine/audit/nonamazon-word-bank-build.mjs 从留痕现算，别手改；重算：node selection-engine/audit/nonamazon-word-bank-build.mjs --write',
    platforms: Object.fromEntries(Object.entries(platforms).map(([p, list]) => [p, {words: list}])),
    denyWords,
  };
  fs.writeFileSync(path.isAbsolute(OUT) ? OUT : path.join(root, OUT), JSON.stringify(payload, null, 1) + '\n');
  const n = Object.values(platforms).reduce((a, l) => a + l.length, 0);
  console.log(`写出 ${OUT}（${n} 个词库词、${denyWords.length} 个黑名单词）`);
  return result;
}

const isMain = isMainModule(import.meta.url);
if (isMain) await main();
