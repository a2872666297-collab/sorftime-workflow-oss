// audit/leads-pipeline.mjs — 选品出清单之后的一条命令：并清单 → 登记记分牌 → 图落盘 → 看图盖章 →（可选）深挖 → 一页汇总。
// 用法（仓库根）：
//   node selection-engine/audit/leads-pipeline.mjs [--day=<YYYY-MM-DD>] [--runs=<目录,…>] [--dive=N] [--reviewed] [--force] [--dry]
// 以前这三步要人记着分别敲：consolidate-picks（并清单）、track-picks --baseline（登记，0 积分）、dive-leads --pick=N（深挖，花积分）。
// 而且清单口径②"出清单前先自己把图看一遍"没有工具支撑：图是热链、离线打不开，看过没有没有记录。
// 现在一条命令把串起来，每一步做了 / 跳过了 / 失败了照实写进 leads-pipeline.md。
// 顺序有讲究：登记排在深挖前面（同一个品只认最早的基线，越早登记越好）；深挖花积分，只有显式 --dive=N 才跑。
// 图落盘不是 Sorftime 调用（见 lead-images.mjs）：不花积分、不写 demo_raw.jsonl。
// 退出码：并清单或登记失败 → 1；显式点了 --dive 但没跑成 → 1；可选步骤跳过 → 0。
// 花积分的只有深挖那一步，它自己有调用上限和守卫（dive-leads 里 startRun）。这里所有 Sorftime 取数都能被离线替身顶掉：
// 测试用注入的 judgeRun / download / runDive，不碰网络、不碰本地模型。

import {isMainModule} from '../platforms/core/is-main.mjs';
import {CROWDED_LABEL, LEAD_LABEL} from './picks-sheet.mjs';
import {execFile} from 'node:child_process';
import {repoRoot} from '../platforms/core/mcp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {intArg, parseArgs, shanghaiDay} from '../programs/shared.mjs';
import {main as consolidateMain} from './consolidate-picks.mjs';
import {main as trackMain} from './track-picks.mjs';
import {downloadImages, stampReview} from './lead-images.mjs';
import {MIN_DAYS} from './pick-scoreboard.mjs';
import {
  buildDiveStep,
  resolveRunDirs,
  runBaselineStep,
  runConsolidateStep,
  runImagesStep,
  runReviewStep,
} from './leads-pipeline-steps.mjs';

/**
 * 重并清单时给"上一份"兜底的两处来源（清单不许悄悄变短，见 picks-sheet.mjs 的 carryOver）：
 *   ① 这份清单上一次落盘的 json（字段最全：图、类目、提醒都在）；
 *   ② 记分牌观察名单里今天登记的品——上一份 json 自己也被盖掉 / 删了的时候（2026-12-08 当天就发生过：清单重并了两次，
 *      第一次以后掉出去的那几条就不在 json 里了），登记过的线索还在名单里：照登记把编号、标题、售价、月销、评论找回来，
 *      类目、图、见过没见过这些没登记的写"没记 / 缺"。同一个品两处都有时以 ① 为准（carryOver 先加 ①，同一个编号只留一次）。
 * 名单里"不碰"那一组不找回来（那是规则处置过的）。
 * @returns {object|null} 上一份清单的形状（leads / crowded / backups）；两处都没有就 null
 */
export function carriedPrevious({day, picksJson = null, watchFile = null}) {
  const fromFile = readJsonSafe(picksJson);
  const watch = readJsonSafe(watchFile);
  const items = (Array.isArray(watch?.items) ? watch.items : []).filter(
    (x) => x?.asin && x.baselineDay === day && x.group !== '不碰',
  );
  if (!fromFile && !items.length) return null;
  const card = (x) => ({
    id: String(x.asin),
    platform: x.platform ?? null,
    title: String(x.title ?? ''),
    market: '（记分牌里没记类目）',
    headroom: x.headroomTier ? {pct: null, tier: x.headroomTier} : null,
    price: x.price ?? null,
    sales: x.sales ?? null,
    reviews: x.reviews ?? null,
    hints: [],
    seen: '没记',
    // 品来源没登记，按平台推（卡片提醒里写明了）：亚马逊走隐赚榜、别的平台走类目畅销榜
    index: String(x.platform ?? '').toLowerCase() === 'amazon',
    seed: '?',
    image: null,
    fromWatchlist: true,
  });
  const of = (group) => items.filter((x) => x.group === group).map(card);
  return {
    leads: [...(fromFile?.leads ?? []), ...of(LEAD_LABEL)],
    crowded: [...(fromFile?.crowded ?? []), ...of(CROWDED_LABEL)],
    backups: [...(fromFile?.backups ?? []), ...of('备胎')],
  };
}
export const USAGE = `用法：node selection-engine/audit/leads-pipeline.mjs [--day=<YYYY-MM-DD>] [--runs=<目录,…>] [--dive=N] [--reviewed] [--force] [--dry]
  出清单之后的活一条命令走完：并清单 → 登记记分牌 → 图落盘 → 看图盖章 →（可选）深挖 → 一页汇总。
  --day        哪天的清单（不给就是当天，按上海时区算）；轮次默认取 out/boards/<日期>/ 下带 select.json 的子目录
  --runs       直接指定各轮 select 输出目录，逗号隔开（给了就不扫描）
  --dive=N     挑前 N 条线索深挖算账，花积分（五个平台的线索都行，按线索自己的平台起深挖）
  --image-similar / --buyer-questions   深挖时给亚马逊的线索带上图找同款 / 买家会问什么（要带 --dive；各要等几分钟，图搜提交一步约 5 积分）
  --brand-profile / --ai-report / --refresh   深挖时给亚马逊的线索带上品牌画像 / 平台 AI 解读（提交一步计费，比较贵）/ 实时刷新（要带 --dive）
  --reviewed   把"图已看过"的时间戳写进清单 json 和 md 头部（先把 lead-images.html 过一遍再点）
  --force      输入没变也重并清单、重下图
  --restore    把今天从清单里掉出去的线索找回来：某一轮的输出被盖掉 / 删了、清单重并以后跟着掉的那种。
               上一份清单里还有的照上一份留着，上一份自己也没了的照记分牌的登记找回来；都带一句"沿用"的说明、没有重新判
  --dry        只打印计划，不落盘
  退出码：并清单或登记记分牌失败 → 1；显式点了 --dive 但没跑成 → 1；可选步骤跳过 → 0`;
/** 默认的深挖执行：起子进程跑 dive-leads.mjs（它自己有调用上限和守卫）。测试注入假的 */
export const runDiveDefault = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      {cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        } else resolve({stdout});
      },
    );
  });
export const readJsonSafe = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
/** 输入指纹：各轮 select.json 的名字 + 大小 + 改动时间。变了就要重并清单 */
export const fingerprint = (dirs) =>
  dirs
    .map((d) => {
      try {
        const st = fs.statSync(path.join(d, 'select.json'));
        return `${path.basename(d)}:${st.size}:${Math.round(st.mtimeMs)}`;
      } catch {
        return `${path.basename(d)}:missing`;
      }
    })
    .sort()
    .join('|');
/** YYYY-MM-DD 加 N 天（记分牌"基线不满 MIN_DAYS 天的不比"，最早哪天能复查） */
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const rel = (f) => path.relative(repoRoot, f).replace(/\\/g, '/');
/** 沿用上一份清单的条数（线索 + 类目难进 + 备胎）；没有就是 0 */
export const carriedN = (carried) => (carried?.leads ?? 0) + (carried?.crowded ?? 0) + (carried?.backups ?? 0);
export function renderSummaryMd(s) {
  const get = (key) => s.steps.find((x) => x.key === key) ?? {};
  const con = get('consolidate');
  const base = get('baseline');
  const imgs = get('images');
  const rev = get('review');
  const dive = get('dive');
  const L = [];
  L.push(`# 线索管线（${s.day}）`, '');
  L.push('出清单之后的活一条命令走完了，每一步做了、跳过了、失败了，照实写在下面。', '');
  L.push('## 各步怎么走的', '');
  L.push(
    `- **并清单**：${con.status === 'done' ? '重并了' : con.status === 'skipped' ? '没重并——当天的输入没变（`--force` 可重做）' : `没并成：${con.reason ?? ''}`}${s.counts ? `。${s.counts.leads} 条线索、${s.counts.backups} 条同类目备胎、${s.counts.crowded} 条类目难进、按同一种货并掉 ${s.counts.dupes} 条。${carriedN(s.counts.carried) ? `其中 ${carriedN(s.counts.carried)} 条沿用上一份的记录——它们所在那一轮的输出已经不在磁盘上，没被规则剔除，照上一份清单 / 记分牌的登记原样留着。` : ''}线索只说明没被排除——拿货价、头程、关税、专利都还没核，不是"值得做"；先后不是推荐强度。` : ''}${con.warn ? `（注意：${con.warn}）` : ''}`,
  );
  L.push(
    `- **登记记分牌**：${base.status === 'done' ? `登记 ${base.total ?? '?'} 个（新加 ${base.added ?? '?'} 个）→ ${base.watchFile}` : base.status === 'skipped' ? `跳过：${base.reason}` : `没登成：${base.reason}`}`,
  );
  L.push(
    `- **图落盘**：${imgs.status === 'done' && s.images ? `要看图 ${s.images.total} 条（线索 + 类目难进 + 备胎）；下成 ${s.images.downloaded} 张、之前下过的 ${s.images.kept} 张、失败 ${s.images.failed} 张、没图 ${s.images.missing} 条。离线图墙：${imgs.htmlPath}（不是 Sorftime 调用，不花积分）` : imgs.status === 'skipped' ? `跳过：${imgs.reason}` : `没下成：${imgs.reason}`}`,
  );
  L.push(
    `- **看图盖章**：${s.imageReview?.reviewedAt ? `已盖章 ${s.imageReview.reviewedAt}` : rev.status === 'failed' ? '章没盖成' : '**图还没人看过**——出清单后要先把图过一遍再往下走，看完用下面"接下来"里第一条盖章'}`,
  );
  L.push(
    `- **深挖**：${dive.status === 'done' ? `深挖了 ${dive.n} 条（花积分，由 dive-leads 自己的调用上限管着）${dive.ids?.length ? `：${dive.ids.join('、')}` : ''}` : dive.status === 'failed' ? `没跑成：${dive.reason ?? ''}` : `跳过：${dive.reason}`}`,
  );
  L.push('');
  L.push('## 记分牌', '');
  L.push(
    `观察名单在 \`${s.scoreboard.watchFile}\`。最早可复查日期：**${s.scoreboard.earliestCheckDay}**（基线不满 ${s.scoreboard.minDays} 天的不比——几天内的起伏是噪声）。到那天照抄下面"接下来"里最后一条。`,
  );
  L.push('');
  L.push('## 接下来（照抄）', '');
  let n = 0;
  const cmd = (say, c) => {
    n += 1;
    L.push(`${n}. ${say}：`, '', `    ${c}`, '');
  };
  if (!s.imageReview?.reviewedAt) cmd('图过完一遍，盖章', s.commands.review);
  if (s.commands.dive) cmd('挑几条线索算账（花积分，五个平台都行）', s.commands.dive);
  else if (s.counts?.leads) {
    n += 1;
    L.push(
      `${n}. 深挖现在做不了：这份清单（${(s.dive?.platforms ?? []).join('、') || '平台没记'}）里的线索没记平台，深挖不知道按哪个平台取数。要算账，在选品时加 \`--deep=N\``,
      '',
    );
  }
  cmd(`到了 ${s.scoreboard.earliestCheckDay} 以后，复查记分牌`, s.commands.recheck);
  cmd('输入变了要重出清单', s.commands.redo);
  return `${L.join('\n')}\n`;
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const {
    boardsRoot = path.join(repoRoot, 'out', 'boards'),
    watchFile = path.join(repoRoot, 'out', 'audit', 'picks-watchlist.json'),
    snapFile = path.join(repoRoot, 'out', 'audit', 'picks-watch-snapshots.jsonl'),
    imagesRoots = ['out/cache/boards', 'out/cache/detail'],
    judgeRun = undefined,
    download = undefined,
    runDive = runDiveDefault,
    now = new Date(),
    log = console.log,
  } = opts;
  const args = parseArgs(argv);
  if (args.help) {
    log(USAGE);
    return {ok: true, code: 0};
  }
  const day = typeof args.day === 'string' && args.day ? args.day : shanghaiDay(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    log(`--day 要 YYYY-MM-DD：${day}`);
    return {ok: false, code: 1, day};
  }
  const dry = args.dry === true;
  const force = args.force === true;
  const reviewed = args.reviewed === true;
  // --restore：把今天从清单里掉出去的线索找回来（上一份清单里还有的照上一份留着；上一份自己也没了的，照记分牌的登记）
  const restore = args.restore === true;
  // 深挖的两个附加项（2026-12-09）：原样带给 dive-leads，由它按平台决定给不给
  const imageSimilar = args['image-similar'] === true;
  const buyerQuestions = args['buyer-questions'] === true;
  const brandProfile = args['brand-profile'] === true;
  const aiReport = args['ai-report'] === true;
  const refresh = args.refresh === true;
  let diveN = args.dive === true ? null : intArg(args.dive, null);
  if (args.dive === true) log('--dive 后面要给条数（--dive=3），这次当没给');
  if (diveN != null && diveN <= 0) {
    log('--dive 要给正整数（--dive=3），这次当没给');
    diveN = null;
  }

  const dayDir = path.join(boardsRoot, day);
  const picksJson = path.join(dayDir, 'hidden-profit-picks.json');
  const picksMd = path.join(dayDir, 'hidden-profit-picks.md');
  const summaryJson = path.join(dayDir, 'leads-pipeline.json');
  const summaryMd = path.join(dayDir, 'leads-pipeline.md');
  const imagesDir = path.join(dayDir, 'images');

  // 轮次输入：--runs 点名的算数；没给就扫 <boardsRoot>/<day>/ 下带 select.json 的子目录
  const runDirs = resolveRunDirs({args, dayDir, repoRoot, log, readJsonSafe});
  if (!runDirs.length) {
    log(`这天（${day}）没有 select 输出目录可并：先跑 select，或用 --runs=<目录,…> 指定`);
    return {ok: false, code: 1, day};
  }
  const fp = fingerprint(runDirs);
  const prev = readJsonSafe(summaryJson);
  const needConsolidate = force || restore || !fs.existsSync(picksJson) || prev?.inputs?.fingerprint !== fp;

  if (dry) {
    const picks = readJsonSafe(picksJson);
    log(`计划（--dry，不落盘）：日期 ${day}`);
    log(`- 轮次输入 ${runDirs.length} 个：${runDirs.map((d) => path.basename(d)).join('、')}`);
    log(
      `- 并清单：${needConsolidate ? '会重并' : '不会——当天的输入没变（--force 可重做）'}${restore ? '（--restore：会从上一份清单 / 记分牌的登记里把掉出去的线索找回来，带说明）' : ''}`,
    );
    log(`- 登记记分牌：${fs.existsSync(picksJson) ? `会登记 ${rel(watchFile)}` : '清单还不存在，先并清单才能登记'}`);
    log(
      `- 图落盘：${fs.existsSync(picksJson) ? `会下到 ${rel(imagesDir)}（线索 ${(picks.leads ?? []).length}、备胎 ${(picks.backups ?? []).length}、类目难进 ${(picks.crowded ?? []).length}）` : '清单还不存在'}`,
    );
    log(`- 看图盖章：${reviewed ? '会盖章（图已看过）' : '没给 --reviewed，清单头部会写"图还没人看过"'}`);
    log(`- 深挖：${diveN == null ? '不跑（没给 --dive；花积分的步骤默认不跑）' : `会深挖前 ${diveN} 条（花积分）`}`);
    log(`- 汇总：会写 ${rel(summaryMd)}`);
    return {ok: true, code: 0, dry: true, day, runDirs, needConsolidate};
  }

  const steps = [];
  let code = 0;

  // 1) 并清单
  if (
    await runConsolidateStep({
      needConsolidate,
      runDirs,
      fp,
      picksMd,
      day,
      restore,
      consolidateMain,
      log,
      judgeRun,
      imagesRoots,
      carriedPrevious,
      picksJson,
      watchFile,
      steps,
    })
  )
    code = 1;
  const picks = readJsonSafe(picksJson);
  const counts = picks
    ? {
        leads: (picks.leads ?? []).length,
        backups: (picks.backups ?? []).length,
        crowded: (picks.crowded ?? []).length,
        dupes: (picks.dupes ?? []).length,
        dropped: (picks.dropped ?? []).length,
        cut: (picks.cut ?? []).length,
        // 沿用上一份清单的条数（它们所在那一轮的输出已经不在磁盘上，没被规则剔除；见 picks-sheet.mjs 的 carryOver）
        carried: picks.stats?.carried ?? null,
      }
    : null;

  // 2) 登记记分牌（0 积分）。清单一出就登记，排在深挖前面——同一个品只认最早的基线，越早登记越好
  const baselineResult = await runBaselineStep({
    picks,
    steps,
    trackMain,
    picksJson,
    watchFile,
    snapFile,
    rel,
    log,
  });
  const baseline = baselineResult.baseline;
  if (baselineResult.failed) code = 1;

  // 3) 图落盘（不是 Sorftime 调用：不花积分、不写留痕）
  const images = await runImagesStep({
    picks,
    steps,
    imagesDir,
    day,
    download,
    force,
    downloadImages,
    rel,
    log,
  });

  // 4) 看图盖章：--reviewed 才算看过；没盖章的清单头部写"图还没人看过"
  runReviewStep({picks, steps, picksMd, picksJson, reviewed, stampReview, log});

  // 5) 深挖（花积分，默认不跑；2026-12-09 起五个平台的线索都能深挖：平台由 dive-leads 按线索自己带的定）
  const diveResult = await buildDiveStep({
    picks,
    runDirs,
    rel,
    picksJson,
    diveN,
    imageSimilar,
    buyerQuestions,
    brandProfile,
    aiReport,
    refresh,
    runDive,
    readJsonSafe,
    log,
  });
  const dive = diveResult.dive;
  const diveableCount = diveResult.diveableCount;
  const listPlatforms = diveResult.listPlatforms;
  if (diveResult.failed) code = 1;
  steps.push(dive);

  // 6) 一页汇总
  const earliestCheckDay = addDays(day, MIN_DAYS);
  const cmds = {
    review: `node selection-engine/audit/leads-pipeline.mjs --day=${day} --reviewed`,
    // 清单里没有能深挖的线索（平台没记）时，深挖命令照抄也跑不了：不给命令，"接下来"里照实写做不了
    dive: diveableCount > 0 ? `node selection-engine/audit/dive-leads.mjs --picks=${rel(picksJson)} --pick=3` : null,
    recheck: `node selection-engine/audit/track-picks.mjs --check --before=${day}`,
    redo: `node selection-engine/audit/leads-pipeline.mjs --day=${day} --force`,
  };
  const summary = {
    day,
    generatedAt: new Date().toISOString(),
    inputs: {runs: runDirs.map((d) => path.basename(d)), fingerprint: fp},
    counts,
    steps,
    images: images?.stats ?? null,
    // 盖章是第 4 步写到盘上的，这里重读一遍才算数（picks 是第 1 步读进内存的，没有章）
    imageReview: readJsonSafe(picksJson)?.imageReview ?? null,
    scoreboard: {
      watchFile: rel(watchFile),
      added: baseline?.added ?? null,
      total: baseline?.total ?? null,
      earliestCheckDay,
      minDays: MIN_DAYS,
    },
    dive: {
      requested: dive.requested,
      status: dive.status,
      reason: dive.reason ?? null,
      n: dive.n ?? null,
      ids: dive.ids ?? null,
      command: dive.command ?? null,
      platforms: listPlatforms,
      diveable: diveableCount,
    },
    commands: cmds,
    exitCode: code,
  };
  fs.mkdirSync(dayDir, {recursive: true});
  fs.writeFileSync(summaryJson, `${JSON.stringify(summary, null, 1)}\n`);
  fs.writeFileSync(summaryMd, renderSummaryMd(summary));
  log(`汇总：${rel(summaryMd)}（退出码 ${code}）`);
  return {ok: code === 0, code, day, steps, summaryPath: summaryMd, summary};
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main()
    .then((r) => {
      process.exitCode = r?.code ?? 0;
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
