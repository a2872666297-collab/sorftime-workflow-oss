// demand-seeds.mjs — 把 Reddit / Quora 的真实抱怨变成选品方向词候选（2026-12-01 建）
//
// 用途：
//   select 的方向词一直吃 select/rules.mjs 里手写的白名单（DEFAULT_DIRECTIONS）。
//   Reddit 只在 No.76 那一条预设里用过一次（programs/select.mjs 的 directionsFromReddit），
//   Quora 一次都没接。于是"老外到底在骂什么、想要什么"只能当报告里的旁证，进不了选品入口。
//   本文件把帖子/问题的标题、正文、摘要压成高频 2–3 词短语，再压成 ≤3 词的方向词候选。
//
// 边界（跟数字纪律同一条口径，必须一起读）：
//   1. 频次高 ≠ 有购买需求。同一段话里反复出现，只说明这个词在讨论里常见；方向词只是
//      **搜索用的候选**，能不能做仍要跑类目 / 市场 / 品级判定，本文件不下"这个品能做"的结论。
//   2. 抓不到就 ok:false + note。绝不返回空 directions 冒充"没有需求"（对应铁律 3）。
//   3. 取数只走 guardedCall（铁律 7）；调用方负责 startRun，本文件只在"没人开过"时
//      补一个默认上限，不重置别人已经开好的额度账。
//   4. extractPainPhrases / toDirectionWords 是纯函数：不联网、不读文件、不写留痕，
//      所以测试可以完全离线跑（测试用假 MCP 顶取数，不发真实请求）。
//
// 实测口径（2026-12-01 冒烟）：
//   reddit_post_search 的正文只有 summary（平台摘要）+ product（品牌/产品词），没有标题；
//   quora_question_search 的 title 就是主贴正文（见 platforms/social/index.mjs 的字段说明）；
//   reddit_comment_request 的正文在 data[].content。所以这里按"有什么读什么"拼文本，
//   不假设某一个字段一定存在。
//
// 用法（仓库根；调用方先 startRun，本文件在没人开过时会自己补一个默认上限）：
//   import {demandSeeds} from './selection-engine/programs/select/demand-seeds.mjs';
//   const seeds = await demandSeeds({keyword: 'shower caddy rust'});

import {guardedCall, startRun, stats as budgetStats} from '../../platforms/core/budget.mjs';
import {fromRedditPosts, isNoData} from '../../platforms/social/index.mjs';

/** 单次 demandSeeds 自己兜底时的上限：2 页 Reddit + 1 页 Quora + 前 2 帖评论 = 5 次，留 3 次重试余量。 */
export const MAX_CALLS_STANDALONE = 8;
// ---------------------------------------------------------------------------------------------
// 词表。全部写死在文件里、不引外部依赖：词表是会腐化的东西，放在这里至少一眼能看见怎么改。
//
// STOP_WORDS：功能词 + 提问/填充词 + 通用商业词（best/amazon/price…）。
//   不加会怎样：the / for / best 这类词会混进方向词第一屏，搜索直接废。
// GENERIC_WORDS：出现频率高但指不出具体商品的词（product / item / stuff / review…）。
// PLATFORM_WORDS：平台与渠道词，搜出来是"哪里买"，不是"买什么"。
// BRAND_WORDS：**单 token** 品牌黑名单。只收"几乎只在品牌语境出现"的词；像 tide（潮水）、
//   command（指令）、method（方法）这种日常词不收，宁可漏掉品牌，也不误杀真实描述。
//   多词品牌（Instant Pot、Home Depot）不拆词处理——拆开会误杀 pot / home，交给下游人工复核。
// ---------------------------------------------------------------------------------------------
export const STOP_WORDS = new Set(
  `
  the a an and or but if then than that this these those there their them they it its is are was were
  be been being am do does did done doing have has had having will would can could should shall may might must
  i im ive id ill youre youve weve theyre thats whats dont doesnt didnt cant wont isnt wasnt arent couldnt
  shouldnt wouldnt havent hasnt hadnt
  my me we our us you your he she his her him who whom whose which what when where why how
  all any both each few more most other some such no nor not only own same so too very just also even still
  ever never always often sometimes
  about above after again against ago as at around before below between by during for from in into of off on onto
  out over per since through to toward under until up upon via while with within without because plus versus
  either neither less least itself himself herself themselves
  best top good great nice bad better worst cheap expensive worth buy bought buying purchase purchased sell
  selling sold price prices cost costs pay paid money dollar dollars
  looking need needs want wants wanted trying try tried use used uses using get got gets getting make makes
  made making find found finding help please thanks thank anyone someone something anything everything nothing
  thing things stuff way ways lot lots much many one ones two three first last new old day days time times
  week weeks month months year years
  home house apartment room
  product products item items brand brands model models type types kind option options version piece pieces
  review reviews recommended recommend recommendations
  really actually basically probably maybe perhaps honestly literally totally completely extremely slightly
  fairly rather quite pretty super
  `
    .trim()
    .split(/\s+/),
);
/** 平台 / 渠道词：搜出来是"去哪里买"，不是"买什么"，不能当方向词。 */
export const PLATFORM_WORDS = new Set(
  `
  amazon amazonbasics walmart ebay etsy temu shopee tiktok aliexpress alibaba shein
  reddit quora youtube google facebook instagram pinterest
  target costco ikea wayfair lowes homedepot bestbuy overstock
  `
    .trim()
    .split(/\s+/),
);
/** 通用词：高频但指不出具体商品，留着只会让方向词变成"thing"。 */
export const GENERIC_WORDS = new Set(
  `
  people person user users customer customers thing things item items product products stuff
  review reviews comment comments post posts question questions answer answers reply replies video videos
  photo photos picture pictures listing listings link links store stores shop shops site sites
  quality design designs style styles solution solutions option options material materials
  `
    .trim()
    .split(/\s+/),
);
/**
 * 平台摘要的"总结腔"词。reddit_post_search 的 summary 是模型生成的概述，
 * 满屏 "solutions include / community members / user seeks advice / developer released"。
 * 不挡这些词会怎样：实测 direction 第一屏全是 "solutions include"，一个品都指不出来。
 */
export const META_WORDS = new Set(
  `
  user users commenter commenters poster op thread subreddit community communities member members
  developer developers release released releases include includes included including
  seek seeks seeking sought advice
  suggest suggests suggested suggestion suggestions
  feature features detail details statement statements comparison comparisons
  note notes noted mention mentions mentioned describe describes described
  explain explains explained ask asks asked report reports reported state states stated
  share shares shared provide provides provided offer offers offered
  lack lacks lacking based according specific general generally typically usually likely
  example examples original direct directly
  ensure ensures ensured construction constructions durability
  evaluate evaluates evaluated evaluation article articles highlight highlights highlighted
  avoid avoids avoided single purpose value values
  `
    .trim()
    .split(/\s+/),
);
/**
 * 品牌黑名单（单 token）。这不是穷尽名单——没列到的品牌会漏进来，所以方向词必须人工复核。
 * 只收品牌语境极强的词：tide / command / method / dawn 这类日常词故意不收，避免误杀描述。
 */
export const BRAND_WORDS = new Set(
  `
  rubbermaid sterilite simplehuman oxo cuisinart kitchenaid keurig nespresso dyson roomba irobot eufy
  roborock levoit coway honeywell philips braun govee seletti anker samsung ryobi dewalt makita milwaukee
  traeger blackstone caraway allclad calphalon tramontina pyrex corelle fiestaware lecreuset staub
  zojirushi moccamaster breville smeg delonghi bissell hoover persil clorox lysol downy
  `
    .trim()
    .split(/\s+/),
);
// ---------------------------------------------------------------------------------------------
// 文本 → 短语
// ---------------------------------------------------------------------------------------------

/** 从一条帖子/问题里按优先级读文本字段；字符串直接当正文（评论就是字符串数组）。 */
export const TEXT_FIELDS = ['title', 'summary', 'content', 'body', 'text', 'selftext', 'product'];
export function docText(doc) {
  if (typeof doc === 'string') return doc;
  if (!doc || typeof doc !== 'object') return '';
  return TEXT_FIELDS.map((k) => doc[k])
    .filter((v) => typeof v === 'string' && v.trim())
    .join('. ');
}
/**
 * 切成"短语边界"再取 n-gram：句读、括号、引号、换行都算边界。
 * 为什么必须切：不切的话 "shower caddy. rust spots" 会拼出 "caddy rust" 这种不存在的短语。
 */
export function clauseList(text) {
  return String(text ?? '').split(/[.!?;:,\n\r()[\]{}"“”|]+/);
}
/** 小写、去撇号、把非字母数字（保留连字符）变空格；"Shower's" → "showers"，"non-slip" 保持一个词。 */
export function tokensOf(clause) {
  return String(clause ?? '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\-\s]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}
/** 这个词能不能进短语：整词过滤（不按子串），避免 "amazonbasics" 漏过 "amazon" 的检查。 */
export function isContentToken(token) {
  if (token.length < 2) return false;
  if (!/^[a-z][a-z0-9-]*$/.test(token)) return false; // 纯数字、3m 这类先挡掉
  if (STOP_WORDS.has(token)) return false;
  if (PLATFORM_WORDS.has(token)) return false;
  if (GENERIC_WORDS.has(token)) return false;
  if (META_WORDS.has(token)) return false;
  if (BRAND_WORDS.has(token)) return false;
  return true;
}
/** 一条文档里出现的 2–3 词短语（同一文档内去重：一个词在摘要里说三遍只算一次提及）。 */
export function phrasesInDoc(doc) {
  const found = new Set();
  for (const clause of clauseList(docText(doc))) {
    const tokens = tokensOf(clause);
    if (tokens.length < 2) continue;
    for (let n = 2; n <= 3; n += 1) {
      for (let i = 0; i + n <= tokens.length; i += 1) {
        const span = tokens.slice(i, i + n);
        if (!span.every(isContentToken)) continue;
        found.add(span.join(' '));
      }
    }
  }
  return found;
}
/** 关键词 → 判断"这条内容到底在不在讲这个品"用的实词（去掉 the/best 这类）。 */
export function keywordTokens(keyword) {
  return [...new Set(tokensOf(String(keyword ?? '')).filter(isContentToken))];
}
/** 词形变化够用就行：rust ↔ rusted / rusting / rustproof 都算同一个词（至少 4 个字母才敢做前缀匹配）。 */
export function mentions(word, target) {
  if (word === target) return true;
  if (target.length >= 4 && word.startsWith(target)) return true;
  if (word.length >= 4 && target.startsWith(word)) return true;
  return false;
}
/**
 * 关键词相关度闸。为什么必须有：
 *   红人帖搜索是**模糊匹配**——2026-12-01 实测搜 "garlic press" 返回 garlic bread、press-on nails、
 *   "kitchen presses"（橱柜按压门），40 条里只有 1 条真在讲蒜压；不挡的话方向词会变成 "garlic bread"。
 * 规则：2 个词的关键词要求两个都出现；3 个词及以上要求至少 2 个（"shower caddy rust" 的帖子
 *       只要同时有 shower+caddy 就算相关，rust 可能在别处出现）。单词关键词至少出现那一个词。
 *
 * @param {string} text
 * @param {string[]} keywordWords keywordTokens() 的结果
 * @param {number} [minHits] 至少要命中几个词；默认 2 词关键词必须全中、3 词以上命中 2 个
 */
export function isOnTopic(text, keywordWords, minHits) {
  const targets = Array.isArray(keywordWords) ? keywordWords : [];
  const need = Math.min(Math.max(1, minHits ?? Math.min(2, targets.length)), targets.length);
  if (targets.length === 0) return true;
  const words = tokensOf(String(text ?? ''));
  const hits = new Set();
  for (const target of targets) {
    if (words.some((word) => mentions(word, target))) hits.add(target);
  }
  return hits.size >= need;
}
/**
 * 从帖子（Reddit）与问题（Quora）里抽高频名词短语。
 *
 * @param {any[]} posts      帖子：适配器映射后的 {summary,product}，或原始行（多字段都认）
 * @param {any[]} questions  问题：quora_question_search 的行（title 即正文）
 * @returns {{phrase:string, count:number, sources:('reddit'|'quora')[]}[]}
 *          按"出现在几条帖子里"降序（不是词频）；同一帖里重复只算 1 次。
 */
export function extractPainPhrases(posts = [], questions = []) {
  /** @type {Map<string, {count:number, sources:Set<string>}>} */
  const stats = new Map();
  const addDoc = (doc, source) => {
    for (const phrase of phrasesInDoc(doc)) {
      const entry = stats.get(phrase) ?? {count: 0, sources: new Set()};
      entry.count += 1;
      entry.sources.add(source);
      stats.set(phrase, entry);
    }
  };
  for (const post of Array.isArray(posts) ? posts : []) addDoc(post, 'reddit');
  for (const question of Array.isArray(questions) ? questions : []) addDoc(question, 'quora');

  return [...stats.entries()]
    .map(([phrase, entry]) => ({phrase, count: entry.count, sources: [...entry.sources].sort()}))
    .sort((a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase));
}
/**
 * 短语 → 方向词。规则：
 *   - 只留出现 ≥ minCount 次的（默认 2：只有一条帖子提到的是个例，不当方向词）；
 *   - 统一小写、压平标点、最多 3 词；
 *   - 去重；并且丢掉"和已选方向词重叠 ≥2 个词"的近似短语
 *     （"shower caddy" 与 "shower caddy rust" 只留高频的那个，否则同一个品会被搜好几遍）；
 *   - 最多 max 个。
 *
 * @param {{phrase:string, count:number}[]} phrases
 * @param {{minCount?:number, max?:number}} [opts]
 * @returns {string[]}
 */
export function toDirectionWords(phrases, {minCount = 2, max = 12} = {}) {
  const min = Math.max(1, Number(minCount) || 2);
  const limit = Math.max(1, Math.min(Number(max) || 12, 50));
  const picked = []; // [{words:string[], text:string}]
  for (const item of Array.isArray(phrases) ? phrases : []) {
    const count = Number(item?.count ?? 0);
    if (!Number.isFinite(count) || count < min) continue;
    const words = String(item?.phrase ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3);
    if (words.length < 2) continue;
    const text = words.join(' ');
    if (picked.some((p) => p.text === text)) continue;
    // 近似去重：跟已选方向词共享 ≥2 个词，就不再收（同一品的变体只留高频那条）
    if (picked.some((p) => p.words.filter((w) => words.includes(w)).length >= 2)) continue;
    picked.push({words, text});
    if (picked.length >= limit) break;
  }
  return picked.map((p) => p.text);
}
// ---------------------------------------------------------------------------------------------
// 取数（联网）——只走 guardedCall，每个失败独立记 note，不许互相拖死
// ---------------------------------------------------------------------------------------------

/** 回包的 data 可能是数组、单对象、或者字符串（"No data available."）——统一成行数组。 */
export function rowsOf(raw) {
  const data = raw && typeof raw === 'object' ? raw.data : raw;
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') return [data];
  return [];
}
/** 报告里只放错误摘要：完整堆栈/value 不进 note，但也不把失败写成"无数据"。 */
export function shortError(err) {
  return String(err?.message ?? err)
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

/**
 * 组合取数 + 提炼：Reddit（1–2 页 + 前 N 帖评论）与 Quora（1 页）各抓一次，失败互不影响。
 *
 * @param {object} opts
 * @param {string} opts.keyword  产品名或痛点词（如 "garlic press" / "shower caddy rust"）
 * @param {('reddit'|'quora')[]} [opts.sources]  只抓哪些来源（默认两个都抓）
 * @param {number} [opts.pages]     Reddit 页数，封顶 2（默认 2；每页一次调用）
 * @param {number} [opts.comments] 取评论的帖子数，封顶 2（默认 0 = 不取；每帖一次调用）。
 *   默认关掉的实测原因（2026-12-01）：相关帖的评论区常常在聊别的东西（浴室凳、香氛），
 *   40 条评论能把 direction 第一屏顶成 "rubber feet / second hand"。要开就自己开，开了还会再按关键词筛一次。
 * @param {number} [opts.minCount] toDirectionWords 的频次门槛（默认 2）
 * @param {number} [opts.max]      方向词上限（默认 12）
 * @returns {Promise<{
 *   ok:boolean, directions:string[], phrases:{phrase:string,count:number,sources:string[]}[],
 *   note:string, counts:{posts:number,questions:number,comments:number},
 *   relevant:{posts:number,questions:number,comments:number},
 *   calls:number, elapsedMs:number, keyword:string, sources:string[]
 * }>}
 *   ok=false 一定是"这次没提炼出方向词"，不是"这个品没人讨论"——note 里写清是哪一种。
 */
export async function demandSeeds({
  keyword,
  sources = ['reddit', 'quora'],
  pages = 2,
  comments = 0,
  minCount = 2,
  max = 12,
} = {}) {
  const startedAt = Date.now();
  const callsBefore = budgetStats().calls;
  const term = String(keyword ?? '').trim();
  const wanted = (Array.isArray(sources) ? sources : [sources]).filter((s) => s === 'reddit' || s === 'quora');
  const notes = [];

  /** 收尾：把计数、失败原因、方向词结论拼成一条 note，并把额度增量带上。 */
  const finish = (directions, phrases, counts, relevant = {}) => {
    const used = {posts: 0, questions: 0, comments: 0, ...relevant};
    const head = [];
    if (wanted.includes('reddit')) {
      head.push(
        `reddit ${counts.posts} 帖（相关 ${used.posts}）` +
          (counts.comments ? ` + ${counts.comments} 条评论（相关 ${used.comments}）` : ''),
      );
    }
    if (wanted.includes('quora')) head.push(`quora ${counts.questions} 问（相关 ${used.questions}）`);
    return {
      ok: directions.length > 0,
      directions,
      phrases,
      note: [head.join('、'), ...notes].filter(Boolean).join('；'),
      counts: {posts: 0, questions: 0, comments: 0, ...counts},
      relevant: used,
      calls: budgetStats().calls - callsBefore,
      elapsedMs: Date.now() - startedAt,
      keyword: term,
      sources: wanted,
    };
  };

  if (!term) {
    notes.push('keyword 为空，没有可搜的词；不能当"没有需求"');
    return finish([], [], {});
  }
  if (!wanted.length) {
    notes.push('sources 里没有 reddit/quora，没发出任何请求；不能当"没有需求"');
    return finish([], [], {});
  }
  // 没人 startRun 时补一个默认上限：本文件能被单独调用，但绝不裸调、绝不无上限。
  // 已经开过 run 的调用方（programs/*.mjs）保持自己的 maxCalls 与计数，不在这里重置。
  if (budgetStats().maxCalls === null) {
    startRun({label: `demand-seeds:${term}`, maxCalls: MAX_CALLS_STANDALONE});
  }

  const pageLimit = Math.max(1, Math.min(Number(pages) || 1, 2));
  const commentLimit = Math.max(0, Math.min(Number(comments) || 0, 2));
  const keywordWords = keywordTokens(term);
  const posts = [];
  const questions = [];
  const commentDocs = [];
  let commentsFetched = 0;
  let redditPages = 0;

  // ---- Reddit 帖子 ----
  if (wanted.includes('reddit')) {
    for (let page = 1; page <= pageLimit; page += 1) {
      let raw;
      try {
        raw = await guardedCall('reddit_post_search', {search_name: term, page});
      } catch (err) {
        notes.push(`reddit 第 ${page} 页失败：${shortError(err)}`);
        break; // 第 1 页就挂说明接口不可用，再翻页只是烧额度
      }
      const mapped = fromRedditPosts(raw, {keyword: term, args: {search_name: term, page}});
      if (!mapped.dataAvailable) {
        notes.push(`reddit 第 ${page} 页无数据（${mapped.reason}）`);
        break;
      }
      posts.push(...mapped.posts);
      redditPages += 1;
    }
  }

  // ---- 相关度闸：模糊搜索结果里混着大量同词根的无关帖（garlic → garlic bread）----
  const relevantPosts = posts.filter((post) => isOnTopic(docText(post), keywordWords));
  if (wanted.includes('reddit') && posts.length > relevantPosts.length) {
    notes.push(`reddit ${posts.length} 帖里 ${posts.length - relevantPosts.length} 帖离题（搜索是模糊匹配），已剔除`);
  }

  // ---- Reddit 评论：只取**相关帖**里互动最高的前 N 帖，每帖只取第 1 页 ----
  // 两道闸：① 帖子本身要过相关度；② 评论正文至少提到关键词里的一个词（默认关掉，见 opts.comments）。
  if (wanted.includes('reddit') && commentLimit > 0 && relevantPosts.length > 0) {
    const targets = relevantPosts
      .filter((p) => /^t3_/.test(String(p?.id ?? '')))
      .sort((a, b) => (b.likes ?? 0) + (b.replies ?? 0) - ((a.likes ?? 0) + (a.replies ?? 0)))
      .slice(0, commentLimit);
    if (!targets.length) notes.push('reddit 帖子没有 t3_ 开头的 reddit_id，跳过评论（字段缺失，不当"没人评论"）');
    for (const post of targets) {
      try {
        const raw = await guardedCall('reddit_comment_request', {reddit_id: post.id, page: 1});
        if (isNoData(raw)) {
          notes.push(`reddit 评论 ${post.id} 无数据（不能当"没人评论"）`);
          continue;
        }
        for (const row of rowsOf(raw)) {
          const text = typeof row?.content === 'string' ? row.content.trim() : '';
          if (!text) continue;
          commentsFetched += 1;
          // 评论只要提到关键词里任意一个词就收：真正的抱怨常常只写"two weeks and it rusted"。
          if (isOnTopic(text, keywordWords, 1)) commentDocs.push({summary: text});
        }
      } catch (err) {
        notes.push(`reddit 评论 ${post.id} 失败：${shortError(err)}`);
      }
    }
    if (commentsFetched > commentDocs.length) {
      notes.push(`reddit 评论 ${commentsFetched} 条里 ${commentsFetched - commentDocs.length} 条没提到关键词，已剔除`);
    }
  }

  // ---- Quora 问题 ----
  if (wanted.includes('quora')) {
    try {
      const raw = await guardedCall('quora_question_search', {search_name: term, page: 1});
      if (isNoData(raw)) {
        notes.push('quora 无数据（无结果或接口未开通，不能当"没人问"）');
      } else {
        const rows = rowsOf(raw);
        if (!rows.length) notes.push('quora 返回了非空响应但解析不出问题行（字段形状未验证）');
        questions.push(...rows);
      }
    } catch (err) {
      notes.push(`quora 失败：${shortError(err)}`);
    }
  }

  const relevantQuestions = questions.filter((question) => isOnTopic(docText(question), keywordWords));
  if (wanted.includes('quora') && questions.length > relevantQuestions.length) {
    notes.push(
      `quora ${questions.length} 问里 ${questions.length - relevantQuestions.length} 问离题（搜索是模糊匹配），已剔除`,
    );
  }

  const counts = {posts: posts.length, questions: questions.length, comments: commentsFetched};
  const relevant = {posts: relevantPosts.length, questions: relevantQuestions.length, comments: commentDocs.length};
  const usedTotal = relevant.posts + relevant.questions + commentDocs.length;
  const fetchedTotal = counts.posts + counts.questions;

  if (fetchedTotal === 0) {
    notes.push('所选来源都没抓到内容：不能当"没有需求"，只能当这次没采到');
    return finish([], [], counts, relevant);
  }
  if (usedTotal === 0) {
    notes.push(`抓到 ${fetchedTotal} 条内容，但没有一条真正在讲「${term}」（模糊匹配的离题结果）：不能当"没有需求"`);
    return finish([], [], counts, relevant);
  }

  const phrases = extractPainPhrases([...relevantPosts, ...commentDocs], relevantQuestions);
  const directions = toDirectionWords(phrases, {minCount, max});
  if (!directions.length) {
    notes.push(
      `用 ${usedTotal} 条相关内容提炼，但没有短语出现 ≥${Math.max(1, Number(minCount) || 2)} 次：方向词候选不足，不能当"没有需求"`,
    );
  } else {
    notes.push(
      `方向词 ${directions.length} 个（短语 ${phrases.length} 条，Reddit ${redditPages} 页）；频次只说明讨论里常见，不等于购买需求，仍要跑类目/市场/品级判定`,
    );
  }
  return finish(directions, phrases, counts, relevant);
}
