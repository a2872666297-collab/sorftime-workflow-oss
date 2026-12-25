// audit/consolidate-picks.mjs — 把同一天几轮选品的结果并成一份清单（0 积分、离线；只读各轮的 select.json）。
// 用法（仓库根）：node selection-engine/audit/consolidate-picks.mjs [--sense] [--no-dedupe] [--out=<路径>] <轮次输出目录>...
//   默认写 out/boards/<日期>/hidden-profit-picks.md，同名再出 .html（图片墙，用浏览器打开）和 .json（记分牌脚本拿它当基线）。
//   --sense      再让本地模型用中国卖家的眼光把清单过一遍（要开着本地模型服务 llama-server；0 积分），它判 veto / check 的降为待核
//   --no-dedupe  不做"同一种货只留一条"
//   --restore    各轮都还在也照上一份清单留着掉出去的线索（默认只在某一轮的输出不在了 / 被换过了的时候才沿用，见 picks-sheet.mjs 的 carryOver）
// 清单的口径（线索不叫可做、带图、按货去重、按现在的禁忌规则重判）都写在 picks-sheet.mjs 的文件头，这里只管读参数和落盘。
// main 也给别的流程调用（leads-pipeline.mjs 串步骤用，2026-12-08）：行为和命令行完全一样，log / 问模型的函数 / 补图的缓存目录可注入。
import fs from 'node:fs';
import path from 'node:path';

import {LEAD_LABEL, LEAD_NOTE, applyDive, applyRivals, buildSheet, renderHtml, renderMd} from './picks-sheet.mjs';
import {isMainModule} from '../platforms/core/is-main.mjs';

export async function main(
  argv = process.argv.slice(2),
  {
    log = console.log,
    judgeRun = undefined,
    imagesRoots = ['out/cache/boards', 'out/cache/detail'],
    previous = undefined,
    restore = undefined,
  } = {},
) {
  const outFlag = argv.find((a) => a.startsWith('--out='));
  const dirs = argv.filter((a) => !a.startsWith('--'));
  if (!dirs.length) {
    log(
      '用法：node selection-engine/audit/consolidate-picks.mjs [--sense] [--no-dedupe] [--restore] [--out=<路径>] <轮次输出目录>...',
    );
    return {ok: false, reason: '没有给轮次输出目录'};
  }
  const t0 = Date.now();
  // 上一份清单（清单不许悄悄变短，见 picks-sheet.mjs 的 carryOver）：这次要写的那个 .json 里已有的那一份。
  // --out 点名了路径就读它；没点名时默认路径要到读完各轮、知道是哪天以后才定得下来，所以给 buildSheet 一个函数
  const previousOf = (day) => {
    const prevBase = outFlag
      ? outFlag.slice('--out='.length).replace(/\.md$/i, '')
      : `out/boards/${day}/hidden-profit-picks`;
    const file = `${prevBase}.json`;
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      log(`上一份清单读不了，这次不沿用（${String(err?.message ?? err).slice(0, 80)}）：${file}`);
      return null;
    }
  };
  const sheet = await buildSheet({
    dirs,
    sense: argv.includes('--sense'),
    dedupe: !argv.includes('--no-dedupe'),
    // 老结果的清单行里没有主图：按 ASIN 从取数缓存里补
    imagesRoots,
    judgeRun,
    log,
    // 调用方给了上一份就用调用方的（leads-pipeline 另外拿记分牌的登记兜底）；没给就读这份输出上一次落盘的 json
    previous: previous !== undefined ? previous : previousOf,
    // --restore：各轮都还在也照上一份留着（同一天改了判据以后，明确要把掉出去的找回来时用）
    restore: restore !== undefined ? restore : argv.includes('--restore'),
  });
  for (const s of sheet.skipped) log(`跳过 ${s.dir}：${s.reason}`);
  if (sheet.error) {
    log(sheet.error);
    return {ok: false, reason: 'sheet-error', error: sheet.error, sheet};
  }
  const out = outFlag ? outFlag.slice('--out='.length) : `out/boards/${sheet.day}/hidden-profit-picks.md`;
  const base = out.replace(/\.md$/i, '');
  const dir = path.dirname(base);
  if (dir) fs.mkdirSync(dir, {recursive: true});
  // 这份清单已经有算账结果的（dive-leads.mjs 出的 hidden-profit-dive.json）：给深挖过的卡片贴上"算过账"和它的档
  const diveFile = `${base}-dive.json`;
  if (fs.existsSync(diveFile)) {
    try {
      const n = applyDive(sheet, JSON.parse(fs.readFileSync(diveFile, 'utf8')));
      console.log(
        `算过账的：贴上 ${n} 条（${Object.entries(sheet.diveStats.tally)
          .map(([k, v]) => `${k} ${v}`)
          .join('、')}）`,
      );
    } catch (err) {
      console.log(`读算账结果失败，清单照出、不带"算过账"：${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
  // 按词找的对手（competitors-by-word.mjs 出的 hidden-profit-picks-rivals.json）：贴上对手数、最高评论、新面孔卖得动，线索按它重排
  const rivalsFile = `${base}-rivals.json`;
  if (fs.existsSync(rivalsFile)) {
    try {
      const n = applyRivals(sheet, JSON.parse(fs.readFileSync(rivalsFile, 'utf8')));
      console.log(`按词找的对手：贴上 ${n} 条`);
    } catch (err) {
      console.log(`读对手结果失败，清单照出、不带"按词找的对手"：${String(err?.message ?? err).slice(0, 80)}`);
    }
  }
  // 清单行里没有主图地址的（照记分牌登记找回来的线索）：图落盘那一步之前把图下到了同目录的 images/，渲染时用本地那张
  const imagesDir = path.join(dir || '.', 'images');
  fs.writeFileSync(`${base}.md`, renderMd(sheet, {imagesDir}));
  fs.writeFileSync(`${base}.html`, renderHtml(sheet, {imagesDir}));
  fs.writeFileSync(
    `${base}.json`,
    `${JSON.stringify(
      {
        day: sheet.day,
        generatedAt: new Date().toISOString(),
        label: LEAD_LABEL,
        note: LEAD_NOTE,
        runs: sheet.runs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'rows'))),
        leads: sheet.leads,
        backups: sheet.backups,
        crowded: sheet.crowded ?? [],
        dupes: sheet.dupes,
        dropped: sheet.dropped,
        cut: sheet.cut,
        stats: sheet.stats,
        senseStats: sheet.senseStats,
        sameStats: sheet.sameStats,
      },
      null,
      1,
    )}\n`,
  );
  const st = sheet.stats;
  const same = sheet.sameStats
    ? `；同种货候选 ${sheet.sameStats.pairs} 对、并掉 ${sheet.sameStats.merged} 条${sheet.sameStats.unanswered ? `（${sheet.sameStats.unanswered} 对没结论，两条都留）` : ''}`
    : '';
  const sense = sheet.senseStats
    ? `；常识闸看了 ${sheet.senseStats.judged} 个（普货 ${sheet.senseStats.pass}、不做 ${sheet.senseStats.veto}、待核 ${sheet.senseStats.check}）`
    : '';
  const carriedN = (st.carried?.leads ?? 0) + (st.carried?.crowded ?? 0) + (st.carried?.backups ?? 0);
  const carried = carriedN
    ? `；沿用上一份的记录 ${carriedN} 条（线索 ${st.carried.leads}、类目难进 ${st.carried.crowded}、备胎 ${st.carried.backups}）`
    : '';
  log(
    `${base}.{md,html,json}：${LEAD_LABEL} ${sheet.leads.length}（从没见过 ${st.bySeen['从没见过'] ?? 0}、往日见过 ${(st.bySeen['往日见过'] ?? 0) + (st.bySeen['今天前几轮见过'] ?? 0)}，不带提醒 ${st.clean}；类目余量 ${Object.entries(
      st.tiers ?? {},
    )
      .map(([k, v]) => `${k} ${v}`)
      .join(
        '、',
      )}）；类目难进 ${sheet.crowded?.length ?? 0}；按词找过对手的 ${sheet.leads.filter((x) => x.rivals).length} 条线索；带主图 ${st.images.with}/${st.images.with + st.images.without}；同类目备胎 ${sheet.backups.length}；中国卖家不碰 ${sheet.dropped.length}；剔除 ${sheet.cut.length}${same}${sense}${carried}；${sheet.runs.length} 轮，用时 ${Math.round((Date.now() - t0) / 1000)} 秒`,
  );
  return {ok: true, sheet, base, day: sheet.day};
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  main()
    .then((r) => {
      if (!r?.ok) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
